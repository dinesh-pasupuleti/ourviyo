-- Migration 26: push tokens, quiet hours, account tag, delivery ledger, highlight bookkeeping, retention, privileges.
-- Synthetic data, rolled back. Dispatch (claims, recheck, receipts) is migration 27 (file 310).
begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;

select plan(107);

update public.app_config set max_circle_members = 20, max_circles_per_user = 5, active_day_start = '06:00', reminder_lead_minutes = 30;

create function pg_temp.zn_u(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000300' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.zn_k(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000301' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.zn_s(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000302' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.zn_as(n int, p_sql text) returns text language plpgsql as $f$
declare r text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', pg_temp.zn_u(n)::text, 'role', 'authenticated', 'session_id', pg_temp.zn_s(n)::text)::text, true);
  perform set_config('role', 'authenticated', true);
  begin execute p_sql into r; perform set_config('role', 'postgres', true); return coalesce(r, 'null');
  exception when others then perform set_config('role', 'postgres', true);
    if sqlstate in ('57014', '40P01', '40001') then raise; end if; return 'ERR ' || sqlstate || ' ' || sqlerrm; end;
end $f$;
create function pg_temp.zn_anon(p_sql text) returns text language plpgsql as $f$
declare r text;
begin
  perform set_config('request.jwt.claims', '{}', true);
  perform set_config('role', 'anon', true);
  begin execute p_sql into r; perform set_config('role', 'postgres', true); return coalesce(r, 'null');
  exception when others then perform set_config('role', 'postgres', true); return 'ERR ' || sqlstate || ' ' || sqlerrm; end;
end $f$;
create function pg_temp.zn_try(p_sql text) returns text language plpgsql as $f$
declare r text;
begin execute p_sql into r; return coalesce(r, 'null'); exception when others then if sqlstate in ('57014', '40P01', '40001') then raise; end if; return 'ERR ' || sqlstate || ' ' || sqlerrm; end $f$;
create function pg_temp.zn_tok(i int) returns text language sql immutable as $$ select 'ExponentPushToken[zznotif' || lpad(i::text, 6, '0') || 'abcdefghij]' $$;

insert into auth.users (id, email, raw_user_meta_data)
  select pg_temp.zn_u(g), 'zn-' || g || '@example.invalid', json_build_object('timezone', case when g = 3 then 'Asia/Kolkata' else 'UTC' end)::jsonb from generate_series(1, 9) g;
insert into auth.sessions (id, user_id) select pg_temp.zn_s(g), pg_temp.zn_u(g) from generate_series(1, 9) g;
update public.profiles set onboarded_at = now(), age_confirmed_at = now() where id <> pg_temp.zn_u(9) and id::text like '00000000-0000-4000-8000-00000300%';

-- ===== configuration and secrets ====================================================================================================
select is((select (select column_default from information_schema.columns where table_schema = 'public' and table_name = 'app_config' and column_name = 'notifications_enabled') || '/' || daily_notification_cap from public.app_config), 'false/10', '1 the kill switch is OFF by default (the column default, so the test does not depend on the environment''s current setting) and the cap is 10 logical notifications per user per local day');
select throws_ok($$update public.app_config set daily_notification_cap = 0$$, '23514', null, '2 the cap must be at least 1');
select is((select count(*) from public.notification_secrets), 1::bigint, '3 exactly one server-side tag salt exists');
select is(pg_temp.zn_as(1, 'select count(*)::text from public.notification_secrets'), 'ERR 42501 permission denied for table notification_secrets', '4 a client cannot read the salt');
select is((select count(*) from unnest(array['public.push_tokens', 'public.push_deliveries', 'public.notification_daily_counts', 'public.push_token_rate']) t
            where has_table_privilege('authenticated', t::regclass, 'select') or has_table_privilege('anon', t::regclass, 'select') or has_table_privilege('service_role', t::regclass, 'select')), 0::bigint,
          '5 no client or service role can read tokens, deliveries, counts or rate rows (server-only; migration 27 adds only audited functions)');

-- ===== quiet hours: the window arithmetic ===============================================================================================
select is(array[private.in_quiet_hours(time '22:00', time '07:00', 'UTC', timestamptz '2026-06-15 23:30+00'), private.in_quiet_hours(time '22:00', time '07:00', 'UTC', timestamptz '2026-06-15 06:59:59+00'),
                private.in_quiet_hours(time '22:00', time '07:00', 'UTC', timestamptz '2026-06-15 07:00+00'), private.in_quiet_hours(time '22:00', time '07:00', 'UTC', timestamptz '2026-06-15 21:59:59+00'),
                private.in_quiet_hours(time '22:00', time '07:00', 'UTC', timestamptz '2026-06-15 22:00+00')], array[true, true, false, false, true],
          '6 a window that wraps midnight: on from 22:00, still on at 06:59:59, off at 07:00 (half-open)');
select is(array[private.in_quiet_hours(time '13:00', time '14:00', 'UTC', timestamptz '2026-06-15 13:00+00'), private.in_quiet_hours(time '13:00', time '14:00', 'UTC', timestamptz '2026-06-15 14:00+00')], array[true, false], '7 a same-day window is half-open');
select is(array[private.in_quiet_hours(null, null, 'UTC', now()), private.in_quiet_hours(time '08:00', time '08:00', 'UTC', now()), private.in_quiet_hours(time '08:00', null, 'UTC', now())], array[false, false, false], '8 no window (or an empty or half-set one) never suppresses');
select is(array[private.in_quiet_hours(time '22:00', time '07:00', 'Asia/Kolkata', timestamptz '2026-06-15 17:00+00'), private.in_quiet_hours(time '22:00', time '07:00', 'Asia/Kolkata', timestamptz '2026-06-15 02:00+00')], array[true, false],
          '9 evaluated in the given zone (22:30 in Kolkata is quiet, 07:30 is not), including a half-hour offset zone');
select is(array[private.in_quiet_hours(time '22:00', time '07:00', 'America/New_York', timestamptz '2026-11-01 05:30+00'), private.in_quiet_hours(time '22:00', time '07:00', 'America/New_York', timestamptz '2026-11-01 11:59+00'),
                private.in_quiet_hours(time '22:00', time '07:00', 'America/New_York', timestamptz '2026-11-01 12:00+00')], array[true, true, false],
          '10 fall-back day: the repeated hour stays inside the window and quiet hours end at local 07:00 (12:00Z, EST)');
select is(array[private.in_quiet_hours(time '22:00', time '07:00', 'America/New_York', timestamptz '2026-03-08 06:59+00'), private.in_quiet_hours(time '22:00', time '07:00', 'America/New_York', timestamptz '2026-03-08 10:59+00'),
                private.in_quiet_hours(time '22:00', time '07:00', 'America/New_York', timestamptz '2026-03-08 11:00+00')], array[true, true, false],
          '11 spring-forward day: quiet hours end at local 07:00 (11:00Z, EDT), no gap or overlap error');

-- ===== set_quiet_hours =====================================================================================================================
select is(pg_temp.zn_as(1, $$select public.set_quiet_hours(time '22:00', time '07:00')::text$$), 'null', '12 a member sets quiet hours');
select is((select quiet_hours_start::text || '-' || quiet_hours_end::text from public.notification_prefs where user_id = pg_temp.zn_u(1)), '22:00:00-07:00:00', '13 stored for that user only');
select is((select count(*) from public.notification_prefs where user_id <> pg_temp.zn_u(1) and quiet_hours_start is not null and user_id::text like '00000000-0000-4000-8000-00000300%'), 0::bigint, '14 nobody else changed');
select is(pg_temp.zn_as(1, $$select public.set_quiet_hours(time '22:00', null)::text$$), 'ERR 22023 invalid_request', '15 both times or neither');
select is(pg_temp.zn_as(1, $$select public.set_quiet_hours(time '22:10', time '07:00')::text$$), 'ERR 22023 invalid_quiet_hours', '16 15-minute steps only');
select is(pg_temp.zn_as(1, $$select public.set_quiet_hours(time '22:00:30', time '07:00')::text$$), 'ERR 22023 invalid_quiet_hours', '17 no seconds');
select is(pg_temp.zn_as(1, $$select public.set_quiet_hours(time '08:00', time '08:00')::text$$), 'ERR 22023 invalid_quiet_hours', '18 a real window (start and end differ)');
select is(pg_temp.zn_as(1, $$select public.set_quiet_hours(null, null)::text$$), 'null', '19 clearing both turns it off');
select is((select quiet_hours_start is null and quiet_hours_end is null from public.notification_prefs where user_id = pg_temp.zn_u(1)), true, '20 off again');
select is(pg_temp.zn_as(1, $$update public.notification_prefs set quiet_hours_start = '01:00', quiet_hours_end = '02:00'$$), 'ERR 42501 permission denied for table notification_prefs', '21 a direct update of the quiet-hours columns is refused (only set_quiet_hours may change them)');
select is((select quiet_hours_start is null from public.notification_prefs where user_id = pg_temp.zn_u(1)), true, '22 and nothing changed');
select is(pg_temp.zn_anon($$select public.set_quiet_hours(time '22:00', time '07:00')::text$$), 'ERR 42501 permission denied for function set_quiet_hours', '23 anon cannot call it');
select is(pg_temp.zn_try($$select private.set_quiet_hours_core(null, time '22:00', time '07:00')::text$$), 'ERR 28000 not_authenticated', '24 no caller, no change');

-- ===== account tag =========================================================================================================================
select ok(pg_temp.zn_as(1, 'select public.get_notification_tag()') ~ '^[0-9a-f]{16}$', '25 a 16-hex tag');
select is(pg_temp.zn_as(1, 'select public.get_notification_tag()'), pg_temp.zn_as(1, 'select public.get_notification_tag()'), '26 stable for an account');
select isnt(pg_temp.zn_as(1, 'select public.get_notification_tag()'), pg_temp.zn_as(2, 'select public.get_notification_tag()'), '27 different accounts, different tags');
select isnt(pg_temp.zn_as(1, 'select public.get_notification_tag()'), substr(encode(sha256(convert_to(pg_temp.zn_u(1)::text, 'UTF8')), 'hex'), 1, 16), '28 salted: not a plain hash of the account id');
select is(pg_temp.zn_anon('select public.get_notification_tag()'), 'ERR 42501 permission denied for function get_notification_tag', '29 anon refused');

-- ===== registering tokens ===================================================================================================================
select is(pg_temp.zn_as(1, format('select public.register_push_token(%L, ''ios'')::text', pg_temp.zn_tok(1))), 'null', '30 a member registers a device token');
select is((select user_id::text || '/' || platform from public.push_tokens where token = pg_temp.zn_tok(1)), pg_temp.zn_u(1) || '/ios', '31 stored for the caller');
select is(pg_temp.zn_as(1, format('select public.register_push_token(%L, ''ios'')::text', pg_temp.zn_tok(1))), 'null', '32 registering again is a harmless refresh');
select is((select count(*) from public.push_tokens where token = pg_temp.zn_tok(1)), 1::bigint, '33 still one row');
select is(array[pg_temp.zn_as(1, $$select public.register_push_token('nonsense', 'ios')::text$$), pg_temp.zn_as(1, $$select public.register_push_token('ExponentPushToken[short]', 'ios')::text$$),
                pg_temp.zn_as(1, $$select public.register_push_token('ExponentPushToken[abcdefghij1234567890; drop table x]', 'ios')::text$$), pg_temp.zn_as(1, $$select public.register_push_token('FcmToken[abcdefghijklmnop]', 'ios')::text$$)],
          array['ERR 22023 invalid_token', 'ERR 22023 invalid_token', 'ERR 22023 invalid_token', 'ERR 22023 invalid_token'], '34 only the Expo token format is accepted (no free text)');
select is(pg_temp.zn_as(1, format('select public.register_push_token(%L, ''web'')::text', pg_temp.zn_tok(2))), 'ERR 22023 invalid_platform', '35 only ios and android');
select is(pg_temp.zn_as(9, format('select public.register_push_token(%L, ''ios'')::text', pg_temp.zn_tok(3))), 'null', '36 an account that has not onboarded can still register (so a device can change hands before onboarding)');
select is(pg_temp.zn_as(9, format('select public.register_push_token(%L, ''ios'')::text', pg_temp.zn_tok(3))), 'null', '36b registering the same token again within the hour is a free refresh');
delete from auth.sessions where id = pg_temp.zn_s(9);
select is(pg_temp.zn_as(9, format('select public.register_push_token(%L, ''ios'')::text', pg_temp.zn_tok(8))), 'ERR 42501 not_authorized', '36c a signed-out session (its session row is gone) can no longer register or take a token back');
select is(pg_temp.zn_as(9, format('select public.unregister_push_token(%L)::text', pg_temp.zn_tok(3))), 'null', '36d but it can still unregister');
select is(pg_temp.zn_as(1, $$select public.set_quiet_hours(time '00:00', time '24:00')::text$$), 'ERR 22023 invalid_quiet_hours', '36e 24:00 is not a valid time (it would mean permanent quiet)');
select is(pg_temp.zn_anon(format('select public.register_push_token(%L, ''ios'')::text', pg_temp.zn_tok(3))), 'ERR 42501 permission denied for function register_push_token', '37 anon refused');
-- a device that changes hands: the token moves, the previous account stops receiving at once
select is(pg_temp.zn_as(2, format('select public.register_push_token(%L, ''ios'')::text', pg_temp.zn_tok(1))), 'null', '38 another account registers the same device token');
select is((select user_id::text from public.push_tokens where token = pg_temp.zn_tok(1)), pg_temp.zn_u(2)::text, '39 the token now belongs to the new account only');
select is((select count(*) from public.push_tokens where user_id = pg_temp.zn_u(1)), 0::bigint, '40 the previous account has no token for that device (decision 12)');
-- at most five devices per user (the newest five stay)
select pg_temp.zn_try(format('select private.register_push_token_core(%L, %L, %L, ''android'')::text', pg_temp.zn_u(4), timestamptz '2026-06-15 10:00:00+00' + (i || ' minutes')::interval, pg_temp.zn_tok(100 + i))) from generate_series(1, 7) i;
select is((select count(*) from public.push_tokens where user_id = pg_temp.zn_u(4)), 5::bigint, '41 at most five tokens per user');
select is((select count(*) from public.push_tokens where token in (pg_temp.zn_tok(101), pg_temp.zn_tok(102))), 0::bigint, '43 the two oldest were dropped');
select is((select count(*) from public.push_tokens where token in (pg_temp.zn_tok(103), pg_temp.zn_tok(104), pg_temp.zn_tok(105), pg_temp.zn_tok(106), pg_temp.zn_tok(107))), 5::bigint, '44 the five newest stayed');
-- rate limit: the 21st call in an hour is refused
select pg_temp.zn_try(format('select private.register_push_token_core(%L, %L, %L, ''ios'')::text', pg_temp.zn_u(5), timestamptz '2026-06-15 12:00:00+00', pg_temp.zn_tok(200 + i))) from generate_series(1, 20) i;
select is(pg_temp.zn_try(format('select private.register_push_token_core(%L, %L, %L, ''ios'')::text', pg_temp.zn_u(5), timestamptz '2026-06-15 12:30:00+00', pg_temp.zn_tok(250))), 'ERR P0001 rate_limited', '45 the 21st registration within the hour is refused');
select is(pg_temp.zn_try(format('select private.register_push_token_core(%L, %L, %L, ''ios'')::text', pg_temp.zn_u(5), timestamptz '2026-06-15 13:00:00+00', pg_temp.zn_tok(250))), '', '46 the next hour starts a new window');
-- unregister
select is(pg_temp.zn_as(2, format('select public.unregister_push_token(%L)::text', pg_temp.zn_tok(1))), 'null', '47 a user removes their own token');
select is((select count(*) from public.push_tokens where token = pg_temp.zn_tok(1)), 0::bigint, '48 gone');
select pg_temp.zn_as(3, format('select public.register_push_token(%L, ''android'')::text', pg_temp.zn_tok(300)));
select is(pg_temp.zn_as(2, format('select public.unregister_push_token(%L)::text', pg_temp.zn_tok(300))), 'null', '49 removing someone else''s token is a silent no-op');
select is((select count(*) from public.push_tokens where token = pg_temp.zn_tok(300) and user_id = pg_temp.zn_u(3)), 1::bigint, '50 the other user''s token is untouched');
select is(pg_temp.zn_as(2, format('select public.unregister_push_token(%L)::text', pg_temp.zn_tok(1))), 'null', '51 unregistering twice is idempotent');
select is(pg_temp.zn_anon(format('select public.unregister_push_token(%L)::text', pg_temp.zn_tok(300))), 'ERR 42501 permission denied for function unregister_push_token', '52 anon refused');
-- an account deletion request removes every token at once and blocks new ones
select pg_temp.zn_as(3, format('select public.register_push_token(%L, ''ios'')::text', pg_temp.zn_tok(301)));
update public.profiles set deletion_requested_at = timestamptz '2026-06-15 14:00:00+00' where id = pg_temp.zn_u(3);
select is((select count(*) from public.push_tokens where user_id = pg_temp.zn_u(3)), 0::bigint, '53 an account deletion request deletes every token of that account at once');
select is(pg_temp.zn_as(3, format('select public.register_push_token(%L, ''ios'')::text', pg_temp.zn_tok(302))), 'ERR 42501 not_authorized', '54 and the account cannot register another');
select is((select count(*) from public.push_tokens where user_id = pg_temp.zn_u(3)), 0::bigint, '55 nothing was stored');
-- clients can never read tokens
select is(pg_temp.zn_as(2, 'select count(*)::text from public.push_tokens'), 'ERR 42501 permission denied for table push_tokens', '56 clients cannot read tokens');
select is(pg_temp.zn_as(2, 'select count(*)::text from public.push_deliveries'), 'ERR 42501 permission denied for table push_deliveries', '57 nor deliveries');

-- ===== highlight bookkeeping ===================================================================================================================
select is((select data_type || '/' || column_default from information_schema.columns where table_schema = 'public' and table_name = 'story_member_reveals' and column_name = 'notify_status'), 'text/''pending''::text', '58 a new reveal row starts pending');
select ok(exists (select 1 from pg_indexes where indexname = 'story_member_reveals_notify_due_idx'), '61 the due index exists');

-- ===== quiet hours really suppress the reminder candidates (integration with the Phase 4 contract) ===================================
create function pg_temp.zn_circle(p_n int, p_date date, p_at timestamptz, p_users int[], p_limit int default 4) returns void language plpgsql as $f$
declare u int;
begin
  insert into public.circles (id, name, owner_id, current_photo_limit, frozen_through_date) values (pg_temp.zn_k(p_n), 'zn' || p_n, pg_temp.zn_u(p_users[1]), p_limit, p_date - 1);
  insert into public.circle_photo_limits (circle_id, effective_from_date, photo_limit, set_by) values (pg_temp.zn_k(p_n), p_date - 1, p_limit, pg_temp.zn_u(p_users[1]));
  foreach u in array p_users loop
    insert into public.circle_memberships (circle_id, user_id, role, first_eligible_date) values (pg_temp.zn_k(p_n), pg_temp.zn_u(u), case when u = p_users[1] then 'owner' else 'member' end, p_date);
  end loop;
  perform private.ensure_frozen_as_of(pg_temp.zn_k(p_n), p_at);
end $f$;
select pg_temp.zn_circle(1, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[6]);
insert into public.push_tokens (token, user_id, platform) values (pg_temp.zn_tok(400), pg_temp.zn_u(6), 'ios');
update public.notification_prefs set push_opt_in_at = timestamptz '2026-06-01 00:00+00' where user_id = pg_temp.zn_u(6);   -- opted in: what remains is the quiet-hours rule itself
select is((select count(*) from private.capture_reminder_candidates(timestamptz '2026-06-15 10:01:00+00') where user_id = pg_temp.zn_u(6)), 1::bigint, '62 control: without quiet hours the first reminder (10:00, 30 minutes before 10:30) is a candidate');
update public.notification_prefs set quiet_hours_start = '09:00', quiet_hours_end = '11:00' where user_id = pg_temp.zn_u(6);
select is((select count(*) from private.capture_reminder_candidates(timestamptz '2026-06-15 10:01:00+00') where user_id = pg_temp.zn_u(6)), 0::bigint, '63 inside quiet hours the reminder is not a candidate');
select is((select count(*) from private.claim_section_reminders(timestamptz '2026-06-15 10:01:00+00', 100) where user_id = pg_temp.zn_u(6)), 0::bigint, '64 nor claimed (the claim applies the same rule; the account is opted in, so this is the quiet-hours rule itself)');
select is((select r.status from public.capture_reminders r join public.daily_stories s on s.id = r.story_id where s.circle_id = pg_temp.zn_k(1) and r.user_id = pg_temp.zn_u(6) and r.k = 1), 'pending', '65 and it stays pending: it can still be sent once quiet hours end while the section is open');
update public.notification_prefs set quiet_hours_start = '10:00', quiet_hours_end = '10:03' where user_id = pg_temp.zn_u(6);
select is((select count(*) from private.capture_reminder_candidates(timestamptz '2026-06-15 10:04:00+00') where user_id = pg_temp.zn_u(6)), 1::bigint, '66 after quiet hours end, still before the section ends (10:30), it is sent');
select is((select count(*) from private.capture_reminder_candidates(timestamptz '2026-06-15 10:31:00+00') where user_id = pg_temp.zn_u(6)), 0::bigint, '67 an expired section never produces a reminder');
update public.notification_prefs set quiet_hours_start = null, quiet_hours_end = null where user_id = pg_temp.zn_u(6);

-- ===== retention ====================================================================================================================================
insert into public.push_token_rate (user_id, window_start, calls) values (pg_temp.zn_u(7), timestamptz '2026-06-10 10:00+00', 3), (pg_temp.zn_u(7), timestamptz '2026-06-15 09:00+00', 3);
insert into public.push_deliveries (user_id, token_hash, kind, ticket_id, created_at) values
  (pg_temp.zn_u(7), repeat('a', 64), 'capture', 'ticket-old-000001', timestamptz '2026-06-10 10:00+00'), (pg_temp.zn_u(7), repeat('b', 64), 'highlight', 'ticket-new-000002', timestamptz '2026-06-15 09:30+00');
insert into public.notification_daily_counts (user_id, local_date, n) values (pg_temp.zn_u(7), date '2026-06-01', 2), (pg_temp.zn_u(7), date '2026-06-15', 2);
insert into public.push_tokens (token, user_id, platform, updated_at, session_id) values (pg_temp.zn_tok(500), pg_temp.zn_u(7), 'ios', timestamptz '2026-03-01 00:00+00', pg_temp.zn_s(7)), (pg_temp.zn_tok(501), pg_temp.zn_u(7), 'ios', timestamptz '2026-06-14 00:00+00', pg_temp.zn_s(7)),
  (pg_temp.zn_tok(502), pg_temp.zn_u(7), 'ios', timestamptz '2026-06-14 00:00+00', null);
select ok(private.cleanup_job_history(timestamptz '2026-06-15 10:00+00') >= 4, '68 the daily cleanup runs');
select is((select count(*) from public.push_token_rate where user_id = pg_temp.zn_u(7)), 1::bigint, '69 old rate rows are purged, recent ones stay');
select is((select string_agg(ticket_id, ',') from public.push_deliveries where user_id = pg_temp.zn_u(7)), 'ticket-new-000002', '70 deliveries older than two days are purged');
select is((select string_agg(local_date::text, ',') from public.notification_daily_counts where user_id = pg_temp.zn_u(7)), '2026-06-15', '71 old daily counts are purged');
select is((select string_agg(right(token, 21), ',') from public.push_tokens where user_id = pg_temp.zn_u(7)), right(pg_temp.zn_tok(501), 21), '72 a token idle for 90 days is pruned, a recent one stays; one with no live session is pruned too');

-- ===== session-bound tokens ==========================================================================================================================
select pg_temp.zn_as(5, format('select public.register_push_token(%L, ''ios'')::text', pg_temp.zn_tok(310)));
select is((select session_id::text from public.push_tokens where token = pg_temp.zn_tok(310)), pg_temp.zn_s(5)::text, '79 a token remembers the session that registered it');
select is(private.has_live_push_token(pg_temp.zn_u(5), timestamptz '2026-06-15 10:00+00'), true, '80 live while that session exists');
delete from auth.sessions where id = pg_temp.zn_s(5);
select is(private.has_live_push_token(pg_temp.zn_u(5), timestamptz '2026-06-15 10:00+00'), false, '81 not live once the session is gone (sign-out or remote revocation)');
insert into auth.sessions (id, user_id) values (pg_temp.zn_s(5), pg_temp.zn_u(5));
update public.push_tokens set user_id = pg_temp.zn_u(2) where token = pg_temp.zn_tok(310);
select is(private.has_live_push_token(pg_temp.zn_u(2), timestamptz '2026-06-15 10:00+00'), false, '82 a token that moved to another account is not live for it until that account registers it (session belongs to the old account)');
select is(pg_temp.zn_as(2, format('select public.register_push_token(%L, ''android'')::text', pg_temp.zn_tok(310))), 'null', '83 the new account registers it');
select is((select session_id::text from public.push_tokens where token = pg_temp.zn_tok(310)), pg_temp.zn_s(2)::text, '84 and now it is bound to the new account''s session');
select is(private.has_live_push_token(pg_temp.zn_u(5), timestamptz '2026-06-15 10:00+00'), false, '85 the previous account has no live token for that device');
-- a refresh renews updated_at at most once a minute and never counts against the rate limit
select pg_temp.zn_try(format('select private.register_push_token_core(%L, %L, %L, ''android'', %L)::text', pg_temp.zn_u(2), timestamptz '2027-01-01 10:00:00+00', pg_temp.zn_tok(310), pg_temp.zn_s(2)));
select pg_temp.zn_try(format('select private.register_push_token_core(%L, %L, %L, ''android'', %L)::text', pg_temp.zn_u(2), timestamptz '2027-01-01 10:00:30+00', pg_temp.zn_tok(310), pg_temp.zn_s(2)));
select is((select updated_at from public.push_tokens where token = pg_temp.zn_tok(310)), timestamptz '2027-01-01 10:00:00+00', '86 a refresh within a minute writes nothing');
select pg_temp.zn_try(format('select private.register_push_token_core(%L, %L, %L, ''android'', %L)::text', pg_temp.zn_u(2), timestamptz '2027-01-01 10:02:00+00', pg_temp.zn_tok(310), pg_temp.zn_s(2)));
select is((select updated_at from public.push_tokens where token = pg_temp.zn_tok(310)), timestamptz '2027-01-01 10:02:00+00', '87 a later refresh renews it (so an earlier send''s receipt can never invalidate it)');

-- ===== the in-app opt-in and every notification preference: only through session-checked RPCs ==================================================
select is((select push_opt_in_at is null from public.notification_prefs where user_id = pg_temp.zn_u(2)), true, '88 nobody is opted in by default');
select is(pg_temp.zn_as(2, $$select public.set_push_opt_in(true)::text$$), 'null', '89 a member records their own opt-in through the RPC');
select is((select push_opt_in_at > clock_timestamp() - interval '1 minute' from public.notification_prefs where user_id = pg_temp.zn_u(2)), true, '90 and the stored time is the server clock');
select is((select count(*) from public.notification_prefs where push_opt_in_at is not null and user_id not in (pg_temp.zn_u(2), pg_temp.zn_u(6)) and user_id::text like '00000000-0000-4000-8000-00000300%'), 0::bigint, '91 nobody else changed');
select is(pg_temp.zn_anon($$select public.set_push_opt_in(true)::text$$), 'ERR 42501 permission denied for function set_push_opt_in', '92 anon cannot call it');
select is(pg_temp.zn_as(2, $$with u as (update public.notification_prefs set push_opt_in_at = null where user_id = auth.uid() returning 1) select count(*)::text from u$$), 'ERR 42501 permission denied for table notification_prefs', '93 a direct update of the opt-in column is refused (no client holds UPDATE on the table)');
select is(pg_temp.zn_as(2, $$with u as (update public.notification_prefs set capture_reminders_enabled = false where user_id = auth.uid() returning 1) select count(*)::text from u$$), 'ERR 42501 permission denied for table notification_prefs', '94 nor of the toggles');
select is(pg_temp.zn_as(2, $$select public.set_notification_toggles(false, null)::text$$), 'null', '95 the toggles change through their RPC');
select is((select capture_reminders_enabled::text || '/' || highlight_ready_enabled::text from public.notification_prefs where user_id = pg_temp.zn_u(2)), 'false/true', '96 a null argument leaves a toggle unchanged');
select is(pg_temp.zn_as(2, $$select public.set_push_opt_in(null)::text$$), 'ERR 22023 invalid_request', '97 a null opt-in is refused');
select is(pg_temp.zn_as(2, $$select public.set_push_opt_in(false)::text$$), 'null', '98 notifications can be turned off again');
select is((select push_opt_in_at is null from public.notification_prefs where user_id = pg_temp.zn_u(2)), true, '99 which clears it');
-- a revoked or signed-out session (its access token is still valid) can change NOTHING about notifications
delete from auth.sessions where id = pg_temp.zn_s(8);
select is(pg_temp.zn_as(8, $$select public.set_push_opt_in(true)::text$$), 'ERR 42501 not_authorized', '100 a revoked session cannot record an opt-in');
select is(pg_temp.zn_as(8, $$select public.set_notification_toggles(false, false)::text$$), 'ERR 42501 not_authorized', '101 nor change the toggles');
select is(pg_temp.zn_as(8, $$select public.set_quiet_hours(time '22:00', time '07:00')::text$$), 'ERR 42501 not_authorized', '102 nor quiet hours');
select is(pg_temp.zn_as(8, format('select public.register_push_token(%L, ''ios'')::text', pg_temp.zn_tok(80))), 'ERR 42501 not_authorized', '103 nor register a device');
select is((select push_opt_in_at is null and capture_reminders_enabled and highlight_ready_enabled and quiet_hours_start is null from public.notification_prefs where user_id = pg_temp.zn_u(8)), true, '104 and nothing was written');
select is(pg_temp.zn_as(3, $$select public.set_push_opt_in(true)::text$$), 'ERR 42501 not_authorized', '105 an account whose deletion was requested cannot change them either');
select set_config('request.jwt.claims', '{}', true);
select is((select private.session_is_live()), false, '106 control: with no JWT there is no live session');

-- ===== privileges ============================================================================================================================
select is((select count(*) from unnest(array['public.set_quiet_hours(time,time)', 'public.get_notification_tag()', 'public.register_push_token(text,text)', 'public.unregister_push_token(text)']) f
            where has_function_privilege('authenticated', f::regprocedure, 'execute') and not has_function_privilege('anon', f::regprocedure, 'execute')), 4::bigint, '73 the four RPCs: authenticated only, never anon');
select is((select count(*) from unnest(array['private.set_quiet_hours_core(uuid,time,time)', 'private.notification_tag(uuid)', 'private.register_push_token_core(uuid,timestamptz,text,text,uuid)',
                                              'private.unregister_push_token_core(uuid,text)', 'private.profiles_drop_push_tokens()']) f
            where has_function_privilege('authenticated', f::regprocedure, 'execute') or has_function_privilege('anon', f::regprocedure, 'execute') or has_function_privilege('service_role', f::regprocedure, 'execute')), 0::bigint,
          '74 the cores (explicit user or instant) and the trigger function are executable by no client role');
select is((select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname in ('set_quiet_hours', 'get_notification_tag', 'register_push_token', 'unregister_push_token') and p.prosecdef), 0::bigint,
          '75 the public wrappers are SECURITY INVOKER');
select is((select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'private' and p.proname in ('set_quiet_hours_core', 'api_set_quiet_hours', 'notification_tag', 'api_get_notification_tag', 'register_push_token_core', 'api_register_push_token',
                                                           'unregister_push_token_core', 'api_unregister_push_token', 'profiles_drop_push_tokens')
              and not (p.prosecdef and pg_get_userbyid(p.proowner) = 'postgres' and exists (select 1 from unnest(coalesce(p.proconfig, '{}'::text[])) c where c in ('search_path=""', 'search_path=')))), 0::bigint,
          '76 definer functions are owned by postgres with an empty search_path');
select is((select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relname in ('push_token_rate', 'push_deliveries', 'notification_daily_counts', 'notification_secrets') and c.relrowsecurity), 4::bigint, '77 row level security is on for every new table');
select is((select count(*) from information_schema.table_privileges where table_schema = 'public' and table_name in ('push_token_rate', 'push_deliveries', 'notification_daily_counts', 'notification_secrets', 'push_tokens')
             and grantee in ('anon', 'authenticated', 'service_role') and privilege_type in ('SELECT', 'INSERT', 'UPDATE', 'DELETE')), 0::bigint, '78 and no data privilege is granted on any of them');

select * from finish();
rollback;
