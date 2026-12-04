-- Migration 18: capture eligibility (gallery photos must be taken today per the destination circle's frozen window; camera uses
-- the server clock; nothing is clamped), idempotency over the capture inputs, commit without a client time, get_submission_state
-- and list_my_contributions. The cores take (user, as_of) so every boundary is exact. Synthetic data, rolled back.
begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;

select plan(99);
update public.app_config set max_circle_members = 20, max_circles_per_user = 5, pending_upload_ttl_minutes = 30, reminder_lead_minutes = 30, active_day_start = '06:00';   -- pinned transaction-locally: shared committed state (e.g. a concurrency run) must not leak in

create function pg_temp.zv_u(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000240' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.zv_k(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000241' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.zv_r(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-9240-' || lpad(to_hex(n), 12, '0'))::uuid $$;
create function pg_temp.zv_as(n int, p_sql text) returns text language plpgsql as $f$
declare r text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', pg_temp.zv_u(n)::text, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    execute p_sql into r;
    perform set_config('role', 'postgres', true);
    return coalesce(r, 'null');
  exception when others then
    perform set_config('role', 'postgres', true);
    return 'ERR ' || sqlstate || ' ' || sqlerrm;
  end;
end $f$;
create function pg_temp.zv_try(p_sql text) returns text language plpgsql as $f$
declare r text;
begin execute p_sql into r; return coalesce(r, 'null'); exception when others then return 'ERR ' || sqlstate || ' ' || sqlerrm; end $f$;
-- begin through the core with an explicit instant; returns 'post|status' or 'ERR <sqlstate> <message>'
create function pg_temp.zv_b(p_u int, p_req int, p_asof timestamptz, p_circle int, p_src text default 'camera', p_local text default null,
                             p_off int default null, p_rep uuid default null) returns text language plpgsql as $f$
declare v text;
begin
  select r.post_id::text || '|' || r.status into v
    from private.begin_submission_core(pg_temp.zv_u(p_u), p_asof, pg_temp.zv_k(p_circle), pg_temp.zv_r(p_req), p_rep, p_src, p_local, p_off) r;
  return v;
exception when others then return 'ERR ' || sqlstate || ' ' || sqlerrm;
end $f$;
create function pg_temp.zv_cap(p_req int) returns text language sql as $$
  select to_char(captured_at at time zone 'UTC', 'MM-DD HH24:MI:SS') || '|' || captured_at_source from public.daily_posts where request_id = pg_temp.zv_r(p_req) $$;
create function pg_temp.zv_clear(p_u int) returns void language sql as $$ delete from public.daily_posts where user_id = pg_temp.zv_u(p_u) $$;
create function pg_temp.zv_post(p_text text) returns uuid language sql immutable as $$ select split_part(p_text, '|', 1)::uuid $$;
create function pg_temp.zv_objs(p_post uuid) returns void language sql as $$
  insert into storage.objects (bucket_id, name) select 'photos', display_path from public.daily_posts where id = p_post
  union all select 'photos', thumb_path from public.daily_posts where id = p_post $$;
create function pg_temp.zv_commit(p_u int, p_post uuid, p_asof timestamptz, p_caption text default null) returns text language plpgsql as $f$
begin
  return private.commit_submission_core(pg_temp.zv_u(p_u), p_asof, p_post, 1080, 1440, p_caption);
exception when others then return 'ERR ' || sqlstate || ' ' || sqlerrm;
end $f$;

-- users: 1 UTC, 2 New York, 3 London, 5 UTC (public RPC), 6 UTC (list), 7 London (traveller), 8 UTC, 9 London (two circles), 11 New York, 12 London, 13 New York, 14 London, 15 London
insert into auth.users (id, email, raw_user_meta_data) values
  (pg_temp.zv_u(1), 'zv-1@example.invalid', '{"timezone":"UTC"}'), (pg_temp.zv_u(2), 'zv-2@example.invalid', '{"timezone":"America/New_York"}'),
  (pg_temp.zv_u(3), 'zv-3@example.invalid', '{"timezone":"Europe/London"}'), (pg_temp.zv_u(5), 'zv-5@example.invalid', '{"timezone":"UTC"}'),
  (pg_temp.zv_u(6), 'zv-6@example.invalid', '{"timezone":"UTC"}'), (pg_temp.zv_u(7), 'zv-7@example.invalid', '{"timezone":"Europe/London"}'),
  (pg_temp.zv_u(8), 'zv-8@example.invalid', '{"timezone":"UTC"}'), (pg_temp.zv_u(9), 'zv-9@example.invalid', '{"timezone":"Europe/London"}'),
  (pg_temp.zv_u(11), 'zv-11@example.invalid', '{"timezone":"America/New_York"}'), (pg_temp.zv_u(12), 'zv-12@example.invalid', '{"timezone":"Europe/London"}'),
  (pg_temp.zv_u(13), 'zv-13@example.invalid', '{"timezone":"America/New_York"}'), (pg_temp.zv_u(14), 'zv-14@example.invalid', '{"timezone":"Europe/London"}');
update public.profiles set onboarded_at = now(), age_confirmed_at = now() where onboarded_at is null;
-- a circle whose first date is D, owned by the first listed user, frozen as of p_at
create function pg_temp.zv_circle(p_n int, p_date date, p_at timestamptz, p_users int[]) returns void language plpgsql as $f$
declare u int;
begin
  insert into public.circles (id, name, owner_id, current_photo_limit, frozen_through_date) values (pg_temp.zv_k(p_n), 'zt' || p_n, pg_temp.zv_u(p_users[1]), 4, p_date - 1);
  insert into public.circle_photo_limits (circle_id, effective_from_date, photo_limit, set_by) values (pg_temp.zv_k(p_n), p_date - 1, 4, pg_temp.zv_u(p_users[1]));
  foreach u in array p_users loop
    insert into public.circle_memberships (circle_id, user_id, role, first_eligible_date)
      values (pg_temp.zv_k(p_n), pg_temp.zv_u(u), case when u = p_users[1] then 'owner' else 'member' end, p_date);
  end loop;
  perform private.ensure_frozen_as_of(pg_temp.zv_k(p_n), p_at);
  -- migration 19: new windows are strict sections; this file proves the LEGACY capture-window rules (windows without active_opens_at)
  update public.member_day_windows set active_opens_at = null where story_id in (select id from public.daily_stories where circle_id = pg_temp.zv_k(p_n));
end $f$;
select pg_temp.zv_circle(1, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[1, 2, 3]);                 -- KA: UTC, New York, London
select pg_temp.zv_circle(2, date '2026-03-08', timestamptz '2026-03-08 12:00:00+00', array[11]);                    -- New York spring-forward day
select pg_temp.zv_circle(3, date '2026-11-01', timestamptz '2026-11-01 18:00:00+00', array[13]);                    -- New York fall-back day
select pg_temp.zv_circle(4, date '2026-03-29', timestamptz '2026-03-29 12:00:00+00', array[12]);                    -- London spring-forward day
select pg_temp.zv_circle(5, date '2026-10-25', timestamptz '2026-10-25 12:00:00+00', array[14]);                    -- London fall-back day
select pg_temp.zv_circle(6, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[7]);                     -- traveller: London window
update public.profiles set timezone = 'Asia/Tokyo' where id = pg_temp.zv_u(7);                                       -- the profile zone changes AFTER the freeze
select pg_temp.zv_circle(7, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[9]);                     -- two circles, one user: London window ...
update public.profiles set timezone = 'Pacific/Auckland' where id = pg_temp.zv_u(9);
select pg_temp.zv_circle(8, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[9]);                     -- ... and an Auckland window
insert into auth.users (id, email, raw_user_meta_data) values
  (pg_temp.zv_u(15), 'zv-15@example.invalid', '{"timezone":"Australia/Lord_Howe"}'), (pg_temp.zv_u(16), 'zv-16@example.invalid', '{"timezone":"Australia/Lord_Howe"}'),
  (pg_temp.zv_u(17), 'zv-17@example.invalid', '{"timezone":"Africa/Casablanca"}'), (pg_temp.zv_u(18), 'zv-18@example.invalid', '{"timezone":"Africa/Casablanca"}'),
  (pg_temp.zv_u(19), 'zv-19@example.invalid', '{"timezone":"Asia/Kolkata"}'), (pg_temp.zv_u(20), 'zv-20@example.invalid', '{"timezone":"Asia/Kathmandu"}');
update public.profiles set onboarded_at = now(), age_confirmed_at = now() where onboarded_at is null;
select pg_temp.zv_circle(11, date '2026-10-04', timestamptz '2026-10-04 06:00:00+00', array[15]);                  -- Lord Howe spring-forward (30-minute shift)
select pg_temp.zv_circle(12, date '2026-04-05', timestamptz '2026-04-05 06:00:00+00', array[16]);                  -- Lord Howe fall-back
select pg_temp.zv_circle(13, date '2026-02-15', timestamptz '2026-02-15 12:00:00+00', array[17]);                  -- Casablanca: clocks go back for Ramadan
select pg_temp.zv_circle(14, date '2026-03-22', timestamptz '2026-03-22 12:00:00+00', array[18]);                  -- Casablanca: clocks go forward after Ramadan
select pg_temp.zv_circle(15, date '2026-06-15', timestamptz '2026-06-15 06:00:00+00', array[19]);                  -- Kolkata +05:30
select pg_temp.zv_circle(16, date '2026-06-15', timestamptz '2026-06-15 06:00:00+00', array[20]);                  -- Kathmandu +05:45
-- windows: u1 UTC 06-15 00:00Z..06-16 00:00Z; NOW = 06-15 12:00Z

-- ===== gallery photos taken today ============================================================================================
select matches(pg_temp.zv_b(1, 1, '2026-06-15 12:00:00+00', 1, 'library', '2026-06-15 10:00:00', 0), '^[0-9a-f-]{36}\|pending$', '1 a library photo with local time and offset taken today is accepted');
select is(pg_temp.zv_cap(1), '06-15 10:00:00|library_exif_offset', '2 the validated instant and source are stored on the pending row');
select pg_temp.zv_clear(1);
select is(pg_temp.zv_b(1, 2, '2026-06-15 12:00:00+00', 1, 'library', '2026-06-15 10:00:00') ~ '\|pending$', true, '3 a zone-less local time resolves in the window''s frozen zone');
select is(pg_temp.zv_cap(2), '06-15 10:00:00|library_exif_local', '4 and is recorded as library_exif_local');
select pg_temp.zv_clear(1);
select is(pg_temp.zv_b(1, 3, '2026-06-15 12:00:00+00', 1, 'library', '2026-06-15 11:00:00', 60) ~ '\|pending$' and pg_temp.zv_cap(3) = '06-15 10:00:00|library_exif_offset', true, '5 a local time with a +60 minute offset is converted to the instant (11:00 +01:00 = 10:00Z)');
select pg_temp.zv_clear(1);
select is(pg_temp.zv_b(1, 4, '2026-06-15 12:00:00+00', 1, 'library', '2026-06-14 10:00:00', 0), 'ERR P0001 capture_outside_window', '6 yesterday is rejected');
select is(pg_temp.zv_b(1, 5, '2026-06-15 12:00:00+00', 1, 'library', '2026-06-14 23:59:59', 0), 'ERR P0001 capture_outside_window', '7 one second before the window opens is rejected');
select is(pg_temp.zv_b(1, 6, '2026-06-15 12:00:00+00', 1, 'library', '2026-06-15 00:00:00', 0) ~ '\|pending$', true, '8 exactly at opens_at is accepted');
select pg_temp.zv_clear(1);
select is(pg_temp.zv_b(1, 7, '2026-06-15 23:59:30+00', 1, 'library', '2026-06-16 00:00:00', 0), 'ERR P0001 capture_outside_window', '9 exactly at closes_at is rejected (the window is half-open)');
select is(pg_temp.zv_b(1, 8, '2026-06-15 23:59:30+00', 1, 'library', '2026-06-15 23:59:59', 0) ~ '\|pending$', true, '10 one second before closes_at is accepted');
select pg_temp.zv_clear(1);
select is(pg_temp.zv_b(1, 9, '2026-06-15 12:00:00+00', 1, 'library', '2026-06-15 12:02:01', 0), 'ERR P0001 capture_in_future', '11 a capture time beyond the 2-minute skew is rejected');
select is(pg_temp.zv_b(1, 10, '2026-06-15 12:00:00+00', 1, 'library', '2026-06-15 12:02:00', 0) ~ '\|pending$', true, '12 exactly now plus the skew is accepted');
select pg_temp.zv_clear(1);

-- ===== missing, malformed, bad source ================================================================================================
select is(pg_temp.zv_b(1, 11, '2026-06-15 12:00:00+00', 1, 'library'), 'ERR 22023 capture_time_missing', '13 a library photo without any capture time is rejected');
select is(pg_temp.zv_b(1, 12, '2026-06-15 12:00:00+00', 1, 'library', null, 0), 'ERR 22023 capture_time_missing', '14 an offset without a local time counts as missing');
select is(pg_temp.zv_b(1, 13, '2026-06-15 12:00:00+00', 1, 'library', '2026-06-15 10:00:00', 841) || '|' || pg_temp.zv_b(1, 14, '2026-06-15 12:00:00+00', 1, 'library', '2026-06-15 10:00:00', -855)
          || '|' || pg_temp.zv_b(1, 15, '2026-06-15 12:00:00+00', 1, 'library', '2026-06-15 10:00:00', 7), 'ERR 22023 capture_time_invalid|ERR 22023 capture_time_invalid|ERR 22023 capture_time_invalid',
          '15 an offset beyond +-840 minutes or not a multiple of 15 is invalid');
select is(pg_temp.zv_b(1, 16, '2026-06-15 12:00:00+00', 1, 'library', 'infinity', 0) || '|' || pg_temp.zv_b(1, 17, '2026-06-15 12:00:00+00', 1, 'library', '-infinity'),
          'ERR 22023 capture_time_invalid|ERR 22023 capture_time_invalid', '16 an infinite local time is invalid');
select is(pg_temp.zv_b(1, 18, '2026-06-15 12:00:00+00', 1, 'screenshot') || '|' || pg_temp.zv_b(1, 19, '2026-06-15 12:00:00+00', 1, null),
          'ERR 22023 invalid_capture_source|ERR 22023 invalid_capture_source', '17 only camera and library are valid sources');
select is((select count(*) from public.daily_posts where user_id = pg_temp.zv_u(1)), 0::bigint, '18 none of the rejected calls created a row');
create temp table zv_s as select pg_temp.zv_b(1, 20, '2026-06-15 12:00:00+00', 1) as v;
select is((select v ~ '\|pending$' from zv_s) and (select slot from public.daily_posts where request_id = pg_temp.zv_r(20)) = 1, true, '19 and none consumed a slot (the next begin gets slot 1)');
select is(pg_temp.zv_cap(20), '06-15 12:00:00|camera_server', '20 a camera capture is the server time read under the locks');
select pg_temp.zv_clear(1);
select is(pg_temp.zv_b(1, 21, '2026-06-15 12:00:00+00', 1, 'camera', '2020-01-01 00:00:00', 7) ~ '\|pending$' and pg_temp.zv_cap(21) = '06-15 12:00:00|camera_server', true, '21 a camera capture ignores any declared old timestamp or offset');
select pg_temp.zv_clear(1);

select private.ensure_frozen_as_of(pg_temp.zv_k(1), timestamptz '2026-06-15 23:30:00+00');
update public.member_day_windows set active_opens_at = null where story_id in (select id from public.daily_stories where circle_id = pg_temp.zv_k(1));   -- legacy rules (migration 19)
-- ===== midnight boundary in two zones ==============================================================================================
select is(pg_temp.zv_b(1, 30, '2026-06-15 23:30:00+00', 1, 'library', '2026-06-15 23:10:00', 0) ~ '\|pending$' and pg_temp.zv_b(3, 31, '2026-06-15 23:30:00+00', 1, 'library', '2026-06-15 23:10:00', 0) ~ '\|pending$', true,
          '22 23:10Z is today for a UTC member and for a London member whose window opened at 23:00Z');
select pg_temp.zv_clear(1); select pg_temp.zv_clear(3);
select is(pg_temp.zv_b(1, 32, '2026-06-15 23:30:00+00', 1, 'library', '2026-06-15 22:50:00', 0) ~ '\|pending$', true, '23 22:50Z is still today for the UTC member');
select is(pg_temp.zv_b(3, 33, '2026-06-15 23:30:00+00', 1, 'library', '2026-06-15 22:50:00', 0), 'ERR P0001 capture_outside_window', '24 and is yesterday for the London member (new window opened at 23:00Z)');
select pg_temp.zv_clear(1); select pg_temp.zv_clear(3);

-- ===== DST: gap and fold, zone-less local times ===================================================================================
select is(pg_temp.zv_b(11, 40, '2026-03-08 18:00:00+00', 2, 'library', '2026-03-08 02:30:00'), 'ERR 22023 capture_time_ambiguous', '25 New York: 02:30 on the spring-forward day does not exist (gap) and is refused');
select is(pg_temp.zv_b(11, 41, '2026-03-08 18:00:00+00', 2, 'library', '2026-03-08 01:30:00') ~ '\|pending$' and pg_temp.zv_cap(41) = '03-08 06:30:00|library_exif_local', true, '26 New York: 01:30 is unambiguous (EST, 06:30Z)');
select is(pg_temp.zv_b(11, 42, '2026-03-08 18:00:00+00', 2, 'library', '2026-03-08 03:30:00') ~ '\|pending$' and pg_temp.zv_cap(42) = '03-08 07:30:00|library_exif_local', true, '27 New York: 03:30 is unambiguous (EDT, 07:30Z)');
select is(pg_temp.zv_b(13, 43, '2026-11-01 18:00:00+00', 3, 'library', '2026-11-01 01:30:00'), 'ERR 22023 capture_time_ambiguous', '28 New York: 01:30 on the fall-back day exists twice (fold) and is refused');
select is(pg_temp.zv_b(13, 44, '2026-11-01 18:00:00+00', 3, 'library', '2026-11-01 01:30:00', -240) ~ '\|pending$' and pg_temp.zv_cap(44) = '11-01 05:30:00|library_exif_offset', true, '29 an explicit offset resolves the fold (-04:00 gives 05:30Z)');
select is(pg_temp.zv_b(13, 45, '2026-11-01 18:00:00+00', 3, 'library', '2026-11-01 01:30:00', -300) ~ '\|pending$' and pg_temp.zv_cap(45) = '11-01 06:30:00|library_exif_offset', true, '30 and the other occurrence (-05:00 gives 06:30Z)');
select is(pg_temp.zv_b(12, 46, '2026-03-29 12:00:00+00', 4, 'library', '2026-03-29 01:30:00'), 'ERR 22023 capture_time_ambiguous', '31 London: 01:30 on the spring-forward day does not exist (gap)');
select is(pg_temp.zv_b(12, 47, '2026-03-29 12:00:00+00', 4, 'library', '2026-03-29 02:30:00') ~ '\|pending$' and pg_temp.zv_cap(47) = '03-29 01:30:00|library_exif_local', true, '32 London: 02:30 is BST (01:30Z)');
select is(pg_temp.zv_b(14, 48, '2026-10-25 12:00:00+00', 5, 'library', '2026-10-25 01:30:00'), 'ERR 22023 capture_time_ambiguous', '33 London: 01:30 on the fall-back day exists twice (fold)');
select is(pg_temp.zv_b(14, 49, '2026-10-25 12:00:00+00', 5, 'library', '2026-10-25 00:30:00') ~ '\|pending$' and pg_temp.zv_cap(49) = '10-24 23:30:00|library_exif_local', true, '34 London: 00:30 is BST (23:30Z the day before, inside the window that opens at 23:00Z)');

-- ===== traveller and per-circle eligibility ==============================================================================================
select is(pg_temp.zv_b(7, 50, '2026-06-15 12:00:00+00', 6, 'library', '2026-06-15 10:00:00') ~ '\|pending$' and pg_temp.zv_cap(50) = '06-15 09:00:00|library_exif_local', true,
          '35 a traveller whose profile zone changed after the window froze is resolved in the FROZEN zone (London: 09:00Z, not Tokyo)');
select is(pg_temp.zv_b(9, 51, '2026-06-15 06:00:00+00', 7, 'library', '2026-06-14 20:00:00', 0), 'ERR P0001 capture_outside_window', '36 the same photo (20:00Z the day before) is rejected by the circle whose window froze in London (opens 23:00Z)');
select is(pg_temp.zv_b(9, 52, '2026-06-15 06:00:00+00', 8, 'library', '2026-06-14 20:00:00', 0) ~ '\|pending$', true, '37 and accepted by the circle whose window froze in Auckland (opened 12:00Z): eligibility is per destination circle');

-- ===== text format of the zone-less local time (M1) ============================================================================
create function pg_temp.zv_invalid(p_values text[]) returns bigint language sql as $$
  select count(*) from unnest(p_values) v where pg_temp.zv_b(1, 90, '2026-06-15 12:00:00+00', 1, 'library', v, 0) = 'ERR 22023 capture_time_invalid' $$;
select is(pg_temp.zv_invalid(array['2026-06-15T10:00:00Z', '2026-06-15 10:00:00+05:30', '2026-06-15 10:00:00 UTC', '2026-06-15 10:00:00-08', '2026-06-15 10:00:00z']), 5::bigint, '72 a trailing Z, an offset or a zone name on the local time is refused (it would otherwise be silently dropped)');
select is(pg_temp.zv_invalid(array['now', 'today', 'yesterday', 'tomorrow', 'epoch', 'allballs', 'infinity', '-infinity']), 8::bigint, '73 the keywords now, today, yesterday, tomorrow, epoch and infinity are refused');
select is(pg_temp.zv_invalid(array['2026-06-15', '2026-06-15 10:00', '2026-06-15t10:00:00', ' 2026-06-15 10:00:00', '2026-06-15 10:00:00 ', '15/06/2026 10:00:00', '2026-06-15 10:00:00.',
                                   '2026-06-15 24:00:00', '2026-02-30 10:00:00', '2026-06-15 10:60:00', '', '2026-6-15 10:00:00', '20260615T100000']), 13::bigint,
          '74 other formats, a missing seconds part, impossible dates or times (24:00, Feb 30, minute 60) and the empty string are refused');
select is(pg_temp.zv_invalid(array['2026-06-15 10:00:00.1234567', '2026-06-15 10:00:00.12345678']), 2::bigint, '75 a fraction of seven or more digits is refused');
create temp table zv_f1 as select pg_temp.zv_b(1, 91, '2026-06-15 12:00:00+00', 1, 'library', '2026-06-15T10:00:00.123456', 0) as v;
select is((select v from zv_f1) ~ '\|pending$'
          and (select captured_at = timestamptz '2026-06-15 10:00:00.123456+00' from public.daily_posts where request_id = pg_temp.zv_r(91)), true, '76 a six-digit fraction with a T separator is accepted and kept to the microsecond');
create temp table zv_f2 as select pg_temp.zv_b(1, 92, '2026-06-15 12:00:00+00', 1, 'library', '2026-06-15 10:00:00.5') as v;
select is((select v from zv_f2) ~ '\|pending$'
          and (select captured_at = timestamptz '2026-06-15 10:00:00.5+00' from public.daily_posts where request_id = pg_temp.zv_r(92)), true, '77 a one-digit fraction in the zone-less form is accepted');
select pg_temp.zv_clear(1);
select is(pg_temp.zv_b(1, 93, '2026-06-15 12:00:00+00', 1, 'library', '2026-06-14 23:59:59.999999', 0), 'ERR P0001 capture_outside_window', '78 one microsecond before the window opens is rejected');
select is(pg_temp.zv_b(1, 94, '2026-06-15 12:00:00+00', 1, 'library', '2026-06-15 00:00:00.000000', 0) ~ '\|pending$', true, '79 and exactly at opens_at with an explicit zero fraction is accepted');
select pg_temp.zv_clear(1);
select is(pg_temp.zv_b(1, 95, '2026-06-15 23:59:30+00', 1, 'library', '2026-06-15 23:59:59.999999', 0) ~ '\|pending$', true, '80 one microsecond before closes_at is accepted');
select pg_temp.zv_clear(1);

-- ===== DST edge zones and fractional-hour offsets ==============================================================================================
select is(pg_temp.zv_b(15, 100, '2026-10-04 06:00:00+00', 11, 'library', '2026-10-04 02:15:00'), 'ERR 22023 capture_time_ambiguous', '81 Lord Howe (30-minute DST): 02:15 on the spring-forward day does not exist (02:00 jumps to 02:30)');
select is(pg_temp.zv_b(15, 101, '2026-10-04 06:00:00+00', 11, 'library', '2026-10-04 02:45:00') ~ '\|pending$' and pg_temp.zv_cap(101) = '10-03 15:45:00|library_exif_local', true, '82 Lord Howe: 02:45 is +11:00 (15:45Z the day before)');
select is(pg_temp.zv_b(15, 102, '2026-10-04 06:00:00+00', 11, 'library', '2026-10-04 01:45:00') ~ '\|pending$' and pg_temp.zv_cap(102) = '10-03 15:15:00|library_exif_local', true, '83 Lord Howe: 01:45 is +10:30 (15:15Z)');
select is(pg_temp.zv_b(16, 103, '2026-04-05 06:00:00+00', 12, 'library', '2026-04-05 01:45:00'), 'ERR 22023 capture_time_ambiguous', '84 Lord Howe: 01:45 on the fall-back day exists twice (01:30 to 02:00 repeats)');
select is(pg_temp.zv_b(16, 104, '2026-04-05 06:00:00+00', 12, 'library', '2026-04-05 00:45:00') ~ '\|pending$' and pg_temp.zv_cap(104) = '04-04 13:45:00|library_exif_local', true, '85 Lord Howe: 00:45 is before the fold (+11:00, 13:45Z the day before)');
select is(pg_temp.zv_b(16, 105, '2026-04-05 06:00:00+00', 12, 'library', '2026-04-05 02:15:00') ~ '\|pending$' and pg_temp.zv_cap(105) = '04-04 15:45:00|library_exif_local', true, '86 Lord Howe: 02:15 is after the fold (+10:30, 15:45Z)');
select is(pg_temp.zv_b(17, 106, '2026-02-15 12:00:00+00', 13, 'library', '2026-02-15 02:30:00'), 'ERR 22023 capture_time_ambiguous', '87 Casablanca (clocks go back for Ramadan): 02:30 on 15 February exists twice');
select is(pg_temp.zv_b(17, 107, '2026-02-15 12:00:00+00', 13, 'library', '2026-02-15 01:30:00') ~ '\|pending$' and pg_temp.zv_cap(107) = '02-15 00:30:00|library_exif_local', true, '88 Casablanca: 01:30 is unambiguous (+01:00)');
select is(pg_temp.zv_b(18, 108, '2026-03-22 12:00:00+00', 14, 'library', '2026-03-22 02:30:00'), 'ERR 22023 capture_time_ambiguous', '89 Casablanca (clocks go forward after Ramadan): 02:30 on 22 March does not exist');
select is(pg_temp.zv_b(18, 109, '2026-03-22 12:00:00+00', 14, 'library', '2026-03-22 03:30:00') ~ '\|pending$' and pg_temp.zv_cap(109) = '03-22 02:30:00|library_exif_local'
          and pg_temp.zv_b(18, 110, '2026-03-22 12:00:00+00', 14, 'library', '2026-03-22 01:30:00') ~ '\|pending$' and pg_temp.zv_cap(110) = '03-22 01:30:00|library_exif_local', true, '90 Casablanca: 01:30 (+00:00) and 03:30 (+01:00) resolve');
select is(pg_temp.zv_b(19, 111, '2026-06-15 06:00:00+00', 15, 'library', '2026-06-15 10:00:00') ~ '\|pending$' and pg_temp.zv_cap(111) = '06-15 04:30:00|library_exif_local', true, '91 Kolkata (+05:30): a zone-less 10:00 is 04:30Z');
select is(pg_temp.zv_b(19, 112, '2026-06-15 06:00:00+00', 15, 'library', '2026-06-15 10:00:00', 330) ~ '\|pending$' and pg_temp.zv_cap(112) = '06-15 04:30:00|library_exif_offset', true, '92 and so is 10:00 with an explicit +330 minute offset');
select is(pg_temp.zv_b(20, 113, '2026-06-15 06:00:00+00', 16, 'library', '2026-06-15 10:00:00') ~ '\|pending$' and pg_temp.zv_cap(113) = '06-15 04:15:00|library_exif_local', true, '93 Kathmandu (+05:45): a zone-less 10:00 is 04:15Z');
select is(pg_temp.zv_b(20, 114, '2026-06-15 06:00:00+00', 16, 'library', '2026-06-15 10:00:00', 345) ~ '\|pending$' and pg_temp.zv_cap(114) = '06-15 04:15:00|library_exif_offset', true, '94 and so is 10:00 with an explicit +345 minute offset (a multiple of 15)');

-- ===== idempotency over the capture inputs ===========================================================================================
select pg_temp.zv_clear(1);
create temp table zv_i as select pg_temp.zv_b(1, 60, '2026-06-15 12:00:00+00', 1, 'library', '2026-06-15 10:00:00', 0) as v;
select is(pg_temp.zv_b(1, 60, '2026-06-15 12:01:00+00', 1, 'library', '2026-06-15 10:00:00', 0), (select v from zv_i), '38 a retry with the same capture inputs returns the same post');
select is(pg_temp.zv_b(1, 60, '2026-06-15 12:01:00+00', 1, 'library', '2026-06-15 10:01:00', 0), 'ERR P0001 idempotency_conflict', '39 a retry with a different capture time is a conflict (the stored value is never silently kept)');
select is(pg_temp.zv_b(1, 60, '2026-06-15 12:01:00+00', 1, 'camera'), 'ERR P0001 idempotency_conflict', '40 a retry that switches from library to camera is a conflict');
create temp table zv_i2 as select pg_temp.zv_b(1, 61, '2026-06-15 12:00:00+00', 1) as v;
select is(pg_temp.zv_b(1, 61, '2026-06-15 12:05:00+00', 1, 'camera', '2020-01-01 00:00:00'), (select v from zv_i2), '41 a camera retry later returns the same post (the server time is not re-read, declared times are ignored)');
select is(pg_temp.zv_b(1, 61, '2026-06-15 12:05:00+00', 1, 'library', '2026-06-15 10:00:00', 0), 'ERR P0001 idempotency_conflict', '42 a retry that switches from camera to library is a conflict');
select pg_temp.zv_clear(1);

-- ===== commit uses the stored time =========================================================================================================
create temp table zv_c as select pg_temp.zv_b(1, 70, '2026-06-15 12:00:00+00', 1, 'library', '2026-06-15 09:00:00', 0) as v;
select pg_temp.zv_objs(pg_temp.zv_post((select v from zv_c)));
select is(pg_temp.zv_commit(1, pg_temp.zv_post((select v from zv_c)), '2026-06-15 12:10:00+00', 'hello'), 'ready', '43 commit succeeds without any client time');
select is(pg_temp.zv_cap(70) || '|' || (select to_char(committed_at at time zone 'UTC', 'HH24:MI') from public.daily_posts where request_id = pg_temp.zv_r(70)), '06-15 09:00:00|library_exif_offset|12:10', '44 the stored capture time and source are kept, the commit time is separate');
select pg_temp.zv_clear(1);
create temp table zv_cc as select pg_temp.zv_b(1, 71, '2026-06-15 12:00:00+00', 1) as v;
select pg_temp.zv_objs(pg_temp.zv_post((select v from zv_cc)));
select is(pg_temp.zv_commit(1, pg_temp.zv_post((select v from zv_cc)), '2026-06-15 12:01:00+00', repeat(E'\U0001F600', 100)), 'ready', '45 a caption of exactly 100 emoji (100 code points, 400 bytes) is accepted');
select is((select char_length(caption) from public.daily_posts where request_id = pg_temp.zv_r(71)), 100, '46 and stored whole');
select pg_temp.zv_clear(1);
create temp table zv_cd as select pg_temp.zv_b(1, 72, '2026-06-15 12:00:00+00', 1) as v;
select pg_temp.zv_objs(pg_temp.zv_post((select v from zv_cd)));
select is(pg_temp.zv_commit(1, pg_temp.zv_post((select v from zv_cd)), '2026-06-15 12:01:00+00', repeat(E'\U0001F600', 101)), 'ERR 22023 invalid_caption', '47 101 code points are refused');
select is(pg_temp.zv_commit(1, pg_temp.zv_post((select v from zv_cd)), '2026-06-15 12:02:00+00', E'  line one\nline two  '), 'ready', '48 a caption with a newline is accepted');
select is((select caption from public.daily_posts where request_id = pg_temp.zv_r(72)), E'line one\nline two', '49 only spaces are trimmed; the newline is kept');
select pg_temp.zv_clear(1);

-- ===== the old overloads are gone, grants ===========================================================================================
select is((select count(*) from pg_proc p where p.pronamespace in ('public'::regnamespace, 'private'::regnamespace) and p.proname in ('begin_submission', 'api_begin_submission', 'begin_submission_core', 'commit_submission', 'api_commit_submission', 'commit_submission_core')), 6::bigint,
          '50 exactly one overload of each begin and commit function remains (public, api, core)');
select is(to_regprocedure('public.begin_submission(uuid,uuid,uuid)')::text || to_regprocedure('public.commit_submission(uuid,integer,integer,timestamptz,text)')::text
          || to_regprocedure('private.begin_submission_core(uuid,timestamptz,uuid,uuid,uuid)')::text || to_regprocedure('private.commit_submission_core(uuid,timestamptz,uuid,integer,integer,timestamptz,text)')::text, null, '51 the old signatures no longer exist');
select is((select string_agg(r || ':' || (select count(*) from unnest(array[
              'public.begin_submission(uuid,uuid,uuid,text,text,integer,smallint,date)', 'public.commit_submission(uuid,integer,integer,text)', 'public.get_submission_state(uuid)', 'public.list_my_contributions(date,integer,timestamptz,uuid)',
              'private.api_begin_submission(uuid,uuid,uuid,text,text,integer,smallint,date)', 'private.api_commit_submission(uuid,integer,integer,text)', 'private.api_get_submission_state(uuid)', 'private.api_list_my_contributions(date,integer,timestamptz,uuid)',
              'private.begin_submission_core(uuid,timestamptz,uuid,uuid,uuid,text,text,integer,smallint,date)', 'private.commit_submission_core(uuid,timestamptz,uuid,integer,integer,text)', 'private.list_my_contributions_core(uuid,timestamptz,date,integer,timestamptz,uuid)'
            ]) f where has_function_privilege(r, f::regprocedure, 'execute'))::text, ',' order by r) from unnest(array['anon', 'authenticated', 'service_role']) r),
          'anon:0,authenticated:8,service_role:0', '52 authenticated executes the eight public and api functions; anon, service_role and everyone for the cores: none');
select is((select string_agg(p.proname || ':' || p.prosecdef::text, ',' order by p.proname) from pg_proc p where p.oid in (
            'public.begin_submission(uuid,uuid,uuid,text,text,integer,smallint,date)'::regprocedure, 'public.commit_submission(uuid,integer,integer,text)'::regprocedure,
            'public.get_submission_state(uuid)'::regprocedure, 'public.list_my_contributions(date,integer,timestamptz,uuid)'::regprocedure)),
          'begin_submission:false,commit_submission:false,get_submission_state:false,list_my_contributions:false', '53 the public functions are security invoker');

-- ===== direct API call (real clock, role authenticated) ==============================================================================
create temp table zv_circ as select pg_temp.zv_as(5, $$select public.create_circle('ZT')::text$$) as circle;
update public.member_day_windows set active_opens_at = null where story_id in (select id from public.daily_stories where circle_id = (select circle::uuid from zv_circ));   -- legacy rules: real clock
select is(pg_temp.zv_as(5, format($$select (select post_id from public.begin_submission(%L::uuid, %L::uuid, null, 'library', '2020-01-01 10:00:00', 0))::text$$, (select circle from zv_circ), pg_temp.zv_r(80))),
          'ERR P0001 capture_outside_window', '54 a direct API call declaring an old library timestamp is rejected');
select is((select count(*) from public.daily_posts where user_id = pg_temp.zv_u(5)), 0::bigint, '55 and leaves no row behind');
create temp table zv_pub as select pg_temp.zv_as(5, format($$select (select status from public.begin_submission(%L::uuid, %L::uuid))::text$$, (select circle from zv_circ), pg_temp.zv_r(81))) as v;
select is((select v from zv_pub) = 'pending' and (select slot from public.daily_posts where request_id = pg_temp.zv_r(81)) = 1 and pg_temp.zv_cap(81) like '%|camera_server', true, '56 the next camera begin through the public RPC takes slot 1 and records camera_server');
select is(pg_temp.zv_as(5, format($$select status || ',' || captured_at_source from public.get_submission_state(%L::uuid)$$, pg_temp.zv_r(81))), 'pending,camera_server', '57 get_submission_state returns the caller''s post for the request');
select is(pg_temp.zv_as(8, format($$select count(*)::text from public.get_submission_state(%L::uuid)$$, pg_temp.zv_r(81))) || ',' || pg_temp.zv_as(5, format($$select count(*)::text from public.get_submission_state(%L::uuid)$$, pg_temp.zv_r(999))), '0,0',
          '58 another user''s request and an unknown request return no row');
select is(has_function_privilege('anon', 'public.get_submission_state(uuid)', 'execute')::text || ',' || has_function_privilege('anon', 'public.list_my_contributions(date,integer,timestamptz,uuid)', 'execute')::text, 'false,false', '59 anon cannot call the new read RPCs');

-- ===== list_my_contributions =======================================================================================================
select pg_temp.zv_circle(10, date '2026-06-13', timestamptz '2026-06-17 12:00:00+00', array[6, 8]);
create function pg_temp.zv_ready(p_n int, p_user int, p_date date, p_status text, p_slot int, p_committed text) returns void language plpgsql as $f$
declare v_paths record; v_id uuid := ('00000000-0000-4000-8000-00000242' || lpad(to_hex(p_n), 4, '0'))::uuid;
begin
  select * into v_paths from private.post_paths(pg_temp.zv_k(10), p_date, pg_temp.zv_u(p_user), v_id);
  insert into public.daily_posts (id, circle_id, user_id, story_id, local_date, slot, status, request_id, display_path, thumb_path, committed_at, width, height, captured_at, expires_at, caption)
  values (v_id, pg_temp.zv_k(10), pg_temp.zv_u(p_user), (select id from public.daily_stories where circle_id = pg_temp.zv_k(10) and local_date = p_date), p_date,
          p_slot, p_status, gen_random_uuid(), v_paths.display_path, v_paths.thumb_path,
          case when p_status = 'ready' then p_committed::timestamptz end, case when p_status = 'ready' then 1080 end, case when p_status = 'ready' then 1440 end,
          case when p_status = 'ready' then p_committed::timestamptz end, case when p_status = 'pending' then now() + interval '1 day' end, 'c' || p_n);
end $f$;
select pg_temp.zv_ready(1, 6, date '2026-06-13', 'ready', 1, '2026-06-13 09:00:00+00');
select pg_temp.zv_ready(2, 6, date '2026-06-13', 'ready', 2, '2026-06-13 10:00:00+00');
select pg_temp.zv_ready(3, 6, date '2026-06-14', 'ready', 1, '2026-06-14 09:00:00+00');
select pg_temp.zv_ready(4, 6, date '2026-06-16', 'ready', 1, '2026-06-16 09:00:00+00');
select pg_temp.zv_ready(5, 6, date '2026-06-17', 'ready', 1, '2026-06-17 09:00:00+00');
select pg_temp.zv_ready(6, 6, date '2026-06-17', 'pending', 2, null);
select pg_temp.zv_ready(7, 6, date '2026-06-14', 'expired', null, null);
select pg_temp.zv_ready(8, 6, date '2026-06-14', 'deleted', null, null);
select pg_temp.zv_ready(9, 8, date '2026-06-17', 'ready', 1, '2026-06-17 08:00:00+00');
select pg_temp.zv_ready(10, 8, date '2026-06-16', 'ready', 1, '2026-06-16 08:30:00+00');
select pg_temp.zv_ready(11, 8, date '2026-06-16', 'ready', 2, '2026-06-16 08:30:00+00');
select pg_temp.zv_ready(12, 8, date '2026-06-16', 'ready', 3, '2026-06-16 08:30:00+00');
create function pg_temp.zv_list(p_u int, p_asof timestamptz, p_date date default null, p_limit int default 30, p_before timestamptz default null, p_id uuid default null) returns text language sql as $$
  select coalesce(string_agg(right(post_id::text, 1) || ':' || local_date::text || ':' || can_remove::text || ':' || can_replace::text, ',' order by local_date desc, committed_at desc), 'none')
    from private.list_my_contributions_core(pg_temp.zv_u(p_u), p_asof, p_date, p_limit, p_before, p_id) $$;
select is((select count(*) from public.daily_posts where user_id = pg_temp.zv_u(6) and status <> 'ready'), 3::bigint, '60 setup: the caller also has a pending, an expired and a deleted post');
select is((select string_agg(local_date::text || '/' || right(post_id::text, 1), ',') from private.list_my_contributions_core(pg_temp.zv_u(6), '2026-06-17 12:00:00+00', null, 50, null, null)),
          '2026-06-17/5,2026-06-16/4,2026-06-14/3,2026-06-13/2,2026-06-13/1', '61 own ready posts from older days, newest first (same day: latest commit first); pending, expired and deleted excluded');
select is(pg_temp.zv_list(6, '2026-06-17 12:00:00+00'), '5:2026-06-17:true:true,4:2026-06-16:false:false,3:2026-06-14:false:false,2:2026-06-13:false:false,1:2026-06-13:false:false',
          '62 can_remove and can_replace are true only while the member-day window is open');
select is(pg_temp.zv_list(6, '2026-06-18 00:00:00+00') like '5:2026-06-17:false:false%', true, '63 at the closing instant of the day they turn false');
create temp table zv_pg as select * from private.list_my_contributions_core(pg_temp.zv_u(6), '2026-06-17 12:00:00+00', null, 2, null, null);
select is((select string_agg(local_date::text, ',' order by local_date desc) from zv_pg), '2026-06-17,2026-06-16', '64 the first page holds the two newest');
create temp table zv_pg2 as select * from private.list_my_contributions_core(pg_temp.zv_u(6), '2026-06-17 12:00:00+00', (select local_date from zv_pg order by local_date, committed_at, post_id limit 1), 2, (select committed_at from zv_pg order by local_date, committed_at, post_id limit 1), (select post_id from zv_pg order by local_date, committed_at, post_id limit 1));
create temp table zv_pg3 as select * from private.list_my_contributions_core(pg_temp.zv_u(6), '2026-06-17 12:00:00+00', (select local_date from zv_pg2 order by local_date, committed_at, post_id limit 1), 2, (select committed_at from zv_pg2 order by local_date, committed_at, post_id limit 1), (select post_id from zv_pg2 order by local_date, committed_at, post_id limit 1));
select is((select string_agg(right(post_id::text, 1), ',' order by local_date desc, committed_at desc) from zv_pg2) || '|' || (select string_agg(right(post_id::text, 1), ',') from zv_pg3), '3,2|1', '65 the keyset cursor (date, committed_at) continues exactly where the page ended');
select is((select count(distinct post_id) from (select post_id from zv_pg union all select post_id from zv_pg2 union all select post_id from zv_pg3) x), 5::bigint, '66 pages never overlap or skip a row');
select is((select count(*) from private.list_my_contributions_core(pg_temp.zv_u(6), '2026-06-17 12:00:00+00', null, 0, null, null))::text || ',' || (select count(*) from private.list_my_contributions_core(pg_temp.zv_u(6), '2026-06-17 12:00:00+00', null, 1000, null, null))::text
          || ',' || (select count(*) from private.list_my_contributions_core(pg_temp.zv_u(6), '2026-06-17 12:00:00+00', null, null, null, null))::text, '1,5,5', '67 the limit is clamped to 1..50 (null means 30)');
select is(pg_temp.zv_as(8, $$select count(*)::text from public.list_my_contributions(null, 50, null)$$) || ',' || pg_temp.zv_as(2, $$select count(*)::text from public.list_my_contributions(null, 50, null)$$)
          || ',' || pg_temp.zv_as(6, $$select count(*)::text from public.list_my_contributions(null, 50, null)$$), '4,0,5', '68 through the public wrapper each user sees only their own posts (a stranger sees none)');
create function pg_temp.zv_pages(p_u int, p_size int) returns text language plpgsql as $f$
declare r record; v_out text := ''; v_date date; v_c timestamptz; v_id uuid; v_page text; v_n int;
begin
  loop
    v_page := ''; v_n := 0;
    for r in select * from private.list_my_contributions_core(pg_temp.zv_u(p_u), '2026-06-17 12:00:00+00', v_date, p_size, v_c, v_id) loop
      v_page := v_page || case when v_n > 0 then ',' else '' end || right(r.post_id::text, 4);
      v_date := r.local_date; v_c := r.committed_at; v_id := r.post_id; v_n := v_n + 1;
    end loop;
    exit when v_n = 0;
    v_out := v_out || case when v_out <> '' then '|' else '' end || v_page;
  end loop;
  return v_out;
end $f$;
select is(pg_temp.zv_pages(8, 1), '0009|000c|000b|000a', '95 with three posts sharing one commit time the (date, committed_at, id) cursor pages one row at a time without skipping or repeating any');
select is(pg_temp.zv_pages(8, 2), '0009,000c|000b,000a', '96 and a page boundary inside the tied rows loses nothing');
select is(pg_temp.zv_try(format($$select count(*)::text from private.list_my_contributions_core(%L, '2026-06-17 12:00:00+00', date '2026-06-17', 5, null, null)$$, pg_temp.zv_u(8)))
          || '|' || pg_temp.zv_try(format($$select count(*)::text from private.list_my_contributions_core(%L, '2026-06-17 12:00:00+00', date '2026-06-17', 5, timestamptz '2026-06-17 08:00:00+00', null)$$, pg_temp.zv_u(8)))
          || '|' || pg_temp.zv_try(format($$select count(*)::text from private.list_my_contributions_core(%L, '2026-06-17 12:00:00+00', null, 5, null, gen_random_uuid())$$, pg_temp.zv_u(8))),
          'ERR 22023 invalid_request|ERR 22023 invalid_request|ERR 22023 invalid_request', '97 a partial cursor (any of date, committed_at, id missing) is refused');
select is((select string_agg(distinct coalesce(circle_name, 'NULL'), ',') from private.list_my_contributions_core(pg_temp.zv_u(6), '2026-06-17 12:00:00+00', null, 50, null, null)), 'zt10', '98 a current member sees the circle name');
update public.circle_memberships set left_at = now(), left_reason = 'left' where circle_id = pg_temp.zv_k(10) and user_id = pg_temp.zv_u(6);
select is(pg_temp.zv_list(6, '2026-06-17 12:00:00+00'), '5:2026-06-17:false:false,4:2026-06-16:false:false,3:2026-06-14:false:false,2:2026-06-13:false:false,1:2026-06-13:false:false',
          '69 a former member still sees their retained posts but can neither remove nor replace');
select is((select string_agg(distinct coalesce(circle_name, 'NULL'), ',') from private.list_my_contributions_core(pg_temp.zv_u(6), '2026-06-17 12:00:00+00', null, 50, null, null)), 'NULL', '99 a former or removed member gets no circle name (the posts stay listed)');
update public.profiles set deletion_requested_at = now() where id = pg_temp.zv_u(8);
select is(pg_temp.zv_list(8, '2026-06-17 12:00:00+00'), 'none', '70 an account with a deletion request lists nothing');
update public.profiles set deletion_requested_at = null where id = pg_temp.zv_u(8);
update public.circles set deleted_at = now() where id = pg_temp.zv_k(10);
select is(pg_temp.zv_list(6, '2026-06-17 12:00:00+00') || '|' || pg_temp.zv_list(8, '2026-06-17 12:00:00+00'), 'none|none', '71 posts of a soft-deleted circle are excluded');

select * from finish();
rollback;
