-- Release gates of 21 December 2026: the reminder schedule for 1, 4 and 6 photos a day in several zones (including both New York DST changes and a traveller),
-- the 5 minute lateness rule and push lifetime behind the "closes in 30 minutes" text, the overdue alarm that counts only sendable work, and an account
-- registered on both platforms. Synthetic data, rolled back.
begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
do $lock$ begin perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('ourviyo_scheduler_tick')); end $lock$;

select plan(29);

update public.app_config set max_circle_members = 20, max_circles_per_user = 5, active_day_start = '06:00', reminder_lead_minutes = 30, notifications_enabled = true, web_push_enabled = true, daily_notification_cap = 10;

create function pg_temp.zg_u(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000410' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.zg_k(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000411' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.zg_s(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000412' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.zg_tok(n int) returns text language sql immutable as $$ select 'ExponentPushToken[zgate' || lpad(n::text, 6, '0') || 'abcdefghij]' $$;

-- a member alone in a circle: n is the case number, lim the photo limit, tz the member's zone, d the local date of the story, at the instant the day is frozen
create function pg_temp.zg_case(n int, lim int, tz text, d date, at timestamptz) returns void language plpgsql as $f$
begin
  insert into auth.users (id, email, raw_user_meta_data) values (pg_temp.zg_u(n), 'zg-' || n || '@example.invalid', json_build_object('timezone', tz)::jsonb);
  update public.profiles set onboarded_at = now(), age_confirmed_at = now(), timezone = tz where id = pg_temp.zg_u(n);
  update public.notification_prefs set push_opt_in_at = timestamptz '2026-01-01 00:00+00' where user_id = pg_temp.zg_u(n);
  insert into auth.sessions (id, user_id) values (pg_temp.zg_s(n), pg_temp.zg_u(n));
  insert into public.circles (id, name, owner_id, current_photo_limit, frozen_through_date) values (pg_temp.zg_k(n), 'zg' || n, pg_temp.zg_u(n), lim, d - 1);
  insert into public.circle_photo_limits (circle_id, effective_from_date, photo_limit, set_by) values (pg_temp.zg_k(n), d - 1, lim, pg_temp.zg_u(n));
  insert into public.circle_memberships (circle_id, user_id, role, first_eligible_date) values (pg_temp.zg_k(n), pg_temp.zg_u(n), 'owner', d);
  perform private.ensure_frozen_as_of(pg_temp.zg_k(n), at);
end $f$;
create function pg_temp.zg_story(n int, d date) returns uuid language sql stable as $$ select id from public.daily_stories where circle_id = pg_temp.zg_k(n) and local_date = d $$;
create function pg_temp.zg_times(n int, d date, tz text) returns text language sql stable as $$
  select coalesce(string_agg(to_char(send_at at time zone tz, 'HH24:MI'), ',' order by k), 'none') from public.capture_reminders where story_id = pg_temp.zg_story(n, d) and user_id = pg_temp.zg_u(n) $$;

-- ===== the schedule: a reminder 30 minutes before each section closes, in the member's own zone ==================================================
select pg_temp.zg_case(1, 1, 'Asia/Kolkata', date '2026-12-21', timestamptz '2026-12-21 00:03:00+05:30');
select pg_temp.zg_case(2, 4, 'Asia/Kolkata', date '2026-12-21', timestamptz '2026-12-21 00:03:00+05:30');
select pg_temp.zg_case(3, 6, 'Asia/Kolkata', date '2026-12-21', timestamptz '2026-12-21 00:03:00+05:30');
select is(pg_temp.zg_times(1, date '2026-12-21', 'Asia/Kolkata'), '23:30', '1 one photo a day: one reminder, 30 minutes before the day closes');
select is(pg_temp.zg_times(2, date '2026-12-21', 'Asia/Kolkata'), '10:00,14:30,19:00,23:30', '2 four photos: four reminders');
select is(pg_temp.zg_times(3, date '2026-12-21', 'Asia/Kolkata'), '08:30,11:30,14:30,17:30,20:30,23:30', '3 six photos: six reminders');
select is((select string_agg(to_char(send_at at time zone 'UTC', 'HH24:MI'), ',' order by k) from public.capture_reminders where story_id = pg_temp.zg_story(3, date '2026-12-21') and user_id = pg_temp.zg_u(3)), '03:00,06:00,09:00,12:00,15:00,18:00', '4 and the instants are right in UTC (an offset of 5 hours 30 minutes)');

-- New York on the two days its clocks change, and a plain winter day: the same wall-clock times each time, so a different UTC instant
select pg_temp.zg_case(4, 6, 'America/New_York', date '2026-03-08', timestamptz '2026-03-08 00:03:00-05:00');
select pg_temp.zg_case(5, 6, 'America/New_York', date '2026-11-01', timestamptz '2026-11-01 00:03:00-04:00');
select pg_temp.zg_case(6, 4, 'America/New_York', date '2026-12-21', timestamptz '2026-12-21 00:03:00-05:00');
select is(pg_temp.zg_times(4, date '2026-03-08', 'America/New_York'), '08:30,11:30,14:30,17:30,20:30,23:30', '5 the spring-forward day (23 hours long) still reminds at the same local times');
select is(pg_temp.zg_times(5, date '2026-11-01', 'America/New_York'), '08:30,11:30,14:30,17:30,20:30,23:30', '6 the fall-back day (25 hours long) too');
select is(pg_temp.zg_times(6, date '2026-12-21', 'America/New_York'), '10:00,14:30,19:00,23:30', '7 and an ordinary day');
select is((select to_char(min(send_at) at time zone 'UTC', 'HH24:MI') from public.capture_reminders where story_id = pg_temp.zg_story(4, date '2026-03-08') and user_id = pg_temp.zg_u(4)), '12:30', '8 spring-forward: 08:30 is 12:30 UTC (EDT, after the change at 02:00)');
select is((select to_char(min(send_at) at time zone 'UTC', 'HH24:MI') from public.capture_reminders where story_id = pg_temp.zg_story(5, date '2026-11-01') and user_id = pg_temp.zg_u(5)), '13:30', '9 fall-back: 08:30 is 13:30 UTC (EST, after the change at 02:00)');

-- a traveller: the zone the day was frozen with decides that day's reminders; changing the profile zone afterwards does not move them
update public.profiles set timezone = 'Asia/Tokyo' where id = pg_temp.zg_u(2);
select is(pg_temp.zg_times(2, date '2026-12-21', 'Asia/Kolkata'), '10:00,14:30,19:00,23:30', '10 the member lands in Tokyo mid-day: today''s reminders keep the zone the day started in');
select is((select tz from public.member_day_windows where story_id = pg_temp.zg_story(2, date '2026-12-21') and user_id = pg_temp.zg_u(2)), 'Asia/Kolkata', '11 the frozen window says so');

-- ===== lateness, lifetime and the text "closes in 30 minutes" ==================================================================================
insert into public.push_tokens (token, user_id, platform, session_id, updated_at) values (pg_temp.zg_tok(3), pg_temp.zg_u(3), 'android', pg_temp.zg_s(3), timestamptz '2026-12-18 00:00+00');
create temp table zg_c as select claim_id from private.notify_claim_work(timestamptz '2026-12-21 08:30:20+05:30', 100) where user_id = pg_temp.zg_u(3);
select is((select count(*) from zg_c), 1::bigint, '12 a reminder 20 seconds after its time is claimed');
create temp table zg_r as select * from private.notify_recheck_core(timestamptz '2026-12-21 08:30:30+05:30', array(select claim_id from zg_c));
select is((select kind || '/' || ttl_seconds from zg_r), 'capture/270', '13 its push lifetime is what is left of 5 minutes after its time (300 - 30 s), so it can never be delivered after 08:35');
update public.capture_reminders set status = 'pending', claimed_at = null, notify_claim_id = null where story_id = pg_temp.zg_story(3, date '2026-12-21') and user_id = pg_temp.zg_u(3) and k = 2;
select is((select count(*) from private.notify_claim_work(timestamptz '2026-12-21 11:34:59+05:30', 100) where user_id = pg_temp.zg_u(3)), 1::bigint, '14 4 minutes 59 seconds late is still sent');
update public.capture_reminders set status = 'pending', claimed_at = null, notify_claim_id = null, skip_reason = null where story_id = pg_temp.zg_story(3, date '2026-12-21') and user_id = pg_temp.zg_u(3) and k = 3;
select is((select count(*) from private.notify_claim_work(timestamptz '2026-12-21 14:35:00+05:30', 100) where user_id = pg_temp.zg_u(3)), 0::bigint, '15 at 5 minutes late it is not sent (the text would no longer be true)');
select is((select status || '/' || skip_reason from public.capture_reminders where story_id = pg_temp.zg_story(3, date '2026-12-21') and user_id = pg_temp.zg_u(3) and k = 3), 'skipped/late', '16 it is closed as late and never delivered afterwards');
select is((select count(*) from private.notify_claim_work(timestamptz '2026-12-21 14:36:00+05:30', 100) where user_id = pg_temp.zg_u(3)), 0::bigint, '17 and a later run never sends it');

-- ===== the overdue alarm counts only work that would be sent ======================================================================================
update public.capture_reminders set status = 'pending', claimed_at = null, notify_claim_id = null, skip_reason = null, sent_at = null where story_id = pg_temp.zg_story(3, date '2026-12-21') and user_id = pg_temp.zg_u(3) and k = 4;
select is(private.notify_overdue_work(timestamptz '2026-12-21 17:33:30+05:30'), true, '18 a sendable reminder that has waited 3 minutes 30 seconds is overdue work');
select is(private.notify_overdue_work(timestamptz '2026-12-21 17:32:30+05:30'), false, '19 not yet at 2 minutes 30 seconds');
insert into public.daily_posts (id, circle_id, user_id, story_id, local_date, slot, section, status, request_id, captured_at, captured_at_source, width, height, display_path, thumb_path, committed_at)
  values ('00000000-0000-4000-8000-0000041200a1', pg_temp.zg_k(3), pg_temp.zg_u(3), pg_temp.zg_story(3, date '2026-12-21'), date '2026-12-21', 4, 4, 'ready', gen_random_uuid(), timestamptz '2026-12-21 17:10+05:30', 'camera_client', 1080, 1440, 'a/display.webp', 'a/thumb.webp', timestamptz '2026-12-21 17:10+05:30');
select is(private.notify_overdue_work(timestamptz '2026-12-21 17:33:30+05:30'), false, '20 the same reminder with a ready photo in its section is never sent, so it is no alarm (this was the false alarm)');
update public.daily_posts set status = 'expired' where id = '00000000-0000-4000-8000-0000041200a1';
select is(private.notify_overdue_work(timestamptz '2026-12-21 17:33:30+05:30'), true, '21 a failed upload does not suppress it, so it is overdue work again');
select ok((select p.prosrc ~ 'notify_overdue_work' from pg_proc p where p.oid = 'private.scheduler_tick(timestamptz)'::regprocedure), '22 the tick uses it');
select ok(not has_function_privilege('anon', 'private.notify_overdue_work(timestamptz)', 'execute') and not has_function_privilege('authenticated', 'private.notify_overdue_work(timestamptz)', 'execute') and not has_function_privilege('service_role', 'private.notify_overdue_work(timestamptz)', 'execute'), '23 it is closed to every API role');

-- ===== one account on both platforms ==============================================================================================================
insert into public.web_push_subscriptions (user_id, endpoint, p256dh, auth, session_id, updated_at, origin)
  values (pg_temp.zg_u(3), 'https://web.push.apple.com/zz-synthetic-410', 'BA' || repeat('x', 84) || 'A', repeat('y', 21) || 'A', pg_temp.zg_s(3), timestamptz '2026-12-18 00:00+00', 'https://app.example.test');
update public.capture_reminders set status = 'pending', claimed_at = null, notify_claim_id = null, skip_reason = null, sent_at = null where story_id = pg_temp.zg_story(3, date '2026-12-21') and user_id = pg_temp.zg_u(3) and k = 5;
create temp table zg_c2 as select claim_id from private.notify_claim_work(timestamptz '2026-12-21 20:30:10+05:30', 100) where user_id = pg_temp.zg_u(3);
select is((select count(*) from zg_c2), 1::bigint, '24 an account with a phone token and an iPhone subscription gets one logical notification, not two');
create temp table zg_r2 as select * from private.notify_recheck_core(timestamptz '2026-12-21 20:30:20+05:30', array(select claim_id from zg_c2));
select is((select cardinality(tokens)::text || '/' || jsonb_array_length(web)::text from zg_r2), '1/1', '25 and that one claim is dispatched to both: the Expo token and the web subscription');
select is((select web -> 0 ->> 'origin' from zg_r2), 'https://app.example.test', '26 with the origin the iPhone app registered from');
select is(private.notify_complete_core(timestamptz '2026-12-21 20:30:25+05:30', (select claim_id from zg_c2), jsonb_build_array(jsonb_build_object('token', pg_temp.zg_tok(3), 'status', 'ok', 'ticket_id', 'ticket-gate-0001'), jsonb_build_object('sub', (select (web -> 0 ->> 'id') from zg_r2), 'status', 'ok')), false), 'sent', '27 one accepted result from either platform completes the claim once');
select is(private.notify_complete_core(timestamptz '2026-12-21 20:30:26+05:30', (select claim_id from zg_c2), '[]'::jsonb, false), 'ignored', '28 and a second completion changes nothing (no duplicate)');
select is((select status from public.capture_reminders where story_id = pg_temp.zg_story(3, date '2026-12-21') and user_id = pg_temp.zg_u(3) and k = 5), 'sent', '29 the reminder is recorded as sent');

select * from finish();
rollback;
