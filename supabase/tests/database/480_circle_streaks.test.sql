-- (header of the 460 helpers reused)  gets their OWN highlight manifest, built from the photos they may see: no hidden id, caption or count,
-- scenes regrouped with no empty slots, pacing for the remaining count; everyone else keeps the shared manifest. Synthetic data, rolled back.
begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;

select plan(22);

update public.app_config set max_circle_members = 20, max_circles_per_user = 5, active_day_start = '06:00';

create function pg_temp.zb_u(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000480' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.zb_k(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000481' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.zb_try(p_sql text) returns text language plpgsql as $f$
declare r text;
begin execute p_sql into r; return coalesce(r, 'null'); exception when others then if sqlstate in ('57014', '40P01', '40001') then raise; end if; return 'ERR ' || sqlstate || ' ' || sqlerrm; end $f$;
create function pg_temp.zb_as(n int, p_sql text) returns text language plpgsql as $f$
declare r text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', pg_temp.zb_u(n)::text, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    execute p_sql into r;
    perform set_config('role', 'postgres', true);
    return coalesce(r, 'null');
  exception when others then
    perform set_config('role', 'postgres', true);
    if sqlstate in ('57014', '40P01', '40001') then raise; end if;
    return 'ERR ' || sqlstate || ' ' || sqlerrm;
  end;
end $f$;

-- users: 1, 2, 4..9 UTC; 3 Kolkata; 10 UTC (second circle)
insert into auth.users (id, email, raw_user_meta_data)
  select pg_temp.zb_u(g), 'zb-' || g || '@example.invalid', json_build_object('timezone', case when g in (3, 5) then 'Asia/Kolkata' else 'UTC' end)::jsonb
    from generate_series(1, 12) g;
update public.profiles set onboarded_at = now(), age_confirmed_at = now(), display_name = 'Zr ' || substr(id::text, 33, 4) where id::text like '00000000-0000-4000-8000-00000480%';

create function pg_temp.zb_circle(p_n int, p_date date, p_at timestamptz, p_users int[]) returns void language plpgsql as $f$
declare u int;
begin
  insert into public.circles (id, name, owner_id, current_photo_limit, frozen_through_date) values (pg_temp.zb_k(p_n), 'Circle ' || p_n, pg_temp.zb_u(p_users[1]), 4, p_date - 1);
  insert into public.circle_photo_limits (circle_id, effective_from_date, photo_limit, set_by) values (pg_temp.zb_k(p_n), p_date - 1, 4, pg_temp.zb_u(p_users[1]));
  foreach u in array p_users loop
    insert into public.circle_memberships (circle_id, user_id, role, first_eligible_date)
      values (pg_temp.zb_k(p_n), pg_temp.zb_u(u), case when u = p_users[1] then 'owner' else 'member' end, p_date);
  end loop;
  perform private.ensure_frozen_as_of(pg_temp.zb_k(p_n), p_at);
end $f$;
create function pg_temp.zb_story(p_circle int) returns uuid language sql stable as $$
  select id from public.daily_stories where circle_id = pg_temp.zb_k(p_circle) and local_date = date '2026-06-15' $$;
create function pg_temp.zb_post(p_circle int, p_user int, p_at timestamptz, p_slot int, p_status text default 'ready', p_caption text default null) returns uuid language plpgsql as $f$
declare v_id uuid := gen_random_uuid(); v_s public.daily_stories%rowtype;
begin
  select * into v_s from public.daily_stories where id = pg_temp.zb_story(p_circle);
  insert into public.daily_posts (id, circle_id, user_id, story_id, local_date, slot, section, status, request_id, caption, captured_at, captured_at_source,
                                  width, height, display_path, thumb_path, committed_at, expires_at)
  values (v_id, v_s.circle_id, pg_temp.zb_u(p_user), v_s.id, v_s.local_date, p_slot, p_slot, p_status, gen_random_uuid(), p_caption,
          case when p_status = 'ready' then p_at end, case when p_status = 'ready' then 'camera_client' end,
          case when p_status = 'ready' then 1080 end, case when p_status = 'ready' then 1440 end,
          v_s.circle_id || '/' || v_s.local_date || '/' || pg_temp.zb_u(p_user) || '/' || v_id || '/display.webp',
          v_s.circle_id || '/' || v_s.local_date || '/' || pg_temp.zb_u(p_user) || '/' || v_id || '/thumb.webp',
          case when p_status = 'ready' then p_at end, case when p_status = 'pending' then p_at + interval '30 minutes' end);
  if p_status = 'ready' then
    insert into public.daily_contributions (circle_id, user_id, local_date) values (v_s.circle_id, pg_temp.zb_u(p_user), v_s.local_date) on conflict do nothing;
  end if;
  return v_id;
end $f$;
create function pg_temp.zb_get(p_user int, p_at timestamptz, p_story uuid) returns text language sql as $$
  select pg_temp.zb_try(format('select private.get_story_core(%L, %L, %L)::text', pg_temp.zb_u(p_user), p_at, p_story)) $$;
create function pg_temp.zb_auth(p_user int, p_at timestamptz, p_ids uuid[], p_variant text default 'display') returns text language sql as $$
  select pg_temp.zb_try(format('select coalesce(string_agg(post_id::text, '','' order by post_id), ''none'') from private.authorize_image_access_core(%L, %L, %L, %L)',
                               pg_temp.zb_u(p_user), p_at, p_ids, p_variant)) $$;




-- members joined before the days under test (the shared fixture stamps joined_at with the clock)
create function pg_temp.zc(k int, d date, at timestamptz, users int[]) returns void language plpgsql as $f$
begin
  perform pg_temp.zb_circle(k, d, at, users);
  update public.circle_memberships set joined_at = timestamptz '2026-05-30 00:00:00+00' where circle_id = pg_temp.zb_k(k);
end $f$;
create function pg_temp.sd(k int, d date) returns uuid language sql stable as $$ select id from public.daily_stories where circle_id = pg_temp.zb_k(k) and local_date = d $$;
-- a ready post by user u on day d
create function pg_temp.sp(k int, u int, d date, slot int default 1) returns void language plpgsql as $f$
declare v_s public.daily_stories%rowtype; v_id uuid := gen_random_uuid(); v_at timestamptz := (d + time '12:00') at time zone 'UTC' + slot * interval '1 minute';
begin
  select * into v_s from public.daily_stories where id = pg_temp.sd(k, d);
  insert into public.daily_posts (id, circle_id, user_id, story_id, local_date, slot, section, status, request_id, captured_at, captured_at_source, width, height, display_path, thumb_path, committed_at)
  values (v_id, v_s.circle_id, pg_temp.zb_u(u), v_s.id, d, slot, slot, 'ready', gen_random_uuid(), v_at, 'camera_client', 1080, 1440,
          v_s.circle_id || '/' || d || '/' || pg_temp.zb_u(u) || '/' || v_id || '/display.webp', v_s.circle_id || '/' || d || '/' || pg_temp.zb_u(u) || '/' || v_id || '/thumb.webp', v_at);
  insert into public.daily_contributions (circle_id, user_id, local_date) values (v_s.circle_id, pg_temp.zb_u(u), d) on conflict do nothing;
end $f$;
create function pg_temp.sday(k int, d date, users int[]) returns void language plpgsql as $f$ declare u int; begin foreach u in array users loop perform pg_temp.sp(k, u, d); end loop; end $f$;
create function pg_temp.close_day(k int, d date) returns text language sql as $$ select private.finalize_story_core(pg_temp.sd(k, d), timestamptz '2026-07-30 00:00:00+00') $$;
create function pg_temp.streak(p_user int, k int) returns text language sql as $$
  select pg_temp.zb_as(p_user, format('select current_streak || ''/'' || longest_streak || ''/'' || today_complete || ''/'' || coalesce(last_complete_date::text, ''-'') from public.get_circle_streak(%L)', pg_temp.zb_k(k))) $$;
create function pg_temp.zb_rows(p_user int, p_sql text) returns text language sql as $$ select pg_temp.zb_as(p_user, p_sql) $$;

-- circle 1: UTC users 1, 2, 3 from 1 June; ten days frozen at once
select pg_temp.zc(1, date '2026-06-01', timestamptz '2026-06-10 03:00:00+00', array[1, 2, 3]);
select is((select count(*) from public.daily_stories where circle_id = pg_temp.zb_k(1)), 10::bigint, '1 ten circle days exist (1 to 10 June)');
select pg_temp.sday(1, date '2026-06-01', array[1,2,3]); select pg_temp.sday(1, date '2026-06-02', array[1,2,3]); select pg_temp.sday(1, date '2026-06-03', array[1,2,3]);
select pg_temp.sday(1, date '2026-06-04', array[1,2]);                                    -- user 3 missed 4 June: the streak broke
select pg_temp.sday(1, date '2026-06-05', array[1,2,3]); select pg_temp.sday(1, date '2026-06-06', array[1,2,3]); select pg_temp.sday(1, date '2026-06-07', array[1,2,3]); select pg_temp.sday(1, date '2026-06-08', array[1,2,3]);
select pg_temp.sday(1, date '2026-06-09', array[1,2,3]);
select pg_temp.sday(1, date '2026-06-10', array[1,2]);                                    -- today: open, user 3 has not posted yet
select pg_temp.close_day(1, d::date) from generate_series(date '2026-06-01', date '2026-06-09', interval '1 day') d;
select is(pg_temp.streak(1, 1), '5/5/false/2026-06-09', '2 current 5 (5 to 9 June); the earlier run (1 to 3 June) was 3');
select is(pg_temp.streak(3, 1), pg_temp.streak(1, 1), '3 every member sees the same streak');
select is((select status from public.daily_stories where id = pg_temp.sd(1, date '2026-06-10')), 'open', '4 10 June is still open');
select pg_temp.sday(1, date '2026-06-10', array[3]);
select is(pg_temp.streak(1, 1), '5/5/true/2026-06-09', '5 an open day never breaks the streak, and it does not count until it has closed; "everyone is in today" shows');
select is(pg_temp.close_day(1, date '2026-06-10'), 'finalized', '6 10 June closes');
select is(pg_temp.streak(1, 1), '6/6/false/2026-06-10', '7 now it counts: 6 days (5 to 10 June)');
select is(pg_temp.zb_as(7, format('select current_streak::text from public.get_circle_streak(%L)', pg_temp.zb_k(1))), 'ERR P0002 not_available', '8 a non-member cannot read a circle''s streak');
select is(pg_temp.zb_rows(1, 'select count(*)::text from public.daily_stories'), '10', '9 (control: a member reads their own circle''s days; the streak adds no new table access)');

-- circle 2: a same-day joiner and a leaver are not held to the day
select pg_temp.zc(2, date '2026-06-01', timestamptz '2026-06-04 03:00:00+00', array[1, 2]);
insert into public.circle_memberships (circle_id, user_id, role, first_eligible_date, joined_at) values (pg_temp.zb_k(2), pg_temp.zb_u(3), 'member', date '2026-06-02', timestamptz '2026-06-02 10:00:00+00');
insert into public.member_day_windows (story_id, user_id, tz, has_window, opens_at, closes_at, active_opens_at)
  select w.story_id, pg_temp.zb_u(3), w.tz, true, w.opens_at, w.closes_at, w.active_opens_at from public.member_day_windows w
   where w.user_id = pg_temp.zb_u(1) and w.story_id in (pg_temp.sd(2, date '2026-06-02'), pg_temp.sd(2, date '2026-06-03'));
select pg_temp.sday(2, date '2026-06-01', array[1,2]); select pg_temp.sday(2, date '2026-06-02', array[1,2]);   -- user 3 joined at 10:00 on 2 June: not required that day
select pg_temp.close_day(2, date '2026-06-01'); select pg_temp.close_day(2, date '2026-06-02');
select is(pg_temp.streak(1, 2), '2/2/false/2026-06-02', '10 a member who joined after the day''s window opened is not required that day: 2 days');
-- 3 June: user 2 leaves at noon before the window closes and does not post; users 1 and 3 do
select pg_temp.sday(2, date '2026-06-03', array[1,3]);
update public.circle_memberships set left_at = timestamptz '2026-06-03 12:00:00+00', left_reason = 'left' where circle_id = pg_temp.zb_k(2) and user_id = pg_temp.zb_u(2);
select pg_temp.close_day(2, date '2026-06-03');
select is(pg_temp.streak(1, 2), '3/3/false/2026-06-03', '11 someone who left before the day closed is not required: the day counts (3)');
-- 4 June: user 3 is now eligible from the start and does not post: it breaks
select is(pg_temp.close_day(2, date '2026-06-04'), 'empty', '12 4 June closes with no photos');
select is(pg_temp.streak(1, 2), '0/3/false/2026-06-03', '13 a closed day with the members missing breaks it: current 0, longest still 3');

-- circle 3: time zones: Kolkata and UTC members of one circle
select pg_temp.zc(3, date '2026-06-01', timestamptz '2026-06-03 03:00:00+00', array[1, 5]);
select pg_temp.sday(3, date '2026-06-01', array[1,5]); select pg_temp.sday(3, date '2026-06-02', array[1]);
select pg_temp.close_day(3, date '2026-06-01'); select pg_temp.close_day(3, date '2026-06-02');
select is(pg_temp.streak(1, 3), '0/1/false/2026-06-01', '14 a Kolkata and a UTC member: 1 June counted, 2 June broke it (the Kolkata member did not post)');

-- circle 4: a one-member circle has no shared streak
select pg_temp.zc(4, date '2026-06-01', timestamptz '2026-06-02 03:00:00+00', array[6]);
select pg_temp.sday(4, date '2026-06-01', array[6]); select pg_temp.close_day(4, date '2026-06-01');
select is(pg_temp.streak(6, 4), '0/0/false/-', '15 a circle of one has no streak (it needs at least two eligible members)');

-- a photo deleted afterwards no longer counts (the streak is computed from what is ready)
select pg_temp.zc(5, date '2026-06-01', timestamptz '2026-06-02 03:00:00+00', array[1, 2]);
select pg_temp.sday(5, date '2026-06-01', array[1,2]); select pg_temp.close_day(5, date '2026-06-01');
select is(pg_temp.streak(1, 5), '1/1/false/2026-06-01', '16 two members, one day: 1');
update public.daily_posts set status = 'deleted' where user_id = pg_temp.zb_u(2) and circle_id = pg_temp.zb_k(5);
select is(pg_temp.streak(1, 5), '0/0/false/-', '17 after one member''s only photo is deleted the day no longer counts');


-- a block hides the other person's contribution marks from the streak (the viewer's streak is computed without them)
select pg_temp.zc(6, date '2026-06-01', timestamptz '2026-06-02 03:00:00+00', array[1, 2, 3]);
select pg_temp.sday(6, date '2026-06-01', array[1,2]); select pg_temp.close_day(6, date '2026-06-01');
select is(pg_temp.streak(2, 6), '0/0/false/-', '21 (control) user 3 did not post, so for user 2 the day does not count');
select is(pg_temp.zb_as(2, format('select public.block_member(%L)::text', pg_temp.zb_u(3))) || '|' || pg_temp.streak(2, 6), 'null|1/1/false/2026-06-01', '22 after user 2 blocks user 3 their streak no longer depends on them (and shows nothing about their posts)');

-- privileges
select ok(not has_function_privilege('anon', 'public.get_circle_streak(uuid)', 'execute') and has_function_privilege('authenticated', 'public.get_circle_streak(uuid)', 'execute')
          and not has_function_privilege('authenticated', 'private.get_circle_streak_core(uuid,timestamptz,uuid)', 'execute'), '18 the client function is for signed-in users only; the core takes a caller-supplied id and is not reachable');
select is((select pg_get_userbyid(p.proowner) || '/' || (p.proconfig)[1] from pg_proc p where p.oid = 'private.get_circle_streak_core(uuid,timestamptz,uuid)'::regprocedure), 'postgres/search_path=""', '19 owned by postgres with an empty search_path');
select is(pg_temp.zb_as(1, 'select public.get_circle_streak(null)::text'), 'ERR P0002 not_available', '20 a null circle is simply not available');

select * from finish();
rollback;
