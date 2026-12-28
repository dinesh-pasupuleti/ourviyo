-- Travel across time zones: a member who changes zone gets the new zone for every still-open frozen window that nobody has used and that does not end
-- sooner; everything else stays frozen and the app can say so. Never: a shortened window, a reopened section, a lost photo, a finalized story, a
-- changed reveal that was claimed. Synthetic data, rolled back.
begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
do $lock$ begin perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('ourviyo_scheduler_tick')); end $lock$;
select plan(78);

update public.app_config set active_day_start = '06:00', max_circle_members = 20, max_circles_per_user = 5, timezone_change_cooldown_hours = 24;
create function pg_temp.su(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000570' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.sk(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000571' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.suser(n int, tz text) returns void language plpgsql as $f$
begin
  insert into auth.users (id, email, raw_user_meta_data) values (pg_temp.su(n), 'tz-' || n || '@example.invalid', json_build_object('timezone', tz)::jsonb);
  update public.profiles set onboarded_at = now(), age_confirmed_at = now(), timezone = tz where id = pg_temp.su(n);
end $f$;
create function pg_temp.scircle(k int, p_at timestamptz, members int[], p_limit int default 4) returns void language plpgsql as $f$
declare d date := private.local_date_for((select timezone from public.profiles where id = pg_temp.su(members[1])), p_at); u int;
begin
  insert into public.circles (id, name, owner_id, current_photo_limit, frozen_through_date) values (pg_temp.sk(k), 'tz' || k, pg_temp.su(members[1]), p_limit, d - 1);
  insert into public.circle_photo_limits (circle_id, effective_from_date, photo_limit, set_by) values (pg_temp.sk(k), d - 1, p_limit, pg_temp.su(members[1]));
  foreach u in array members loop
    insert into public.circle_memberships (circle_id, user_id, role, first_eligible_date) values (pg_temp.sk(k), pg_temp.su(u), case when u = members[1] then 'owner' else 'member' end, d);
  end loop;
  perform private.ensure_frozen_as_of(pg_temp.sk(k), p_at);
end $f$;
create function pg_temp.story(k int, d date) returns uuid language sql stable as $$ select id from public.daily_stories where circle_id = pg_temp.sk(k) and local_date = d $$;
create function pg_temp.win(k int, d date, u int) returns public.member_day_windows language sql stable as $$
  select w.* from public.member_day_windows w where w.story_id = pg_temp.story(k, d) and w.user_id = pg_temp.su(u) $$;
create function pg_temp.post(k int, d date, u int, p_status text default 'ready') returns uuid language plpgsql as $f$
declare v_id uuid := gen_random_uuid(); v_s public.daily_stories%rowtype;
begin
  select * into v_s from public.daily_stories where id = pg_temp.story(k, d);
  insert into public.daily_posts (id, circle_id, user_id, story_id, local_date, slot, section, status, request_id, captured_at, captured_at_source, width, height, display_path, thumb_path, committed_at, expires_at)
  values (v_id, v_s.circle_id, pg_temp.su(u), v_s.id, v_s.local_date, 1, 1, p_status, gen_random_uuid(),
          case when p_status = 'ready' then now() end, case when p_status = 'ready' then 'camera_client' end,
          case when p_status = 'ready' then 1080 end, case when p_status = 'ready' then 1440 end,
          v_s.circle_id || '/' || v_s.local_date || '/' || pg_temp.su(u) || '/' || v_id || '/display.webp', v_s.circle_id || '/' || v_s.local_date || '/' || pg_temp.su(u) || '/' || v_id || '/thumb.webp',
          case when p_status = 'ready' then now() end, case when p_status = 'pending' then now() + interval '30 minutes' end);
  return v_id;
end $f$;
create function pg_temp.tzset(u int, p_at timestamptz, tz text) returns timestamptz language sql as $$ select private.set_timezone_core(pg_temp.su(u), p_at, tz) $$;
create function pg_temp.sections(k int, d date, u int, n int) returns text language sql stable as $$
  select string_agg(to_char(e.starts_at at time zone 'UTC', 'DD HH24:MI') || '-' || to_char(e.ends_at at time zone 'UTC', 'DD HH24:MI'), ' ' order by e.k)
    from pg_temp.win(k, d, u) w cross join lateral private.section_effective(w.active_opens_at, w.opens_at, w.closes_at, n, w.tz) e $$;

select pg_temp.suser(1, 'Asia/Kolkata'); select pg_temp.suser(2, 'Asia/Kolkata'); select pg_temp.suser(3, 'America/Chicago'); select pg_temp.suser(4, 'America/Chicago');
select pg_temp.suser(5, 'Asia/Kolkata'); select pg_temp.suser(6, 'Pacific/Kiritimati'); select pg_temp.suser(7, 'America/Chicago'); select pg_temp.suser(8, 'Asia/Kolkata');
select pg_temp.suser(9, 'Asia/Kolkata'); select pg_temp.suser(10, 'Asia/Kolkata');

-- ===== 1. India to Dallas, the reported case: the day frozen at Indian midnight, the zone changed 2 h 24 min later, nothing posted yet =============
select pg_temp.scircle(1, timestamptz '2026-12-27 18:30:00+00', array[1, 2]);
select is((pg_temp.win(1, date '2026-12-28', 1)).tz, 'Asia/Kolkata', '1 frozen in India: the window of 28 December is Indian');
select is(pg_temp.sections(1, date '2026-12-28', 1, 4), '28 00:30-28 05:00 28 05:00-28 09:30 28 09:30-28 14:00 28 14:00-28 18:30', '2 ... and its sections are exactly what the member saw (Indian grid, in UTC)');
select isnt(pg_temp.tzset(1, timestamptz '2026-12-27 20:53:57+00', 'America/Chicago'), null::timestamptz, '3 the zone changes (cooldown starts)');
select is((pg_temp.win(1, date '2026-12-28', 1)).tz, 'America/Chicago', '4 the still-open window moved into Central time');
select is((pg_temp.win(1, date '2026-12-28', 1)).opens_at, timestamptz '2026-12-28 06:00:00+00', '5 it opens at Dallas midnight (00:00 CST)');
select is((pg_temp.win(1, date '2026-12-28', 1)).closes_at, timestamptz '2026-12-29 06:00:00+00', '6 and closes at the next Dallas midnight');
select is(pg_temp.sections(1, date '2026-12-28', 1, 4), '28 12:00-28 16:30 28 16:30-28 21:00 28 21:00-29 01:30 29 01:30-29 06:00', '7 the sections are 6 AM, 10:30 AM, 3 PM, 7:30 PM, midnight in Dallas');
select is((pg_temp.win(1, date '2026-12-28', 2)).tz, 'Asia/Kolkata', '8 the friend who stayed in India keeps the Indian window');
select is((pg_temp.win(1, date '2026-12-28', 2)).closes_at, timestamptz '2026-12-28 18:30:00+00', '9 ... closing at Indian midnight');
select is((select finalize_after from public.daily_stories where id = pg_temp.story(1, date '2026-12-28')), timestamptz '2026-12-29 06:00:00+00', '10 the story closes when the LAST window closes (the close moved out, as for a same-day joiner)');
select is((select count(distinct reveal_at) from public.story_member_reveals where story_id = pg_temp.story(1, date '2026-12-28')), 1::bigint, '11 still ONE reveal instant for the circle');
select is((select reveal_at from public.story_member_reveals where story_id = pg_temp.story(1, date '2026-12-28') limit 1), timestamptz '2026-12-29 12:00:00+00', '12 06:00 in Dallas after the close');
select is((select count(*) from public.capture_reminders where story_id = pg_temp.story(1, date '2026-12-28') and user_id = pg_temp.su(1) and status = 'pending'), 4::bigint, '13 four reminders, re-planned for the Dallas sections');
select is((select min(send_at) from public.capture_reminders where story_id = pg_temp.story(1, date '2026-12-28') and user_id = pg_temp.su(1)), timestamptz '2026-12-28 16:00:00+00', '14 the first one 30 minutes before 10:30 AM (the 6 AM section is already running)');
select is((select count(*) from private.get_schedule_notice_core(pg_temp.su(1), timestamptz '2026-12-28 12:43:00+00')), 0::bigint, '15 nothing to explain: the schedule already follows the profile zone');
select is((select state from private.get_today_sections_core(pg_temp.su(1), timestamptz '2026-12-28 12:43:00+00') where section = 1 and circle_id = pg_temp.sk(1)), 'open', '16 at 6:43 AM in Dallas the 6 AM section is open');
select is((select string_agg(state, ',' order by section) from private.get_today_sections_core(pg_temp.su(1), timestamptz '2026-12-28 12:43:00+00') where circle_id = pg_temp.sk(1)), 'open,upcoming,upcoming,upcoming', '17 and the other three are upcoming (not "missed")');
-- the next daily cycle uses the profile zone
select is(private.ensure_frozen_as_of(pg_temp.sk(1), timestamptz '2026-12-28 18:30:00+00'), date '2026-12-29', '18 the scheduler freezes 29 December at Indian midnight');
select is((pg_temp.win(1, date '2026-12-29', 1)).tz, 'America/Chicago', '19 the new cycle uses America/Chicago');
select is((pg_temp.win(1, date '2026-12-29', 1)).opens_at, timestamptz '2026-12-29 06:00:00+00', '20 it opens exactly where the previous window closed (no overlap, no gap)');
select is(pg_temp.sections(1, date '2026-12-29', 1, 4), '29 12:00-29 16:30 29 16:30-29 21:00 29 21:00-30 01:30 30 01:30-30 06:00', '21 Dallas sections again');

-- ===== 2. already used: a photo in the open window keeps it frozen, and the notice says so =======================================================
select pg_temp.scircle(2, timestamptz '2026-12-27 18:30:00+00', array[5, 2]);
select pg_temp.post(2, date '2026-12-28', 5);
select pg_temp.tzset(5, timestamptz '2026-12-27 20:53:57+00', 'America/Chicago');
select is((pg_temp.win(2, date '2026-12-28', 5)).tz, 'Asia/Kolkata', '22 a window with a photo is NOT touched');
select is((pg_temp.win(2, date '2026-12-28', 5)).closes_at, timestamptz '2026-12-28 18:30:00+00', '23 not even its close');
select is((select count(*) from public.daily_posts where story_id = pg_temp.story(2, date '2026-12-28') and user_id = pg_temp.su(5)), 1::bigint, '24 the photo is still there');
select is((select finalize_after from public.daily_stories where id = pg_temp.story(2, date '2026-12-28')), timestamptz '2026-12-28 18:30:00+00', '25 the story close did not move');
select is((select count(*) from private.get_schedule_notice_core(pg_temp.su(5), timestamptz '2026-12-28 12:43:00+00')), 1::bigint, '26 the app is told that the open window follows another zone');
select is((select window_tz || '>' || profile_tz from private.get_schedule_notice_core(pg_temp.su(5), timestamptz '2026-12-28 12:43:00+00')), 'Asia/Kolkata>America/Chicago', '27 which zones');
select is((select window_closes_at from private.get_schedule_notice_core(pg_temp.su(5), timestamptz '2026-12-28 12:43:00+00')), timestamptz '2026-12-28 18:30:00+00', '28 when the frozen day ends');
select is((select next_starts_at from private.get_schedule_notice_core(pg_temp.su(5), timestamptz '2026-12-28 12:43:00+00')), timestamptz '2026-12-29 12:00:00+00', '29 and when the Dallas schedule begins: 6 AM on 29 December in Dallas');
select is((select count(*) from private.get_schedule_notice_core(pg_temp.su(2), timestamptz '2026-12-28 12:43:00+00')), 0::bigint, '30 somebody who did not travel is told nothing');
select is(private.ensure_frozen_as_of(pg_temp.sk(2), timestamptz '2026-12-28 18:30:00+00'), date '2026-12-29', '31 the next cycle is created');
select is((pg_temp.win(2, date '2026-12-29', 5)).tz || ' ' || (pg_temp.win(2, date '2026-12-29', 5)).opens_at, 'America/Chicago 2026-12-29 06:00:00+00', '32 ... in the new zone');
select is((select count(*) from private.get_schedule_notice_core(pg_temp.su(5), timestamptz '2026-12-29 12:30:00+00')), 0::bigint, '33 and once it runs there is nothing to explain');
-- a PENDING photo counts as used too; an expired or deleted one does not
select pg_temp.scircle(3, timestamptz '2026-12-27 18:30:00+00', array[8, 2]);
select pg_temp.post(3, date '2026-12-28', 8, 'pending');
select pg_temp.tzset(8, timestamptz '2026-12-27 20:53:57+00', 'America/Chicago');
select is((pg_temp.win(3, date '2026-12-28', 8)).tz, 'Asia/Kolkata', '34 a pending photo also keeps the window');
select pg_temp.scircle(4, timestamptz '2026-12-27 18:30:00+00', array[9, 2]);
select pg_temp.post(4, date '2026-12-28', 9);
update public.daily_posts set status = 'deleted' where story_id = pg_temp.story(4, date '2026-12-28') and user_id = pg_temp.su(9);
select pg_temp.tzset(9, timestamptz '2026-12-27 20:53:57+00', 'America/Chicago');
select is((pg_temp.win(4, date '2026-12-28', 9)).tz, 'America/Chicago', '35 a deleted photo does not');

-- ===== 3. several circles: only the circle where nothing was posted moves ======================================================================
select pg_temp.scircle(5, timestamptz '2026-12-27 18:30:00+00', array[10, 2]);
select pg_temp.scircle(6, timestamptz '2026-12-27 18:30:00+00', array[10, 2], 6);
select pg_temp.post(5, date '2026-12-28', 10);
select pg_temp.tzset(10, timestamptz '2026-12-27 20:53:57+00', 'America/Chicago');
select is((pg_temp.win(5, date '2026-12-28', 10)).tz, 'Asia/Kolkata', '36 circle with a photo: unchanged');
select is((pg_temp.win(6, date '2026-12-28', 10)).tz, 'America/Chicago', '37 six-photo circle: moved');
select is(pg_temp.sections(6, date '2026-12-28', 10, 6), '28 12:00-28 15:00 28 15:00-28 18:00 28 18:00-28 21:00 28 21:00-29 00:00 29 00:00-29 03:00 29 03:00-29 06:00', '38 6 AM, 9 AM, noon, 3 PM, 6 PM, 9 PM and midnight in Dallas, in UTC');
select is((select count(*) from private.get_schedule_notice_core(pg_temp.su(10), timestamptz '2026-12-28 12:43:00+00')), 1::bigint, '39 one notice, for the circle that is still frozen');
select is((select circle_id from private.get_schedule_notice_core(pg_temp.su(10), timestamptz '2026-12-28 12:43:00+00')), pg_temp.sk(5), '40 ... and it is the right circle');

-- ===== 4. the other direction: Dallas to India never shortens a window ==========================================================================
select pg_temp.suser(11, 'America/Chicago'); select pg_temp.suser(12, 'America/Chicago');
select pg_temp.scircle(7, timestamptz '2026-12-28 07:00:00+00', array[11, 12]);
select is((pg_temp.win(7, date '2026-12-28', 11)).closes_at, timestamptz '2026-12-29 06:00:00+00', '41 a Dallas day closes at 06:00 UTC next day');
select pg_temp.tzset(11, timestamptz '2026-12-28 15:00:00+00', 'Asia/Kolkata');
select is((pg_temp.win(7, date '2026-12-28', 11)).tz || ' ' || (pg_temp.win(7, date '2026-12-28', 11)).closes_at, 'America/Chicago 2026-12-29 06:00:00+00', '42 Indian midnight would end the day sooner: the window is left alone');
select is((select count(*) from private.get_schedule_notice_core(pg_temp.su(11), timestamptz '2026-12-28 15:30:00+00')), 1::bigint, '43 and the app explains it');
select is((select next_starts_at from private.get_schedule_notice_core(pg_temp.su(11), timestamptz '2026-12-28 15:30:00+00')), timestamptz '2026-12-29 06:00:00+00', '44 India 6 AM on 29 December is 00:30 UTC, but the Dallas day only ends at 06:00 UTC: it starts when the frozen day ends');
select is(private.ensure_frozen_as_of(pg_temp.sk(7), timestamptz '2026-12-29 06:00:00+00'), date '2026-12-29', '45 the next date freezes when the Dallas member reaches it');
select is((pg_temp.win(7, date '2026-12-29', 11)).tz || ' ' || (pg_temp.win(7, date '2026-12-29', 11)).opens_at, 'Asia/Kolkata 2026-12-29 06:00:00+00', '46 the Indian window never opens before the previous one closed');

-- ===== 5. never touched: finalized stories, claimed reveals, windows already closed ============================================================
select pg_temp.suser(13, 'Asia/Kolkata'); select pg_temp.suser(14, 'Asia/Kolkata');
select pg_temp.scircle(8, timestamptz '2026-12-27 18:30:00+00', array[13, 14]);
update public.daily_stories set status = 'finalizing' where id = pg_temp.story(8, date '2026-12-28');
select pg_temp.tzset(13, timestamptz '2026-12-27 20:53:57+00', 'America/Chicago');
select is((pg_temp.win(8, date '2026-12-28', 13)).tz, 'Asia/Kolkata', '47 a story that is finalizing is not touched');
select pg_temp.suser(15, 'Asia/Kolkata');
select pg_temp.scircle(9, timestamptz '2026-12-27 18:30:00+00', array[15, 14]);
update public.story_member_reveals set notify_claimed_at = now() where story_id = pg_temp.story(9, date '2026-12-28') and user_id = pg_temp.su(14);
select pg_temp.tzset(15, timestamptz '2026-12-27 20:53:57+00', 'America/Chicago');
select is((select reveal_at from public.story_member_reveals where story_id = pg_temp.story(9, date '2026-12-28') and user_id = pg_temp.su(14)), timestamptz '2026-12-29 00:30:00+00', '48 a reveal row that was already claimed keeps its time');
select is((select reveal_at from public.story_member_reveals where story_id = pg_temp.story(9, date '2026-12-28') and user_id = pg_temp.su(15)), timestamptz '2026-12-29 12:00:00+00', '49 the rows nobody has been told about follow the new close');
-- a window that already closed in the old zone is never reopened (the story is open only because a friend's window is still running)
select pg_temp.suser(16, 'Pacific/Kiritimati'); select pg_temp.suser(17, 'Asia/Kolkata');
select pg_temp.scircle(10, timestamptz '2026-12-27 10:00:00+00', array[16, 17]);
select is((select string_agg(s.local_date::text, ',' order by s.local_date) from public.daily_stories s where s.circle_id = pg_temp.sk(10)), '2026-12-28', '50 setup: the Kiritimati member froze the date first');
select pg_temp.tzset(17, timestamptz '2026-12-28 20:00:00+00', 'America/Chicago');
select is((pg_temp.win(10, date '2026-12-28', 17)).tz, 'Asia/Kolkata', '51 an Indian day that is over (closed at 18:30 UTC) is not reopened for a member who has since moved');

-- ===== 6. two open dates at once (a circle with a member far to the east): the chain stays ordered =============================================
select pg_temp.suser(18, 'Asia/Kolkata'); select pg_temp.suser(19, 'Pacific/Kiritimati');
select pg_temp.scircle(11, timestamptz '2026-12-26 10:00:00+00', array[19, 18]);
select private.ensure_frozen_as_of(pg_temp.sk(11), timestamptz '2026-12-27 10:00:00+00');
select is((select count(*) from public.daily_stories where circle_id = pg_temp.sk(11) and status = 'open'), 2::bigint, '52 setup: two dates are open at the same time');
select pg_temp.tzset(18, timestamptz '2026-12-27 11:00:00+00', 'America/Chicago');
select is((pg_temp.win(11, date '2026-12-27', 18)).tz || ' ' || (pg_temp.win(11, date '2026-12-27', 18)).opens_at || ' ' || (pg_temp.win(11, date '2026-12-27', 18)).closes_at, 'America/Chicago 2026-12-27 06:00:00+00 2026-12-28 06:00:00+00', '53 the first open date moved');
select is((pg_temp.win(11, date '2026-12-28', 18)).tz || ' ' || (pg_temp.win(11, date '2026-12-28', 18)).opens_at || ' ' || (pg_temp.win(11, date '2026-12-28', 18)).closes_at, 'America/Chicago 2026-12-28 06:00:00+00 2026-12-29 06:00:00+00', '54 the next one follows it with no overlap and no gap');
select is((select count(*) from public.member_day_windows a join public.member_day_windows b on a.user_id = b.user_id and a.story_id <> b.story_id join public.daily_stories sa on sa.id = a.story_id join public.daily_stories sb on sb.id = b.story_id
            where sa.circle_id = pg_temp.sk(11) and sb.circle_id = pg_temp.sk(11) and sa.local_date < sb.local_date and a.closes_at > b.opens_at), 0::bigint, '55 no member has overlapping windows anywhere in the circle');
-- the same, but a photo in the first date: only the second moves, and it opens after the first one's frozen close
select pg_temp.suser(20, 'Asia/Kolkata');
select pg_temp.scircle(12, timestamptz '2026-12-26 10:00:00+00', array[19, 20]);
select private.ensure_frozen_as_of(pg_temp.sk(12), timestamptz '2026-12-27 10:00:00+00');
select pg_temp.post(12, date '2026-12-27', 20);
select pg_temp.tzset(20, timestamptz '2026-12-27 11:00:00+00', 'America/Chicago');
select is((pg_temp.win(12, date '2026-12-27', 20)).tz, 'Asia/Kolkata', '56 the used date stays Indian');
select is((pg_temp.win(12, date '2026-12-28', 20)).tz || ' ' || (pg_temp.win(12, date '2026-12-28', 20)).opens_at, 'America/Chicago 2026-12-28 06:00:00+00', '57 the unused date after it moved');

-- ===== 7. daylight saving and midnight ========================================================================================================
-- spring forward in Chicago: Sunday 14 March 2027 has 23 hours (midnight CST to midnight CDT)
select pg_temp.suser(21, 'Asia/Kolkata'); select pg_temp.suser(22, 'Asia/Kolkata');
select pg_temp.scircle(13, timestamptz '2027-03-13 18:30:00+00', array[21, 22]);
select pg_temp.tzset(21, timestamptz '2027-03-13 20:00:00+00', 'America/Chicago');
select is((pg_temp.win(13, date '2027-03-14', 21)).opens_at || ' ' || (pg_temp.win(13, date '2027-03-14', 21)).closes_at, '2027-03-14 06:00:00+00 2027-03-15 05:00:00+00', '58 the 23-hour day: midnight CST to midnight CDT');
select is(pg_temp.sections(13, date '2027-03-14', 21, 4), '14 11:00-14 15:30 14 15:30-14 20:00 14 20:00-15 00:30 15 00:30-15 05:00', '59 sections stay on the wall clock (6 AM CDT is 11:00 UTC after the change)');
-- fall back: Sunday 7 November 2027 has 25 hours
select pg_temp.suser(23, 'Asia/Kolkata'); select pg_temp.suser(24, 'Asia/Kolkata');
select pg_temp.scircle(14, timestamptz '2027-11-06 18:30:00+00', array[23, 24]);
select pg_temp.tzset(23, timestamptz '2027-11-06 20:00:00+00', 'America/Chicago');
select is((pg_temp.win(14, date '2027-11-07', 23)).opens_at || ' ' || (pg_temp.win(14, date '2027-11-07', 23)).closes_at, '2027-11-07 05:00:00+00 2027-11-08 06:00:00+00', '60 the 25-hour day');
select is(pg_temp.sections(14, date '2027-11-07', 23, 4), '07 12:00-07 16:30 07 16:30-07 21:00 07 21:00-08 01:30 08 01:30-08 06:00', '61 6 AM CST is 12:00 UTC; the last section ends at midnight CST');
-- a window that closed at this very instant is gone, one second earlier it is still there (Chicago to Denver: the new close is an hour later)
select pg_temp.suser(25, 'America/Chicago'); select pg_temp.suser(30, 'Pacific/Honolulu'); select pg_temp.suser(31, 'America/Chicago'); select pg_temp.suser(26, 'Asia/Kolkata');
select pg_temp.scircle(15, timestamptz '2026-12-28 06:00:00+00', array[25, 30]);
select pg_temp.tzset(25, timestamptz '2026-12-29 06:00:00+00', 'America/Denver');
select is((pg_temp.win(15, date '2026-12-28', 25)).tz, 'America/Chicago', '62 at the very instant the old day ends nothing is moved (it is over)');
select pg_temp.scircle(16, timestamptz '2026-12-28 06:00:00+00', array[31, 30]);
select pg_temp.tzset(31, timestamptz '2026-12-29 05:59:59+00', 'America/Denver');
select is((pg_temp.win(16, date '2026-12-28', 31)).tz || ' ' || (pg_temp.win(16, date '2026-12-28', 31)).closes_at, 'America/Denver 2026-12-29 07:00:00+00', '63 one second before it, the window still moves (nothing posted, so nothing is lost)');
-- the zone is changed BEFORE Dallas midnight: the window has not opened yet, which is the plainest case
select pg_temp.suser(28, 'Asia/Kolkata');
select pg_temp.scircle(17, timestamptz '2026-12-27 18:30:00+00', array[28, 26]);
select pg_temp.tzset(28, timestamptz '2026-12-28 05:00:00+00', 'America/Chicago');
select is((pg_temp.win(17, date '2026-12-28', 28)).tz || ' ' || (pg_temp.win(17, date '2026-12-28', 28)).opens_at, 'America/Chicago 2026-12-28 06:00:00+00', '64 a Dallas midnight in the future');

-- ===== 8. the rest of the contract ==============================================================================================================
-- dry run: the same answer, nothing written
select pg_temp.suser(29, 'Asia/Kolkata');
select pg_temp.scircle(18, timestamptz '2026-12-27 18:30:00+00', array[29, 26]);
update public.profiles set timezone = 'America/Chicago' where id = pg_temp.su(29);            -- an already changed zone (the owner's real case), windows still Indian
select is((select count(*) from private.reframe_member_windows(pg_temp.su(29), timestamptz '2026-12-28 12:43:00+00', false)), 1::bigint, '65 a dry run lists the window that would move');
select is((pg_temp.win(18, date '2026-12-28', 29)).tz, 'Asia/Kolkata', '66 ... and changes nothing');
select is((select new_tz || ' ' || new_closes_at from private.reframe_member_windows(pg_temp.su(29), timestamptz '2026-12-28 12:43:00+00', false)), 'America/Chicago 2026-12-29 06:00:00+00', '67 with the new close');
select is((select count(*) from private.reframe_member_windows(pg_temp.su(29), timestamptz '2026-12-28 12:43:00+00', true)), 1::bigint, '68 the repair of an already changed zone applies it once');
select is((pg_temp.win(18, date '2026-12-28', 29)).tz, 'America/Chicago', '69 and it is applied');
select is((select count(*) from private.reframe_member_windows(pg_temp.su(29), timestamptz '2026-12-28 12:44:00+00', true)), 0::bigint, '70 a second run finds nothing to do (idempotent)');
-- the cooldown and validation of the zone change are unchanged
select throws_ok(format('select private.set_timezone_core(%L, %L, %L)', pg_temp.su(1), timestamptz '2026-12-27 21:00:00+00', 'Asia/Kolkata'), 'P0001', 'timezone_cooldown', '71 the 24 hour cooldown still applies');
select throws_ok(format('select private.set_timezone_core(%L, %L, %L)', pg_temp.su(3), timestamptz '2026-12-27 21:00:00+00', 'Not/AZone'), '22023', 'invalid_timezone', '72 an invalid zone is still refused');
select is(private.set_timezone_core(pg_temp.su(3), timestamptz '2026-12-27 21:00:00+00', 'America/Chicago'), null::timestamptz, '73 an unchanged zone is still a no-op');
-- the caller sees only their own notice, through the public function
select is((select count(*) from private.get_schedule_notice_core(null, timestamptz '2026-12-28 12:43:00+00')), 0::bigint, '74 nobody is not anybody');
select is(has_function_privilege('authenticated', 'public.get_schedule_notice()', 'execute'), true, '75 signed-in users can read their own notice');
select is(has_function_privilege('anon', 'public.get_schedule_notice()', 'execute') or has_function_privilege('public', 'public.get_schedule_notice()', 'execute'), false, '76 nobody else can');
select is(has_function_privilege('authenticated', 'private.reframe_member_windows(uuid, timestamptz, boolean)', 'execute') or has_function_privilege('service_role', 'private.reframe_member_windows(uuid, timestamptz, boolean)', 'execute'), false, '77 the re-frame itself is not callable by any client or service role');
select is((select count(*) from public.member_day_windows w join public.daily_stories s on s.id = w.story_id where s.circle_id = any (array[pg_temp.sk(1), pg_temp.sk(2), pg_temp.sk(5), pg_temp.sk(6)]) and w.has_window and w.closes_at <= w.opens_at), 0::bigint, '78 every real window still closes after it opens');

select * from finish();
rollback;
