-- Migration 20261221090000: the reliability audit of 17 December 2026. Every section of a day gets its own reminder exactly once; only a
-- READY photo suppresses a section (a failed or unfinished upload does not); a suppressed reminder is recorded as section_filled and a
-- missed one as late; the scheduler waits long enough for a cold dispatcher. Synthetic data, rolled back.
begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
do $lock$ begin perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('ourviyo_scheduler_tick')); end $lock$;

select plan(16);

update public.app_config set max_circle_members = 20, max_circles_per_user = 5, active_day_start = '06:00', reminder_lead_minutes = 30, notifications_enabled = true, web_push_enabled = true, daily_notification_cap = 10;

create function pg_temp.zr_u() returns uuid language sql immutable as $$ select '00000000-0000-4000-8000-000003900001'::uuid $$;
create function pg_temp.zr_k() returns uuid language sql immutable as $$ select '00000000-0000-4000-8000-000003900002'::uuid $$;
insert into auth.users (id, email, raw_user_meta_data) values (pg_temp.zr_u(), 'zr-1@example.invalid', '{"timezone":"Asia/Kolkata"}'::jsonb);
update public.profiles set onboarded_at = now(), age_confirmed_at = now(), timezone = 'Asia/Kolkata' where id = pg_temp.zr_u();
update public.notification_prefs set push_opt_in_at = timestamptz '2026-06-01 00:00+00' where user_id = pg_temp.zr_u();
insert into auth.sessions (id, user_id) values ('00000000-0000-4000-8000-000003900003', pg_temp.zr_u());
insert into public.web_push_subscriptions (user_id, endpoint, p256dh, auth, session_id, updated_at)
  values (pg_temp.zr_u(), 'https://web.push.apple.com/synthetic-test-390', 'BA' || repeat('a', 84) || 'A', repeat('a', 21) || 'A', '00000000-0000-4000-8000-000003900003', timestamptz '2026-06-14 00:00+00');
insert into public.circles (id, name, owner_id, current_photo_limit, frozen_through_date) values (pg_temp.zr_k(), 'zr', pg_temp.zr_u(), 4, date '2026-06-14');
insert into public.circle_photo_limits (circle_id, effective_from_date, photo_limit, set_by) values (pg_temp.zr_k(), date '2026-06-14', 4, pg_temp.zr_u());
insert into public.circle_memberships (circle_id, user_id, role, first_eligible_date) values (pg_temp.zr_k(), pg_temp.zr_u(), 'owner', date '2026-06-15');
do $f$ begin perform private.ensure_frozen_as_of(pg_temp.zr_k(), timestamptz '2026-06-15 00:03:00+05:30'); end $f$;

create function pg_temp.zr_story() returns uuid language sql stable as $$ select id from public.daily_stories where circle_id = pg_temp.zr_k() and local_date = date '2026-06-15' $$;
create function pg_temp.zr_claims(p_at timestamptz) returns text language sql as $$
  select coalesce(string_agg(kind, ',' order by kind), 'none') from private.notify_claim_work(p_at, 100) where user_id = pg_temp.zr_u() $$;
create function pg_temp.zr_row(p_k int) returns text language sql stable as $$
  select status || coalesce('/' || skip_reason, '') from public.capture_reminders where story_id = pg_temp.zr_story() and user_id = pg_temp.zr_u() and k = p_k $$;
create function pg_temp.zr_settle() returns void language sql as $$
  update public.capture_reminders x set status = 'sent', sent_at = now() where x.user_id = pg_temp.zr_u() and x.status = 'claimed';
  update public.notification_claims c set state = 'sent' where c.user_id = pg_temp.zr_u() and c.state = 'claimed' $$;
create function pg_temp.zr_post(p_slot int, p_status text, p_at timestamptz) returns void language sql as $$
  insert into public.daily_posts (id, circle_id, user_id, story_id, local_date, slot, section, status, request_id, captured_at, captured_at_source, width, height, display_path, thumb_path, committed_at, expires_at)
  select v.id, pg_temp.zr_k(), pg_temp.zr_u(), pg_temp.zr_story(), date '2026-06-15', p_slot, p_slot, p_status, gen_random_uuid(), p_at, 'camera_client', 1080, 1440,
         pg_temp.zr_k() || '/2026-06-15/' || pg_temp.zr_u() || '/' || v.id || '/display.webp', pg_temp.zr_k() || '/2026-06-15/' || pg_temp.zr_u() || '/' || v.id || '/thumb.webp',
         case when p_status = 'ready' then p_at end, p_at + interval '30 minutes'
    from (select gen_random_uuid() as id) v $$;

-- ===== the schedule, in Asia/Kolkata =====
select is((select string_agg(to_char(send_at at time zone 'Asia/Kolkata', 'HH24:MI'), ',' order by k) from public.capture_reminders where story_id = pg_temp.zr_story() and user_id = pg_temp.zr_u()),
  '10:00,14:30,19:00,23:30', '1 four photos a day: a reminder 30 minutes before each section closes, in the member''s zone');

-- ===== each section on its own, once =====
select is(pg_temp.zr_claims(timestamptz '2026-06-15 09:59:59+05:30'), 'none', '2 nothing before the first reminder is due');
select is(pg_temp.zr_claims(timestamptz '2026-06-15 10:00:05+05:30'), 'capture', '3 section 1 is claimed');
select pg_temp.zr_settle();
select is(pg_temp.zr_claims(timestamptz '2026-06-15 10:01:05+05:30'), 'none', '4 and never a second time');
select is(pg_temp.zr_claims(timestamptz '2026-06-15 14:30:05+05:30'), 'capture', '5 an earlier sent reminder does not suppress section 2');
select pg_temp.zr_settle();

-- ===== only a ready photo counts as done =====
select pg_temp.zr_post(3, 'expired', timestamptz '2026-06-15 16:00:00+05:30');
select pg_temp.zr_post(3, 'pending', timestamptz '2026-06-15 18:55:00+05:30');
select is(pg_temp.zr_claims(timestamptz '2026-06-15 19:00:05+05:30'), 'capture', '6 a failed attempt and an unfinished upload do not mark section 3 as done');
select pg_temp.zr_settle();
select is(pg_temp.zr_row(1) || ',' || pg_temp.zr_row(2) || ',' || pg_temp.zr_row(3), 'sent,sent,sent', '7 three reminders, three sections');

-- ===== a filled section: no push, and the record says why =====
select pg_temp.zr_post(4, 'ready', timestamptz '2026-06-15 22:30:00+05:30');
select is(pg_temp.zr_claims(timestamptz '2026-06-15 23:30:05+05:30'), 'none', '8 a ready photo suppresses that section''s reminder');
select is(private.notify_work_due(timestamptz '2026-06-15 23:30:05+05:30'), false, '9 and it does not count as due work');
select private.drop_unsendable_reminders(timestamptz '2026-06-16 00:04:00+05:30');
select is(pg_temp.zr_row(4), 'pending', '10 it stays pending for 35 minutes, so a removed photo can make it eligible again');
select private.drop_unsendable_reminders(timestamptz '2026-06-16 00:05:30+05:30');
select is(pg_temp.zr_row(4), 'skipped/section_filled', '11 then it is closed as section_filled, not as late');

-- ===== a genuinely missed reminder is still late =====
update public.capture_reminders set status = 'pending', skip_reason = null, sent_at = null, claimed_at = null, notify_claim_id = null where story_id = pg_temp.zr_story() and user_id = pg_temp.zr_u() and k = 2;
select private.drop_unsendable_reminders(timestamptz '2026-06-15 15:06:00+05:30');
select is(pg_temp.zr_row(2), 'skipped/late', '12 no photo and more than 35 minutes late: late');
select is(pg_temp.zr_row(1), 'sent', '13 a sent reminder is never relabelled');

-- ===== the scheduler's call =====
select ok((select p.prosrc ~ 'timeout_milliseconds := 30000' from pg_proc p where p.oid = 'private.invoke_notifications(timestamptz)'::regprocedure), '14 the scheduler waits 30 seconds for the dispatcher');
select ok(not has_function_privilege('anon', 'private.invoke_notifications(timestamptz)', 'execute') and not has_function_privilege('authenticated', 'private.invoke_notifications(timestamptz)', 'execute') and not has_function_privilege('service_role', 'private.invoke_notifications(timestamptz)', 'execute'), '15 invoke_notifications stays closed to every API role');
select ok(not has_function_privilege('anon', 'private.drop_unsendable_reminders(timestamptz)', 'execute') and not has_function_privilege('authenticated', 'private.drop_unsendable_reminders(timestamptz)', 'execute') and not has_function_privilege('service_role', 'private.drop_unsendable_reminders(timestamptz)', 'execute'), '16 drop_unsendable_reminders stays closed to every API role');

select * from finish();
rollback;
