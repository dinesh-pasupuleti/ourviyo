-- Migration 19: strict time-section submissions. Every instant is explicit (p_as_of), so each boundary is exact to the
-- microsecond. Windows are created by the real freeze (strict); a few tests switch a window back to the legacy rules on purpose.
-- Synthetic data, rolled back. Concurrency scenarios live in scripts/concurrency (not expressible in one transaction).
begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;

select plan(192);

-- shared committed state must not leak in (a concurrency run changes app_config temporarily): pin what these tests depend on, transaction-locally
update public.app_config set max_circle_members = 20, max_circles_per_user = 5, pending_upload_ttl_minutes = 30, reminder_lead_minutes = 30, active_day_start = '06:00';
select is((select (max_circle_members, max_circles_per_user, pending_upload_ttl_minutes, reminder_lead_minutes, active_day_start)::text from public.app_config), '(20,5,30,30,06:00:00)',
          'P1 precondition: app_config is pinned for this file (members 20, circles 5, upload TTL 30, reminder lead 30, active day start 06:00)');

create function pg_temp.zk_u(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000250' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.zk_k(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000251' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.zk_r(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-9250-' || lpad(to_hex(n), 12, '0'))::uuid $$;
create function pg_temp.zk_as(n int, p_sql text) returns text language plpgsql as $f$
declare r text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', pg_temp.zk_u(n)::text, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    execute p_sql into r;
    perform set_config('role', 'postgres', true);
    return coalesce(r, 'null');
  exception when others then
    perform set_config('role', 'postgres', true);
    if sqlstate in ('55P03', '57014', '40P01', '40001') then raise; end if;     -- lock timeouts, cancels, deadlocks and serialization failures are never swallowed
    return 'ERR ' || sqlstate || ' ' || sqlerrm;
  end;
end $f$;
create function pg_temp.zk_try(p_sql text) returns text language plpgsql as $f$
declare r text;
begin execute p_sql into r; return coalesce(r, 'null'); exception when others then if sqlstate in ('55P03', '57014', '40P01', '40001') then raise; end if; return 'ERR ' || sqlstate || ' ' || sqlerrm; end $f$;
-- migration 21: a strict camera begin needs a capture time. Unless a test passes one, a camera call declares a capture at p_asof
-- (UTC, offset 0); an idempotent RETRY of a camera request must pass the ORIGINAL instant explicitly.
create function pg_temp.zk_at(t timestamptz) returns text language sql stable as $$ select to_char(t at time zone 'UTC', 'YYYY-MM-DD HH24:MI:SS.US') $$;
create function pg_temp.zk_b(p_u int, p_req int, p_asof timestamptz, p_circle int, p_src text default 'camera', p_local text default null,
                             p_off int default null, p_rep uuid default null) returns text language plpgsql as $f$
declare v text;
begin
  if p_src = 'camera' and p_local is null then p_local := pg_temp.zk_at(p_asof); p_off := 0; end if;
  select r.post_id::text || '|' || r.status into v
    from private.begin_submission_core(pg_temp.zk_u(p_u), p_asof, pg_temp.zk_k(p_circle), pg_temp.zk_r(p_req), p_rep, p_src, p_local, p_off) r;
  return v;
exception when others then
  if sqlstate in ('55P03', '57014', '40P01', '40001') then raise; end if;
  return 'ERR ' || sqlstate || ' ' || sqlerrm;
end $f$;
-- sqlstate and violated constraint name of a statement ('ok' when it succeeds)
create function pg_temp.zk_cn(p_sql text) returns text language plpgsql as $f$
declare v_c text; v_s text;
begin execute p_sql; return 'ok';
exception when others then
  get stacked diagnostics v_c = constraint_name;
  v_s := sqlstate;
  if v_s in ('55P03', '57014', '40P01', '40001') then raise; end if;
  return v_s || ':' || coalesce(v_c, '-');
end $f$;
create function pg_temp.zk_own(u uuid) returns boolean language sql immutable as $$ select u::text like '00000000-0000-4000-8000-00000250%' $$;
create function pg_temp.zk_post(p_text text) returns uuid language sql immutable as $$ select split_part(p_text, '|', 1)::uuid $$;
create function pg_temp.zk_objs(p_post uuid) returns void language sql as $$
  insert into storage.objects (bucket_id, name) select 'photos', display_path from public.daily_posts where id = p_post
  union all select 'photos', thumb_path from public.daily_posts where id = p_post $$;
create function pg_temp.zk_commit(p_u int, p_post uuid, p_asof timestamptz, p_caption text default null) returns text language plpgsql as $f$
begin
  return private.commit_submission_core(pg_temp.zk_u(p_u), p_asof, p_post, 1080, 1440, p_caption);
exception when others then if sqlstate in ('55P03', '57014', '40P01', '40001') then raise; end if; return 'ERR ' || sqlstate || ' ' || sqlerrm;
end $f$;
create function pg_temp.zk_del(p_u int, p_post uuid, p_asof timestamptz, p_enforce boolean) returns text language plpgsql as $f$
begin
  perform private.delete_post_core(pg_temp.zk_u(p_u), p_asof, p_post, p_enforce);
  return 'ok';
exception when others then if sqlstate in ('55P03', '57014', '40P01', '40001') then raise; end if; return 'ERR ' || sqlstate || ' ' || sqlerrm;
end $f$;
create function pg_temp.zk_clear(p_u int) returns void language sql as $$ delete from public.daily_posts where user_id = pg_temp.zk_u(p_u) $$;
-- begin (camera) at an instant, report the section/slot, then remove the post again; or the error code
create temp sequence zk_seq start 5000;
create function pg_temp.zk_sec(p_u int, p_asof timestamptz, p_circle int) returns text language plpgsql as $f$
declare v text; v_id uuid;
begin
  v := pg_temp.zk_b(p_u, nextval('zk_seq')::int, p_asof, p_circle);
  if v like 'ERR%' then return split_part(v, ' ', 3); end if;
  v_id := pg_temp.zk_post(v);
  v := (select section::text || '/' || slot::text from public.daily_posts where id = v_id);
  delete from public.daily_posts where id = v_id;
  return v;
end $f$;
-- begin + objects + commit; returns the post id or the error
create function pg_temp.zk_ready(p_u int, p_req int, p_begin timestamptz, p_commit timestamptz, p_circle int default 1, p_src text default 'camera', p_local text default null, p_off int default null) returns text language plpgsql as $f$
declare b text; c text;
begin
  b := pg_temp.zk_b(p_u, p_req, p_begin, p_circle, p_src, p_local, p_off);
  if b like 'ERR%' then return b; end if;
  perform pg_temp.zk_objs(pg_temp.zk_post(b));
  c := pg_temp.zk_commit(p_u, pg_temp.zk_post(b), p_commit);
  if c <> 'ready' then return c; end if;
  return pg_temp.zk_post(b)::text;
end $f$;
create function pg_temp.zk_ends(p_u int, p_circle int) returns text language sql as $$
  select string_agg(to_char(e.ends_at at time zone w.tz, 'HH24:MI'), ',' order by e.k)
    from public.member_day_windows w join public.daily_stories s on s.id = w.story_id
    cross join lateral private.section_effective(w.active_opens_at, w.opens_at, w.closes_at, s.photo_limit::integer, w.tz) e
   where s.circle_id = pg_temp.zk_k(p_circle) and w.user_id = pg_temp.zk_u(p_u) $$;
create function pg_temp.zk_hm(t timestamptz) returns text language sql immutable as $$ select to_char(t at time zone 'UTC', 'HH24:MI:SS.US') $$;

-- users: 1..6 UTC (circle 1), 7 (N=1), 8 (N=6), 9 UTC, 10 UTC+14, 11 UTC-12, 12 Kolkata, 13 Kathmandu, 14 and 15 Nuuk, 16 Havana, 17 Cairo,
-- 18 London (then Auckland), 19 Honolulu (then Auckland), 20 UTC (real clock), 21..23 UTC (backfill)
insert into auth.users (id, email, raw_user_meta_data)
  select pg_temp.zk_u(g), 'zk-' || g || '@example.invalid', json_build_object('timezone',
    case when g in (1,2,3,4,5,6,7,8,9,20,21,22,23) then 'UTC' when g = 10 then 'Pacific/Kiritimati' when g = 11 then 'Etc/GMT+12' when g = 12 then 'Asia/Kolkata'
         when g = 13 then 'Asia/Kathmandu' when g in (14, 15) then 'America/Nuuk' when g = 16 then 'America/Havana' when g = 17 then 'Africa/Cairo'
         when g = 18 then 'Europe/London' when g = 19 then 'Pacific/Honolulu' when g = 35 then 'Australia/Lord_Howe' else 'UTC' end)::jsonb
    from generate_series(1, 50) g;
update public.profiles set onboarded_at = now(), age_confirmed_at = now() where onboarded_at is null;
-- a circle with an explicit photo limit; first date D; frozen as of p_at
create function pg_temp.zk_circle(p_n int, p_date date, p_at timestamptz, p_users int[], p_limit int default 4) returns void language plpgsql as $f$
declare u int;
begin
  insert into public.circles (id, name, owner_id, current_photo_limit, frozen_through_date) values (pg_temp.zk_k(p_n), 'zk' || p_n, pg_temp.zk_u(p_users[1]), p_limit, p_date - 1);
  insert into public.circle_photo_limits (circle_id, effective_from_date, photo_limit, set_by) values (pg_temp.zk_k(p_n), p_date - 1, p_limit, pg_temp.zk_u(p_users[1]));
  foreach u in array p_users loop
    insert into public.circle_memberships (circle_id, user_id, role, first_eligible_date)
      values (pg_temp.zk_k(p_n), pg_temp.zk_u(u), case when u = p_users[1] then 'owner' else 'member' end, p_date);
  end loop;
  perform private.ensure_frozen_as_of(pg_temp.zk_k(p_n), p_at);
end $f$;
select pg_temp.zk_circle(1, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[1, 2, 3, 4, 5, 6]);               -- N=4
select pg_temp.zk_circle(2, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[7], 1);                           -- N=1
select pg_temp.zk_circle(3, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[8], 6);                           -- N=6
select pg_temp.zk_circle(4, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[9, 1]);                           -- second circle of user 1
select pg_temp.zk_circle(5, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[10]);                             -- UTC+14
select pg_temp.zk_circle(6, date '2026-06-15', timestamptz '2026-06-15 12:00:00+00', array[11]);                             -- UTC-12
select pg_temp.zk_circle(7, date '2026-06-15', timestamptz '2026-06-15 06:00:00+00', array[12]);                             -- Kolkata
select pg_temp.zk_circle(8, date '2026-06-15', timestamptz '2026-06-15 06:00:00+00', array[13]);                             -- Kathmandu
select pg_temp.zk_circle(9, date '2026-03-28', timestamptz '2026-03-28 12:00:00+00', array[14]);                             -- Nuuk, 17-hour day
select pg_temp.zk_circle(10, date '2026-10-24', timestamptz '2026-10-24 12:00:00+00', array[15]);                            -- Nuuk, 19-hour day
select pg_temp.zk_circle(11, date '2026-03-08', timestamptz '2026-03-08 12:00:00+00', array[16]);                            -- Havana: DST starts at local midnight
select pg_temp.zk_circle(12, date '2026-10-29', timestamptz '2026-10-29 12:00:00+00', array[17]);                            -- Cairo, 19-hour day
select pg_temp.zk_circle(13, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[18]);                            -- London window
update public.profiles set timezone = 'Pacific/Auckland' where id = pg_temp.zk_u(18);
select pg_temp.zk_circle(14, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[18]);                            -- Auckland window, same user
select pg_temp.zk_circle(15, date '2026-06-15', timestamptz '2026-06-15 12:00:00+00', array[19]);                            -- traveller: Honolulu day 06-15
update public.profiles set timezone = 'Pacific/Auckland' where id = pg_temp.zk_u(19);
select private.ensure_frozen_as_of(pg_temp.zk_k(15), timestamptz '2026-06-16 11:00:00+00');                                  -- day 06-16 in Auckland: opens 10:00Z, closes 12:00Z
select pg_temp.zk_circle(18, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[31, 25, 26, 30, 32]);                -- N=4: commit, retry, removal, deletion cases
select pg_temp.zk_circle(19, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[27]);                            -- circle deletion with strict posts
select pg_temp.zk_circle(20, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[29, 28]);                        -- account deletion with strict posts
select pg_temp.zk_circle(21, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[34, 38, 39, 40, 45], 1);          -- N=1
select pg_temp.zk_circle(22, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[45]);                            -- N=4, same member as in circles 21 and 23
select pg_temp.zk_circle(23, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[34, 41, 42, 43, 44, 45], 6);    -- N=6
select pg_temp.zk_circle(24, date '2026-10-04', timestamptz '2026-10-04 06:00:00+00', array[35]);                            -- Lord Howe, 30-minute DST
select pg_temp.zk_circle(25, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[36]);                            -- churn cap
select pg_temp.zk_circle(29, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[46, 47]);                        -- reminder candidate cases
select pg_temp.zk_circle(16, date '2026-06-14', timestamptz '2026-06-15 17:00:00+00', array[20], 4);                          -- circle created late in the day (06-14 closed, 06-15 frozen at 17:00Z)

-- ===== schema ============================================================================================================
select is((select (data_type || ',' || is_nullable) from information_schema.columns where table_schema = 'public' and table_name = 'member_day_windows' and column_name = 'active_opens_at')
          || '|' || (select (data_type || ',' || is_nullable) from information_schema.columns where table_schema = 'public' and table_name = 'daily_posts' and column_name = 'section'),
          'timestamp with time zone,YES|smallint,YES', '1 member_day_windows.active_opens_at and daily_posts.section exist and are nullable (NULL = legacy)');
select is((select active_day_start::text from public.app_config), '06:00:00', '2 app_config.active_day_start defaults to 06:00');
select is((select count(*) from public.member_day_windows w join public.daily_stories s on s.id = w.story_id where s.circle_id = pg_temp.zk_k(1) and w.active_opens_at is not null), 6::bigint, '3 a new freeze creates strict windows (active_opens_at set for every member)');
select is((select to_char(active_opens_at at time zone 'UTC', 'MM-DD HH24:MI') from public.member_day_windows w join public.daily_stories s on s.id = w.story_id where s.circle_id = pg_temp.zk_k(1) and w.user_id = pg_temp.zk_u(1)), '06-15 06:00', '4 and it is the local active-day start of that date');

-- ===== section arithmetic =================================================================================================================
select is((select string_agg(to_char(ends_at at time zone 'UTC', 'HH24:MI'), ',' order by k) from private.section_bounds(timestamptz '2026-06-15 06:00:00+00', timestamptz '2026-06-16 00:00:00+00', 4)), '10:30,15:00,19:30,00:00', '5 N=4 on an 18-hour day: 06:00-10:30, 10:30-15:00, 15:00-19:30, 19:30-24:00');
select is((select string_agg(to_char(ends_at at time zone 'UTC', 'HH24:MI'), ',' order by k) from private.section_bounds(timestamptz '2026-06-15 06:00:00+00', timestamptz '2026-06-16 00:00:00+00', 1)), '00:00', '6 N=1: one section for the whole active day');
select is((select string_agg(to_char(ends_at at time zone 'UTC', 'HH24:MI'), ',' order by k) from private.section_bounds(timestamptz '2026-06-15 06:00:00+00', timestamptz '2026-06-16 00:00:00+00', 6)), '09:00,12:00,15:00,18:00,21:00,00:00', '7 N=6: three-hour sections');
select is((select string_agg(to_char(ends_at at time zone 'UTC', 'HH24:MI'), ',' order by k) from private.section_bounds(timestamptz '2026-06-15 06:00:00+00', timestamptz '2026-06-15 23:00:00+00', 4))
          || '|' || (select string_agg(to_char(ends_at at time zone 'UTC', 'HH24:MI'), ',' order by k) from private.section_bounds(timestamptz '2026-06-15 06:00:00+00', timestamptz '2026-06-16 01:00:00+00', 4)),
          '10:15,14:30,18:45,23:00|10:45,15:30,20:15,01:00', '8 N=4 on 17-hour and 19-hour spans (equal elapsed quarters, 4h15m and 4h45m)');
select is((select string_agg(to_char(ends_at at time zone 'UTC', 'HH24:MI'), ',' order by k) from private.section_bounds(timestamptz '2026-06-15 06:00:00+00', timestamptz '2026-06-15 23:00:00+00', 6))
          || '|' || (select string_agg(to_char(ends_at at time zone 'UTC', 'HH24:MI'), ',' order by k) from private.section_bounds(timestamptz '2026-06-15 06:00:00+00', timestamptz '2026-06-16 01:00:00+00', 6)),
          '08:50,11:40,14:30,17:20,20:10,23:00|09:10,12:20,15:30,18:40,21:50,01:00', '9 N=6 on 17-hour and 19-hour spans');
select is((select string_agg(pg_temp.zk_hm(ends_at), ',' order by k) from private.section_bounds(timestamptz '2026-06-15 06:00:00+00', timestamptz '2026-06-15 06:00:01.000001+00', 4)),
          '06:00:00.250000,06:00:00.500000,06:00:00.750000,06:00:01.000001', '10 boundaries are integer microseconds with floor division (the last one is exactly the close)');
select is((select string_agg((extract(epoch from ends_at - starts_at) / 60)::integer::text, ',' order by k)
             from private.section_effective((select w.active_opens_at from public.member_day_windows w join public.daily_stories s on s.id = w.story_id where s.circle_id = pg_temp.zk_k(9)),
               (select w.opens_at from public.member_day_windows w join public.daily_stories s on s.id = w.story_id where s.circle_id = pg_temp.zk_k(9)),
               (select w.closes_at from public.member_day_windows w join public.daily_stories s on s.id = w.story_id where s.circle_id = pg_temp.zk_k(9)), 4)),
          '255,255,255,255', '11 a real 17-hour DST day (Nuuk, 28 March): four sections of 4h15m elapsed');
select is((select string_agg((extract(epoch from ends_at - starts_at) / 60)::integer::text, ',' order by k)
             from private.section_effective((select w.active_opens_at from public.member_day_windows w join public.daily_stories s on s.id = w.story_id where s.circle_id = pg_temp.zk_k(10)),
               (select w.opens_at from public.member_day_windows w join public.daily_stories s on s.id = w.story_id where s.circle_id = pg_temp.zk_k(10)),
               (select w.closes_at from public.member_day_windows w join public.daily_stories s on s.id = w.story_id where s.circle_id = pg_temp.zk_k(10)), 4)),
          '285,285,285,285', '12 a real 19-hour DST day (Nuuk, 24 October): four sections of 4h45m elapsed');
select is((select string_agg((extract(epoch from ends_at - starts_at) / 60)::integer::text, ',' order by k)
             from private.section_effective((select w.active_opens_at from public.member_day_windows w join public.daily_stories s on s.id = w.story_id where s.circle_id = pg_temp.zk_k(12)),
               (select w.opens_at from public.member_day_windows w join public.daily_stories s on s.id = w.story_id where s.circle_id = pg_temp.zk_k(12)),
               (select w.closes_at from public.member_day_windows w join public.daily_stories s on s.id = w.story_id where s.circle_id = pg_temp.zk_k(12)), 4)),
          '285,285,285,285', '13 Cairo, 29 October (fall back at local midnight): 19 hours in four equal elapsed sections');
select is(pg_temp.zk_ends(16, 11), '10:30,15:00,19:30,00:00', '14 Havana, 8 March (the clocks jump at local midnight): the sections still end at 10:30, 15:00, 19:30 and midnight local time');
select is((select (w.has_window)::text || ',' || to_char(w.active_opens_at at time zone w.tz, 'HH24:MI') from public.member_day_windows w join public.daily_stories s on s.id = w.story_id where s.circle_id = pg_temp.zk_k(11)), 'true,06:00', '15 and the Havana window is a real window with the active day starting at 06:00 local');
select is(pg_temp.zk_ends(10, 5) || '|' || pg_temp.zk_ends(11, 6), '10:30,15:00,19:30,00:00|10:30,15:00,19:30,00:00', '16 UTC+14 and UTC-12 zones: the same local section times');
select is(pg_temp.zk_ends(12, 7) || '|' || pg_temp.zk_ends(13, 8), '10:30,15:00,19:30,00:00|10:30,15:00,19:30,00:00', '17 half-hour (Kolkata +05:30) and 45-minute (Kathmandu +05:45) zones: the same local section times');
select is((select count(*) from (values ('Pacific/Kiritimati', date '2026-06-15'), ('Etc/GMT+12', date '2026-06-15'), ('Asia/Kolkata', date '2026-06-15'), ('Asia/Kathmandu', date '2026-06-15'), ('America/Nuuk', date '2026-03-28'),
                                   ('America/Nuuk', date '2026-10-24'), ('America/Havana', date '2026-03-08'), ('Africa/Cairo', date '2026-10-29'), ('Australia/Lord_Howe', date '2026-04-05'), ('Australia/Lord_Howe', date '2026-10-04'),
                                   ('UTC', date '2026-06-15'), ('Europe/London', date '2026-03-29')) z(tz, d)
             cross join (values (1), (4), (6)) n(n)
             cross join lateral (select (z.d + time '06:00') at time zone z.tz as a, private.local_midnight(z.tz, z.d + 1) as c) w
            where (select (min(b.starts_at) = w.a and max(b.ends_at) = w.c and count(*) = n.n
                           and bool_and(b.ends_at > b.starts_at)
                           and (select count(*) from private.section_bounds(w.a, w.c, n.n) b2 join private.section_bounds(w.a, w.c, n.n) b3 on b3.k = b2.k + 1 where b2.ends_at <> b3.starts_at) = 0)
                     from private.section_bounds(w.a, w.c, n.n) b)), 36::bigint,
          '18 tiling invariant for N in 1, 4, 6 over 12 zone and date combinations (first start = active start, last end = close, contiguous, positive)');

-- ===== no submissions from 00:00 to 06:00; sections at every boundary (N=4, UTC) =================================================================
select is(pg_temp.zk_sec(1, timestamptz '2026-06-15 00:00:00+00', 1) || '|' || pg_temp.zk_sec(1, timestamptz '2026-06-15 05:59:59.999999+00', 1), 'no_open_section|no_open_section', '19 nothing can be submitted from 00:00 to 06:00');
select is(pg_temp.zk_sec(1, timestamptz '2026-06-15 06:00:00+00', 1) || ',' || pg_temp.zk_sec(1, timestamptz '2026-06-15 10:29:59.999999+00', 1) || ',' || pg_temp.zk_sec(1, timestamptz '2026-06-15 10:30:00+00', 1) || ','
          || pg_temp.zk_sec(1, timestamptz '2026-06-15 14:59:59.999999+00', 1) || ',' || pg_temp.zk_sec(1, timestamptz '2026-06-15 15:00:00+00', 1) || ',' || pg_temp.zk_sec(1, timestamptz '2026-06-15 19:29:59.999999+00', 1) || ','
          || pg_temp.zk_sec(1, timestamptz '2026-06-15 19:30:00+00', 1) || ',' || pg_temp.zk_sec(1, timestamptz '2026-06-15 23:59:59.999999+00', 1),
          '1/1,1/1,2/2,2/2,3/3,3/3,4/4,4/4', '20 begin at every boundary +-1 microsecond lands in the right section (slot = section), half-open');
select is((select count(*) from public.daily_posts where user_id = pg_temp.zk_u(1)), 0::bigint, '20b the probing leaves no row behind');
select is(pg_temp.zk_sec(1, timestamptz '2026-06-16 00:00:00+00', 1), 'no_open_section', '21 at midnight the section ends and the next day starts in the quiet period');

-- ===== one live contribution per section =====================================================================================================
create temp table zk_a as select pg_temp.zk_b(2, 100, timestamptz '2026-06-15 06:00:00+00', 1) as v;
select is((select section::text || '/' || slot::text || '/' || to_char(expires_at at time zone 'UTC', 'HH24:MI') from public.daily_posts where id = pg_temp.zk_post((select v from zk_a))), '1/1/06:30', '22 a new pending post takes slot = section = k and expires after the 30-minute upload window');
select is(pg_temp.zk_b(2, 101, timestamptz '2026-06-15 06:10:00+00', 1), 'ERR P0001 section_in_progress', '23 a second new post in the same section while one is pending is refused');
select pg_temp.zk_objs(pg_temp.zk_post((select v from zk_a)));
select is(pg_temp.zk_commit(2, pg_temp.zk_post((select v from zk_a)), timestamptz '2026-06-15 06:20:00+00'), 'ready', '24 it commits');
select is(pg_temp.zk_b(2, 102, timestamptz '2026-06-15 07:00:00+00', 1), 'ERR P0001 section_already_used', '25 a second post in a section that already has a ready post is refused');
select is(pg_temp.zk_b(2, 103, timestamptz '2026-06-15 10:30:00+00', 1) ~ '\|pending$', true, '26 the next section is open for a new post');
select is(pg_temp.zk_del(2, pg_temp.zk_post((select v from zk_a)), timestamptz '2026-06-15 11:00:00+00', true), 'ERR P0001 section_closed', '27 remove_submission after the original section closed is refused');
select is(pg_temp.zk_del(2, pg_temp.zk_post((select v from zk_a)), timestamptz '2026-06-15 11:00:00+00', false), 'ok', '28 delete_contribution (privacy) still works any time');
select is((select string_agg(section::text || ':' || status, ',' order by section) from public.daily_posts where user_id = pg_temp.zk_u(2) and section is not null and status in ('deleted', 'pending')), '1:deleted,2:pending',
          '29 the deleted post keeps its section (it is never nulled)');
select is((select state from private.get_today_sections_core(pg_temp.zk_u(2), timestamptz '2026-06-15 11:00:00+00') where circle_id = pg_temp.zk_k(1) and section = 1), 'missed', '30 after delete_contribution the closed section stays missed (never reopened)');

-- assumption (a): remove inside the open section frees it for one new contribution
create temp table zk_b1 as select pg_temp.zk_ready(3, 110, timestamptz '2026-06-15 06:00:00+00', timestamptz '2026-06-15 06:05:00+00', 1) as v;
select is(pg_temp.zk_del(3, (select v::uuid from zk_b1), timestamptz '2026-06-15 07:00:00+00', true), 'ok', '31 remove_submission works while the original section is open');
select is(pg_temp.zk_b(3, 111, timestamptz '2026-06-15 07:01:00+00', 1) ~ '\|pending$', true, '32 and the member may submit again in that same open section (assumption pending owner confirmation)');

-- ===== missed sections: expiry, sweeper =========================================================================================================
create temp table zk_m as select pg_temp.zk_b(4, 120, timestamptz '2026-06-15 06:00:00+00', 1) as v;
select pg_temp.zk_objs(pg_temp.zk_post((select v from zk_m)));
select is(pg_temp.zk_commit(4, pg_temp.zk_post((select v from zk_m)), timestamptz '2026-06-15 06:30:00+00'), 'ERR P0001 pending_expired', '33 a pending post cannot be committed after its 30 minutes');
select private.sweep_expired_pending(timestamptz '2026-06-15 06:30:00+00');
select is((select status from public.daily_posts where id = pg_temp.zk_post((select v from zk_m))), 'expired', '34 the sweeper marks the expired pending post');
select is(pg_temp.zk_b(4, 121, timestamptz '2026-06-15 06:31:00+00', 1) ~ '\|pending$', true, '35 the section is still open, so the expired pending no longer blocks it');
select pg_temp.zk_clear(4);
select is(pg_temp.zk_sec(4, timestamptz '2026-06-15 16:00:00+00', 1), '3/3', '36 a member who did nothing in sections 1 and 2 can only use the current section (no catch-up)');
select is((select string_agg(section::text || ':' || state, ',' order by section) from private.get_today_sections_core(pg_temp.zk_u(4), timestamptz '2026-06-15 16:00:00+00') where circle_id = pg_temp.zk_k(1)), '1:missed,2:missed,3:open,4:upcoming',
          '37 get_today_sections reports missed, missed, open, upcoming');

-- ===== pending expiry is capped by the section end; commit at the boundary ===============================================================================
create temp table zk_c as select pg_temp.zk_b(5, 130, timestamptz '2026-06-15 10:20:00+00', 1) as v;
select is((select to_char(expires_at at time zone 'UTC', 'HH24:MI:SS') from public.daily_posts where id = pg_temp.zk_post((select v from zk_c))), '10:30:00', '38 a pending post started late in a section expires at the section end, not 30 minutes later');
select pg_temp.zk_objs(pg_temp.zk_post((select v from zk_c)));
select is(pg_temp.zk_commit(5, pg_temp.zk_post((select v from zk_c)), timestamptz '2026-06-15 10:29:59.999999+00'), 'ready', '39 commit one microsecond before the section end succeeds');
create temp table zk_d as select pg_temp.zk_b(6, 131, timestamptz '2026-06-15 10:29:00+00', 1) as v;
select pg_temp.zk_objs(pg_temp.zk_post((select v from zk_d)));
select is(pg_temp.zk_commit(6, pg_temp.zk_post((select v from zk_d)), timestamptz '2026-06-15 10:30:00+00'), 'ERR P0001 section_closed', '40 commit exactly at the section end is refused (the upload started earlier does not matter)');
-- remove boundary
create temp table zk_e as select pg_temp.zk_ready(5, 132, timestamptz '2026-06-15 15:10:00+00', timestamptz '2026-06-15 15:11:00+00', 1) as v;
select is(pg_temp.zk_del(5, (select v::uuid from zk_e), timestamptz '2026-06-15 19:29:59.999999+00', true), 'ok', '41 remove_submission one microsecond before the section end succeeds');
create temp table zk_f as select pg_temp.zk_ready(6, 133, timestamptz '2026-06-15 15:10:00+00', timestamptz '2026-06-15 15:11:00+00', 1) as v;
select is(pg_temp.zk_del(6, (select v::uuid from zk_f), timestamptz '2026-06-15 19:30:00+00', true), 'ERR P0001 section_closed', '42 and exactly at the end it is refused');
-- replace boundary
create temp table zk_g as select pg_temp.zk_ready(1, 134, timestamptz '2026-06-15 06:10:00+00', timestamptz '2026-06-15 06:11:00+00', 1) as v;
select is(pg_temp.zk_b(1, 135, timestamptz '2026-06-15 10:29:59.999999+00', 1, 'camera', null, null, (select v::uuid from zk_g)) ~ '\|pending$', true, '43 a replacement started one microsecond before the section end is accepted');
select is((select (slot is null)::text || ',' || section::text || ',' || to_char(expires_at at time zone 'UTC', 'HH24:MI:SS.US') from public.daily_posts where request_id = pg_temp.zk_r(135)), 'true,1,10:30:00.000000', '44 it holds no slot, inherits section 1 and expires at the section end');
select is(pg_temp.zk_b(1, 136, timestamptz '2026-06-15 10:30:00+00', 1, 'camera', null, null, (select v::uuid from zk_g)), 'ERR P0001 section_closed', '45 a replacement started at the section end is refused');
select pg_temp.zk_objs((select id from public.daily_posts where request_id = pg_temp.zk_r(135)));
select is(pg_temp.zk_commit(1, (select id from public.daily_posts where request_id = pg_temp.zk_r(135)), timestamptz '2026-06-15 10:30:00+00'), 'ERR P0001 section_closed', '46 committing the replacement at the section end is refused');
select is(pg_temp.zk_commit(1, (select id from public.daily_posts where request_id = pg_temp.zk_r(135)), timestamptz '2026-06-15 10:29:59.999999+00'), 'ready', '47 one microsecond earlier it swaps in');
select is((select string_agg(status || ':' || coalesce(slot::text, '-') || ':' || section::text, ',' order by status) from public.daily_posts where user_id = pg_temp.zk_u(1) and local_date = '2026-06-15' and circle_id = pg_temp.zk_k(1) and status in ('ready', 'deleted')),
          'deleted:-:1,ready:1:1', '48 the target is deleted first, the new post is ready with slot = section = 1');

-- ===== gallery photos: the capture must be inside the ACTIVE section ====================================================================================
select pg_temp.zk_clear(1);
select is(pg_temp.zk_b(1, 140, timestamptz '2026-06-15 09:00:00+00', 1, 'library', '2026-06-15 08:00:00', 0) ~ '\|pending$', true, '49 a gallery photo captured earlier in the active section is accepted');
select pg_temp.zk_clear(1);
select is(pg_temp.zk_b(1, 141, timestamptz '2026-06-15 12:00:00+00', 1, 'library', '2026-06-15 09:00:00', 0), 'ERR P0001 capture_outside_section', '50 a photo from the previous section is refused (no clamping)');
select is(pg_temp.zk_b(1, 142, timestamptz '2026-06-15 12:00:00+00', 1, 'library', '2026-06-15 10:29:59.999999', 0), 'ERR P0001 capture_outside_section', '51 one microsecond before the section start is refused');
select is(pg_temp.zk_b(1, 143, timestamptz '2026-06-15 12:00:00+00', 1, 'library', '2026-06-15 10:30:00', 0) ~ '\|pending$', true, '52 exactly at the section start is accepted');
select pg_temp.zk_clear(1);
select is(pg_temp.zk_b(1, 144, timestamptz '2026-06-15 14:59:59.999999+00', 1, 'library', '2026-06-15 14:59:59.999999', 0) ~ '\|pending$', true, '53 the last microsecond of the section is accepted');
select pg_temp.zk_clear(1);
select is(pg_temp.zk_b(1, 145, timestamptz '2026-06-15 14:59:59.999999+00', 1, 'library', '2026-06-15 15:00:00', 0), 'ERR P0001 capture_outside_section', '54 a time at the section end (within the 2-minute skew) belongs to the next section and is refused');
select is(pg_temp.zk_b(1, 146, timestamptz '2026-06-15 12:00:00+00', 1, 'library', '2026-06-15 12:02:01', 0), 'ERR P0001 capture_in_future', '55 a capture time beyond the skew is a future time');
select is(pg_temp.zk_b(1, 147, timestamptz '2026-06-15 12:00:00+00', 1, 'library', '2026-06-15 12:02:00', 0) ~ '\|pending$', true, '56 exactly the skew is accepted');
select pg_temp.zk_clear(1);
select is(pg_temp.zk_b(1, 148, timestamptz '2026-06-15 03:00:00+00', 1, 'library', '2026-06-15 03:00:00', 0), 'ERR P0001 no_open_section', '57 a gallery photo in the quiet period has no section to go to');
create temp table zk_cam as select pg_temp.zk_b(1, 149, timestamptz '2026-06-15 12:00:00+00', 1, 'camera', '2020-01-01 00:00:00', 0) as v;
select is((select v from zk_cam) || ',' || (select count(*) from public.daily_posts where request_id = pg_temp.zk_r(149))::text, 'ERR P0001 capture_outside_section,0', '58 a strict camera capture is judged by its declared time (migration 21): an old one is refused and never replaced by the server time');
select pg_temp.zk_clear(1);

-- ===== idempotent retry across a boundary ===================================================================================================================
create temp table zk_i as select pg_temp.zk_b(1, 150, timestamptz '2026-06-15 10:29:00+00', 1) as v;
select is(pg_temp.zk_b(1, 150, timestamptz '2026-06-15 10:31:00+00', 1, 'camera', '2026-06-15 10:29:00', 0), split_part((select v from zk_i), '|', 1) || '|expired', '59 a retry of the same request after the section boundary returns the ORIGINAL post with its CURRENT status expired (it was capped at the section end); no new section is consumed');
select is((select section from public.daily_posts where request_id = pg_temp.zk_r(150)), 1::smallint, '60 and it is still the section-1 row');
select is(pg_temp.zk_b(1, 150, timestamptz '2026-06-15 10:31:00+00', 1, 'library', '2026-06-15 10:30:30', 0), 'ERR P0001 idempotency_conflict', '61 a retry with different capture inputs is a conflict');
select pg_temp.zk_clear(1);

-- ===== N = 1 and N = 6 ===================================================================================================================================
select is(pg_temp.zk_sec(7, timestamptz '2026-06-15 05:59:59.999999+00', 2) || ',' || pg_temp.zk_sec(7, timestamptz '2026-06-15 06:00:00+00', 2) || ',' || pg_temp.zk_sec(7, timestamptz '2026-06-15 23:59:59.999999+00', 2), 'no_open_section,1/1,1/1', '62 N=1: one section from 06:00 to midnight');
create temp table zk_n1 as select pg_temp.zk_ready(7, 160, timestamptz '2026-06-15 12:00:00+00', timestamptz '2026-06-15 12:01:00+00', 2) as v;
select is(pg_temp.zk_b(7, 161, timestamptz '2026-06-15 13:00:00+00', 2), 'ERR P0001 section_already_used', '63 N=1: a second photo the same day is refused');
select is(pg_temp.zk_sec(8, timestamptz '2026-06-15 08:59:59.999999+00', 3) || ',' || pg_temp.zk_sec(8, timestamptz '2026-06-15 09:00:00+00', 3) || ',' || pg_temp.zk_sec(8, timestamptz '2026-06-15 20:59:59.999999+00', 3) || ',' || pg_temp.zk_sec(8, timestamptz '2026-06-15 21:00:00+00', 3) || ',' || pg_temp.zk_sec(8, timestamptz '2026-06-15 23:59:59.999999+00', 3),
          '1/1,2/2,5/5,6/6,6/6', '64 N=6: three-hour sections with exact boundaries');

-- ===== multi-circle with different frozen zones ==================================================================================================================
select is(pg_temp.zk_sec(18, timestamptz '2026-06-15 08:00:00+00', 13) || ',' || pg_temp.zk_sec(18, timestamptz '2026-06-15 08:00:00+00', 14), '1/1,4/4', '65 one user, two circles with windows frozen in different zones: the same instant is section 1 in one circle and section 4 in the other');

-- ===== travel-shortened window ===================================================================================================================================
select is((select string_agg(section::text || ':' || state || ':' || to_char(starts_at at time zone 'UTC', 'HH24:MI'), ',' order by section) from private.get_today_sections_core(pg_temp.zk_u(19), timestamptz '2026-06-16 10:30:00+00') where circle_id = pg_temp.zk_k(15)),
          '1:unavailable:18:00,2:unavailable:22:30,3:unavailable:03:00,4:open:10:00', '66 a window that opened late (travel): sections that ended before it opened never open; the section containing opens_at opens at opens_at');
create temp table zk_tr as select pg_temp.zk_b(19, 170, timestamptz '2026-06-16 09:59:59.999999+00', 15) as v;
select is((select d.local_date::text || '/' || d.section::text || '/' || (d.circle_id = pg_temp.zk_k(15))::text || '/' || (d.id = pg_temp.zk_post((select v from zk_tr)))::text from public.daily_posts d where d.request_id = pg_temp.zk_r(170)), '2026-06-15/4/true/true', '67 one microsecond before the shortened window opens the traveller is still in the previous day: THIS post is section 4 of 06-15 (Honolulu), not a post of the new day');
select pg_temp.zk_clear(19);
create temp table zk_tr2 as select pg_temp.zk_b(19, 171, timestamptz '2026-06-16 10:00:00+00', 15) as v;
select is((select v from zk_tr2) ~ '\|pending$' and (select section || '/' || local_date::text from public.daily_posts where request_id = pg_temp.zk_r(171)) = '4/2026-06-16', true, '68 the partial section is submittable from opens_at (assumption pending owner confirmation)');
select pg_temp.zk_clear(19);
select is(pg_temp.zk_b(19, 172, timestamptz '2026-06-16 10:30:00+00', 15, 'library', '2026-06-16 09:00:00', 0), 'ERR P0001 capture_outside_section', '69 a photo from before the window opened is refused');
update public.member_day_windows set has_window = false, opens_at = closes_at where user_id = pg_temp.zk_u(6) and story_id in (select id from public.daily_stories where circle_id = pg_temp.zk_k(1));
select is(pg_temp.zk_b(6, 173, timestamptz '2026-06-15 12:00:00+00', 1) || '|' || (select count(*) from private.get_today_sections_core(pg_temp.zk_u(6), timestamptz '2026-06-15 12:00:00+00') where circle_id = pg_temp.zk_k(1)), 'ERR P0001 no_open_window|0', '70 an empty window offers no sections');

-- ===== circle created late; set_photo_limit does not change today ===================================================================================================
select is((select string_agg(section::text || ':' || state, ',' order by section) from private.get_today_sections_core(pg_temp.zk_u(20), timestamptz '2026-06-15 17:00:00+00') where circle_id = pg_temp.zk_k(16)), '1:missed,2:missed,3:open,4:upcoming', '71 a circle created at 17:00 starts with two missed sections');
select is((select count(*) from public.capture_reminders r join public.daily_stories s on s.id = r.story_id where s.circle_id = pg_temp.zk_k(16) and s.local_date = '2026-06-15'), 2::bigint, '72 and only the two reminders still in the future exist');
create temp table zk_real as select pg_temp.zk_as(20, $$select public.create_circle('ZK')::text$$) as circle, clock_timestamp() as t0;
select is((select count(*)::text from private.get_today_sections_core(pg_temp.zk_u(20), clock_timestamp()) where circle_id = (select circle::uuid from zk_real)), '4', '73 a freshly created circle shows four sections whatever the time of day');
select is(pg_temp.zk_as(20, format($$select (select count(*) from public.get_today_sections() where circle_id = %L::uuid)::text$$, (select circle from zk_real))), '4', '74 the public wrapper returns the same four rows');
create temp table zk_lim as select s.photo_limit as before from public.daily_stories s where s.circle_id = (select circle::uuid from zk_real);
select pg_temp.zk_as(20, format($$select public.set_photo_limit(%L::uuid, 6::smallint)::text$$, (select circle from zk_real)));
select is((select count(*) from public.circle_photo_limits l join public.circles c on c.id = l.circle_id where l.circle_id = (select circle::uuid from zk_real) and l.photo_limit = 6 and l.effective_from_date > (select min(s.local_date) from public.daily_stories s where s.circle_id = l.circle_id)), 1::bigint, '75a set_photo_limit really took effect: a 6-section schedule starts on a LATER date');
select is((select s.photo_limit::text || '/' || (select before::text from zk_lim) from public.daily_stories s where s.circle_id = (select circle::uuid from zk_real) order by s.local_date limit 1), '4/4', '75 set_photo_limit in the middle of the day does not change today''s frozen section count');

-- ===== options, state, list =====================================================================================================================================
create temp table zk_o as select * from private.get_submission_options_core(pg_temp.zk_u(2), timestamptz '2026-06-15 12:00:00+00') where circle_id = pg_temp.zk_k(1);
select is((select current_section::text || ',' || to_char(section_starts_at at time zone 'UTC', 'HH24:MI') || ',' || to_char(section_ends_at at time zone 'UTC', 'HH24:MI') || ',' || section_available::text || ',' || to_char(next_section_starts_at at time zone 'UTC', 'HH24:MI') || ',' || section_count::text from zk_o),
          '2,10:30,15:00,true,15:00,4', '76 get_submission_options reports the current section, its window, availability, the next opening and the count');
select is((select used::text || ',' || remaining::text from zk_o), '0,3', '77 used counts live contributions today (0: the earlier pending post expired) and remaining the free sections not yet ended (2, 3 and 4)');
select is((select current_section is null and not section_available and to_char(next_section_starts_at at time zone 'UTC', 'HH24:MI') = '06:00' and section_count = 4 and remaining = 4
             from private.get_submission_options_core(pg_temp.zk_u(1), timestamptz '2026-06-15 03:00:00+00') where circle_id = pg_temp.zk_k(1)), true, '78 between 00:00 and 06:00 the circle row is returned with no current section and the next opening at 06:00');
create temp table zk_p as select pg_temp.zk_ready(3, 180, timestamptz '2026-06-15 20:00:00+00', timestamptz '2026-06-15 20:01:00+00', 1) as v;
select is(pg_temp.zk_as(3, format($$select (select section::text || ',' || status || ',' || to_char(section_ends_at at time zone 'UTC', 'HH24:MI') from public.get_submission_state(%L::uuid))$$, pg_temp.zk_r(180))), '4,ready,00:00', '79 get_submission_state returns the section and its end');
select is(pg_temp.zk_as(2, format($$select count(*)::text from public.get_submission_state(%L::uuid)$$, pg_temp.zk_r(180))), '0', '80 another user''s request returns nothing');
select is((select can_remove::text || ',' || can_replace::text || ',' || section::text from private.list_my_contributions_core(pg_temp.zk_u(3), timestamptz '2026-06-15 21:00:00+00', null, 10, null, null) where post_id = (select v::uuid from zk_p)), 'true,true,4', '81 list_my_contributions: can_remove and can_replace while the original section is open, with the section');
select is((select can_remove::text || ',' || can_replace::text from private.list_my_contributions_core(pg_temp.zk_u(3), timestamptz '2026-06-16 00:00:00+00', null, 10, null, null) where post_id = (select v::uuid from zk_p)), 'false,false', '82 and neither after it closed');
select is((select string_agg(state || ':' || coalesce(post_status, '-'), ',' order by section) from private.get_today_sections_core(pg_temp.zk_u(3), timestamptz '2026-06-15 21:00:00+00') where circle_id = pg_temp.zk_k(1) and section = 4)
          || '|' || (select string_agg(state, ',') from private.get_today_sections_core(pg_temp.zk_u(2), timestamptz '2026-06-15 21:00:00+00') where circle_id = pg_temp.zk_k(1) and section = 4), 'used:ready|open', '83 get_today_sections shows used for the caller''s own post and never another member''s');
select is((select count(*) from private.get_today_sections_core(pg_temp.zk_u(1), timestamptz '2026-06-15 21:00:00+00') where circle_id = pg_temp.zk_k(4)), 4::bigint, '84 one row per section for every circle of the caller');
update public.circle_memberships set left_at = now(), left_reason = 'left' where circle_id = pg_temp.zk_k(1) and user_id = pg_temp.zk_u(3);
select is(pg_temp.zk_b(3, 181, timestamptz '2026-06-15 21:00:00+00', 1) || '|' || pg_temp.zk_del(3, (select v::uuid from zk_p), timestamptz '2026-06-15 21:00:00+00', true) || '|' || (select can_remove::text from private.list_my_contributions_core(pg_temp.zk_u(3), timestamptz '2026-06-15 21:00:00+00', null, 10, null, null) where post_id = (select v::uuid from zk_p)),
          'ERR 42501 not_authorized|ERR 42501 not_authorized|false', '85 a former member cannot submit or remove, and the list shows can_remove false (their retained post stays listed)');
select is(pg_temp.zk_del(3, (select v::uuid from zk_p), timestamptz '2026-06-15 21:00:00+00', false), 'ok', '86 but delete_contribution still works for a former member');
insert into public.circle_memberships (circle_id, user_id, role, first_eligible_date) values (pg_temp.zk_k(1), pg_temp.zk_u(3), 'member', date '2026-06-16');
select is(pg_temp.zk_b(3, 182, timestamptz '2026-06-15 21:00:00+00', 1), 'ERR P0001 no_open_window', '87 a rejoiner cannot use a gap date (before their new first_eligible_date)');

-- ===== legacy windows keep the old rules =========================================================================================================================
update public.member_day_windows set active_opens_at = null where user_id = pg_temp.zk_u(1) and story_id in (select id from public.daily_stories where circle_id = pg_temp.zk_k(4));
create temp table zk_lg as select pg_temp.zk_b(1, 190, timestamptz '2026-06-15 03:00:00+00', 4) as v;
select is((select v from zk_lg) ~ '\|pending$' and (select section is null from public.daily_posts where request_id = pg_temp.zk_r(190)), true, '88 a legacy window (active_opens_at null) still accepts at 03:00 and records no section');
select is((select count(*) from private.get_today_sections_core(pg_temp.zk_u(1), timestamptz '2026-06-15 12:00:00+00') where circle_id = pg_temp.zk_k(4)), 0::bigint, '89 and offers no sections');

-- ===== unique index and CHECKs ===================================================================================================================================
create function pg_temp.zk_ins(p_n int, p_user int, p_circle int, p_section int, p_status text, p_rep uuid default null, p_slot int default null) returns text language plpgsql as $f$
declare v_id uuid := ('00000000-0000-4000-8000-00000252' || lpad(to_hex(p_n), 4, '0'))::uuid; v_paths record; v_c text;
begin
  select * into v_paths from private.post_paths(pg_temp.zk_k(p_circle), date '2026-06-15', pg_temp.zk_u(p_user), v_id);
  insert into public.daily_posts (id, circle_id, user_id, story_id, local_date, slot, section, status, request_id, replaces_post_id, display_path, thumb_path, committed_at, width, height, captured_at, expires_at)
  values (v_id, pg_temp.zk_k(p_circle), pg_temp.zk_u(p_user), (select id from public.daily_stories where circle_id = pg_temp.zk_k(p_circle) and local_date = date '2026-06-15'), date '2026-06-15',
          coalesce(p_slot, case when p_status = 'ready' then p_section end), p_section, p_status, gen_random_uuid(), p_rep, v_paths.display_path, v_paths.thumb_path,
          case when p_status = 'ready' then now() end, case when p_status = 'ready' then 1 end, case when p_status = 'ready' then 1 end, case when p_status = 'ready' then now() end,
          case when p_status = 'pending' then now() + interval '1 day' end);
  return 'ok';
exception when others then
  get stacked diagnostics v_c = constraint_name;
  return 'ERR ' || sqlstate || ' ' || coalesce(v_c, '-');
end $f$;
select is(pg_temp.zk_ins(1, 8, 3, 1, 'ready') || '|' || regexp_replace(pg_temp.zk_ins(2, 8, 3, 1, 'ready'), '^ERR 23505 (daily_posts_(slot|section)_idx)$', 'ERR 23505 unique'), 'ok|ERR 23505 unique', '90 a second ready post in one section is rejected by a unique index (the slot index and the section index agree)');
select is(pg_temp.zk_ins(3, 8, 3, 2, 'pending') || '|' || pg_temp.zk_ins(4, 8, 3, 2, 'pending', null, 3), 'ok|ERR 23505 daily_posts_section_idx', '91 and the section index alone rejects a second new pending post in one section (different slot)');
select is(pg_temp.zk_ins(5, 8, 3, 1, 'pending', (select id from public.daily_posts where id = '00000000-0000-4000-8000-000002520001')), 'ok', '92 a pending replacement may share the section of its target');
select is(pg_temp.zk_cn($$update public.daily_posts set slot = 3 where id = '00000000-0000-4000-8000-000002520001'$$), '23514:daily_posts_section_slot_check', '93 a ready strict post must have slot = section');
select is(pg_temp.zk_cn($$update public.daily_posts set section = 7 where id = '00000000-0000-4000-8000-000002520003'$$), '23514:daily_posts_section_range_check', '94 sections are 1 to 6');

-- ===== backfill of existing windows ==============================================================================================================================
select pg_temp.zk_circle(17, date '2026-06-14', timestamptz '2026-06-15 12:00:00+00', array[21, 22, 23, 48, 49, 50]);                    -- days 06-14 (closed) and 06-15
update public.member_day_windows set active_opens_at = null where story_id in (select id from public.daily_stories where circle_id = pg_temp.zk_k(17));
insert into public.daily_posts (circle_id, user_id, story_id, local_date, status, request_id, display_path, thumb_path, expires_at)
  select pg_temp.zk_k(17), pg_temp.zk_u(21), s.id, s.local_date, 'expired', gen_random_uuid(), 'x/' || gen_random_uuid(), 'y/' || gen_random_uuid(), now()
    from public.daily_stories s where s.circle_id = pg_temp.zk_k(17) and s.local_date = '2026-06-15';
-- u48 has a READY post and u49 a PENDING post (both keep the legacy rules); u50 has only a DELETED post (converts); u21 only an EXPIRED one (converts)
insert into public.daily_posts (circle_id, user_id, story_id, local_date, slot, status, request_id, display_path, thumb_path, committed_at, width, height, captured_at, expires_at, deleted_at)
  select pg_temp.zk_k(17), pg_temp.zk_u(x.u), s.id, s.local_date, case when x.st in ('ready', 'pending') then 1 end, x.st, gen_random_uuid(), 'x/' || gen_random_uuid(), 'y/' || gen_random_uuid(),
         case when x.st = 'ready' then now() end, case when x.st = 'ready' then 1 end, case when x.st = 'ready' then 1 end, case when x.st = 'ready' then now() end,
         case when x.st = 'pending' then now() + interval '1 day' end, case when x.st = 'deleted' then now() end
    from public.daily_stories s cross join (values (48, 'ready'), (49, 'pending'), (50, 'deleted')) x(u, st)
   where s.circle_id = pg_temp.zk_k(17) and s.local_date = '2026-06-15';
update public.member_day_windows w set opens_at = timestamptz '2026-06-15 09:00:00+00' where w.user_id = pg_temp.zk_u(23) and w.story_id in (select id from public.daily_stories where circle_id = pg_temp.zk_k(17) and local_date = '2026-06-15');
-- reminders of the window that will be converted: k=2 pending with a stale time, k=3 already sent, k=4 claimed
update public.capture_reminders r set send_at = timestamptz '2026-06-15 13:13:00+00' where r.k = 2 and r.user_id = pg_temp.zk_u(22) and r.story_id in (select id from public.daily_stories where circle_id = pg_temp.zk_k(17) and local_date = '2026-06-15');
update public.capture_reminders r set status = 'sent', sent_at = timestamptz '2026-06-15 11:00:00+00' where r.k = 3 and r.user_id = pg_temp.zk_u(22) and r.story_id in (select id from public.daily_stories where circle_id = pg_temp.zk_k(17) and local_date = '2026-06-15');
update public.capture_reminders r set status = 'claimed', claimed_at = timestamptz '2026-06-15 11:00:00+00' where r.k = 4 and r.user_id = pg_temp.zk_u(22) and r.story_id in (select id from public.daily_stories where circle_id = pg_temp.zk_k(17) and local_date = '2026-06-15');
create temp table zk_bf as select private.backfill_strict_windows(timestamptz '2026-06-15 12:00:00+00') as n;
select is((select count(*) from public.member_day_windows w join public.daily_stories s on s.id = w.story_id where s.circle_id = pg_temp.zk_k(17) and w.active_opens_at is not null), 4::bigint, '95 the backfill converted the four unclosed windows without a LIVE post (none, only expired, only deleted, mid-day); a ready post and a pending post keep their windows legacy; the closed day is untouched');
select is((select string_agg(s.local_date::text || ':' || right(w.user_id::text, 2) || ':' || (w.active_opens_at is not null)::text, ',' order by s.local_date, w.user_id) from public.member_day_windows w join public.daily_stories s on s.id = w.story_id where s.circle_id = pg_temp.zk_k(17)),
          '2026-06-14:15:false,2026-06-14:16:false,2026-06-14:17:false,2026-06-14:30:false,2026-06-14:31:false,2026-06-14:32:false,2026-06-15:15:true,2026-06-15:16:true,2026-06-15:17:true,2026-06-15:30:false,2026-06-15:31:false,2026-06-15:32:true',
          '96 per member: only-expired (15), no posts (16), mid-day (17) and only-deleted (32) become strict; ready (30) and pending (31) stay legacy; every 06-14 window is closed and untouched');
select is((select string_agg(r.k::text || ':' || r.status || ':' || to_char(r.send_at at time zone 'UTC', 'HH24:MI'), ',' order by r.k) from public.capture_reminders r join public.daily_stories s on s.id = r.story_id where s.circle_id = pg_temp.zk_k(17) and s.local_date = '2026-06-15' and r.user_id = pg_temp.zk_u(22)),
          '2:pending:14:30,3:sent:19:00,4:claimed:23:30', '97 the backfill replaces the stale pending reminder (k=2 is now the section reminder at 14:30) and never touches the sent (k=3) or claimed (k=4) rows');
select is((select count(*) from public.capture_reminders r join public.daily_stories s on s.id = r.story_id where s.circle_id = pg_temp.zk_k(17) and s.local_date = '2026-06-15' and r.user_id = pg_temp.zk_u(48) and r.status = 'pending'), 3::bigint, '98 a window that stays legacy (ready post) keeps the reminders it was frozen with');
select is((select string_agg(right(d.user_id::text, 2) || ':' || d.status || ':' || coalesce(d.section::text, '-') || ':' || coalesce(d.slot::text, '-'), ',' order by d.user_id) from public.daily_posts d where d.circle_id = pg_temp.zk_k(17) and d.user_id in (pg_temp.zk_u(21), pg_temp.zk_u(50))),
          '15:expired:-:-,32:deleted:-:-', '98a the expired and deleted rows of converted windows are untouched: section and slot stay null');
select is(pg_temp.zk_b(50, 9100, timestamptz '2026-06-15 12:00:00+00', 17) ~ '\|pending$' and pg_temp.zk_b(21, 9101, timestamptz '2026-06-15 12:00:00+00', 17) ~ '\|pending$', true, '98b members of converted windows can begin in the current section (the legacy rows collide with neither the unique index nor the churn cap)');
select is((select count(*) from public.daily_posts d where d.circle_id = pg_temp.zk_k(17) and d.user_id = pg_temp.zk_u(50) and d.section = 2), 1::bigint, '98c and the churn cap counts only rows that carry a section');
select is(private.backfill_strict_windows(timestamptz '2026-06-15 12:00:00+00'), 0, '99 running the backfill again changes nothing (idempotent)');
select is((select string_agg(section::text || ':' || state, ',' order by section) from private.get_today_sections_core(pg_temp.zk_u(23), timestamptz '2026-06-15 09:30:00+00') where circle_id = pg_temp.zk_k(17)), '1:open,2:upcoming,3:upcoming,4:upcoming', '100 a window converted mid-day: the section that contains opens_at opens at opens_at');

-- ===== reminder candidates ===========================================================================================================================================
insert into public.push_tokens (token, user_id, platform) values ('zk-token-0000001', pg_temp.zk_u(1), 'ios'), ('zk-token-0000003', pg_temp.zk_u(3), 'ios'), ('zk-token-0000004', pg_temp.zk_u(4), 'ios'),
  ('zk-token-0000005', pg_temp.zk_u(5), 'ios'), ('zk-token-0000006', pg_temp.zk_u(6), 'ios'), ('zk-token-0000009', pg_temp.zk_u(9), 'ios');
update public.notification_prefs set capture_reminders_enabled = false where user_id = pg_temp.zk_u(3);
-- (until migration 26 this set quiet hours that the placeholder ignored; quiet hours now suppress, and are tested in 300_notification_foundation)
update public.profiles set deletion_requested_at = now() where id = pg_temp.zk_u(6);
select pg_temp.zk_clear(1); select pg_temp.zk_clear(4);
update public.member_day_windows set active_opens_at = (select w2.active_opens_at from public.member_day_windows w2 join public.daily_stories s2 on s2.id = w2.story_id where s2.circle_id = pg_temp.zk_k(1) and w2.user_id = pg_temp.zk_u(2))
 where user_id = pg_temp.zk_u(1) and story_id in (select id from public.daily_stories where circle_id = pg_temp.zk_k(4));           -- u1 is strict again in circle 4
update public.member_day_windows w set active_opens_at = (select w2.active_opens_at from public.member_day_windows w2 join public.daily_stories s2 on s2.id = w2.story_id where s2.circle_id = pg_temp.zk_k(1) and w2.user_id = pg_temp.zk_u(2)),
       opens_at = (select w2.opens_at from public.member_day_windows w2 join public.daily_stories s2 on s2.id = w2.story_id where s2.circle_id = pg_temp.zk_k(1) and w2.user_id = pg_temp.zk_u(2)),
       has_window = true
 where w.user_id = pg_temp.zk_u(6) and w.story_id in (select id from public.daily_stories where circle_id = pg_temp.zk_k(1));
insert into public.daily_posts (circle_id, user_id, story_id, local_date, slot, section, status, request_id, display_path, thumb_path, committed_at, width, height, captured_at)
  select pg_temp.zk_k(1), pg_temp.zk_u(4), s.id, s.local_date, 1, 1, 'ready', gen_random_uuid(), 'a/' || gen_random_uuid(), 'b/' || gen_random_uuid(), now(), 1, 1, now()
    from public.daily_stories s where s.circle_id = pg_temp.zk_k(1) and s.local_date = '2026-06-15';
update public.circle_memberships set left_at = now(), left_reason = 'left' where circle_id = pg_temp.zk_k(1) and user_id = pg_temp.zk_u(5);
select is((select string_agg(state || ':' || coalesce(post_id::text, '-'), ',') from private.get_today_sections_core(pg_temp.zk_u(2), timestamptz '2026-06-15 10:05:00+00') where circle_id = pg_temp.zk_k(1) and section = 1), 'open:-', 'S1 get_today_sections never reveals another member''s post: section 1 is open and empty for a member although a different member has a ready post in it');
select is((select count(*) from private.get_today_sections_core(pg_temp.zk_u(2), timestamptz '2026-06-15 10:05:00+00') where post_id in (select id from public.daily_posts where user_id <> pg_temp.zk_u(2))), 0::bigint, 'S2 and no returned row carries a post of another user');
create temp table zk_rc as select * from private.capture_reminder_candidates(timestamptz '2026-06-15 10:05:00+00');
select is((select string_agg(right(user_id::text, 2), ',' order by user_id) from zk_rc where pg_temp.zk_own(user_id)), '01,09', '101 candidates: only members with a token, enabled reminders, an active account, current membership and no ready post for the section');
select is((select cardinality(keys)::text || ',' || cardinality(circle_ids)::text from zk_rc where user_id = pg_temp.zk_u(1)), '2,2', '102 one consolidated row per user and 15-minute bucket carries the keys of both circles');
select is((select (count(*) = count(distinct k))::text from zk_rc, unnest(keys) k), 'true', '103 every key is unique per story, user and section');
select is((select bool_and(k ~ '^capture:[0-9a-f-]{36}:[0-9a-f-]{36}:[1-6]$')::text from zk_rc, unnest(keys) k), 'true', '104 the key has the form capture:story:user:k');
select is(coalesce((select count(*)::text from private.capture_reminder_candidates(timestamptz '2026-06-15 09:59:59.999999+00') where pg_temp.zk_own(user_id)), 'x'), '0', '105 nothing is due before send_at');
select pg_temp.zk_del(4, (select id from public.daily_posts where user_id = pg_temp.zk_u(4) and section = 1 and status = 'ready'), timestamptz '2026-06-15 10:05:00+00', true);
select is((select string_agg(right(user_id::text, 2), ',' order by user_id) from private.capture_reminder_candidates(timestamptz '2026-06-15 10:05:00+00') where pg_temp.zk_own(user_id)), '01,04,09', '106 removing the contribution makes the section reminder-eligible again while time remains (assumption pending owner confirmation)');
update public.daily_stories set status = 'finalized' where circle_id = pg_temp.zk_k(1);
select is((select string_agg(right(user_id::text, 2), ',' order by user_id) from private.capture_reminder_candidates(timestamptz '2026-06-15 10:05:00+00') where pg_temp.zk_own(user_id)), '01,09', '107 a story that is no longer open produces no candidates for its circle');
update public.daily_stories set status = 'open' where circle_id = pg_temp.zk_k(1);
select is((select count(*)::text from private.capture_reminder_candidates(timestamptz '2026-06-15 10:30:00+00') where pg_temp.zk_own(user_id)), '0', '108 at the section end the reminders are no longer candidates');
select is((select count(*) > 0 from public.capture_reminders r join public.daily_stories s on s.id = r.story_id where s.circle_id = pg_temp.zk_k(1) and r.k = 1 and r.status = 'skipped' and r.skip_reason = 'section_ended'), true, '109 and the expired rows are marked skipped (section_ended)');

-- ===================================================================================================================================
-- review additions: churn cap, NULL-safe sections, orphan reconciler, storage predicate, retries, removal, deletion, N=1 and N=6,
-- strict capture errors, multi-circle, reminders, DST-length days, midnight boundary codes
-- ===================================================================================================================================
select is((select count(*) from private.section_effective(null, timestamptz '2026-06-15 00:00:00+00', timestamptz '2026-06-16 00:00:00+00', 4))::text || ',' || (select count(*) from private.section_bounds(null, timestamptz '2026-06-16 00:00:00+00', 4))::text, '0,0',
          'R1 a legacy (NULL) active start has no sections (section_effective and section_bounds return no rows)');
select is((select count(*) from public.member_day_windows w join public.daily_stories s on s.id = w.story_id where s.circle_id = pg_temp.zk_k(1) and w.has_window and w.active_opens_at is null), 0::bigint,
          'R2 a freshly frozen window with has_window is never stored as a legacy (NULL) window');
create function pg_temp.zk_churn(p_u int, p_circle int, p_n int) returns text language plpgsql as $f$
declare v text; i int;
begin
  for i in 1 .. p_n loop
    v := pg_temp.zk_b(p_u, nextval('zk_seq')::int, timestamptz '2026-06-15 07:00:00+00', p_circle);
    if v like 'ERR%' then return v; end if;
    perform pg_temp.zk_del(p_u, pg_temp.zk_post(v), timestamptz '2026-06-15 07:00:00+00', true);
  end loop;
  return 'ok';
end $f$;
select is(pg_temp.zk_churn(36, 25, 5), 'ok', 'R3 five begin-and-remove rounds in one section are allowed');
select is((select count(*) from public.daily_posts where user_id = pg_temp.zk_u(36) and section = 1), 5::bigint, 'R4 they left five rows (any status) for that section');
select is(pg_temp.zk_b(36, 9001, timestamptz '2026-06-15 07:00:00+00', 25), 'ERR P0001 section_attempts_exhausted', 'R5 the sixth attempt in the section is refused (churn bound)');
select is(pg_temp.zk_b(36, 9002, timestamptz '2026-06-15 11:00:00+00', 25) ~ '\|pending$', true, 'R6 the next section is not affected by the cap');

-- orphan reconciler: an object uploaded for a post that expired meanwhile is collected
delete from public.storage_cleanup_queue where reason = 'orphan';   -- file 230 fills the hourly orphan cap inside the same transaction
select pg_temp.zk_ins(80, 8, 3, null, 'expired');
insert into storage.objects (bucket_id, name, created_at)
  select 'photos', d.display_path, timestamptz '2026-01-01 03:00:00+00' from public.daily_posts d where d.id = '00000000-0000-4000-8000-000002520050'
  union all select 'photos', d.thumb_path, timestamptz '2026-01-01 03:00:00+00' from public.daily_posts d where d.id = '00000000-0000-4000-8000-000002520050';
select private.sweep_orphan_objects(timestamptz '2026-06-15 12:00:00+00');
select is((select count(*) from public.storage_cleanup_queue q where q.reason = 'orphan' and q.path in (select display_path from public.daily_posts where id = '00000000-0000-4000-8000-000002520050' union select thumb_path from public.daily_posts where id = '00000000-0000-4000-8000-000002520050')), 2::bigint,
          'R7 the orphan reconciler queues the objects of an expired post (an upload that committed after expiry) once they are older than the grace period');

-- ===== retries, removal, deletion ==========================================================================================================
create temp table zk_c1 as select pg_temp.zk_ready(25, 200, timestamptz '2026-06-15 07:00:00+00', timestamptz '2026-06-15 07:05:00+00', 18) as v;
select is(pg_temp.zk_commit(25, (select v::uuid from zk_c1), timestamptz '2026-06-15 12:00:00+00'), 'ready', 'R8 a commit retried after the section closed is a no-op success (the post is already ready)');
create temp table zk_c2 as select pg_temp.zk_b(1, 201, timestamptz '2026-06-15 12:00:00+00', 1) as v;
select is(pg_temp.zk_b(1, 201, timestamptz '2026-06-15 12:00:01+00', 4, 'camera', '2026-06-15 12:00:00', 0), 'ERR P0001 idempotency_conflict', 'R9 the same request id for a different circle is a conflict');
select pg_temp.zk_clear(1);
create temp table zk_c3 as select pg_temp.zk_ready(26, 202, timestamptz '2026-06-15 07:00:00+00', timestamptz '2026-06-15 07:05:00+00', 18) as v;
select pg_temp.zk_del(26, (select v::uuid from zk_c3), timestamptz '2026-06-15 08:00:00+00', true);
select is(pg_temp.zk_b(26, 202, timestamptz '2026-06-15 08:30:00+00', 18, 'camera', '2026-06-15 07:00:00', 0), (select v from zk_c3) || '|deleted', 'R10 a retry of a request whose post was removed returns the original post with status deleted (it never creates a second one)');
-- strict commit after the member was removed, and a rejoiner's pre-rejoin pending post
create temp table zk_d1 as select pg_temp.zk_b(25, 203, timestamptz '2026-06-15 11:00:00+00', 18) as v;
update public.circle_memberships set left_at = now(), left_reason = 'removed' where circle_id = pg_temp.zk_k(18) and user_id = pg_temp.zk_u(25);
select pg_temp.zk_objs(pg_temp.zk_post((select v from zk_d1)));
select is(pg_temp.zk_commit(25, pg_temp.zk_post((select v from zk_d1)), timestamptz '2026-06-15 11:05:00+00'), 'ERR 42501 not_authorized', 'R11 a strict pending post cannot be committed after the member was removed');
create temp table zk_d2 as select pg_temp.zk_b(26, 204, timestamptz '2026-06-15 11:00:00+00', 18) as v;
update public.circle_memberships set left_at = now(), left_reason = 'left' where circle_id = pg_temp.zk_k(18) and user_id = pg_temp.zk_u(26) and left_at is null;
insert into public.circle_memberships (circle_id, user_id, role, first_eligible_date) values (pg_temp.zk_k(18), pg_temp.zk_u(26), 'member', date '2026-06-16');
select pg_temp.zk_objs(pg_temp.zk_post((select v from zk_d2)));
select is(pg_temp.zk_commit(26, pg_temp.zk_post((select v from zk_d2)), timestamptz '2026-06-15 11:05:00+00'), 'ERR 42501 not_authorized', 'R12 a rejoiner cannot commit a pending post from before the rejoin');
-- abandoning a pending replacement after its section closed; removing the ready target is refused
create temp table zk_e1 as select pg_temp.zk_ready(30, 205, timestamptz '2026-06-15 06:00:00+00', timestamptz '2026-06-15 06:05:00+00', 18) as v;
create temp table zk_e2 as select pg_temp.zk_b(30, 206, timestamptz '2026-06-15 06:20:00+00', 18, 'camera', null, null, (select v::uuid from zk_e1)) as v;
select is(pg_temp.zk_del(30, pg_temp.zk_post((select v from zk_e2)), timestamptz '2026-06-15 12:00:00+00', true), 'ok', 'R13 a pending replacement can be abandoned after its section closed');
select is(pg_temp.zk_del(30, (select v::uuid from zk_e1), timestamptz '2026-06-15 12:00:00+00', true), 'ERR P0001 section_closed', 'R14 but the ready target can no longer be removed');
-- circle deletion and account deletion with strict posts
create temp table zk_x1 as select pg_temp.zk_ready(27, 207, timestamptz '2026-06-15 06:00:00+00', timestamptz '2026-06-15 06:05:00+00', 19) as v;
create temp table zk_x1p as select display_path as d, thumb_path as t from public.daily_posts where id = (select v::uuid from zk_x1);
update public.circles set deleted_at = now() where id = pg_temp.zk_k(19);
select private.run_circle_deletion(pg_temp.zk_k(19));
select is((select count(*) from public.circles where id = pg_temp.zk_k(19))::text || ',' || (select count(*) from public.daily_posts where circle_id = pg_temp.zk_k(19))::text || ',' || (select count(*) from public.daily_contributions where circle_id = pg_temp.zk_k(19))::text
          || ',' || (select count(*) from public.storage_cleanup_queue where path in ((select d from zk_x1p), (select t from zk_x1p)))::text, '0,0,0,2', 'R15 deleting a circle removes its strict posts and contributions and keeps both object paths queued for cleanup');
create temp table zk_x2 as select pg_temp.zk_ready(28, 208, timestamptz '2026-06-15 06:00:00+00', timestamptz '2026-06-15 06:05:00+00', 20) as v;
create temp table zk_x2p as select display_path as d, thumb_path as t from public.daily_posts where id = (select v::uuid from zk_x2);
update public.profiles set deletion_requested_at = now() where id = pg_temp.zk_u(28);
select private.run_account_deletion(pg_temp.zk_u(28));
select is((select count(*) from auth.users where id = pg_temp.zk_u(28))::text || ',' || (select count(*) from public.daily_contributions where user_id = pg_temp.zk_u(28))::text
          || ',' || (select count(*) from public.storage_cleanup_queue where path in ((select d from zk_x2p), (select t from zk_x2p)))::text, '0,0,2', 'R16 deleting an account removes its strict posts and contributions and keeps both object paths queued');

-- ===== N = 1 and N = 6 boundaries, expiry cap, reminder keys, today sections ===========================================================
create temp table zk_n1a as select pg_temp.zk_b(34, 210, timestamptz '2026-06-15 23:50:00+00', 21) as v;
select pg_temp.zk_objs(pg_temp.zk_post((select v from zk_n1a)));
select is((select to_char(expires_at at time zone 'UTC', 'HH24:MI:SS') from public.daily_posts where id = pg_temp.zk_post((select v from zk_n1a))), '00:00:00', 'R17 N=1: a pending post started at 23:50 expires at the section end (midnight), not at 00:20');
select is(pg_temp.zk_commit(34, pg_temp.zk_post((select v from zk_n1a)), timestamptz '2026-06-15 23:59:59.999999+00'), 'ready', 'R18 N=1: commit one microsecond before the end succeeds');
create temp table zk_n1b as select pg_temp.zk_b(38, 211, timestamptz '2026-06-15 23:50:00+00', 21) as v;
select pg_temp.zk_objs(pg_temp.zk_post((select v from zk_n1b)));
select is(pg_temp.zk_commit(38, pg_temp.zk_post((select v from zk_n1b)), timestamptz '2026-06-16 00:00:00+00'), 'ERR P0001 section_closed', 'R19 N=1: commit at the end is section_closed (the last section ends with the day; the section check comes first)');
create temp table zk_n1c as select pg_temp.zk_ready(39, 212, timestamptz '2026-06-15 12:00:00+00', timestamptz '2026-06-15 12:01:00+00', 21) as v;
create temp table zk_n1d as select pg_temp.zk_ready(40, 213, timestamptz '2026-06-15 12:00:00+00', timestamptz '2026-06-15 12:01:00+00', 21) as v;
select is(pg_temp.zk_del(39, (select v::uuid from zk_n1c), timestamptz '2026-06-15 23:59:59.999999+00', true), 'ok', 'R20 N=1: remove one microsecond before the end succeeds');
select is(pg_temp.zk_del(40, (select v::uuid from zk_n1d), timestamptz '2026-06-16 00:00:00+00', true), 'ERR P0001 window_closed', 'R21 N=1: remove at the end is window_closed for the LAST section (delete_post_core checks the window before the section; documented)');
select is(pg_temp.zk_b(34, 214, timestamptz '2026-06-15 23:59:59.999999+00', 21, 'camera', null, null, pg_temp.zk_post((select v from zk_n1a))) ~ '\|pending$', true, 'R22 N=1: a replacement one microsecond before the end is accepted');
select is(pg_temp.zk_b(34, 215, timestamptz '2026-06-16 00:00:00+00', 21, 'camera', null, null, pg_temp.zk_post((select v from zk_n1a))), 'ERR P0001 no_open_section', 'R23 and at the end it is refused (the next day starts in the quiet period)');
select is((select string_agg(r.k::text || '@' || to_char(r.send_at at time zone 'UTC', 'HH24:MI'), ',' order by r.k) from public.capture_reminders r join public.daily_stories s on s.id = r.story_id where s.circle_id = pg_temp.zk_k(21) and r.user_id = pg_temp.zk_u(34)), '1@23:30', 'R24 N=1: one reminder, 30 minutes before midnight');
create temp table zk_n6a as select pg_temp.zk_b(41, 216, timestamptz '2026-06-15 08:50:00+00', 23) as v;
select pg_temp.zk_objs(pg_temp.zk_post((select v from zk_n6a)));
select is((select to_char(expires_at at time zone 'UTC', 'HH24:MI:SS') from public.daily_posts where id = pg_temp.zk_post((select v from zk_n6a))), '09:00:00', 'R25 N=6: a pending post started at 08:50 expires at the section end 09:00');
select is(pg_temp.zk_commit(41, pg_temp.zk_post((select v from zk_n6a)), timestamptz '2026-06-15 08:59:59.999999+00'), 'ready', 'R26 N=6: commit one microsecond before 09:00 succeeds');
create temp table zk_n6b as select pg_temp.zk_b(42, 217, timestamptz '2026-06-15 08:50:00+00', 23) as v;
select pg_temp.zk_objs(pg_temp.zk_post((select v from zk_n6b)));
select is(pg_temp.zk_commit(42, pg_temp.zk_post((select v from zk_n6b)), timestamptz '2026-06-15 09:00:00+00'), 'ERR P0001 section_closed', 'R27 N=6: commit at 09:00 is section_closed');
create temp table zk_n6c as select pg_temp.zk_ready(43, 218, timestamptz '2026-06-15 06:00:00+00', timestamptz '2026-06-15 06:05:00+00', 23) as v;
create temp table zk_n6d as select pg_temp.zk_ready(44, 219, timestamptz '2026-06-15 06:00:00+00', timestamptz '2026-06-15 06:05:00+00', 23) as v;
select is(pg_temp.zk_del(43, (select v::uuid from zk_n6c), timestamptz '2026-06-15 08:59:59.999999+00', true) || ',' || pg_temp.zk_del(44, (select v::uuid from zk_n6d), timestamptz '2026-06-15 09:00:00+00', true), 'ok,ERR P0001 section_closed', 'R28 N=6: remove is allowed one microsecond before 09:00 and refused at 09:00');
select is(pg_temp.zk_b(41, 220, timestamptz '2026-06-15 08:59:59.999999+00', 23, 'camera', null, null, pg_temp.zk_post((select v from zk_n6a))) ~ '\|pending$', true, 'R29 N=6: a replacement one microsecond before 09:00 is accepted');
select is(pg_temp.zk_b(41, 221, timestamptz '2026-06-15 09:00:00+00', 23, 'camera', null, null, pg_temp.zk_post((select v from zk_n6a))), 'ERR P0001 section_closed', 'R30 and at 09:00 it is refused (the target belongs to section 1)');
select is((select string_agg(r.k::text || '@' || to_char(r.send_at at time zone 'UTC', 'HH24:MI'), ',' order by r.k) from public.capture_reminders r join public.daily_stories s on s.id = r.story_id where s.circle_id = pg_temp.zk_k(23) and r.user_id = pg_temp.zk_u(34)),
          '1@08:30,2@11:30,3@14:30,4@17:30,5@20:30,6@23:30', 'R31 N=6: six reminder keys, one per section, 30 minutes before each end');
select is((select string_agg(section::text || ':' || state, ',' order by section) from private.get_today_sections_core(pg_temp.zk_u(34), timestamptz '2026-06-15 14:00:00+00') where circle_id = pg_temp.zk_k(23)), '1:missed,2:missed,3:open,4:upcoming,5:upcoming,6:upcoming', 'R32 N=6: today-sections states at 14:00');

-- ===== strict-mode capture errors ===========================================================================================================
select is(pg_temp.zk_b(1, 230, timestamptz '2026-06-15 12:00:00+00', 1, 'library') || '|' || pg_temp.zk_b(1, 231, timestamptz '2026-06-15 12:00:00+00', 1, 'library', 'now', 0) || '|' || pg_temp.zk_b(1, 232, timestamptz '2026-06-15 12:00:00+00', 1, 'library', '2026-06-15T10:00:00Z', 0),
          'ERR 22023 capture_time_missing|ERR 22023 capture_time_invalid|ERR 22023 capture_time_invalid', 'R33 strict mode: a missing or malformed gallery time is refused before any section is looked at');
select is(pg_temp.zk_b(14, 233, timestamptz '2026-03-28 12:00:00+00', 9, 'library', '2026-03-28 23:30:00'), 'ERR 22023 capture_time_ambiguous', 'R34 strict mode, Nuuk: 23:30 on the spring-forward day does not exist (gap inside the active day)');
select is(pg_temp.zk_b(15, 234, timestamptz '2026-10-24 12:00:00+00', 10, 'library', '2026-10-24 23:30:00'), 'ERR 22023 capture_time_ambiguous', 'R35 strict mode, Nuuk: 23:30 on the fall-back day exists twice (overlap inside the active day)');
select is(pg_temp.zk_b(17, 235, timestamptz '2026-10-29 12:00:00+00', 12, 'library', '2026-10-29 23:30:00'), 'ERR 22023 capture_time_ambiguous', 'R36 strict mode, Cairo: 23:30 on 29 October exists twice (overlap)');
select is(pg_temp.zk_b(16, 236, timestamptz '2026-03-08 12:00:00+00', 11, 'library', '2026-03-08 00:30:00'), 'ERR 22023 capture_time_ambiguous', 'R37 strict mode, Havana: 00:30 on the spring-forward day does not exist (midnight gap)');
select is(pg_temp.zk_b(35, 237, timestamptz '2026-10-04 06:00:00+00', 24, 'library', '2026-10-04 02:15:00'), 'ERR 22023 capture_time_ambiguous', 'R38 strict mode, Lord Howe: 02:15 does not exist (30-minute gap)');
select is(pg_temp.zk_sec(35, timestamptz '2026-10-04 06:00:00+00', 24), '3/3', 'R39 Lord Howe (30-minute DST): 17:00 local on the DST day is section 3 (15:00-19:30 local)');
select is(pg_temp.zk_b(1, 238, timestamptz '2026-06-15 12:00:00+00', 1, 'library', '2026-06-14 18:00:00', 0), 'ERR P0001 capture_outside_section', 'R40 strict mode: yesterday''s photo is refused');
select is(pg_temp.zk_b(1, 239, timestamptz '2026-06-15 07:00:00+00', 1, 'library', '2026-06-15 03:00:00', 0), 'ERR P0001 capture_outside_section', 'R41 a photo taken at 03:00 (quiet period) and submitted at 07:00 is refused');
select is(pg_temp.zk_b(18, 240, timestamptz '2026-06-15 08:00:00+00', 13, 'library', '2026-06-15 06:00:00', 0) ~ '\|pending$', true, 'R42 the same photo (06:00Z) is accepted by the circle whose section 1 is 05:00-09:30Z ...');
select is(pg_temp.zk_b(18, 241, timestamptz '2026-06-15 08:00:00+00', 14, 'library', '2026-06-15 06:00:00', 0), 'ERR P0001 capture_outside_section', 'R43 ... and refused by the circle whose active section is 07:30-12:00Z');
select pg_temp.zk_clear(18);

-- ===== one member in N=1, N=4 and N=6 circles ===============================================================================================
select is(pg_temp.zk_sec(45, timestamptz '2026-06-15 12:00:00+00', 21) || ',' || pg_temp.zk_sec(45, timestamptz '2026-06-15 12:00:00+00', 22) || ',' || pg_temp.zk_sec(45, timestamptz '2026-06-15 12:00:00+00', 23), '1/1,2/2,3/3', 'R44 at one instant the same member is in section 1 of 1, section 2 of 4 and section 3 of 6');
create temp table zk_h1 as select pg_temp.zk_ready(45, 250, timestamptz '2026-06-15 12:00:00+00', timestamptz '2026-06-15 12:01:00+00', 21) as v;
select is(pg_temp.zk_b(45, 251, timestamptz '2026-06-15 12:02:00+00', 22) ~ '\|pending$', true, 'R45 a ready post in one circle does not block the same member in another circle');
create temp table zk_h2 as select pg_temp.zk_ends(45, 22) as e;
update public.profiles set timezone = 'Asia/Tokyo' where id = pg_temp.zk_u(45);
select is(pg_temp.zk_ends(45, 22), (select e from zk_h2), 'R46 a timezone change after the freeze leaves the frozen section boundaries unchanged');

-- ===== reminders ============================================================================================================================
insert into public.push_tokens (token, user_id, platform) values ('zk-token-0000046', pg_temp.zk_u(46), 'ios'), ('zk-token-0000047', pg_temp.zk_u(47), 'ios');
-- the candidate query marks rows of ended sections as skipped for EVERYONE (documented side effect); earlier assertions ran it at 10:30, so restore this circle's rows
update public.capture_reminders r set status = 'pending', skip_reason = null where r.story_id in (select id from public.daily_stories where circle_id = pg_temp.zk_k(29));
create temp table zk_q1 as select * from private.capture_reminder_candidates(timestamptz '2026-06-15 10:05:00+00') where pg_temp.zk_own(user_id) and user_id in (pg_temp.zk_u(46), pg_temp.zk_u(47));
create temp table zk_q2 as select * from private.capture_reminder_candidates(timestamptz '2026-06-15 10:05:00+00') where pg_temp.zk_own(user_id) and user_id in (pg_temp.zk_u(46), pg_temp.zk_u(47));
select is((select count(*) from zk_q1)::text || ',' || (select (array_agg(keys order by user_id))::text from zk_q1) , '2,{{capture:' || (select s.id::text from public.daily_stories s where s.circle_id = pg_temp.zk_k(29)) || ':' || pg_temp.zk_u(46)::text || ':1},{capture:' || (select s.id::text from public.daily_stories s where s.circle_id = pg_temp.zk_k(29)) || ':' || pg_temp.zk_u(47)::text || ':1}}',
          'R47 both members of the reminder circle are candidates, each with the key capture:story:user:1');
select is((select array_agg(keys order by user_id)::text from zk_q1), (select array_agg(keys order by user_id)::text from zk_q2), 'R48 calling the candidate query again returns identical keys (it has no claim step and no hidden state beyond skipping)');
select pg_temp.zk_b(46, 260, timestamptz '2026-06-15 10:00:00+00', 29);
select is((select count(*) from private.capture_reminder_candidates(timestamptz '2026-06-15 10:05:00+00') where user_id = pg_temp.zk_u(46)), 1::bigint, 'R49 a pending (not ready) post still leaves the section reminder-eligible');
update public.capture_reminders r set status = 'sent', sent_at = timestamptz '2026-06-15 10:01:00+00' where r.k = 1 and r.user_id = pg_temp.zk_u(47) and r.story_id in (select id from public.daily_stories where circle_id = pg_temp.zk_k(29));
select is((select count(*) from private.capture_reminder_candidates(timestamptz '2026-06-15 10:05:00+00') where user_id = pg_temp.zk_u(47)), 0::bigint, 'R50 a reminder that was already sent is not a candidate');
create temp table zk_rc0 as select count(*) as n from public.capture_reminders r join public.daily_stories s on s.id = r.story_id where s.circle_id = pg_temp.zk_k(29);
select private.insert_section_reminders((select id from public.daily_stories where circle_id = pg_temp.zk_k(29)), null, timestamptz '2026-06-15 00:00:00+00');
select private.insert_section_reminders((select id from public.daily_stories where circle_id = pg_temp.zk_k(29)), null, timestamptz '2026-06-15 00:00:00+00');
select is((select count(*) from public.capture_reminders r join public.daily_stories s on s.id = r.story_id where s.circle_id = pg_temp.zk_k(29)), (select n from zk_rc0), 'R51 re-running the reminder insert (re-freeze) creates no duplicate rows');
select is((select count(*) from public.capture_reminders r join public.daily_stories s on s.id = r.story_id join public.member_day_windows w on w.story_id = s.id and w.user_id = r.user_id
             cross join lateral private.section_effective(w.active_opens_at, w.opens_at, w.closes_at, s.photo_limit::integer, w.tz) e
            where s.circle_id = pg_temp.zk_k(9) and e.k = r.k and r.send_at <> e.ends_at - interval '30 minutes'), 0::bigint, 'R52 on a 17-hour DST day every reminder is exactly 30 minutes before its section end');
select is((select count(*) > 0 from public.capture_reminders r join public.daily_stories s on s.id = r.story_id where s.circle_id = pg_temp.zk_k(9)), true, 'R53 and those reminders exist');
update public.app_config set reminder_lead_minutes = 300;
select pg_temp.zk_circle(27, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[37]);
update public.app_config set reminder_lead_minutes = 30;
select is((select count(*) from public.capture_reminders r join public.daily_stories s on s.id = r.story_id where s.circle_id = pg_temp.zk_k(27)), 0::bigint, 'R54 a lead longer than the section (300 minutes against 270-minute sections) creates no reminders');

-- ===== DST-length days and the last-section midnight codes ==============================================================================================
create temp table zk_nu as select e.k, e.starts_at, e.ends_at from public.member_day_windows w join public.daily_stories s on s.id = w.story_id
  cross join lateral private.section_effective(w.active_opens_at, w.opens_at, w.closes_at, s.photo_limit::integer, w.tz) e where s.circle_id = pg_temp.zk_k(9);
create temp table zk_j1 as select pg_temp.zk_b(14, 270, (select ends_at from zk_nu where k = 1) - interval '5 minutes', 9) as v;
select pg_temp.zk_objs(pg_temp.zk_post((select v from zk_j1)));
select is(pg_temp.zk_commit(14, pg_temp.zk_post((select v from zk_j1)), (select ends_at from zk_nu where k = 1) - interval '1 microsecond'), 'ready', 'R55 17-hour day (Nuuk): commit one microsecond before the end of section 1 succeeds');
create temp table zk_j2 as select pg_temp.zk_b(14, 271, (select ends_at from zk_nu where k = 2) - interval '5 minutes', 9) as v;
select pg_temp.zk_objs(pg_temp.zk_post((select v from zk_j2)));
select is(pg_temp.zk_commit(14, pg_temp.zk_post((select v from zk_j2)), (select ends_at from zk_nu where k = 2)), 'ERR P0001 section_closed', 'R56 17-hour day: commit at the end of section 2 is section_closed');
create temp table zk_ni as select e.k, e.starts_at, e.ends_at from public.member_day_windows w join public.daily_stories s on s.id = w.story_id
  cross join lateral private.section_effective(w.active_opens_at, w.opens_at, w.closes_at, s.photo_limit::integer, w.tz) e where s.circle_id = pg_temp.zk_k(10);
create temp table zk_j3 as select pg_temp.zk_ready(15, 272, (select starts_at from zk_ni where k = 1), (select starts_at from zk_ni where k = 1) + interval '5 minutes', 10) as v;
select is(pg_temp.zk_b(15, 273, (select ends_at from zk_ni where k = 1) - interval '1 microsecond', 10, 'camera', null, null, pg_temp.zk_post((select v from zk_j3))) ~ '\|pending$', true, 'R57 19-hour day (Nuuk): a replacement one microsecond before the end of section 1 is accepted');
select is(pg_temp.zk_b(15, 274, (select ends_at from zk_ni where k = 1), 10, 'camera', null, null, pg_temp.zk_post((select v from zk_j3))), 'ERR P0001 section_closed', 'R58 19-hour day: and a replacement at the end is refused');
select is(pg_temp.zk_del(15, (select v::uuid from zk_j3), (select ends_at from zk_ni where k = 1), true), 'ERR P0001 section_closed', 'R59 19-hour day: remove at the end of section 1 is section_closed');
select is(pg_temp.zk_del(15, (select v::uuid from zk_j3), (select ends_at from zk_ni where k = 1) - interval '1 microsecond', true), 'ok', 'R60 and one microsecond earlier it succeeds');
create temp table zk_m1 as select pg_temp.zk_b(31, 280, timestamptz '2026-06-15 23:50:00+00', 18) as v;
select pg_temp.zk_objs(pg_temp.zk_post((select v from zk_m1)));
select is(pg_temp.zk_commit(31, pg_temp.zk_post((select v from zk_m1)), timestamptz '2026-06-16 00:00:00+00'), 'ERR P0001 section_closed', 'R61 last section: commit at midnight is section_closed');
create temp table zk_m2 as select pg_temp.zk_ready(32, 281, timestamptz '2026-06-15 20:00:00+00', timestamptz '2026-06-15 20:05:00+00', 18) as v;
select is(pg_temp.zk_del(32, (select v::uuid from zk_m2), timestamptz '2026-06-16 00:00:00+00', true), 'ERR P0001 window_closed', 'R62 last section: remove at midnight is window_closed (the whole-day window check precedes the section check; documented)');
select is(pg_temp.zk_b(32, 282, timestamptz '2026-06-16 00:00:00+00', 18, 'camera', null, null, (select v::uuid from zk_m2)), 'ERR P0001 no_open_section', 'R63 last section: a replacement at midnight meets the next day''s quiet period');

-- ===== Storage INSERT policy: the section end closes uploads although the whole-day window is open ==========================================
create temp table zk_st as select pg_temp.zk_as(24, $$select public.create_circle('ZKS')::text$$) as circle;
-- Sections are fixed LOCAL wall-clock times (migration 20261222140000), so "now is inside section 1" depends on the time of day. Put the real clock at
-- 08:xx local in a fixed-offset zone: section 1 (06:00 to 10:30 for four photos) is then the current one whatever the hour of the run.
create temp table zk_tz as select z.name, date_trunc('day', clock_timestamp() at time zone z.name) as ws
  from (select 'Etc/GMT' || case when o = 0 then '' when o > 0 then '-' || o::text else '+' || (-o)::text end as name
          from (select case when x > 14 then x - 24 else x end as o from (select (8 - extract(hour from clock_timestamp() at time zone 'UTC')::int + 24) % 24 as x) q) r) z;
-- the window is the local day 06:00 to 24:00; the clock is inside section 1
update public.member_day_windows w set tz = (select name from zk_tz), opens_at = (select (ws + interval '6 hours') at time zone name from zk_tz), active_opens_at = (select (ws + interval '6 hours') at time zone name from zk_tz),
       closes_at = (select (ws + interval '24 hours') at time zone name from zk_tz)
 where w.story_id in (select id from public.daily_stories where circle_id = (select circle::uuid from zk_st));
-- the pending post is begun 10 minutes before the real end of section 1 (the core takes the instant, so this holds at any hour of the run)
create temp table zk_se as select e.k, e.starts_at, e.ends_at from public.member_day_windows w join public.daily_stories s on s.id = w.story_id
  cross join lateral private.section_effective(w.active_opens_at, w.opens_at, w.closes_at, s.photo_limit::integer, w.tz) e where s.circle_id = (select circle::uuid from zk_st);
create temp table zk_sp as select (select r.post_id::text from private.begin_submission_core(pg_temp.zk_u(24), (select min(ends_at) - interval '10 minutes' from zk_se where k = 1), (select circle::uuid from zk_st), pg_temp.zk_r(300), null, 'camera',
  pg_temp.zk_at((select min(ends_at) - interval '10 minutes' from zk_se where k = 1)), 0) r) as post;
select is((select (d.expires_at = e.ends_at)::text from public.daily_posts d join public.member_day_windows w on w.story_id = d.story_id and w.user_id = d.user_id
             join public.daily_stories s on s.id = d.story_id cross join lateral private.section_effective(w.active_opens_at, w.opens_at, w.closes_at, s.photo_limit::integer, w.tz) e
            where d.id = (select post::uuid from zk_sp) and e.k = 1), 'true', 'R64 the pending post of the real-clock circle expires exactly at the section end (10 minutes away, not 30)');
select is(pg_temp.zk_as(24, format($$insert into storage.objects (bucket_id, name) select 'photos', display_path from public.daily_posts where id = %L::uuid returning 'inserted'$$, (select post from zk_sp))), 'inserted', 'R65 an upload before the section end is allowed');
-- the section is over: shift the window so section 1 ended an hour ago, and apply the cap the post would have had (its expires_at is the section end)
update public.member_day_windows w set opens_at = clock_timestamp() - interval '4 hours', active_opens_at = clock_timestamp() - interval '3 hours', closes_at = clock_timestamp() - interval '3 hours' + interval '8 hours'
 where w.story_id in (select id from public.daily_stories where circle_id = (select circle::uuid from zk_st));
update public.daily_posts set expires_at = clock_timestamp() - interval '1 hour' where id = (select post::uuid from zk_sp);
select is((select (w.opens_at <= clock_timestamp() and clock_timestamp() < w.closes_at)::text from public.member_day_windows w where w.story_id = (select story_id from public.daily_posts where id = (select post::uuid from zk_sp)) and w.user_id = pg_temp.zk_u(24)), 'true', 'R66 the whole-day window is still open');
select is(pg_temp.zk_as(24, format($$insert into storage.objects (bucket_id, name) select 'photos', thumb_path from public.daily_posts where id = %L::uuid returning 'inserted'$$, (select post from zk_sp))) like 'ERR 42501%', true, 'R67 yet an upload after the section end is refused by the Storage INSERT policy');
-- a pending replacement behaves the same
delete from public.daily_posts where id = (select post::uuid from zk_sp);
update public.member_day_windows w set tz = (select name from zk_tz), opens_at = (select (ws + interval '6 hours') at time zone name from zk_tz), active_opens_at = (select (ws + interval '6 hours') at time zone name from zk_tz),
       closes_at = (select (ws + interval '24 hours') at time zone name from zk_tz)
 where w.story_id in (select id from public.daily_stories where circle_id = (select circle::uuid from zk_st));
create temp table zk_sr as select pg_temp.zk_as(24, format($$select (select post_id::text from public.begin_submission(%L::uuid, %L::uuid, null, 'camera', %L, 0))$$, (select circle from zk_st), pg_temp.zk_r(301), pg_temp.zk_at(clock_timestamp()))) as post;
select pg_temp.zk_objs((select post::uuid from zk_sr));
select is(pg_temp.zk_as(24, format($$select public.commit_submission(%L::uuid, 1080, 1440, null)$$, (select post from zk_sr))), 'ready', 'R68 a strict post of the real-clock circle commits through the public RPC');
create temp table zk_sq as select pg_temp.zk_as(24, format($$select (select post_id::text from public.begin_submission(%L::uuid, %L::uuid, %L::uuid, 'camera', %L, 0))$$, (select circle from zk_st), pg_temp.zk_r(302), (select post from zk_sr), pg_temp.zk_at(clock_timestamp()))) as post;
select is((select (slot is null)::text || ',' || section::text || ',' || status from public.daily_posts where id = (select post::uuid from zk_sq)), 'true,1,pending', 'R69 the pending replacement holds no slot and inherits section 1');
select is(pg_temp.zk_as(24, format($$insert into storage.objects (bucket_id, name) select 'photos', display_path from public.daily_posts where id = %L::uuid returning 'inserted'$$, (select post from zk_sq))), 'inserted', 'R70 a replacement upload before the section end is allowed');
update public.member_day_windows w set opens_at = clock_timestamp() - interval '4 hours', active_opens_at = clock_timestamp() - interval '3 hours', closes_at = clock_timestamp() - interval '3 hours' + interval '8 hours'
 where w.story_id in (select id from public.daily_stories where circle_id = (select circle::uuid from zk_st));
update public.daily_posts set expires_at = clock_timestamp() - interval '1 hour' where id = (select post::uuid from zk_sq);
select is(pg_temp.zk_as(24, format($$insert into storage.objects (bucket_id, name) select 'photos', thumb_path from public.daily_posts where id = %L::uuid returning 'inserted'$$, (select post from zk_sq))) like 'ERR 42501%', true, 'R71 and after the section end the replacement upload is refused too');

-- ===== backfill skips story limits outside 1, 4, 6 ==============================================================================================================
do $x$ declare c text; begin
  select conname into c from pg_constraint where conrelid = 'public.daily_stories'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%photo_limit%';
  execute format('alter table public.daily_stories drop constraint %I', c);
end $x$;
select pg_temp.zk_circle(28, date '2026-06-15', timestamptz '2026-06-15 12:00:00+00', array[37]);
update public.member_day_windows set active_opens_at = null where story_id in (select id from public.daily_stories where circle_id = pg_temp.zk_k(28));
update public.daily_stories set photo_limit = 3 where circle_id = pg_temp.zk_k(28);
select private.backfill_strict_windows(timestamptz '2026-06-15 12:00:00+00');
select is((select count(*) from public.member_day_windows w join public.daily_stories s on s.id = w.story_id where s.circle_id = pg_temp.zk_k(28) and w.active_opens_at is not null), 0::bigint, 'R72 the backfill leaves a window alone when its story limit is not 1, 4 or 6');
update public.daily_stories set photo_limit = 4 where circle_id = pg_temp.zk_k(28);
alter table public.daily_stories add constraint daily_stories_photo_limit_check check (photo_limit in (1, 4, 6));

-- ===== grants ======================================================================================================================================================
select is((select string_agg(r || ':' || (select count(*) from unnest(array[
              'public.get_submission_options()', 'public.get_submission_state(uuid)', 'public.list_my_contributions(date,integer,timestamptz,uuid)', 'public.get_today_sections()',
              'private.api_get_submission_options()', 'private.api_get_submission_state(uuid)', 'private.api_list_my_contributions(date,integer,timestamptz,uuid)', 'private.api_get_today_sections()',
              'private.section_bounds(timestamptz,timestamptz,integer)', 'private.section_effective(timestamptz,timestamptz,timestamptz,integer)', 'private.in_quiet_hours(time,time,text,timestamptz)',
              'private.insert_section_reminders(uuid,uuid,timestamptz)', 'private.get_today_sections_core(uuid,timestamptz)', 'private.get_submission_options_core(uuid,timestamptz)',
              'private.list_my_contributions_core(uuid,timestamptz,date,integer,timestamptz,uuid)', 'private.capture_reminder_candidates(timestamptz)', 'private.backfill_strict_windows(timestamptz)',
              'private.freeze_date(uuid,date,timestamptz)', 'private.begin_submission_core(uuid,timestamptz,uuid,uuid,uuid,text,text,integer,smallint,date)', 'private.commit_submission_core(uuid,timestamptz,uuid,integer,integer,text)',
              'private.delete_post_core(uuid,timestamptz,uuid,boolean)']) f where has_function_privilege(r, f::regprocedure, 'execute'))::text, ',' order by r)
             from unnest(array['anon', 'authenticated', 'service_role']) r),
          'anon:0,authenticated:8,service_role:0', '110 authenticated executes the eight client-facing functions; anon and service_role none; nobody can execute the cores, the arithmetic helpers, the backfill or the reminder candidates');
select is((select count(*) from pg_proc p where p.pronamespace in ('public'::regnamespace, 'private'::regnamespace) and p.oid::regprocedure::text ~ '(section|capture_reminder|backfill_strict|quiet_hours)'
             and exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0)), 0::bigint, '111 none of the new functions is executable by PUBLIC');
select is(pg_temp.zk_as(20, $$select count(*)::text from private.capture_reminder_candidates()$$) like 'ERR 42501%', true, '112 a client cannot run the reminder candidate query');

select * from finish();
rollback;
