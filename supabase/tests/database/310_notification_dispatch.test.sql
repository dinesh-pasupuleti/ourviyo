-- Migration 27: claims, recheck-before-dispatch, completion, bounded release, receipts, daily budget, nonce, tick. Synthetic data, rolled back.
begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
-- The development database runs the real scheduler every minute. A tick takes this lock and skips if it is held, so wait
-- for any live run and keep the lock: this file's ticks are then never skipped, and no live heartbeat lands between them.
do $lock$ begin perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('ourviyo_scheduler_tick')); end $lock$;

select plan(116);

update public.app_config set max_circle_members = 20, max_circles_per_user = 5, active_day_start = '06:00', reminder_lead_minutes = 30, notifications_enabled = true, daily_notification_cap = 10;

create function pg_temp.zd_u(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000310' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.zd_k(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000311' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.zd_tok(i int) returns text language sql immutable as $$ select 'ExponentPushToken[zdisp' || lpad(i::text, 6, '0') || 'abcdefghij]' $$;
create function pg_temp.zd_try(p_sql text) returns text language plpgsql as $f$
declare r text;
begin execute p_sql into r; return coalesce(r, 'null'); exception when others then if sqlstate in ('57014', '40P01', '40001') then raise; end if; return 'ERR ' || sqlstate || ' ' || sqlerrm; end $f$;
create function pg_temp.zd_as(p_role text, p_sql text) returns text language plpgsql as $f$
declare r text;
begin
  perform set_config('request.jwt.claims', json_build_object('role', p_role)::text, true);
  perform set_config('role', p_role, true);
  begin execute p_sql into r; perform set_config('role', 'postgres', true); return coalesce(r, 'null');
  exception when others then perform set_config('role', 'postgres', true); return 'ERR ' || sqlstate || ' ' || sqlerrm; end;
end $f$;

insert into auth.users (id, email, raw_user_meta_data)
  select pg_temp.zd_u(g), 'zd-' || g || '@example.invalid', json_build_object('timezone', 'UTC')::jsonb from generate_series(1, 9) g;
update public.profiles set onboarded_at = now(), age_confirmed_at = now() where id::text like '00000000-0000-4000-8000-00000310%';
update public.notification_prefs set push_opt_in_at = timestamptz '2026-06-01 00:00+00' where user_id::text like '00000000-0000-4000-8000-00000310%';   -- everyone has opted in inside the app (the opt-in itself is tested in 320)
create function pg_temp.zd_s(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000312' || lpad(to_hex(n), 4, '0'))::uuid $$;
insert into auth.sessions (id, user_id) select pg_temp.zd_s(g), pg_temp.zd_u(g) from generate_series(1, 9) g;
create function pg_temp.zd_fix() returns void language sql as $$ update public.push_tokens t set session_id = (select s.id from auth.sessions s where s.user_id = t.user_id limit 1) where t.session_id is null $$;

create function pg_temp.zd_circle(p_n int, p_date date, p_at timestamptz, p_users int[]) returns void language plpgsql as $f$
declare u int;
begin
  insert into public.circles (id, name, owner_id, current_photo_limit, frozen_through_date) values (pg_temp.zd_k(p_n), 'zd' || p_n, pg_temp.zd_u(p_users[1]), 4, p_date - 1);
  insert into public.circle_photo_limits (circle_id, effective_from_date, photo_limit, set_by) values (pg_temp.zd_k(p_n), p_date - 1, 4, pg_temp.zd_u(p_users[1]));
  foreach u in array p_users loop
    insert into public.circle_memberships (circle_id, user_id, role, first_eligible_date) values (pg_temp.zd_k(p_n), pg_temp.zd_u(u), case when u = p_users[1] then 'owner' else 'member' end, p_date);
  end loop;
  perform private.ensure_frozen_as_of(pg_temp.zd_k(p_n), p_at);
end $f$;
create function pg_temp.zd_story(p_circle int) returns uuid language sql stable as $$ select id from public.daily_stories where circle_id = pg_temp.zd_k(p_circle) and local_date = date '2026-06-15' $$;
create function pg_temp.zd_post(p_circle int, p_user int, p_at timestamptz, p_slot int) returns uuid language plpgsql as $f$
declare v_id uuid := gen_random_uuid(); v_s public.daily_stories%rowtype;
begin
  select * into v_s from public.daily_stories where id = pg_temp.zd_story(p_circle);
  insert into public.daily_posts (id, circle_id, user_id, story_id, local_date, slot, section, status, request_id, captured_at, captured_at_source, width, height, display_path, thumb_path, committed_at)
  values (v_id, v_s.circle_id, pg_temp.zd_u(p_user), v_s.id, v_s.local_date, p_slot, p_slot, 'ready', gen_random_uuid(), p_at, 'camera_client', 1080, 1440,
          v_s.circle_id || '/' || v_s.local_date || '/' || pg_temp.zd_u(p_user) || '/' || v_id || '/display.webp', v_s.circle_id || '/' || v_s.local_date || '/' || pg_temp.zd_u(p_user) || '/' || v_id || '/thumb.webp', p_at);
  insert into public.daily_contributions (circle_id, user_id, local_date) values (v_s.circle_id, pg_temp.zd_u(p_user), v_s.local_date) on conflict do nothing;
  return v_id;
end $f$;
create function pg_temp.zd_claims(p_at timestamptz) returns text language sql as $$
  select coalesce(string_agg(right(user_id::text, 2) || ':' || kind, ',' order by user_id, kind), 'none') from private.notify_claim_work(p_at, 100) $$;
create function pg_temp.zd_n(p_user int) returns bigint language sql as $$
  select coalesce(sum(n), 0) from public.notification_daily_counts where user_id = pg_temp.zd_u(p_user) $$;

-- circle 1 (2026-06-15, UTC): users 1, 2, 3 post; 4 is a member who posted nothing. Tokens for 1, 2, 4. Finalized after midnight; reveal 2026-06-16 06:00Z.
select pg_temp.zd_circle(1, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[1, 2, 3, 4]);
select pg_temp.zd_post(1, 1, timestamptz '2026-06-15 07:00:00+00', 1), pg_temp.zd_post(1, 2, timestamptz '2026-06-15 13:00:00+00', 2), pg_temp.zd_post(1, 3, timestamptz '2026-06-15 18:00:00+00', 3);
select private.finalize_story_core(pg_temp.zd_story(1), timestamptz '2026-06-16 00:00:00+00');
insert into public.push_tokens (token, user_id, platform) values (pg_temp.zd_tok(1), pg_temp.zd_u(1), 'ios'), (pg_temp.zd_tok(2), pg_temp.zd_u(2), 'android'), (pg_temp.zd_tok(4), pg_temp.zd_u(4), 'ios');
select pg_temp.zd_fix();
update public.story_member_reveals set notify_status = 'pending', notify_skip_reason = null where story_id = pg_temp.zd_story(1);
update public.push_tokens set updated_at = timestamptz '2026-06-14 00:00+00';   -- registered before every instant used below

-- ===== highlight-ready claims ================================================================================================================
select is(pg_temp.zd_claims(timestamptz '2026-06-16 05:59:59+00'), 'none', '1 nothing before the reveal instant');
select is(pg_temp.zd_claims(timestamptz '2026-06-16 06:00:00+00'), '01:highlight,02:highlight,04:highlight', '2 at 06:00 members with a token and an accessible non-empty story are claimed (user 3 has no token)');
select is((select string_agg(notify_status, ',' order by user_id) from public.story_member_reveals where story_id = pg_temp.zd_story(1) and user_id in (pg_temp.zd_u(1), pg_temp.zd_u(2), pg_temp.zd_u(3), pg_temp.zd_u(4))), 'claimed,claimed,pending,claimed', '3 the three are claimed; the one without a token stays pending');
select is(pg_temp.zd_claims(timestamptz '2026-06-16 06:00:30+00'), 'none', '4 a second pass never re-claims (at most once)');
select is(pg_temp.zd_n(1) || '/' || pg_temp.zd_n(2), '1/1', '5 one budget slot taken per logical notification');
select is((select count(*) from public.notification_claims where state = 'claimed'), 3::bigint, '6 three open claim rows');

-- ===== recheck immediately before dispatch ====================================================================================================
create temp table zd_c as select claim_id, user_id from public.notification_claims where state = 'claimed';
create temp table zd_rc as select * from private.notify_recheck_core(timestamptz '2026-06-16 06:00:40+00', array(select claim_id from zd_c));
select is((select count(*) from zd_rc), 3::bigint, '7 recheck passes all three');
select is((select count(*) from private.notify_recheck_core(timestamptz '2026-06-16 06:00:41+00', array(select claim_id from zd_c))), 0::bigint, '7b a claim''s tokens are handed out ONCE: a second recheck returns nothing (no duplicate send)');
select is((select string_agg(distinct state, ',') from public.notification_claims where claim_id in (select claim_id from zd_c)), 'dispatching', '7c and the claims are now dispatching');
update public.notification_claims set state = 'claimed' where claim_id in (select claim_id from zd_c);   -- fixture rewind, so the checks below can recheck each claim again
select is((select tokens::text from zd_rc where user_id = pg_temp.zd_u(2)), '{' || pg_temp.zd_tok(2) || '}', '8 it returns that account''s CURRENT tokens');
select ok((select ttl_seconds between 60 and 12 * 3600 from zd_rc where user_id = pg_temp.zd_u(2)), '9 the push lifetime never exceeds the 12 hour stale cutoff');
select is((select story_id from zd_rc where user_id = pg_temp.zd_u(2)), pg_temp.zd_story(1), '10 a single story is addressed by id (deep link target)');
select ok((select tag ~ '^[0-9a-f]{16}$' and tag = private.notification_tag(pg_temp.zd_u(2)) from zd_rc where user_id = pg_temp.zd_u(2)), '11 the account tag is returned for the payload');
-- device token reassigned to another account before dispatch: user 4's token moves to user 9, user 4 has none left
update public.push_tokens set user_id = pg_temp.zd_u(9) where token = pg_temp.zd_tok(4);
select is((select count(*) from private.notify_recheck_core(timestamptz '2026-06-16 06:00:41+00', array(select claim_id from zd_c where user_id = pg_temp.zd_u(4)))), 0::bigint, '12 a token reassigned after the claim is NEVER used for the old account');
select is((select state from public.notification_claims where claim_id = (select claim_id from zd_c where user_id = pg_temp.zd_u(4))) || '/' || pg_temp.zd_n(4), 'released/0', '13 the claim is closed and its budget slot refunded');
select is((select notify_status from public.story_member_reveals where story_id = pg_temp.zd_story(1) and user_id = pg_temp.zd_u(4)), 'pending', '14 provably unsent, so the highlight goes back to pending (it can still be sent if a token returns, within 12 hours)');
-- a member who leaves, and one who requests deletion, between claim and send
update public.circle_memberships set left_at = timestamptz '2026-06-16 06:00:42+00', left_reason = 'left' where circle_id = pg_temp.zd_k(1) and user_id = pg_temp.zd_u(1);
select is((select count(*) from private.notify_recheck_core(timestamptz '2026-06-16 06:00:43+00', array(select claim_id from zd_c where user_id = pg_temp.zd_u(1)))), 0::bigint, '15 a member who left in the meantime gets nothing');
select is(pg_temp.zd_n(1), 0::bigint, '16 refunded');
-- preference turned off in the meantime
update public.notification_prefs set highlight_ready_enabled = false where user_id = pg_temp.zd_u(2);
select is((select count(*) from private.notify_recheck_core(timestamptz '2026-06-16 06:00:44+00', array(select claim_id from zd_c where user_id = pg_temp.zd_u(2)))), 0::bigint, '17 a preference switched off in the meantime is honoured');
update public.notification_prefs set highlight_ready_enabled = true where user_id = pg_temp.zd_u(2);
select is((select state from public.notification_claims where claim_id = (select claim_id from zd_c where user_id = pg_temp.zd_u(2))), 'skipped', '18 and that claim is closed (it is not re-sent when the switch comes back on)');

-- ===== completion, release, at-most-once =====================================================================================================
-- user 1 is back as a member for fresh fixtures: a second circle/day below. First: completion on a fresh claim.
update public.circle_memberships set left_at = null, left_reason = null where circle_id = pg_temp.zd_k(1) and user_id = pg_temp.zd_u(1);
update public.story_member_reveals set notify_status = 'pending', notify_skip_reason = null, notify_claim_id = null, notify_claimed_at = null where story_id = pg_temp.zd_story(1) and user_id in (pg_temp.zd_u(1), pg_temp.zd_u(2));
select is(pg_temp.zd_claims(timestamptz '2026-06-16 09:00:00+00'), '01:highlight,02:highlight', '19 pending reveals are claimable again only because the fixture reset them');
create temp table zd_c2 as select claim_id, user_id from public.notification_claims where state = 'claimed';
select count(*) from private.notify_recheck_core(timestamptz '2026-06-16 09:00:02+00', array(select claim_id from zd_c2));   -- the dispatcher's recheck
select is(private.notify_complete_core(timestamptz '2026-06-16 09:00:03+00', gen_random_uuid(), '[]'::jsonb, false), 'ignored', '19b completing an unknown claim does nothing');
select is(private.notify_complete_core(timestamptz '2026-06-16 09:00:05+00', (select claim_id from zd_c2 where user_id = pg_temp.zd_u(2)),
  jsonb_build_array(jsonb_build_object('token', pg_temp.zd_tok(2), 'status', 'ok', 'ticket_id', 'ticket-0001-abcdef')), false), 'sent', '20 an accepted ticket completes the claim');
select is((select notify_status from public.story_member_reveals where story_id = pg_temp.zd_story(1) and user_id = pg_temp.zd_u(2)), 'sent', '21 the reveal row is sent');
select is((select count(*) from public.push_deliveries where user_id = pg_temp.zd_u(2) and token_hash = encode(sha256(convert_to(pg_temp.zd_tok(2), 'UTF8')), 'hex')), 1::bigint, '22 the ticket is recorded against a hash of the token, never the token');
select is(private.notify_complete_core(timestamptz '2026-06-16 09:00:06+00', (select claim_id from zd_c2 where user_id = pg_temp.zd_u(2)), '[]'::jsonb, false), 'ignored', '23 completing twice is a harmless no-op');
select is(private.notify_release_core(timestamptz '2026-06-16 09:00:07+00', (select claim_id from zd_c2 where user_id = pg_temp.zd_u(2))), 'ignored', '24 a settled claim can never be released (no resend)');
-- all tokens dead: no registered device
select is(private.notify_complete_core(timestamptz '2026-06-16 09:00:08+00', (select claim_id from zd_c2 where user_id = pg_temp.zd_u(1)),
  jsonb_build_array(jsonb_build_object('token', pg_temp.zd_tok(1), 'status', 'error', 'error', 'DeviceNotRegistered')), false), 'no_registered_device', '25 DeviceNotRegistered everywhere: skipped, not sent');
select is((select count(*) from public.push_tokens where token = pg_temp.zd_tok(1)), 0::bigint, '26 and the dead token is removed');
select is(pg_temp.zd_n(1), 0::bigint, '27 with the budget slot refunded');
-- a token of ANOTHER account in the results is never deleted
insert into public.push_tokens (token, user_id, platform) values (pg_temp.zd_tok(5), pg_temp.zd_u(5), 'ios');
select pg_temp.zd_fix();
update public.story_member_reveals set notify_status = 'pending', notify_claim_id = null, notify_claimed_at = null where story_id = pg_temp.zd_story(1) and user_id = pg_temp.zd_u(2);
insert into public.push_tokens (token, user_id, platform) values (pg_temp.zd_tok(6), pg_temp.zd_u(2), 'ios') on conflict do nothing;
select pg_temp.zd_fix();
create temp table zd_c3 as select claim_id from private.notify_claim_work(timestamptz '2026-06-16 09:30:00+00', 100) where user_id = pg_temp.zd_u(2);
select is((select count(*) from private.notify_recheck_core(timestamptz '2026-06-16 09:30:00.5+00', array(select claim_id from zd_c3))), 1::bigint, '27a control: the claim exists and is rechecked (test 28 below is not vacuous)');
select private.notify_complete_core(timestamptz '2026-06-16 09:30:01+00', (select claim_id from zd_c3), jsonb_build_array(jsonb_build_object('token', pg_temp.zd_tok(5), 'status', 'error', 'error', 'DeviceNotRegistered')), false);
select is((select count(*) from public.push_tokens where token = pg_temp.zd_tok(5)), 1::bigint, '28 a result naming another account''s token never deletes it');
-- release: only for a request that provably reached nobody; bounded
update public.story_member_reveals set notify_status = 'pending', notify_claim_id = null, notify_claimed_at = null, attempts = 0 where story_id = pg_temp.zd_story(1) and user_id = pg_temp.zd_u(2);
create temp table zd_c4 as select claim_id from private.notify_claim_work(timestamptz '2026-06-16 10:00:00+00', 100) where user_id = pg_temp.zd_u(2);
select is(private.notify_release_core(timestamptz '2026-06-16 10:00:01+00', (select claim_id from zd_c4)), 'released', '29 a request Expo provably did not accept is released');
select is((select notify_status from public.story_member_reveals where story_id = pg_temp.zd_story(1) and user_id = pg_temp.zd_u(2)) || '/' || pg_temp.zd_n(2), 'pending/1', '30 back to pending; the budget slot of the claim is refunded (the earlier SENT claim of the day keeps its own slot)');
update public.story_member_reveals set attempts = 5 where story_id = pg_temp.zd_story(1) and user_id = pg_temp.zd_u(2);
create temp table zd_c5 as select claim_id from private.notify_claim_work(timestamptz '2026-06-16 10:05:00+00', 100) where user_id = pg_temp.zd_u(2);
select is(private.notify_release_core(timestamptz '2026-06-16 10:05:01+00', (select claim_id from zd_c5)), 'skipped', '31 after the bounded number of attempts it is dropped, not retried forever');
-- an ambiguous outcome is never released: unconfirmed counts as sent
update public.story_member_reveals set notify_status = 'pending', notify_claim_id = null, notify_claimed_at = null, attempts = 0 where story_id = pg_temp.zd_story(1) and user_id = pg_temp.zd_u(2);
create temp table zd_c6 as select claim_id from private.notify_claim_work(timestamptz '2026-06-16 10:10:00+00', 100) where user_id = pg_temp.zd_u(2);
select count(*) from private.notify_recheck_core(timestamptz '2026-06-16 10:10:02+00', array(select claim_id from zd_c6));
select is(private.notify_complete_core(timestamptz '2026-06-16 10:10:05+00', (select claim_id from zd_c6), '[]'::jsonb, true), 'sent', '32 an unconfirmed (ambiguous) outcome is recorded as sent and never retried');

-- ===== stale, empty, quiet hours, kill switch ===================================================================================================
update public.story_member_reveals set notify_status = 'pending', notify_claim_id = null, notify_claimed_at = null where story_id = pg_temp.zd_story(1) and user_id = pg_temp.zd_u(2);
select is(pg_temp.zd_claims(timestamptz '2026-06-16 20:00:01+00'), 'none', '33 a highlight older than 12 hours is never sent');
select is((select notify_skip_reason from public.story_member_reveals where story_id = pg_temp.zd_story(1) and user_id = pg_temp.zd_u(2)), 'stale', '34 and is marked stale');
update public.story_member_reveals set notify_status = 'pending', notify_skip_reason = null where story_id = pg_temp.zd_story(1) and user_id = pg_temp.zd_u(2);
update public.notification_prefs set quiet_hours_start = '07:00', quiet_hours_end = '09:00' where user_id = pg_temp.zd_u(2);
select is(pg_temp.zd_claims(timestamptz '2026-06-16 08:30:00+00'), 'none', '35 inside quiet hours a highlight is not claimed...');
select is(pg_temp.zd_claims(timestamptz '2026-06-16 09:00:00+00'), '02:highlight', '36 ...and is sent when they end (still inside the 12 hours)');
update public.notification_prefs set quiet_hours_start = null, quiet_hours_end = null where user_id = pg_temp.zd_u(2);
update public.story_member_reveals set notify_status = 'pending', notify_claim_id = null, notify_claimed_at = null where story_id = pg_temp.zd_story(1) and user_id = pg_temp.zd_u(2);
update public.app_config set notifications_enabled = false;
select is(pg_temp.zd_claims(timestamptz '2026-06-16 09:05:00+00'), 'none', '37 the kill switch stops all claims');
select is(private.notify_work_due(timestamptz '2026-06-16 09:05:00+00'), true, '38 while off, only unfinished claims and receipts are still work (they must be settled); no new claim is made (37)');
update public.app_config set notifications_enabled = true;
update public.story_member_reveals set notify_status = 'pending', notify_claim_id = null, notify_claimed_at = null where story_id = pg_temp.zd_story(1) and user_id = pg_temp.zd_u(2);
-- an empty day never produces a highlight
select pg_temp.zd_circle(2, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[7, 8]);
select private.finalize_story_core(pg_temp.zd_story(2), timestamptz '2026-06-16 00:00:00+00');
insert into public.push_tokens (token, user_id, platform) values (pg_temp.zd_tok(7), pg_temp.zd_u(7), 'ios');
select pg_temp.zd_fix();
select is(pg_temp.zd_claims(timestamptz '2026-06-16 09:10:00+00'), '02:highlight', '39 an empty story produces no highlight notification (only the real one is claimed)');
select is((select count(*) from public.story_member_reveals where story_id = pg_temp.zd_story(2) and notify_status = 'skipped' and notify_skip_reason = 'empty_story'), (select count(*) from public.story_member_reveals where story_id = pg_temp.zd_story(2)), '39b control: the empty story has reveal rows and every one is closed as empty_story');

-- ===== daily budget with highlight priority =======================================================================================================
update public.app_config set daily_notification_cap = 2;
select is(array[private.notification_budget_take(pg_temp.zd_u(8), timestamptz '2026-06-16 12:00+00', 'capture') is not null, private.notification_budget_take(pg_temp.zd_u(8), timestamptz '2026-06-16 12:00+00', 'capture') is not null,
                private.notification_budget_take(pg_temp.zd_u(8), timestamptz '2026-06-16 12:00+00', 'highlight') is not null, private.notification_budget_take(pg_temp.zd_u(8), timestamptz '2026-06-16 12:00+00', 'highlight') is not null],
          array[true, false, true, false], '40 with a cap of 2 a reminder can take only 1 slot, leaving the last for a highlight; then nothing');
update public.app_config set daily_notification_cap = 10;
select is(private.notification_budget_take(pg_temp.zd_u(8), timestamptz '2026-06-17 00:30+00', 'capture'), date '2026-06-17', '41 a new local day starts a fresh budget (day = the user''s local date)');
select is(private.notification_budget_take(null, now(), 'capture'), null::date, '42 an unknown user takes nothing');

-- ===== consolidated reminders =======================================================================================================================
select pg_temp.zd_circle(3, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[6]);
select pg_temp.zd_circle(4, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[6]);
insert into public.push_tokens (token, user_id, platform) values (pg_temp.zd_tok(60), pg_temp.zd_u(6), 'ios');
select pg_temp.zd_fix();
create temp table zd_r as select claim_id from private.notify_claim_work(timestamptz '2026-06-15 10:01:00+00', 100) where user_id = pg_temp.zd_u(6);
select is((select count(*) from zd_r), 1::bigint, '43 two circles'' due reminders become ONE logical notification');
select is((select count(*) from public.capture_reminders where notify_claim_id = (select claim_id from zd_r)), 2::bigint, '44 carrying both reminders');
select pg_temp.zd_post(3, 6, timestamptz '2026-06-15 10:03:00+00', 1);
select is((select count(*) from private.notify_recheck_core(timestamptz '2026-06-15 10:04:00+00', array(select claim_id from zd_r))), 1::bigint, '47 after one circle''s section is filled the reminder still goes (the other is open)');
select is((select count(*) from public.capture_reminders where user_id = pg_temp.zd_u(6) and story_id = pg_temp.zd_story(3) and k = 1 and status = 'pending' and notify_claim_id is null), 1::bigint, '48 the filled section''s reminder goes back to pending untouched (a removed photo makes it eligible again)');
select pg_temp.zd_post(4, 6, timestamptz '2026-06-15 10:05:00+00', 1);
update public.notification_claims set state = 'claimed' where claim_id = (select claim_id from zd_r);   -- fixture rewind
select is((select count(*) from private.notify_recheck_core(timestamptz '2026-06-15 10:06:00+00', array(select claim_id from zd_r))), 0::bigint, '49 when both sections are filled nothing is sent');

-- ===== nonce =========================================================================================================================================
delete from public.notify_nonces;   -- a live nonce the scheduler left behind would block the explicit-instant issues below (rolled back)
select is(pg_temp.zd_try($$select private.notify_consume_nonce(now(), 'nonsense')$$), 'ERR 28000 invalid_nonce', '50 a malformed nonce is refused');
select is(pg_temp.zd_try($$select private.notify_consume_nonce(now(), repeat('a', 64))$$), 'ERR 28000 invalid_nonce', '51 an unknown nonce is refused');
create temp table zd_n1 as select private.notify_issue_nonce(timestamptz '2026-06-16 12:00:00+00') as n;
select ok((select n ~ '^[0-9a-f]{64}$' from zd_n1), '52 a nonce is 64 hex characters');
select is((select private.notify_issue_nonce(timestamptz '2026-06-16 12:00:30+00')), null, '53 only one is outstanding at a time');
select is(pg_temp.zd_try(format('select private.notify_consume_nonce(%L, %L)::text', timestamptz '2026-06-16 12:00:10+00', (select n from zd_n1))), '', '54 it is accepted once');
select is(pg_temp.zd_try(format('select private.notify_consume_nonce(%L, %L)::text', timestamptz '2026-06-16 12:00:11+00', (select n from zd_n1))), 'ERR 28000 invalid_nonce', '55 and never again');
create temp table zd_n2 as select private.notify_issue_nonce(timestamptz '2026-06-16 12:10:00+00') as n;
select is(pg_temp.zd_try(format('select private.notify_consume_nonce(%L, %L)::text', timestamptz '2026-06-16 12:12:01+00', (select n from zd_n2))), 'ERR 28000 invalid_nonce', '56 an expired nonce is refused');

-- ===== decisions: quiet hours DROP reminders, onboarding, removal makes a section reminder-eligible again, revoked sessions ======================
select pg_temp.zd_circle(5, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[5]);
update public.notification_prefs set quiet_hours_start = '10:00', quiet_hours_end = '10:03' where user_id = pg_temp.zd_u(5);
select is((select count(*) from private.notify_claim_work(timestamptz '2026-06-15 10:01:00+00', 100) where user_id = pg_temp.zd_u(5)), 0::bigint, '57a a reminder inside quiet hours is not claimed');
select is((select r.status || '/' || r.skip_reason from public.capture_reminders r where r.user_id = pg_temp.zd_u(5) and r.story_id = pg_temp.zd_story(5) and r.k = 1), 'skipped/quiet_hours', '57b it is dropped, not deferred');
select is((select count(*) from private.notify_claim_work(timestamptz '2026-06-15 10:04:00+00', 100) where user_id = pg_temp.zd_u(5)), 0::bigint, '57c no backlog is delivered when quiet hours end');
-- remove, then resubmit: a filled section is only FILTERED, so removing the photo makes its reminder eligible again while time remains
select pg_temp.zd_circle(6, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[7]);
insert into public.push_tokens (token, user_id, platform) values (pg_temp.zd_tok(75), pg_temp.zd_u(7), 'ios');
select pg_temp.zd_fix();
create temp table zd_pp as select pg_temp.zd_post(6, 7, timestamptz '2026-06-15 09:58:00+00', 1) as id;
select is((select count(*) from private.notify_claim_work(timestamptz '2026-06-15 10:01:00+00', 100) where user_id = pg_temp.zd_u(7)), 0::bigint, '57d a filled section is not reminded');
select is((select r.status from public.capture_reminders r where r.user_id = pg_temp.zd_u(7) and r.story_id = pg_temp.zd_story(6) and r.k = 1), 'pending', '57e but its reminder is left pending, not closed');
delete from public.daily_posts where id = (select id from zd_pp);
select is((select count(*) from private.notify_claim_work(timestamptz '2026-06-15 10:04:00+00', 100) where user_id = pg_temp.zd_u(7)), 1::bigint, '57g after the photo is removed the reminder is eligible again while the section is open');
-- an account that has not onboarded never gets a highlight
update public.story_member_reveals set notify_status = 'pending', notify_claim_id = null, notify_claimed_at = null, notify_skip_reason = null where story_id = pg_temp.zd_story(1) and user_id = pg_temp.zd_u(2);
update public.profiles set onboarded_at = null where id = pg_temp.zd_u(2);
select is(pg_temp.zd_claims(timestamptz '2026-06-16 10:30:00+00'), 'none', '57h an account that has not completed onboarding is never claimed');
update public.profiles set onboarded_at = now() where id = pg_temp.zd_u(2);
-- a revoked session stops notifications: not claimed, and not dispatched if revoked after the claim
delete from auth.sessions where id = pg_temp.zd_s(2);
select is(pg_temp.zd_claims(timestamptz '2026-06-16 10:31:00+00'), 'none', '57i a user whose session is gone has no live token: nothing is claimed');
insert into auth.sessions (id, user_id) values (pg_temp.zd_s(2), pg_temp.zd_u(2));
select is(pg_temp.zd_claims(timestamptz '2026-06-16 10:32:00+00'), '02:highlight', '57j with a live session it is claimed');
delete from auth.sessions where id = pg_temp.zd_s(2);
select is((select count(*) from private.notify_recheck_core(timestamptz '2026-06-16 10:32:30+00', array(select claim_id from public.notification_claims where user_id = pg_temp.zd_u(2) and state = 'claimed'))), 0::bigint, '57k a session revoked between claim and dispatch: no token is handed out');
select is((select state from public.notification_claims where user_id = pg_temp.zd_u(2) order by created_at desc limit 1), 'released', '57l and the claim is closed (the budget slot is refunded)');
insert into auth.sessions (id, user_id) values (pg_temp.zd_s(2), pg_temp.zd_u(2));

-- ===== no backlog: quiet hours at the send instant, lateness, no live token, fences ============================================================
select pg_temp.zd_circle(7, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[8]);
update public.notification_prefs set quiet_hours_start = '09:30', quiet_hours_end = '10:20' where user_id = pg_temp.zd_u(8);
insert into public.push_tokens (token, user_id, platform) values (pg_temp.zd_tok(80), pg_temp.zd_u(8), 'ios');
select pg_temp.zd_fix();
select is((select count(*) from private.notify_claim_work(timestamptz '2026-06-15 10:50:00+00', 100) where user_id = pg_temp.zd_u(8)), 0::bigint, '57m a reminder that is 50 minutes late is not sent (a later run never delivers a backlog)');
select is((select r.skip_reason from public.capture_reminders r where r.user_id = pg_temp.zd_u(8) and r.story_id = pg_temp.zd_story(7) and r.k = 1), 'late', '57n it is dropped as late');
select pg_temp.zd_circle(8, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[9]);
update public.notification_prefs set quiet_hours_start = '09:30', quiet_hours_end = '10:20' where user_id = pg_temp.zd_u(9);
select private.drop_unsendable_reminders(timestamptz '2026-06-15 10:04:00+00');
select is((select r.skip_reason from public.capture_reminders r where r.user_id = pg_temp.zd_u(9) and r.story_id = pg_temp.zd_story(8) and r.k = 1), 'quiet_hours', '57o the tick drops it as soon as it falls due inside quiet hours (no dispatcher run needed)');
select is(private.drop_unsendable_reminders(timestamptz '2026-06-15 10:05:00+00'), 0, '57p dropping is idempotent');
-- a member with no usable token: the reminder is handed back untouched and stays eligible
select pg_temp.zd_circle(9, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[3]);
insert into public.push_tokens (token, user_id, platform) values (pg_temp.zd_tok(33), pg_temp.zd_u(3), 'ios');
select is((select count(*) from private.notify_claim_work(timestamptz '2026-06-15 10:02:00+00', 100) where user_id = pg_temp.zd_u(3)), 0::bigint, '57q a token with no live session is not used');
select is((select r.status from public.capture_reminders r where r.user_id = pg_temp.zd_u(3) and r.story_id = pg_temp.zd_story(9) and r.k = 1), 'pending', '57r and the reminder stays pending (not closed)');
select pg_temp.zd_fix();
select is((select count(*) from private.notify_claim_work(timestamptz '2026-06-15 10:04:00+00', 100) where user_id = pg_temp.zd_u(3)), 1::bigint, '57s once the account has a live token it is sent while the section is open');
-- a token not re-registered for 14 days is no longer live
update public.push_tokens set updated_at = timestamptz '2026-05-01 00:00+00' where token = pg_temp.zd_tok(33);
select is(private.has_live_push_token(pg_temp.zd_u(3), timestamptz '2026-06-15 10:06:00+00'), false, '57t a device not seen for 14 days stops being used');
-- a not-registered answer never deletes a token registered after the claim was dispatched
select pg_temp.zd_circle(10, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[4]);
update public.push_tokens set updated_at = timestamptz '2026-06-15 10:05:30+00' where token = pg_temp.zd_tok(33);

-- fences: a not-registered ticket never deletes a token registered after the dispatch; a replayed receipt deletes nothing
insert into public.push_tokens (token, user_id, platform, updated_at, session_id) values (pg_temp.zd_tok(41), pg_temp.zd_u(4), 'ios', timestamptz '2026-06-15 10:05+00', pg_temp.zd_s(4));
insert into public.notification_claims (claim_id, user_id, local_date, kind, state, dispatched_at, created_at) values ('00000000-0000-4000-8000-000003100099', pg_temp.zd_u(4), date '2026-06-15', 'highlight', 'dispatching', timestamptz '2026-06-15 10:00+00', timestamptz '2026-06-15 10:00+00');
select private.notify_complete_core(timestamptz '2026-06-15 10:06+00', '00000000-0000-4000-8000-000003100099', jsonb_build_array(jsonb_build_object('token', pg_temp.zd_tok(41), 'status', 'error', 'error', 'DeviceNotRegistered')), false);
select is((select count(*) from public.push_tokens where token = pg_temp.zd_tok(41)), 1::bigint, '57u a token registered after the send was dispatched is not deleted by its not-registered answer');
insert into public.push_tokens (token, user_id, platform, updated_at, session_id) values (pg_temp.zd_tok(42), pg_temp.zd_u(4), 'ios', timestamptz '2026-06-15 09:00+00', pg_temp.zd_s(4));
insert into public.push_deliveries (id, user_id, token_hash, kind, ticket_id, created_at, receipt_claimed_until, receipt_checked_at, outcome) values
  ('00000000-0000-4000-8000-000003100098', pg_temp.zd_u(4), encode(sha256(convert_to(pg_temp.zd_tok(42), 'UTF8')), 'hex'), 'highlight', 'ticket-rcpt-0098', timestamptz '2026-06-15 09:30+00', timestamptz '2026-06-15 10:00+00', timestamptz '2026-06-15 09:50+00', 'ok');
select private.notify_settle_receipts_core(jsonb_build_array(jsonb_build_object('id', '00000000-0000-4000-8000-000003100098', 'status', 'error', 'error', 'DeviceNotRegistered')));
select is((select count(*) from public.push_tokens where token = pg_temp.zd_tok(42)), 1::bigint, '57v a replayed receipt for an already-settled delivery deletes nothing');

-- the send instant inside quiet hours, evaluated after they end (within the 5 minutes): dropped as quiet_hours
update public.notification_prefs set quiet_hours_start = '09:30', quiet_hours_end = '10:02' where user_id = pg_temp.zd_u(4);
insert into public.push_tokens (token, user_id, platform, updated_at, session_id) values (pg_temp.zd_tok(43), pg_temp.zd_u(4), 'ios', timestamptz '2026-06-14 00:00+00', pg_temp.zd_s(4));
select private.drop_unsendable_reminders(timestamptz '2026-06-15 10:04:00+00');
select is((select r.skip_reason from public.capture_reminders r where r.user_id = pg_temp.zd_u(4) and r.story_id = pg_temp.zd_story(10) and r.k = 1), 'quiet_hours', '57w the send time (10:00) was inside quiet hours: dropped when first seen at 10:04, after they ended (10:02)');
-- the 5 minute lateness boundary (the reminder says the window closes in 30 minutes)
select pg_temp.zd_circle(11, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[2]);
select private.drop_unsendable_reminders(timestamptz '2026-06-15 10:04:59+00');
select is((select r.status from public.capture_reminders r where r.user_id = pg_temp.zd_u(2) and r.story_id = pg_temp.zd_story(11) and r.k = 1), 'pending', '57x 4 minutes 59 seconds late is still sendable');
select private.drop_unsendable_reminders(timestamptz '2026-06-15 10:05:00+00');
select is((select r.skip_reason from public.capture_reminders r where r.user_id = pg_temp.zd_u(2) and r.story_id = pg_temp.zd_story(11) and r.k = 1), 'late', '57y at exactly 5 minutes late it is dropped');
-- the capture lifecycle after a recheck: ttl, complete, and the claim row
create temp table zd_cap as select claim_id from public.notification_claims where user_id = pg_temp.zd_u(7) and kind = 'capture' and state = 'claimed';
select is((select count(*) from zd_cap), 1::bigint, '57z control: user 7 has an open capture claim from 57g');
create temp table zd_caprc as select * from private.notify_recheck_core(timestamptz '2026-06-15 10:04:30+00', array(select claim_id from zd_cap));
select is((select count(*) from zd_caprc), 1::bigint, '57za the capture claim passes its recheck');
select ok((select ttl_seconds between 60 and 300 and kind = 'capture' and story_id is null from zd_caprc), '57zb its lifetime is at most what is left of the 5 minutes after it was due, and never a story id for a reminder');
select is(private.notify_complete_core(timestamptz '2026-06-15 10:04:40+00', (select claim_id from zd_cap), jsonb_build_array(jsonb_build_object('token', pg_temp.zd_tok(75), 'status', 'ok', 'ticket_id', 'ticket-capt-0001')), false), 'sent', '57zc completing a capture claim marks it sent');
select is((select status || '/' || (sent_at is not null)::text from public.capture_reminders where user_id = pg_temp.zd_u(7) and story_id = pg_temp.zd_story(6) and k = 1), 'sent/true', '57zd and its reminder row is sent with a time');
-- complete input matrix (atomic: a refused call changes nothing)
insert into public.notification_claims (claim_id, user_id, local_date, kind, state, dispatched_at, created_at) values
  ('00000000-0000-4000-8000-0000031000a1', pg_temp.zd_u(4), date '2026-06-15', 'highlight', 'dispatching', timestamptz '2026-06-15 10:00+00', timestamptz '2026-06-15 10:00+00'),
  ('00000000-0000-4000-8000-0000031000a2', pg_temp.zd_u(4), date '2026-06-15', 'highlight', 'dispatching', timestamptz '2026-06-15 10:00+00', timestamptz '2026-06-15 10:00+00');
select is(pg_temp.zd_try($$select private.notify_complete_core(timestamptz '2026-06-15 10:06+00', '00000000-0000-4000-8000-0000031000a1', (select jsonb_agg(jsonb_build_object('token', 'ExponentPushToken[abcdefghij123456]', 'status', 'ok', 'ticket_id', 'ticket-many-0001')) from generate_series(1, 6)), false)$$), 'ERR 22023 invalid_request', '57ze more than 5 results are refused');
select is(pg_temp.zd_try($$select private.notify_complete_core(timestamptz '2026-06-15 10:06+00', '00000000-0000-4000-8000-0000031000a1', jsonb_build_array(jsonb_build_object('token', 'ExponentPushToken[abcdefghij123456]', 'status', 'weird')), false)$$), 'ERR 22023 invalid_request', '57zf an unknown status is refused');
select is((select state from public.notification_claims where claim_id = '00000000-0000-4000-8000-0000031000a1'), 'dispatching', '57zg and the claim is untouched by a refused call');
select is(private.notify_complete_core(timestamptz '2026-06-15 10:07+00', '00000000-0000-4000-8000-0000031000a2', jsonb_build_array(jsonb_build_object('token', pg_temp.zd_tok(41), 'status', 'ok', 'ticket_id', 'ticket-mixd-0001'), jsonb_build_object('token', pg_temp.zd_tok(42), 'status', 'error', 'error', 'DeviceNotRegistered')), false), 'sent', '57zh a mixed answer (one accepted, one not registered) is sent');
select is((select count(*) from public.push_tokens where token = pg_temp.zd_tok(41)) || '/' || (select count(*) from public.push_tokens where token = pg_temp.zd_tok(42)), '1/0', '57zi only the dead token was removed');
select is(private.notify_complete_core(timestamptz '2026-06-15 10:08+00', '00000000-0000-4000-8000-0000031000a2', '[]'::jsonb, false), 'ignored', '57zj a settled claim ignores a second completion');
-- behaviour (not only grants): no client role can call any dispatcher entry point
select is((select count(*) from unnest(array[
    $$select count(*)::text from public.notify_claim('0000000000000000000000000000000000000000000000000000000000000000')$$, $$select count(*)::text from public.notify_recheck(array[]::uuid[])$$,
    $$select public.notify_complete('00000000-0000-4000-8000-000000000001', '[]'::jsonb, false)$$, $$select public.notify_release('00000000-0000-4000-8000-000000000001')$$,
    $$select count(*)::text from public.notify_receipts_due(1)$$, $$select public.notify_settle_receipts('[]'::jsonb)::text$$, $$select public.notify_status()::text$$, $$select public.notify_note_credential_error()::text$$]) q
            where pg_temp.zd_as('authenticated', q) like 'ERR 42501%' and pg_temp.zd_as('anon', q) like 'ERR 42501%'), 8::bigint, '57zk every dispatcher entry point is refused to both authenticated and anon');
select is((select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relname in ('notification_claims', 'notify_nonces', 'notification_state') and c.relrowsecurity
            and not has_table_privilege('authenticated', c.oid, 'select') and not has_table_privilege('anon', c.oid, 'select') and not has_table_privilege('service_role', c.oid, 'select')), 3::bigint, '57zl the migration 27 tables have row level security and no grants');

-- ===== the sweep: never handed out = released; handed out and unsettled = lost, never retried, budget slot kept ============================
update public.story_member_reveals set notify_status = 'pending', notify_claim_id = null, notify_claimed_at = null, notify_skip_reason = null, attempts = 0 where story_id = pg_temp.zd_story(1) and user_id = pg_temp.zd_u(2);
delete from public.notification_daily_counts where user_id = pg_temp.zd_u(2);
select is(pg_temp.zd_claims(timestamptz '2026-06-16 14:00:00+00'), '02:highlight', '56a a fresh claim at 14:00');
select private.sweep_notification_claims(timestamptz '2026-06-16 14:11:00+00');
select is((select notify_status from public.story_member_reveals where story_id = pg_temp.zd_story(1) and user_id = pg_temp.zd_u(2)) || '/' || pg_temp.zd_n(2), 'pending/0', '56b never rechecked for 10 minutes: released back to pending and refunded');
select is(pg_temp.zd_claims(timestamptz '2026-06-16 14:12:00+00'), '02:highlight', '56c and claimed again');
select count(*) from private.notify_recheck_core(timestamptz '2026-06-16 14:12:05+00', array(select claim_id from public.notification_claims where user_id = pg_temp.zd_u(2) and state = 'claimed'));
select is(private.sweep_notification_claims(timestamptz '2026-06-16 14:23:00+00'), 1, '56d handed out but never settled for 10 minutes: closed as lost');
select is((select notify_status || '/' || notify_skip_reason from public.story_member_reveals where story_id = pg_temp.zd_story(1) and user_id = pg_temp.zd_u(2)) || '/' || pg_temp.zd_n(2), 'skipped/dispatch_lost/1', '56e never retried, and the budget slot is kept (it may have been sent)');

-- ===== receipts =======================================================================================================================================
insert into public.push_tokens (token, user_id, platform, updated_at) values (pg_temp.zd_tok(70), pg_temp.zd_u(8), 'ios', timestamptz '2026-06-16 11:00+00');
select pg_temp.zd_fix();
insert into public.push_deliveries (id, user_id, token_hash, kind, ticket_id, created_at)
  values ('00000000-0000-4000-8000-000003100001', pg_temp.zd_u(8), encode(sha256(convert_to(pg_temp.zd_tok(70), 'UTF8')), 'hex'), 'highlight', 'ticket-rcpt-0001', timestamptz '2026-06-16 12:00+00');
select is((select count(*) from private.notify_receipts_due_core(timestamptz '2026-06-16 12:10+00', 100) d join public.push_deliveries x on x.id = d.id where x.user_id = pg_temp.zd_u(8)), 0::bigint, '57 a receipt is not asked for before 15 minutes');
select is((select count(*) from private.notify_receipts_due_core(timestamptz '2026-06-16 12:16+00', 100) d join public.push_deliveries x on x.id = d.id where x.user_id = pg_temp.zd_u(8)), 1::bigint, '58 and is asked for after');
select is((select count(*) from private.notify_receipts_due_core(timestamptz '2026-06-16 12:20+00', 100) d join public.push_deliveries x on x.id = d.id where x.user_id = pg_temp.zd_u(8)), 0::bigint, '58b a receipt already asked for is leased, not asked again at once');
select is((select count(*) from private.notify_receipts_due_core(timestamptz '2026-06-16 12:30+00', 100) d join public.push_deliveries x on x.id = d.id where x.user_id = pg_temp.zd_u(8)), 1::bigint, '58c but is asked again after the lease if no answer was settled');
insert into public.push_tokens (token, user_id, platform, updated_at, session_id) values (pg_temp.zd_tok(71), pg_temp.zd_u(8), 'ios', timestamptz '2026-06-16 12:05+00', pg_temp.zd_s(8)), (pg_temp.zd_tok(72), pg_temp.zd_u(9), 'ios', timestamptz '2026-06-16 11:00+00', pg_temp.zd_s(9));
insert into public.push_deliveries (id, user_id, token_hash, kind, ticket_id, created_at, receipt_claimed_until) values
  ('00000000-0000-4000-8000-000003100002', pg_temp.zd_u(8), encode(sha256(convert_to(pg_temp.zd_tok(71), 'UTF8')), 'hex'), 'highlight', 'ticket-rcpt-0002', timestamptz '2026-06-16 12:00+00', timestamptz '2026-06-16 13:00+00'),
  ('00000000-0000-4000-8000-000003100003', pg_temp.zd_u(8), encode(sha256(convert_to(pg_temp.zd_tok(72), 'UTF8')), 'hex'), 'highlight', 'ticket-rcpt-0003', timestamptz '2026-06-16 12:00+00', timestamptz '2026-06-16 13:00+00');
select private.notify_settle_receipts_core(jsonb_build_array(jsonb_build_object('id', '00000000-0000-4000-8000-000003100002', 'status', 'error', 'error', 'DeviceNotRegistered'), jsonb_build_object('id', '00000000-0000-4000-8000-000003100003', 'status', 'error', 'error', 'DeviceNotRegistered')));
select is((select count(*) from public.push_tokens where token in (pg_temp.zd_tok(71), pg_temp.zd_tok(72))), 2::bigint, '59a a token registered again after the send, or reassigned to another account, is never invalidated by an old receipt');
select is(private.notify_settle_receipts_core(jsonb_build_array(jsonb_build_object('id', '00000000-0000-4000-8000-000003100001', 'status', 'error', 'error', 'DeviceNotRegistered'))), 1, '59 a not-registered receipt is settled');
select is((select count(*) from public.push_tokens where token = pg_temp.zd_tok(70)), 0::bigint, '60 and invalidates exactly that account''s matching token');

-- ===== switching off in flight, and the credential alarm =============================================================================================
update public.story_member_reveals set notify_status = 'pending', notify_claim_id = null, notify_claimed_at = null, notify_skip_reason = null, attempts = 0 where story_id = pg_temp.zd_story(1) and user_id = pg_temp.zd_u(2);
delete from public.notification_daily_counts where user_id = pg_temp.zd_u(2);
select is(pg_temp.zd_claims(timestamptz '2026-06-16 15:00:00+00'), '02:highlight', '58x a highlight is claimed');
update public.app_config set notifications_enabled = false;
select is((select count(*) from private.notify_recheck_core(timestamptz '2026-06-16 15:00:05+00', array(select claim_id from public.notification_claims where user_id = pg_temp.zd_u(2) and state = 'claimed'))), 0::bigint, '58y the switch was turned off before dispatch: nothing is handed out');
select is((select notify_status from public.story_member_reveals where story_id = pg_temp.zd_story(1) and user_id = pg_temp.zd_u(2)) || '/' || pg_temp.zd_n(2), 'pending/0', '58z and the highlight is kept for later (back to pending, budget refunded), not lost');
update public.app_config set notifications_enabled = true;
select private.notify_note_credential_error(timestamptz '2026-06-16 16:00:00+00');
select private.scheduler_tick(timestamptz '2026-06-16 16:05:00+00');
select ok((select note like '%notify_credentials%' and not ok from public.job_runs where job = 'tick' order by started_at desc limit 1), '58za a recent credential error turns the heartbeat red with a class');
select private.scheduler_tick(timestamptz '2026-06-16 16:40:00+00');
select ok((select (note is null or note not like '%notify_credentials%') from public.job_runs where job = 'tick' order by started_at desc limit 1), '58zb and it clears when the error is more than 30 minutes old');

-- ===== a block made after the claim, before the send: nothing visible to the recipient is left, so no push ====================================
insert into auth.users (id, email, raw_user_meta_data) select pg_temp.zd_u(g), 'zd-' || g || '@example.invalid', json_build_object('timezone', 'UTC')::jsonb from generate_series(10, 11) g;
update public.profiles set onboarded_at = now(), age_confirmed_at = now() where id in (pg_temp.zd_u(10), pg_temp.zd_u(11));
update public.notification_prefs set push_opt_in_at = timestamptz '2026-06-01 00:00+00' where user_id in (pg_temp.zd_u(10), pg_temp.zd_u(11));
insert into auth.sessions (id, user_id) values (pg_temp.zd_s(10), pg_temp.zd_u(10)), (pg_temp.zd_s(11), pg_temp.zd_u(11));
select pg_temp.zd_circle(12, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[10, 11]);
select pg_temp.zd_post(12, 11, timestamptz '2026-06-15 10:00:00+00', 1);
select private.finalize_story_core(pg_temp.zd_story(12), timestamptz '2026-06-16 00:00:00+00');
insert into public.push_tokens (token, user_id, platform) values (pg_temp.zd_tok(10), pg_temp.zd_u(10), 'ios');
select pg_temp.zd_fix();
update public.push_tokens set updated_at = timestamptz '2026-06-14 00:00+00' where user_id = pg_temp.zd_u(10);
update public.story_member_reveals set notify_status = 'pending', notify_skip_reason = null, reveal_at = timestamptz '2026-06-16 17:00:00+00' where story_id = pg_temp.zd_story(12);
select pg_temp.zd_claims(timestamptz '2026-06-16 17:00:00+00');
create temp table zd_c12 as select claim_id from public.notification_claims where user_id = pg_temp.zd_u(10) and state = 'claimed' and kind = 'highlight';
select is((select count(*) from zd_c12), 1::bigint, '59 the viewer''s highlight is claimed (their only visible photo is the other member''s)');
insert into public.member_blocks (blocker_id, blocked_id) values (pg_temp.zd_u(10), pg_temp.zd_u(11));
select is((select count(*) from private.notify_recheck_core(timestamptz '2026-06-16 17:00:03+00', array(select claim_id from zd_c12))), 0::bigint, '60 a block made after the claim means nothing is sent: every photo is hidden from the recipient');
select is((select notify_status from public.story_member_reveals where story_id = pg_temp.zd_story(12) and user_id = pg_temp.zd_u(10)) || '/' || pg_temp.zd_n(10), 'skipped/0', '61 the highlight is skipped (not retried) and its budget slot refunded');

select * from finish();
rollback;
