-- Migration 21: camera capture eligibility in strict windows, and the at-most-once capture reminder claim. Instants are explicit
-- (p_as_of) except in the public-RPC block, which uses the real clock on a window shifted around it. Synthetic data, rolled back.
-- Not expressible in one transaction: two workers claiming in parallel (only the SQL shape is checked here; scripts/concurrency).
-- This file calls no scheduler tick, so it needs no scheduler advisory lock. The reminder cases use June 2026 instants, so they
-- never claim a reminder that is due later than that.
begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;

select plan(80);

-- shared committed state must not leak in (a concurrency run changes app_config temporarily): pin what these tests depend on, transaction-locally
update public.app_config set max_circle_members = 20, max_circles_per_user = 5, pending_upload_ttl_minutes = 30, reminder_lead_minutes = 30, active_day_start = '06:00';
select is((select (max_circle_members, max_circles_per_user, pending_upload_ttl_minutes, reminder_lead_minutes, active_day_start)::text from public.app_config), '(20,5,30,30,06:00:00)',
          'P1 precondition: app_config is pinned for this file');

create function pg_temp.zw_u(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000270' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.zw_k(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000271' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.zw_r(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-9270-' || lpad(to_hex(n), 12, '0'))::uuid $$;
create function pg_temp.zw_own(u uuid) returns boolean language sql immutable as $$ select u::text like '00000000-0000-4000-8000-00000270%' $$;
create function pg_temp.zw_at(t timestamptz) returns text language sql stable as $$ select to_char(t at time zone 'UTC', 'YYYY-MM-DD HH24:MI:SS.US') $$;
create function pg_temp.zw_as(n int, p_sql text, p_role text default 'authenticated') returns text language plpgsql as $f$
declare r text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', pg_temp.zw_u(n)::text, 'role', p_role)::text, true);
  perform set_config('role', p_role, true);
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
-- begin through the core; NOTHING is filled in: the capture arguments are exactly what is passed. 'post|status' or the error
create function pg_temp.zw_b(p_u int, p_req int, p_asof timestamptz, p_circle int, p_local text default null, p_off int default null,
                             p_sec int default null, p_rep uuid default null, p_src text default 'camera', p_date date default null) returns text language plpgsql as $f$
declare v text;
begin
  select r.post_id::text || '|' || r.status into v
    from private.begin_submission_core(pg_temp.zw_u(p_u), p_asof, pg_temp.zw_k(p_circle), pg_temp.zw_r(p_req), p_rep, p_src, p_local, p_off, p_sec::smallint, p_date) r;
  return v;
exception when others then
  if sqlstate in ('55P03', '57014', '40P01', '40001') then raise; end if;
  return 'ERR ' || sqlstate || ' ' || sqlerrm;
end $f$;
create function pg_temp.zw_post(p_text text) returns uuid language sql immutable as $$ select split_part(p_text, '|', 1)::uuid $$;
create function pg_temp.zw_cap(p_req int) returns text language sql as $$
  select to_char(captured_at at time zone 'UTC', 'MM-DD HH24:MI:SS.US') || '|' || captured_at_source || '|' || coalesce(section::text, '-')
    from public.daily_posts where request_id = pg_temp.zw_r(p_req) $$;
create function pg_temp.zw_objs(p_post uuid) returns void language sql as $$
  insert into storage.objects (bucket_id, name) select 'photos', display_path from public.daily_posts where id = p_post
  union all select 'photos', thumb_path from public.daily_posts where id = p_post $$;
create function pg_temp.zw_commit(p_u int, p_post uuid, p_asof timestamptz) returns text language plpgsql as $f$
begin
  return private.commit_submission_core(pg_temp.zw_u(p_u), p_asof, p_post, 1080, 1440, null);
exception when others then if sqlstate in ('55P03', '57014', '40P01', '40001') then raise; end if; return 'ERR ' || sqlstate || ' ' || sqlerrm;
end $f$;
create function pg_temp.zw_del(p_u int, p_post uuid, p_asof timestamptz, p_enforce boolean) returns text language plpgsql as $f$
begin
  perform private.delete_post_core(pg_temp.zw_u(p_u), p_asof, p_post, p_enforce);
  return 'ok';
exception when others then if sqlstate in ('55P03', '57014', '40P01', '40001') then raise; end if; return 'ERR ' || sqlstate || ' ' || sqlerrm;
end $f$;
-- camera begin (captured at the begin instant) + objects + commit; the post id or the error
create function pg_temp.zw_ready(p_u int, p_req int, p_begin timestamptz, p_commit timestamptz, p_circle int) returns text language plpgsql as $f$
declare b text; c text;
begin
  b := pg_temp.zw_b(p_u, p_req, p_begin, p_circle, pg_temp.zw_at(p_begin), 0);
  if b like 'ERR%' then return b; end if;
  perform pg_temp.zw_objs(pg_temp.zw_post(b));
  c := pg_temp.zw_commit(p_u, pg_temp.zw_post(b), p_commit);
  if c <> 'ready' then return c; end if;
  return pg_temp.zw_post(b)::text;
end $f$;
-- every column of every post of a user: equal snapshots mean nothing was created or modified
create function pg_temp.zw_snap(p_u int) returns text language sql as $$
  select count(*)::text || ':' || coalesce(md5(string_agg(to_jsonb(d)::text, ',' order by d.id)), '-') from public.daily_posts d where d.user_id = pg_temp.zw_u(p_u) $$;
create function pg_temp.zw_clear(p_u int) returns void language sql as $$ delete from public.daily_posts where user_id = pg_temp.zw_u(p_u) $$;

-- users: 1..6 and 10..13 UTC, 7 Kolkata, 8 Cairo, 9 Nuuk; 20..29 reminder cases (UTC)
insert into auth.users (id, email, raw_user_meta_data)
  select pg_temp.zw_u(g), 'zw-' || g || '@example.invalid',
         json_build_object('timezone', case when g = 7 then 'Asia/Kolkata' when g = 8 then 'Africa/Cairo' when g = 9 then 'America/Nuuk' else 'UTC' end)::jsonb
    from generate_series(1, 29) g;
update public.profiles set onboarded_at = now(), age_confirmed_at = now() where onboarded_at is null;
create function pg_temp.zw_circle(p_n int, p_date date, p_at timestamptz, p_users int[], p_limit int default 4) returns void language plpgsql as $f$
declare u int;
begin
  insert into public.circles (id, name, owner_id, current_photo_limit, frozen_through_date) values (pg_temp.zw_k(p_n), 'zw' || p_n, pg_temp.zw_u(p_users[1]), p_limit, p_date - 1);
  insert into public.circle_photo_limits (circle_id, effective_from_date, photo_limit, set_by) values (pg_temp.zw_k(p_n), p_date - 1, p_limit, pg_temp.zw_u(p_users[1]));
  foreach u in array p_users loop
    insert into public.circle_memberships (circle_id, user_id, role, first_eligible_date)
      values (pg_temp.zw_k(p_n), pg_temp.zw_u(u), case when u = p_users[1] then 'owner' else 'member' end, p_date);
  end loop;
  perform private.ensure_frozen_as_of(pg_temp.zw_k(p_n), p_at);
end $f$;
select pg_temp.zw_circle(1, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[1, 2, 3, 4, 5, 6]);       -- N=4
select pg_temp.zw_circle(2, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[1], 1);                  -- N=1, same member as circle 1
select pg_temp.zw_circle(3, date '2026-06-15', timestamptz '2026-06-15 06:00:00+00', array[7]);                     -- Kolkata
select pg_temp.zw_circle(4, date '2026-10-29', timestamptz '2026-10-29 12:00:00+00', array[8]);                     -- Cairo, fall back at local midnight
select pg_temp.zw_circle(5, date '2026-03-28', timestamptz '2026-03-28 12:00:00+00', array[9]);                     -- Nuuk, gap inside the active day
select pg_temp.zw_circle(6, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[10]);                    -- switched to legacy
select pg_temp.zw_circle(7, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[11]);                    -- window opened late (travel)
select pg_temp.zw_circle(8, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[13]);                    -- due-freeze rollback
update public.member_day_windows set active_opens_at = null where story_id in (select id from public.daily_stories where circle_id = pg_temp.zw_k(6));
update public.member_day_windows set opens_at = timestamptz '2026-06-15 08:00:00+00' where story_id in (select id from public.daily_stories where circle_id = pg_temp.zw_k(7));

-- ===== schema ============================================================================================================
select is((select count(*) from unnest(array['client', 'server', 'camera_server', 'camera_client', 'library_exif_offset', 'library_exif_local']) v
            where (select pg_get_constraintdef(oid) from pg_constraint where conrelid = 'public.daily_posts'::regclass and conname = 'daily_posts_captured_at_source_check') like '%''' || v || '''%'),
          6::bigint, '1 captured_at_source keeps every earlier value and adds camera_client');

-- ===== section boundaries (section 2 of circle 1 is 10:30 to 15:00) =========================================================
create temp table zw_a as select pg_temp.zw_b(1, 1, timestamptz '2026-06-15 12:00:00+00', 1, '2026-06-15 10:30:00', 0) as v;
select is((select v from zw_a) ~ '\|pending$' and pg_temp.zw_cap(1) = '06-15 10:30:00.000000|camera_client|2', true, '2 a camera capture exactly at the section start is accepted; the declared instant is stored with source camera_client, never the server time');
select pg_temp.zw_clear(1);
select is(pg_temp.zw_b(1, 2, timestamptz '2026-06-15 12:00:00+00', 1, '2026-06-15 10:29:59.999999', 0), 'ERR P0001 capture_outside_section', '3 one microsecond before the section start is refused (previous section)');
select is(pg_temp.zw_b(1, 3, timestamptz '2026-06-15 14:59:59.999999+00', 1, '2026-06-15 14:59:59.999999', 0) ~ '\|pending$' and pg_temp.zw_cap(3) = '06-15 14:59:59.999999|camera_client|2', true, '4 one microsecond before the section end is accepted and kept to the microsecond');
select pg_temp.zw_clear(1);
select is(pg_temp.zw_b(1, 4, timestamptz '2026-06-15 14:59:59.999999+00', 1, '2026-06-15 15:00:00', 0) || ' / ' || pg_temp.zw_b(1, 5, timestamptz '2026-06-15 14:59:59.999999+00', 1, '2026-06-15 15:00:00.000001', 0),
          'ERR P0001 capture_outside_section / ERR P0001 capture_outside_section', '5 exactly at the section end and one microsecond after it are refused, although within the clock skew');
select is(pg_temp.zw_b(1, 6, timestamptz '2026-06-15 12:00:00+00', 1, '2026-06-15 09:00:00', 0) || ' / ' || pg_temp.zw_b(1, 7, timestamptz '2026-06-15 12:00:00+00', 1, '2026-06-14 12:00:00', 0),
          'ERR P0001 capture_outside_section / ERR P0001 capture_outside_section', '6 a camera photo from the previous section or from the previous day (same time of day) is refused');
select is(pg_temp.zw_b(1, 8, timestamptz '2026-06-15 03:00:00+00', 1, '2026-06-15 03:00:00', 0), 'ERR P0001 no_open_section', '7 nothing can be sent between 00:00 and 06:00');
select is(pg_temp.zw_b(1, 9, timestamptz '2026-06-15 06:01:00+00', 1, '2026-06-15 05:59:59.999999', 0), 'ERR P0001 capture_outside_section', '8 a camera photo taken in the quiet period is refused after 06:00');
select is(pg_temp.zw_b(1, 10, timestamptz '2026-06-15 06:00:00+00', 1, '2026-06-15 06:00:00', 0) ~ '\|pending$', true, '9 and one taken exactly at 06:00 is accepted');
select pg_temp.zw_clear(1);

-- ===== per-circle independence ===============================================================================================
select is(pg_temp.zw_b(1, 11, timestamptz '2026-06-15 12:00:00+00', 1, '2026-06-15 09:00:00', 0), 'ERR P0001 capture_outside_section', '10 the same 09:00 capture is refused by the 4-section circle ...');
select is(pg_temp.zw_b(1, 12, timestamptz '2026-06-15 12:00:00+00', 2, '2026-06-15 09:00:00', 0) ~ '\|pending$' and pg_temp.zw_cap(12) = '06-15 09:00:00.000000|camera_client|1', true, '11 ... and accepted by the 1-section circle of the same member');
select pg_temp.zw_clear(1);

-- ===== missing, invalid, ambiguous, future ====================================================================================
select is(pg_temp.zw_b(2, 20, timestamptz '2026-06-15 12:00:00+00', 1) || ' / ' || pg_temp.zw_b(2, 21, timestamptz '2026-06-15 12:00:00+00', 1, null, 0),
          'ERR 22023 capture_time_missing / ERR 22023 capture_time_missing', '12 a strict camera begin without a capture time (or with only an offset) is refused: the server time is never substituted');
select is((select count(*) from unnest(array['now', 'infinity', '2026-06-15', '2026-06-15 12:00', '2026-06-15T12:00:00Z', '2026-06-15 12:00:00+00', '2026-06-15 24:00:00', '']) v
            where pg_temp.zw_b(2, 22, timestamptz '2026-06-15 12:00:00+00', 1, v, 0) = 'ERR 22023 capture_time_invalid'), 8::bigint, '13 keywords, other formats and zone suffixes are invalid for the camera too');
select is(pg_temp.zw_b(2, 23, timestamptz '2026-06-15 12:00:00+00', 1, '2026-06-15 12:00:00', 841) || ' / ' || pg_temp.zw_b(2, 24, timestamptz '2026-06-15 12:00:00+00', 1, '2026-06-15 12:00:00', 7),
          'ERR 22023 capture_time_invalid / ERR 22023 capture_time_invalid', '14 and so is an offset out of range or not a multiple of 15');
select is(pg_temp.zw_b(2, 25, timestamptz '2026-06-15 12:00:00+00', 1, '2026-06-15 12:02:00.000001', 0), 'ERR P0001 capture_in_future', '15 more than 2 minutes ahead of the server is a future capture');
select is(pg_temp.zw_b(2, 26, timestamptz '2026-06-15 12:00:00+00', 1, '2026-06-15 12:02:00', 0) ~ '\|pending$' and pg_temp.zw_cap(26) = '06-15 12:02:00.000000|camera_client|2', true, '16 exactly 2 minutes ahead is accepted and stored as declared');
select pg_temp.zw_clear(2);
select is(pg_temp.zw_b(9, 27, timestamptz '2026-03-28 12:00:00+00', 5, '2026-03-28 23:30:00'), 'ERR 22023 capture_time_ambiguous', '17 Nuuk: a zone-less camera time in the spring-forward gap is refused');
select is(pg_temp.zw_b(8, 28, timestamptz '2026-10-29 21:00:00+00', 4, '2026-10-29 23:30:00'), 'ERR 22023 capture_time_ambiguous', '18 Cairo: a zone-less camera time in the fall-back overlap is refused');
select is(pg_temp.zw_b(8, 29, timestamptz '2026-10-29 21:00:00+00', 4, '2026-10-29 23:30:00', 120), 'ERR P0001 capture_in_future', '19 an explicit offset resolves it: the +02:00 occurrence (21:30Z) is still in the future at 21:00Z ...');
select is(pg_temp.zw_b(8, 30, timestamptz '2026-10-29 21:00:00+00', 4, '2026-10-29 23:30:00', 180) ~ '\|pending$' and pg_temp.zw_cap(30) = '10-29 20:30:00.000000|camera_client|4', true, '20 ... and the +03:00 occurrence (20:30Z) is accepted');

-- ===== zone-less and offset forms (Kolkata: section 2 is 05:00Z to 09:30Z) ====================================================
select is(pg_temp.zw_b(7, 31, timestamptz '2026-06-15 08:00:00+00', 3, '2026-06-15 13:00:00') ~ '\|pending$' and pg_temp.zw_cap(31) = '06-15 07:30:00.000000|camera_client|2', true, '21 a zone-less camera time resolves in the window''s frozen zone');
select pg_temp.zw_clear(7);
select is(pg_temp.zw_b(7, 32, timestamptz '2026-06-15 08:00:00+00', 3, '2026-06-15 13:00:00', 330) ~ '\|pending$' and pg_temp.zw_cap(32) = '06-15 07:30:00.000000|camera_client|2', true, '22 the offset form gives the same instant');
select pg_temp.zw_clear(7);
select is(pg_temp.zw_b(7, 33, timestamptz '2026-06-15 08:00:00+00', 3, '2026-06-15 07:30:00'), 'ERR P0001 capture_outside_section', '23 a zone-less 07:30 is local time (02:00Z), outside the active section');

-- ===== travel-shortened window ===============================================================================================
select is(pg_temp.zw_b(11, 34, timestamptz '2026-06-15 09:00:00+00', 7, '2026-06-15 07:59:59.999999', 0), 'ERR P0001 capture_outside_section', '24 a capture from before a late window opening is refused');
select is(pg_temp.zw_b(11, 35, timestamptz '2026-06-15 09:00:00+00', 7, '2026-06-15 08:00:00', 0) ~ '\|pending$', true, '25 and one exactly at the opening is accepted');

-- ===== no row, slot, expiry, churn or freeze effect on rejection =============================================================
create temp table zw_ne as select pg_temp.zw_b(2, 40, timestamptz '2026-06-15 06:00:00+00', 1, '2026-06-15 06:00:00', 0) as v;
create temp table zw_ne0 as select pg_temp.zw_snap(2) as s;
select is(pg_temp.zw_b(2, 41, timestamptz '2026-06-15 12:00:00+00', 1) || ',' || pg_temp.zw_b(2, 41, timestamptz '2026-06-15 12:00:00+00', 1, 'now', 0) || ',' || pg_temp.zw_b(2, 41, timestamptz '2026-06-15 12:00:00+00', 1, '2026-06-15 12:03:00', 0)
          || ',' || pg_temp.zw_b(2, 41, timestamptz '2026-06-15 12:00:00+00', 1, '2026-06-15 06:00:00', 0),
          'ERR 22023 capture_time_missing,ERR 22023 capture_time_invalid,ERR P0001 capture_in_future,ERR P0001 capture_outside_section', '26 four rejected camera begins while an expired pending post is still unmarked');
select is(pg_temp.zw_snap(2), (select s from zw_ne0), '27 no row was created and the expired pending post was not touched');
create temp table zw_ne1 as select pg_temp.zw_b(2, 41, timestamptz '2026-06-15 12:00:00+00', 1, '2026-06-15 11:00:00', 0) as v;
select is((select v from zw_ne1) ~ '\|pending$' and (select slot = 2 and section = 2 from public.daily_posts where request_id = pg_temp.zw_r(41)), true, '28 the refused request id and the section slot are still free');
select pg_temp.zw_clear(2);
create function pg_temp.zw_burn(p_u int, p_req int) returns text language plpgsql as $f$
declare v text;
begin
  v := pg_temp.zw_b(p_u, p_req, timestamptz '2026-06-15 15:05:00+00', 1, '2026-06-15 15:04:00', 0);
  if v like 'ERR%' then return v; end if;
  return pg_temp.zw_del(p_u, pg_temp.zw_post(v), timestamptz '2026-06-15 15:05:00+00', true);
end $f$;
select pg_temp.zw_burn(2, g) from generate_series(42, 45) g;
select is((select count(*) from generate_series(50, 57) g where pg_temp.zw_b(2, g, timestamptz '2026-06-15 15:05:00+00', 1, '2026-06-15 14:00:00', 0) = 'ERR P0001 capture_outside_section')::text
          || ',' || (select count(*) from public.daily_posts where user_id = pg_temp.zw_u(2))::text, '8,4', '29 eight rejected captures after four attempts add no row');
select is(pg_temp.zw_burn(2, 46) || ' / ' || pg_temp.zw_burn(2, 47), 'ok / ERR P0001 section_attempts_exhausted', '30 so the fifth attempt is still available and only the sixth meets the churn bound');
create temp table zw_fr as select pg_temp.zw_b(13, 58, timestamptz '2026-06-16 07:00:00+00', 8, '2026-06-15 20:00:00', 0) as v;
select is((select v from zw_fr) || ',' || (select count(*) from public.daily_stories where circle_id = pg_temp.zw_k(8))::text || ',' || pg_temp.zw_snap(13),
          'ERR P0001 capture_outside_section,1,0:-', '31 a rejected capture that crossed into the next day persists nothing, not even the freeze it caused');

-- ===== capture in section k, begin in section k+1 ============================================================================
select is(pg_temp.zw_b(3, 60, timestamptz '2026-06-15 10:30:30+00', 1, '2026-06-15 10:29:00', 0), 'ERR P0001 capture_outside_section', '32 a section-1 capture arriving in section 2 is capture_outside_section without an expectation');
select is(pg_temp.zw_b(3, 60, timestamptz '2026-06-15 10:30:30+00', 1, '2026-06-15 10:29:00', 0, 2), 'ERR P0001 capture_outside_section', '33 and with an expectation naming the new section (an expectation never widens eligibility)');
select is(pg_temp.zw_b(3, 60, timestamptz '2026-06-15 10:30:30+00', 1, '2026-06-15 10:29:00', 0, 1) || ' / ' || pg_temp.zw_b(3, 60, timestamptz '2026-06-15 10:30:30+00', 1, '2026-06-15 10:29:00', 0, null, null, 'camera', date '2026-06-14'),
          'ERR P0001 section_changed / ERR P0001 section_changed', '34 with a stale expected section or date the existing order holds: section_changed first');
select is(pg_temp.zw_snap(3) || ',' || (select string_agg(section::text || ':' || state, ',' order by section) from private.get_today_sections_core(pg_temp.zw_u(3), timestamptz '2026-06-15 10:30:30+00') where circle_id = pg_temp.zw_k(1) and section <= 2),
          '0:-,1:missed,2:open', '35 it is never counted for section 2: no row, the section stays open');
select is(pg_temp.zw_b(3, 61, timestamptz '2026-06-15 10:29:30+00', 1, '2026-06-15 10:29:00', 0, 1) ~ '\|pending$', true, '36 the same capture sent while section 1 is open is accepted');
select is(pg_temp.zw_b(3, 62, timestamptz '2026-06-15 10:29:00+00', 1, '2026-06-15 10:30:30', 0), 'ERR P0001 capture_outside_section', '37 a capture declared in the next section (within the skew) is refused while the earlier one is active');

-- ===== idempotent retry ======================================================================================================
create temp table zw_i as select pg_temp.zw_b(4, 70, timestamptz '2026-06-15 12:00:00+00', 1, '2026-06-15 11:00:00', 0) as v;
select is(pg_temp.zw_b(4, 70, timestamptz '2026-06-15 12:01:00+00', 1, '2026-06-15 11:00:00', 0), (select v from zw_i), '38 a retry with the same capture instant returns the same post');
select is(pg_temp.zw_b(4, 70, timestamptz '2026-06-15 12:01:00+00', 1, '2026-06-15 12:00:00', 60) = (select v from zw_i) and pg_temp.zw_b(4, 70, timestamptz '2026-06-15 12:01:00+00', 1, '2026-06-15 11:00:00') = (select v from zw_i), true,
          '39 the instant is what is compared: another offset form and the zone-less form of it match too');
select is(pg_temp.zw_b(4, 70, timestamptz '2026-06-15 12:01:00+00', 1, '2026-06-15 11:00:00.000001', 0), 'ERR P0001 idempotency_conflict', '40 a retry one microsecond off is a conflict');
select is(pg_temp.zw_b(4, 70, timestamptz '2026-06-15 12:01:00+00', 1) || ' / ' || pg_temp.zw_b(4, 70, timestamptz '2026-06-15 12:01:00+00', 1, 'now', 0),
          'ERR 22023 capture_time_missing / ERR 22023 capture_time_invalid', '41 a retry without a valid capture time is refused like a first call');
select is(pg_temp.zw_b(4, 70, timestamptz '2026-06-15 12:01:00+00', 1, '2026-06-15 11:00:00', 0, null, null, 'library'), 'ERR P0001 idempotency_conflict', '42 switching a camera request to library is a conflict even with the same instant');
create temp table zw_i2 as select pg_temp.zw_b(4, 71, timestamptz '2026-06-15 15:10:00+00', 1, '2026-06-15 15:09:00', 0, null, null, 'library') as v;
select is(pg_temp.zw_b(4, 71, timestamptz '2026-06-15 15:10:30+00', 1, '2026-06-15 15:09:00', 0), 'ERR P0001 idempotency_conflict', '43 and so is switching a library request to camera');
select is(pg_temp.zw_b(4, 70, timestamptz '2026-06-15 15:05:00+00', 1, '2026-06-15 11:00:00', 0), split_part((select v from zw_i), '|', 1) || '|expired', '44 after the boundary the same instant still returns the original post (the lookup precedes the section check)');
select is(pg_temp.zw_b(4, 70, timestamptz '2026-06-15 15:05:00+00', 1, '2026-06-15 15:01:00', 0), 'ERR P0001 idempotency_conflict', '45 and a fresh capture cannot be attached to the old request');
select is((select count(*)::text from public.daily_posts where request_id = pg_temp.zw_r(70)) || ',' || pg_temp.zw_cap(70), '1,06-15 11:00:00.000000|camera_client|2', '46 there is still one row with the original capture');
create temp table zw_old as select pg_temp.zw_b(4, 72, timestamptz '2026-06-15 19:40:00+00', 1, '2026-06-15 19:39:00', 0) as v;
update public.daily_posts set captured_at = timestamptz '2026-06-15 19:40:00+00', captured_at_source = 'camera_server' where request_id = pg_temp.zw_r(72);   -- as begun before migration 21
select pg_temp.zw_objs(pg_temp.zw_post((select v from zw_old)));
select is(pg_temp.zw_b(4, 72, timestamptz '2026-06-15 19:41:00+00', 1, '2026-06-15 19:40:00', 0) || ' / ' || pg_temp.zw_commit(4, pg_temp.zw_post((select v from zw_old)), timestamptz '2026-06-15 19:41:00+00'),
          'ERR P0001 idempotency_conflict / ready', '47 a camera post begun before this migration (camera_server) cannot be re-begun with a client time, but still commits');

-- ===== commit: capture and commit must fall in the same section ==============================================================
create temp table zw_c as select pg_temp.zw_b(5, 80, timestamptz '2026-06-15 10:29:00+00', 1, '2026-06-15 10:28:00', 0) as v;
select pg_temp.zw_objs(pg_temp.zw_post((select v from zw_c)));
select is(pg_temp.zw_commit(5, pg_temp.zw_post((select v from zw_c)), timestamptz '2026-06-15 10:30:00+00'), 'ERR P0001 section_closed', '48 a valid section-1 capture cannot be committed at the section end');
select is(pg_temp.zw_commit(5, pg_temp.zw_post((select v from zw_c)), timestamptz '2026-06-15 10:30:00.000001+00'), 'ERR P0001 section_closed', '49 nor after it');
select is(pg_temp.zw_commit(5, pg_temp.zw_post((select v from zw_c)), timestamptz '2026-06-15 10:29:59.999999+00') || ',' || pg_temp.zw_cap(80), 'ready,06-15 10:28:00.000000|camera_client|1', '50 one microsecond before it commits, keeping the capture and its source');

-- ===== replacement ===========================================================================================================
create temp table zw_t as select pg_temp.zw_ready(6, 90, timestamptz '2026-06-15 11:00:00+00', timestamptz '2026-06-15 11:01:00+00', 1) as v;
create temp table zw_t0 as select pg_temp.zw_snap(6) as s;
select is(pg_temp.zw_b(6, 91, timestamptz '2026-06-15 12:00:00+00', 1, null, null, null, (select v::uuid from zw_t)) || ',' || pg_temp.zw_b(6, 91, timestamptz '2026-06-15 12:00:00+00', 1, '2026-06-15 10:00:00', 0, null, (select v::uuid from zw_t))
          || ',' || pg_temp.zw_b(6, 91, timestamptz '2026-06-15 12:00:00+00', 1, '2026-06-15 12:02:01', 0, null, (select v::uuid from zw_t)),
          'ERR 22023 capture_time_missing,ERR P0001 capture_outside_section,ERR P0001 capture_in_future', '51 a camera replacement follows the same capture rules');
select is(pg_temp.zw_snap(6), (select s from zw_t0), '52 and a rejected replacement leaves the target untouched');
create temp table zw_rp as select pg_temp.zw_b(6, 91, timestamptz '2026-06-15 12:00:00+00', 1, '2026-06-15 11:59:00', 0, null, (select v::uuid from zw_t)) as v;
select pg_temp.zw_objs(pg_temp.zw_post((select v from zw_rp)));
create temp table zw_rc1 as select pg_temp.zw_commit(6, pg_temp.zw_post((select v from zw_rp)), timestamptz '2026-06-15 12:01:00+00') as v;
select is((select v from zw_rc1) || ',' || pg_temp.zw_cap(91) || ',' || (select status from public.daily_posts where id = (select v::uuid from zw_t)),
          'ready,06-15 11:59:00.000000|camera_client|2,deleted', '53 an eligible camera replacement commits and replaces the target');
select is(pg_temp.zw_b(6, 92, timestamptz '2026-06-15 15:00:00+00', 1, '2026-06-15 14:59:00', 0, null, pg_temp.zw_post((select v from zw_rp))) || ' / ' || pg_temp.zw_b(6, 93, timestamptz '2026-06-15 15:00:00+00', 1, '2026-06-15 15:00:00', 0, null, pg_temp.zw_post((select v from zw_rp))),
          'ERR P0001 capture_outside_section / ERR P0001 section_closed', '54 in the next section: an old capture is refused, a fresh one cannot reopen the old target');

-- ===== legacy windows are unchanged ==========================================================================================
create temp table zw_l as select pg_temp.zw_b(10, 100, timestamptz '2026-06-15 03:00:00+00', 6) as v;
select is((select v from zw_l) ~ '\|pending$' and pg_temp.zw_cap(100) = '06-15 03:00:00.000000|camera_server|-', true, '55 a legacy window accepts a camera begin without a time and uses the server time');
select is(pg_temp.zw_b(10, 101, timestamptz '2026-06-15 12:00:00+00', 6, '2020-01-01 00:00:00', 0) ~ '\|pending$' and pg_temp.zw_cap(101) = '06-15 12:00:00.000000|camera_server|-', true, '56 an old declared time is ignored');
select is(pg_temp.zw_b(10, 102, timestamptz '2026-06-15 12:00:00+00', 6, 'now', 7) ~ '\|pending$' and pg_temp.zw_cap(102) = '06-15 12:00:00.000000|camera_server|-', true, '57 and so is an unparseable one');
select is(pg_temp.zw_b(10, 100, timestamptz '2026-06-15 03:05:00+00', 6, '2026-06-15 03:04:00', 0), split_part((select v from zw_l), '|', 1) || '|expired',
          '58 a legacy camera retry is not compared on its time: the original post comes back (expired by the later begins), not a conflict');
select is(pg_temp.zw_b(10, 103, timestamptz '2026-06-15 12:00:00+00', 6, null, null, null, null, 'library'), 'ERR 22023 capture_time_missing', '59 a legacy library photo still needs its time');

-- ===== public RPC with the real clock (role authenticated) ====================================================================
create temp table zw_pc as select pg_temp.zw_as(12, $$select public.create_circle('ZW')::text$$)::uuid as circle;
update public.member_day_windows w set opens_at = clock_timestamp() - interval '2 hours', active_opens_at = clock_timestamp() - interval '110 minutes', closes_at = clock_timestamp() - interval '110 minutes' + interval '8 hours'
 where w.story_id in (select id from public.daily_stories where circle_id = (select circle from zw_pc));
select is(pg_temp.zw_as(12, format($$select (select post_id::text from public.begin_submission(%L::uuid, %L::uuid))$$, (select circle from zw_pc), pg_temp.zw_r(110))) || ',' || pg_temp.zw_snap(12),
          'ERR 22023 capture_time_missing,0:-', '60 a direct API camera begin without a capture time is refused and leaves no row');
create temp table zw_pb as select pg_temp.zw_as(12, format($$select (select status from public.begin_submission(%L::uuid, %L::uuid, null, 'camera', %L, 0))$$, (select circle from zw_pc), pg_temp.zw_r(110), pg_temp.zw_at(clock_timestamp()))) as v;
select is((select v from zw_pb) || ',' || pg_temp.zw_as(12, format($$select captured_at_source from public.get_submission_state(%L::uuid)$$, pg_temp.zw_r(110))), 'pending,camera_client', '61 with a capture time it is accepted and reported as camera_client');

-- ===== reminders: candidates and claim =======================================================================================
-- N=4 UTC sections: reminders at 10:00, 14:30, 19:00 and 23:30. Circle 10: 20 ok, 21 reminders off, 22 no token, 23 deletion requested,
-- 24 left, 25 has a ready post, 26 joins the next day, 29 for the removal case. Circle 11: 20 again. 12: deleted. 13: finalized story.
-- The limit cases use the section-2 rows of users 20, 25 and 29.
update public.capture_reminders set status = 'skipped', skip_reason = 'section_ended' where status = 'pending' and send_at < timestamptz '2026-07-01 00:00:00+00';   -- rows of earlier files in a combined run
select pg_temp.zw_circle(10, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[20, 21, 22, 23, 24, 25, 29]);
insert into public.circle_memberships (circle_id, user_id, role, first_eligible_date) values (pg_temp.zw_k(10), pg_temp.zw_u(26), 'member', date '2026-06-16');
select pg_temp.zw_circle(11, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[20]);
select pg_temp.zw_circle(12, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[27]);
select pg_temp.zw_circle(13, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[28]);
insert into public.push_tokens (token, user_id, platform) select 'zw-token-00000' || g, pg_temp.zw_u(g), 'ios' from generate_series(20, 29) g where g <> 22;
update public.notification_prefs set capture_reminders_enabled = false where user_id = pg_temp.zw_u(21);
update public.notification_prefs set push_opt_in_at = timestamptz '2026-06-01 00:00+00' where user_id in (select pg_temp.zw_u(g) from generate_series(20, 29) g);   -- the claim requires the in-app opt-in (migration 27)
-- (until migration 26 user 20 had quiet hours here that the placeholder ignored; quiet hours now suppress and are tested in 300_notification_foundation)
update public.profiles set deletion_requested_at = now() where id = pg_temp.zw_u(23);
update public.circle_memberships set left_at = now(), left_reason = 'left' where circle_id = pg_temp.zw_k(10) and user_id = pg_temp.zw_u(24);
update public.circles set deleted_at = now() where id = pg_temp.zw_k(12);
update public.daily_stories set status = 'finalized' where circle_id = pg_temp.zw_k(13);
create temp table zw_p25 as select pg_temp.zw_ready(25, 120, timestamptz '2026-06-15 09:00:00+00', timestamptz '2026-06-15 09:01:00+00', 10) as v;
create temp table zw_p29 as select pg_temp.zw_ready(29, 121, timestamptz '2026-06-15 09:00:00+00', timestamptz '2026-06-15 09:01:00+00', 10) as v;
create function pg_temp.zw_rows(p_u int) returns text language sql as $$
  select coalesce(string_agg(to_jsonb(r)::text, ',' order by r.story_id, r.k), '-') from public.capture_reminders r where r.user_id = pg_temp.zw_u(p_u) $$;
create function pg_temp.zw_st(p_u int, p_circle int, p_k int default 1) returns text language sql as $$
  select r.status from public.capture_reminders r join public.daily_stories s on s.id = r.story_id
   where s.circle_id = pg_temp.zw_k(p_circle) and s.local_date = date '2026-06-15' and r.user_id = pg_temp.zw_u(p_u) and r.k = p_k $$;
-- claim at an instant and name the own rows as user/circle number/section
create function pg_temp.zw_claim(p_asof timestamptz, p_limit int default 1000) returns text language sql as $$
  select coalesce(string_agg(('x' || right(c.user_id::text, 4))::bit(16)::int::text || '/' || ('x' || right(c.circle_id::text, 4))::bit(16)::int::text || '/' || c.section::text, ',' order by c.user_id, c.circle_id), 'none')
    from private.claim_section_reminders(p_asof, p_limit) c where pg_temp.zw_own(c.user_id) $$;

select is(pg_temp.zw_claim(timestamptz '2026-06-15 09:59:59.999999+00'), 'none', '62 nothing can be claimed before send_at');
select is((select count(*) from (values (null::timestamptz, 10), (timestamptz '2026-06-15 10:00:00+00', null), (timestamptz '2026-06-15 10:00:00+00', 0), (timestamptz '2026-06-15 10:00:00+00', 1001)) a(t, l)
            where pg_temp.zw_as(20, format('select count(*)::text from private.claim_section_reminders(%L::timestamptz, %L::int)', a.t, a.l), 'postgres') = 'ERR 22023 invalid_request')::text || ',' || pg_temp.zw_st(20, 10),
          '4,pending', '63 a null instant or a limit outside 1..1000 is refused and claims nothing');
create temp table zw_cand as select unnest(keys) as k from private.capture_reminder_candidates(timestamptz '2026-06-15 10:05:00+00') where pg_temp.zw_own(user_id);
select is((select count(*) from zw_cand), 2::bigint, '64 two candidates: user 20 in both circles (all filtered cases are absent)');
create temp table zw_cl as select * from private.claim_section_reminders(timestamptz '2026-06-15 10:05:00+00', 1000) where pg_temp.zw_own(user_id);
select is((select string_agg(reminder_key, ',' order by reminder_key) from zw_cl), (select string_agg(k, ',' order by k) from zw_cand), '65 the claim returns exactly the candidate keys');
select is((select bool_and(reminder_key = 'capture:' || story_id::text || ':' || user_id::text || ':' || section::text and section = 1
                           and send_at = timestamptz '2026-06-15 10:00:00+00' and bucket_start = timestamptz '2026-06-15 10:00:00+00'
                           and circle_id = (select s.circle_id from public.daily_stories s where s.id = zw_cl.story_id)) from zw_cl), true,
          '66 each row carries its idempotency key capture:story:user:k, circle, story, section, send time and bucket');
select is((select count(*)::text || ',' || bool_and(r.status = 'claimed' and r.claimed_at = timestamptz '2026-06-15 10:05:00+00' and r.sent_at is null)::text
             from public.capture_reminders r join zw_cl c on c.story_id = r.story_id and c.user_id = r.user_id and c.section = r.k), '2,true', '67 the returned rows are marked claimed at that instant');
select is(pg_temp.zw_claim(timestamptz '2026-06-15 10:05:00+00') || ',' || (select count(*) from private.capture_reminder_candidates(timestamptz '2026-06-15 10:05:00+00') where pg_temp.zw_own(user_id))::text,
          'none,0', '68 a second claim returns nothing and claimed rows are no longer candidates');
select is(pg_temp.zw_st(21, 10) || ',' || pg_temp.zw_st(22, 10) || ',' || pg_temp.zw_st(23, 10) || ',' || pg_temp.zw_st(24, 10) || ',' || pg_temp.zw_st(25, 10) || ',' || pg_temp.zw_st(27, 12) || ',' || pg_temp.zw_st(28, 13) || ',' || pg_temp.zw_st(29, 10)
          || ',' || (select count(*) from public.capture_reminders where user_id = pg_temp.zw_u(26) and send_at < timestamptz '2026-06-16 00:00:00+00')::text,
          'pending,pending,pending,pending,pending,pending,pending,pending,0',
          '69 filtered rows (prefs off, no token, deletion requested, left, ready post, deleted circle, closed story) stay pending: a success never marks a row skipped; a later joiner has no row');

-- claimed or sent stays excluded after submit, removal and resubmission
create temp table zw_s1 as select pg_temp.zw_ready(20, 122, timestamptz '2026-06-15 10:10:00+00', timestamptz '2026-06-15 10:11:00+00', 10) as v;
select is(pg_temp.zw_del(20, (select v::uuid from zw_s1), timestamptz '2026-06-15 10:12:00+00', true) || ',' || pg_temp.zw_claim(timestamptz '2026-06-15 10:13:00+00') || ',' || pg_temp.zw_st(20, 10), 'ok,none,claimed',
          '70 a claimed reminder is not returned again after a contribution is submitted and removed');
update public.capture_reminders r set status = 'sent', sent_at = timestamptz '2026-06-15 10:13:00+00' where r.user_id = pg_temp.zw_u(20) and r.k = 1;
create temp table zw_s2 as select pg_temp.zw_ready(20, 123, timestamptz '2026-06-15 10:14:00+00', timestamptz '2026-06-15 10:15:00+00', 10) as v;
select is(pg_temp.zw_del(20, (select v::uuid from zw_s2), timestamptz '2026-06-15 10:16:00+00', true) || ',' || pg_temp.zw_claim(timestamptz '2026-06-15 10:17:00+00') || ',' || pg_temp.zw_st(20, 10)
          || ',' || (select count(*) from private.capture_reminder_candidates(timestamptz '2026-06-15 10:17:00+00') where user_id = pg_temp.zw_u(20))::text, 'ok,none,sent,0',
          '71 nor is a sent one, after a resubmission and a second removal (never a second reminder for a section)');
-- an unsent reminder becomes eligible again when the contribution is removed
create temp table zw_rows29 as select pg_temp.zw_rows(29) as s;
select is(pg_temp.zw_del(29, (select v::uuid from zw_p29), timestamptz '2026-06-15 10:20:00+00', false) || ',' || (pg_temp.zw_rows(29) = (select s from zw_rows29))::text, 'ok,true', '72 removing a contribution changes no reminder row');
select is(pg_temp.zw_claim(timestamptz '2026-06-15 10:21:00+00') || ' / ' || pg_temp.zw_claim(timestamptz '2026-06-15 10:22:00+00'), '29/10/1 / none', '73 the unsent reminder of the still open section is claimable again, once');
select is(pg_temp.zw_claim(timestamptz '2026-06-15 10:30:00+00') || ',' || pg_temp.zw_st(21, 10) || ',' || pg_temp.zw_st(25, 10), 'none,pending,pending',
          '74 at the section end nothing of it can be claimed, and the claim itself marks no row skipped');

-- section 2: equivalence with the candidates, and the limit
create temp table zw_cand2 as select unnest(keys) as k from private.capture_reminder_candidates(timestamptz '2026-06-15 14:35:00+00') where pg_temp.zw_own(user_id);
create temp table zw_l1 as select * from private.claim_section_reminders(timestamptz '2026-06-15 14:35:00+00', 1);
create temp table zw_l2 as select * from private.claim_section_reminders(timestamptz '2026-06-15 14:35:00+00', 1);
select is((select count(*) from zw_l1)::text || ',' || (select count(*) from zw_l2)::text || ',' || (select count(*) from zw_l1 join zw_l2 using (reminder_key))::text, '1,1,0', '75 the limit holds, and the next claim takes a different row');
create temp table zw_l3 as select * from private.claim_section_reminders(timestamptz '2026-06-15 14:35:00+00', 1000);
select is((select count(*)::text || ':' || string_agg(reminder_key, ',' order by reminder_key) from (select reminder_key from zw_l1 union all select reminder_key from zw_l2 union all select reminder_key from zw_l3) x where split_part(reminder_key, ':', 3) like '00000000-0000-4000-8000-00000270%'),
          (select count(*)::text || ':' || string_agg(k, ',' order by k) from zw_cand2), '76 together the claims return every candidate of section 2 exactly once');

-- ===== grants and shape ======================================================================================================
select is((select count(*) from unnest(array['anon', 'authenticated', 'service_role']) r cross join unnest(array['private.claim_section_reminders(timestamptz,integer)',
            'private.begin_submission_core(uuid,timestamptz,uuid,uuid,uuid,text,text,integer,smallint,date)']) f where has_function_privilege(r, f::regprocedure, 'execute'))::text
          || ',' || (select count(*) from pg_proc p cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                      where p.oid in ('private.claim_section_reminders(timestamptz,integer)'::regprocedure, 'private.begin_submission_core(uuid,timestamptz,uuid,uuid,uuid,text,text,integer,smallint,date)'::regprocedure)
                        and a.grantee <> p.proowner)::text, '0,0', '77 neither the claim nor the replaced begin core is executable by PUBLIC or any client or service role');
select is(pg_temp.zw_as(20, 'select count(*)::text from private.claim_section_reminders(now())') like 'ERR 42501%' and pg_temp.zw_as(20, 'select count(*)::text from private.claim_section_reminders(now())', 'service_role') like 'ERR 42501%', true,
          '78 a signed-in user and the service role are refused');
select is((select (p.prosecdef and pg_get_userbyid(p.proowner) = 'postgres' and p.proconfig::text like '%search_path=%'
                   and p.prosrc ilike '%as materialized%' and p.prosrc ilike '%for update of r skip locked%' and p.prosrc ilike '%r.status = ''pending''%')
             from pg_proc p where p.oid = 'private.claim_section_reminders(timestamptz,integer)'::regprocedure), true,
          '79 definer, owned by postgres, fixed search_path, and a materialized skip-locked selection over pending rows (parallel behaviour itself is not provable here)');

select * from finish();
rollback;
