-- Sections are fixed LOCAL WALL-CLOCK slices of 06:00-24:00 in the member's own zone, all year, including the days a zone's clocks change.
-- Synthetic data, rolled back.
begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
do $lock$ begin perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('ourviyo_scheduler_tick')); end $lock$;
select plan(34);
update public.app_config set active_day_start = '06:00';

create function pg_temp.act(tz text, d date) returns timestamptz language sql as $$ select (d + time '06:00') at time zone tz $$;
-- the sections of tz on date d for n photos, as local wall-clock text: 'HH:MI-HH:MI ...'
create function pg_temp.sec(tz text, d date, n int, p_opens timestamptz default null) returns text language sql as $$
  select string_agg(to_char(e.starts_at at time zone tz, 'HH24:MI') || '-' || to_char(e.ends_at at time zone tz, 'HH24:MI'), ' ' order by e.k)
    from private.section_effective(pg_temp.act(tz, d), coalesce(p_opens, private.local_midnight(tz, d)), private.local_midnight(tz, d + 1), n, tz) e $$;
create function pg_temp.starts(tz text, d date, n int) returns text language sql as $$
  select string_agg(to_char(e.starts_at at time zone tz, 'HH24:MI'), ' ' order by e.k)
    from private.section_effective(pg_temp.act(tz, d), private.local_midnight(tz, d), private.local_midnight(tz, d + 1), n, tz) e $$;
create function pg_temp.contiguous(tz text, d date, n int) returns boolean language sql as $$
  with e as (select * from private.section_effective(pg_temp.act(tz, d), private.local_midnight(tz, d), private.local_midnight(tz, d + 1), n, tz))
  select count(*) = n and min(starts_at) = pg_temp.act(tz, d) and max(ends_at) = private.local_midnight(tz, d + 1)
         and not exists (select 1 from e a join e b on b.k = a.k + 1 where b.starts_at <> a.ends_at) from e $$;

-- 1-6: the same clock times for 6, 4 and 1 photos on an ordinary day in India, New York and California
select is(pg_temp.sec('Asia/Kolkata', date '2026-12-21', 6), '06:00-09:00 09:00-12:00 12:00-15:00 15:00-18:00 18:00-21:00 21:00-00:00', '1 India, 6 photos');
select is(pg_temp.sec('America/New_York', date '2026-12-21', 6), '06:00-09:00 09:00-12:00 12:00-15:00 15:00-18:00 18:00-21:00 21:00-00:00', '2 New York, 6 photos');
select is(pg_temp.sec('America/Los_Angeles', date '2026-12-21', 6), '06:00-09:00 09:00-12:00 12:00-15:00 15:00-18:00 18:00-21:00 21:00-00:00', '3 California, 6 photos');
select is(pg_temp.sec('America/Los_Angeles', date '2026-12-21', 4), '06:00-10:30 10:30-15:00 15:00-19:30 19:30-00:00', '4 California, 4 photos');
select is(pg_temp.sec('Asia/Kolkata', date '2026-12-21', 1), '06:00-00:00', '5 India, 1 photo');
select is(pg_temp.sec('America/Chicago', date '2026-12-21', 6), '06:00-09:00 09:00-12:00 12:00-15:00 15:00-18:00 18:00-21:00 21:00-00:00', '6 Chicago, 6 photos (the member who had 2 h 50 min sections)');

-- 7-12: United States and European transition days. The change is at 02:00 or 01:00, outside 06:00-24:00, so nothing moves.
select is(pg_temp.sec('America/New_York', date '2027-03-14', 6), '06:00-09:00 09:00-12:00 12:00-15:00 15:00-18:00 18:00-21:00 21:00-00:00', '7 New York, spring-forward day');
select is(pg_temp.sec('America/New_York', date '2026-11-01', 6), '06:00-09:00 09:00-12:00 12:00-15:00 15:00-18:00 18:00-21:00 21:00-00:00', '8 New York, fall-back day');
select is(pg_temp.sec('America/Los_Angeles', date '2027-03-14', 4), '06:00-10:30 10:30-15:00 15:00-19:30 19:30-00:00', '9 California, spring-forward day, 4 photos');
select is(pg_temp.sec('Europe/London', date '2027-03-28', 6), '06:00-09:00 09:00-12:00 12:00-15:00 15:00-18:00 18:00-21:00 21:00-00:00', '10 London, spring-forward day');
select is(pg_temp.sec('Australia/Sydney', date '2027-04-04', 4), '06:00-10:30 10:30-15:00 15:00-19:30 19:30-00:00', '11 Sydney, fall-back day, 4 photos');
select is((select count(*) from private.section_effective(pg_temp.act('America/New_York', date '2027-03-14'), private.local_midnight('America/New_York', date '2027-03-14'), private.local_midnight('America/New_York', date '2027-03-15'), 6, 'America/New_York') e where e.ends_at - e.starts_at = interval '3 hours'), 6::bigint, '12 and each of the six is exactly three hours long on a US transition day');

-- 13-24: zones whose clocks change inside the photo window: the local start times stay fixed and the slices stay contiguous
select is(pg_temp.starts('America/Santiago', date '2027-04-03', 6), '06:00 09:00 12:00 15:00 18:00 21:00', '13 Santiago, clocks go back at midnight: local start times are fixed');
select is(pg_temp.starts('America/Santiago', date '2027-04-03', 4), '06:00 10:30 15:00 19:30', '14 Santiago, 4 photos');
select is(pg_temp.starts('America/Santiago', date '2027-09-04', 6), '06:00 09:00 12:00 15:00 18:00 21:00', '15 Santiago, clocks go forward at midnight');
select is(pg_temp.starts('Africa/Cairo', date '2027-10-28', 6), '06:00 09:00 12:00 15:00 18:00 21:00', '16 Cairo, clocks go back at midnight');
select is(pg_temp.starts('America/Havana', date '2027-03-13', 6), '06:00 09:00 12:00 15:00 18:00 21:00', '17 Havana, clocks go forward at midnight');
select is(pg_temp.starts('Asia/Beirut', date '2027-10-30', 4), '06:00 10:30 15:00 19:30', '18 Beirut');
select is(pg_temp.starts('America/Nuuk', date '2027-03-27', 6), '06:00 09:00 12:00 15:00 18:00 21:00', '19 Nuuk, clocks change in the evening');
select ok(pg_temp.contiguous('America/Santiago', date '2027-04-03', 6) and pg_temp.contiguous('Africa/Cairo', date '2027-10-28', 4) and pg_temp.contiguous('Asia/Beirut', date '2027-10-30', 1)
          and pg_temp.contiguous('America/Nuuk', date '2027-03-27', 6) and pg_temp.contiguous('America/Havana', date '2027-11-06', 4), '20 no gap, no overlap, first section starts at 06:00 and the last ends at the window close');
select is((select array_agg(extract(epoch from e.ends_at - e.starts_at) / 3600 order by e.k) from private.section_effective(pg_temp.act('America/Santiago', date '2027-04-03'), private.local_midnight('America/Santiago', date '2027-04-03'), private.local_midnight('America/Santiago', date '2027-04-04'), 6, 'America/Santiago') e),
          array[3,3,3,3,3,4]::numeric[], '21 only the section that contains the clock change is longer (4 h elapsed, still 21:00 to 24:00 on the wall)');
select ok(pg_temp.contiguous('America/New_York', date '2027-03-14', 6) and pg_temp.contiguous('Asia/Kolkata', date '2027-06-01', 4) and pg_temp.contiguous('Pacific/Auckland', date '2027-09-26', 6), '22 ordinary and transition days alike are contiguous');
-- a sweep: for every named zone and every day of 2027, every section starts on the fixed wall-clock grid for 6 photos
select is((select count(*) from (select z.name, d.d from pg_timezone_names z cross join generate_series(date '2027-01-01', date '2027-12-31', interval '1 day') d(d)
             where z.name ~ '^(America|Europe|Asia|Africa|Australia|Pacific|Atlantic)/' and z.name in ('America/New_York','America/Chicago','America/Los_Angeles','Europe/London','Asia/Kolkata','Australia/Sydney','America/Santiago','Africa/Cairo')
               and pg_temp.starts(z.name, d.d::date, 6) <> '06:00 09:00 12:00 15:00 18:00 21:00') x), 0::bigint, '23 eight zones x 365 days: always the fixed wall-clock start times');
select is((select count(*) from (select z.name, d.d from pg_timezone_names z cross join generate_series(date '2027-01-01', date '2027-12-31', interval '1 day') d(d)
             where z.name in ('America/New_York','America/Los_Angeles','Europe/London','Asia/Kolkata','Australia/Sydney','America/Santiago','Africa/Cairo','America/Nuuk')
               and not pg_temp.contiguous(z.name, d.d::date, 4)) x), 0::bigint, '24 eight zones x 365 days, 4 photos: always contiguous across the whole window');

-- 25-26: joining mid-day does not move a boundary: a window that opens at 13:20 local keeps 12:00-15:00 (clipped at its start) and the later sections as they are
select is(pg_temp.sec('America/Los_Angeles', date '2026-12-21', 6, (date '2026-12-21' + time '13:20') at time zone 'America/Los_Angeles'), '13:20-15:00 15:00-18:00 18:00-21:00 21:00-00:00', '25 joining at 13:20: the current section is clipped, earlier ones are unavailable, later ones are unchanged');
select is(pg_temp.sec('America/Los_Angeles', date '2026-12-21', 4, (date '2026-12-21' + time '13:20') at time zone 'America/Los_Angeles'), '13:20-15:00 15:00-19:30 19:30-00:00', '26 the same for 4 photos');

-- 27-30: reminders are 30 minutes before each section closes, on the wall clock, also on a zone-change day

create function pg_temp.mu(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000440' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.mk(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000441' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.mr(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000442' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.muser(n int, tz text) returns void language plpgsql as $f$
begin
  insert into auth.users (id, email, raw_user_meta_data) values (pg_temp.mu(n), 'ws-' || n || '@example.invalid', json_build_object('timezone', tz)::jsonb);
  update public.profiles set onboarded_at = now(), age_confirmed_at = now(), timezone = tz where id = pg_temp.mu(n);
end $f$;
create function pg_temp.mcircle(k int, p_at timestamptz, p_limit int) returns void language plpgsql as $f$
declare d date := private.local_date_for((select timezone from public.profiles where id = pg_temp.mu(1)), p_at);
begin
  insert into public.circles (id, name, owner_id, current_photo_limit, frozen_through_date) values (pg_temp.mk(k), 'ws' || k, pg_temp.mu(1), p_limit, d - 1);
  insert into public.circle_photo_limits (circle_id, effective_from_date, photo_limit, set_by) values (pg_temp.mk(k), d - 1, p_limit, pg_temp.mu(1));
  insert into public.circle_memberships (circle_id, user_id, role, first_eligible_date) values (pg_temp.mk(k), pg_temp.mu(1), 'owner', d);
  perform private.ensure_frozen_as_of(pg_temp.mk(k), p_at);
end $f$;
select pg_temp.muser(1, 'America/Santiago'); select pg_temp.muser(2, 'Asia/Kolkata'); select pg_temp.muser(3, 'America/Los_Angeles');

-- Santiago, 3 April 2027 (clocks go back at midnight), created at 11:00 local: reminders for the sections that end later
select pg_temp.mcircle(1, timestamptz '2027-04-03 14:00:00+00', 6);
select is((select count(*) from public.capture_reminders r join public.daily_stories s on s.id = r.story_id where s.circle_id = pg_temp.mk(1) and r.user_id = pg_temp.mu(1)), 5::bigint, '27 five sections still ahead, five reminders (none duplicated)');
select is((select array_agg(to_char(r.send_at at time zone 'America/Santiago', 'HH24:MI') order by r.k) from public.capture_reminders r join public.daily_stories s on s.id = r.story_id
            where s.circle_id = pg_temp.mk(1) and r.user_id = pg_temp.mu(1) and r.k <= 5), array['11:30','14:30','17:30','20:30'], '28 reminders at 11:30, 14:30, 17:30 and 20:30 local: 30 minutes before 12, 15, 18 and 21 (section 6 follows)') ;
select is((select r.send_at from public.capture_reminders r join public.daily_stories s on s.id = r.story_id where s.circle_id = pg_temp.mk(1) and r.user_id = pg_temp.mu(1) and r.k = 6),
          (select e.ends_at - interval '30 minutes' from private.section_effective(pg_temp.act('America/Santiago', date '2027-04-03'), private.local_midnight('America/Santiago', date '2027-04-03'), private.local_midnight('America/Santiago', date '2027-04-04'), 6, 'America/Santiago') e where e.k = 6), '29 the last reminder is 30 minutes before the section closes');

-- a California friend joins a Kolkata circle (6 photos) at 06:38 local: the current and all later sections, on the same fixed clock
select pg_temp.mcircle(2, timestamptz '2026-12-21 14:00:00+00', 6);
update public.circle_memberships set user_id = pg_temp.mu(2) where circle_id = pg_temp.mk(2) and user_id = pg_temp.mu(1);
update public.circles set owner_id = pg_temp.mu(2) where id = pg_temp.mk(2);
insert into public.circle_memberships (circle_id, user_id, role, first_eligible_date) values (pg_temp.mk(2), pg_temp.mu(3), 'member', date '2026-12-22');
select is(private.admit_member_to_open_days(pg_temp.mk(2), pg_temp.mu(3), timestamptz '2026-12-21 14:38:14+00'), date '2026-12-21', '30 the joiner takes part in the open day');
select is((select array_agg(to_char(r.send_at at time zone 'America/Los_Angeles', 'HH24:MI') order by r.k) from public.capture_reminders r join public.daily_stories s on s.id = r.story_id where s.circle_id = pg_temp.mk(2) and r.user_id = pg_temp.mu(3)),
          array['08:30','11:30','14:30','17:30','20:30','23:30'], '31 six reminders, each 30 minutes before a 3-hour section closes (09, 12, 15, 18, 21, 24)');
select is((select count(*) from private.begin_submission_core(pg_temp.mu(3), timestamptz '2026-12-21 14:38:14+00', pg_temp.mk(2), pg_temp.mr(1), null, 'camera', '2026-12-21 06:38:14', -480)), 1::bigint, '32 the joiner can start a photo at 06:38');
select is((select section from public.daily_posts p join public.daily_stories s on s.id = p.story_id where s.circle_id = pg_temp.mk(2) and p.user_id = pg_temp.mu(3)), 1::smallint, '33 in section 1 (06:00-09:00)');
select ok(not has_function_privilege('anon', 'private.section_effective(timestamptz,timestamptz,timestamptz,integer,text)', 'execute') and not has_function_privilege('authenticated', 'private.section_effective(timestamptz,timestamptz,timestamptz,integer,text)', 'execute')
          and not has_function_privilege('authenticated', 'private.section_bounds(timestamptz,timestamptz,integer,text)', 'execute') and not has_function_privilege('service_role', 'private.section_bounds(timestamptz,timestamptz,integer,text)', 'execute'), '34 the helpers are not callable by any client role');

select * from finish();
rollback;
