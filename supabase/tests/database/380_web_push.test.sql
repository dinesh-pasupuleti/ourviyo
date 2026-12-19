-- Migration 20261220090000: Web Push subscriptions, the second switch, transport-aware claims and recheck, completion. Synthetic data, rolled back.
-- Migrations 26 and 27 keep their own files (300, 310, 320): those run unchanged and are the proof that Expo-only behaviour did not change.
begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
do $lock$ begin perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('ourviyo_scheduler_tick')); end $lock$;

select plan(104);

update public.app_config set max_circle_members = 20, max_circles_per_user = 5, active_day_start = '06:00', reminder_lead_minutes = 30, notifications_enabled = true, daily_notification_cap = 10, maintenance_mode = false;

create function pg_temp.zw_u(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000380' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.zw_k(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000381' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.zw_s(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000382' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.zw_tok(i int) returns text language sql immutable as $$ select 'ExponentPushToken[zwebp' || lpad(i::text, 6, '0') || 'abcdefghij]' $$;
create function pg_temp.zw_ep(i int) returns text language sql immutable as $$ select 'https://web.push.apple.com/zz-synthetic-' || i $$;
create function pg_temp.zw_key() returns text language sql immutable as $$ select 'BA' || repeat('x', 84) || 'A' $$;
create function pg_temp.zw_auth() returns text language sql immutable as $$ select repeat('y', 21) || 'A' $$;
create function pg_temp.zw_as(n int, p_sql text) returns text language plpgsql as $f$
declare r text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', pg_temp.zw_u(n)::text, 'role', 'authenticated', 'session_id', pg_temp.zw_s(n)::text)::text, true);
  perform set_config('role', 'authenticated', true);
  begin execute p_sql into r; perform set_config('role', 'postgres', true); return coalesce(r, 'null');
  exception when others then perform set_config('role', 'postgres', true);
    if sqlstate in ('57014', '40P01', '40001') then raise; end if; return 'ERR ' || sqlstate || ' ' || sqlerrm; end;
end $f$;
create function pg_temp.zw_role(p_role text, p_sql text) returns text language plpgsql as $f$
declare r text;
begin
  perform set_config('request.jwt.claims', json_build_object('role', p_role)::text, true);
  perform set_config('role', p_role, true);
  begin execute p_sql into r; perform set_config('role', 'postgres', true); return coalesce(r, 'null');
  exception when others then perform set_config('role', 'postgres', true); return 'ERR ' || sqlstate || ' ' || sqlerrm; end;
end $f$;
create function pg_temp.zw_try(p_sql text) returns text language plpgsql as $f$
declare r text;
begin execute p_sql into r; return coalesce(r, 'null'); exception when others then if sqlstate in ('57014', '40P01', '40001') then raise; end if; return 'ERR ' || sqlstate || ' ' || sqlerrm; end $f$;
create function pg_temp.zw_reg(n int, p_ep text) returns text language sql as $$
  select pg_temp.zw_as(n, format('select public.register_web_push_subscription(%L, %L, %L)::text', p_ep, pg_temp.zw_key(), pg_temp.zw_auth())) $$;

insert into auth.users (id, email, raw_user_meta_data)
  select pg_temp.zw_u(g), 'zw380-' || g || '@example.invalid', json_build_object('timezone', 'UTC')::jsonb from generate_series(1, 12) g;
insert into auth.sessions (id, user_id) select pg_temp.zw_s(g), pg_temp.zw_u(g) from generate_series(1, 12) g;
update public.profiles set onboarded_at = now(), age_confirmed_at = now() where id::text like '00000000-0000-4000-8000-00000380%';

-- ===== the switch, the table, the privileges =====================================================================================================
select is((select column_default from information_schema.columns where table_schema = 'public' and table_name = 'app_config' and column_name = 'web_push_enabled'), 'false', '1 Web Push is OFF by default');
select ok((select relrowsecurity from pg_class where oid = 'public.web_push_subscriptions'::regclass), '2 row level security is on');
select is((select count(*) from unnest(array['anon', 'authenticated', 'service_role']) r, unnest(array['select', 'insert', 'update', 'delete', 'truncate']) p
            where has_table_privilege(r, 'public.web_push_subscriptions', p)), 0::bigint, '3 no API role has any privilege on the subscriptions');
select is(pg_temp.zw_as(1, 'select count(*)::text from public.web_push_subscriptions'), 'ERR 42501 permission denied for table web_push_subscriptions', '4 a member cannot read subscriptions');
select is((select count(*) from unnest(array['public.register_web_push_subscription(text,text,text)', 'public.unregister_web_push_subscription(text)']) f
            where has_function_privilege('authenticated', f::regprocedure, 'execute') and not has_function_privilege('anon', f::regprocedure, 'execute') and not has_function_privilege('service_role', f::regprocedure, 'execute')), 2::bigint, '5 the two client RPCs: authenticated only');
select is((select count(*) from unnest(array['public.notify_claim_transports(text,text[])', 'public.notify_recheck_targets(uuid[],text[])']) f
            where has_function_privilege('service_role', f::regprocedure, 'execute') and not has_function_privilege('anon', f::regprocedure, 'execute') and not has_function_privilege('authenticated', f::regprocedure, 'execute')), 2::bigint, '6 the two dispatcher RPCs: service_role only');
select is((select count(*) from unnest(array['private.register_web_push_subscription_core(uuid,timestamptz,text,text,text,uuid,text)', 'private.unregister_web_push_subscription_core(uuid,text)', 'private.push_transport_on(text)',
                                              'private.use_push_transports(text[])', 'private.is_web_push_endpoint(text)', 'private.notify_recheck_core(timestamptz,uuid[])', 'private.notify_complete_core(timestamptz,uuid,jsonb,boolean)']) f
            where has_function_privilege('authenticated', f::regprocedure, 'execute') or has_function_privilege('anon', f::regprocedure, 'execute') or has_function_privilege('service_role', f::regprocedure, 'execute')), 0::bigint, '7 cores and helpers are executable by no API role');
select is((select count(*) from unnest(array[$$select count(*)::text from public.notify_claim_transports('x', array['web'])$$, $$select count(*)::text from public.notify_recheck_targets(array[]::uuid[], array['web'])$$]) q
            where pg_temp.zw_role('authenticated', q) like 'ERR 42501%' and pg_temp.zw_role('anon', q) like 'ERR 42501%'), 2::bigint, '8 and calling them as a client is refused');

-- ===== registration ==============================================================================================================================
select is(pg_temp.zw_reg(1, pg_temp.zw_ep(1)), 'null', '9 a member registers a subscription');
select is((select user_id::text || '/' || session_id::text || '/' || p256dh || '/' || auth from public.web_push_subscriptions where endpoint = pg_temp.zw_ep(1)), pg_temp.zw_u(1) || '/' || pg_temp.zw_s(1) || '/' || pg_temp.zw_key() || '/' || pg_temp.zw_auth(), '10 stored for the caller, bound to the session in the token');
select is(pg_temp.zw_role('anon', $$select public.register_web_push_subscription('https://web.push.apple.com/a', 'x', 'y')::text$$), 'ERR 42501 permission denied for function register_web_push_subscription', '11 anon cannot register');
select is(pg_temp.zw_role('anon', $$select public.unregister_web_push_subscription('https://web.push.apple.com/a')::text$$), 'ERR 42501 permission denied for function unregister_web_push_subscription', '12 anon cannot unregister');
select is((select array_agg(e order by e) from unnest(array['https://web.push.apple.com/QAbc_1-2', 'https://fcm.googleapis.com/fcm/send/abc:DEF_1-2', 'https://fcm.googleapis.com/wp/abc',
                  'https://updates.push.services.mozilla.com/wpush/v2/gAAA=', 'https://db5p.notify.windows.com/w/?token=AbC%2b1']) e where private.is_web_push_endpoint(e)),
          (select array_agg(e order by e) from unnest(array['https://web.push.apple.com/QAbc_1-2', 'https://fcm.googleapis.com/fcm/send/abc:DEF_1-2', 'https://fcm.googleapis.com/wp/abc',
                  'https://updates.push.services.mozilla.com/wpush/v2/gAAA=', 'https://db5p.notify.windows.com/w/?token=AbC%2b1']) e), '13 Apple, FCM, Mozilla and Windows endpoints are accepted');
select is((select coalesce(string_agg(e, ' '), 'none') from unnest(array[
    'https://api.push.apple.com/3/device/x', 'https://api.sandbox.push.apple.com/a', 'https://other.web.push.apple.com/a', 'https://autopush.push.services.mozilla.com/a', 'https://x.updates.push.services.mozilla.com/a', 'https://a.b.notify.windows.com/a',
    'http://web.push.apple.com/a', 'https://push.apple.com/a', 'https://evilpush.apple.com/a', 'https://web.push.apple.com.evil.example/a', 'https://fcm.googleapis.com.evil.example/a', 'https://evil.fcm.googleapis.com/a',
    'https://user@web.push.apple.com/a', 'https://user:pw@fcm.googleapis.com/a', 'https://fcm.googleapis.com:8443/a', 'https://fcm.googleapis.com:443/a', 'https://127.0.0.1/a', 'https://localhost/a', 'https://169.254.169.254/latest',
    'https://evil.example/?u=https://fcm.googleapis.com/a', 'https://evil.example\@fcm.googleapis.com/a', 'https://evil.example#.push.apple.com/a', 'https://fcm.googleapis.com/a b', 'https://fcm.googleapis.com/a#frag',
    'https://fcm.googleapis.com', 'https://fcm.googleapis.com/', 'https://notify.windows.com/a', 'https://push.services.mozilla.com/a', E'https://fcm.googleapis.com/a\nhttps://evil.example/', 'https://fcm.googleapis.com/' || repeat('a', 2030)
  ]) e where private.is_web_push_endpoint(e)), 'none', '14 other schemes, hosts, look-alikes, userinfo, ports, fragments, whitespace and over-long values are refused');
select is(private.is_web_push_endpoint(null), false, '15 null is not an endpoint');
select is(pg_temp.zw_reg(1, 'https://evil.example/push'), 'ERR 22023 invalid_endpoint', '16 the RPC refuses an endpoint outside the allow-list');
select is(array[
    pg_temp.zw_as(1, format('select public.register_web_push_subscription(%L, %L, %L)::text', pg_temp.zw_ep(2), 'short', pg_temp.zw_auth())),
    pg_temp.zw_as(1, format('select public.register_web_push_subscription(%L, %L, %L)::text', pg_temp.zw_ep(2), 'CA' || repeat('x', 84) || 'A', pg_temp.zw_auth())),
    pg_temp.zw_as(1, format('select public.register_web_push_subscription(%L, %L, %L)::text', pg_temp.zw_ep(2), pg_temp.zw_key() || '=', pg_temp.zw_auth())),
    pg_temp.zw_as(1, format('select public.register_web_push_subscription(%L, %L, %L)::text', pg_temp.zw_ep(2), pg_temp.zw_key(), 'short')),
    pg_temp.zw_as(1, format('select public.register_web_push_subscription(%L, %L, %L)::text', pg_temp.zw_ep(2), pg_temp.zw_key(), repeat('y', 24))),
    pg_temp.zw_as(1, format('select public.register_web_push_subscription(%L, null, null)::text', pg_temp.zw_ep(2)))],
  array_fill('ERR 22023 invalid_keys'::text, array[6]), '17 p256dh must be a 65-byte uncompressed point and auth 16 bytes, both unpadded base64url');
select is((select count(*) from public.web_push_subscriptions where endpoint = pg_temp.zw_ep(2)), 0::bigint, '18 nothing was stored by the refused calls');
delete from auth.sessions where id = pg_temp.zw_s(12);
select is(pg_temp.zw_reg(12, pg_temp.zw_ep(12)), 'ERR 42501 not_authorized', '19 a signed-out session cannot register');
insert into auth.sessions (id, user_id) values (pg_temp.zw_s(12), pg_temp.zw_u(12));

-- refresh, re-key, move
create temp table zw_id as select id from public.web_push_subscriptions where endpoint = pg_temp.zw_ep(1);
select is(pg_temp.zw_reg(1, pg_temp.zw_ep(1)), 'null', '20 registering the same subscription again is a refresh');
select is((select id from public.web_push_subscriptions where endpoint = pg_temp.zw_ep(1)), (select id from zw_id), '21 which keeps the row id');
select is(pg_temp.zw_as(1, format('select public.register_web_push_subscription(%L, %L, %L)::text', pg_temp.zw_ep(1), pg_temp.zw_key(), repeat('z', 21) || 'Q')), 'null', '22 the owner can replace the keys');
select isnt((select id from public.web_push_subscriptions where endpoint = pg_temp.zw_ep(1)), (select id from zw_id), '23 new keys get a new row id');
select is(pg_temp.zw_reg(2, pg_temp.zw_ep(1)), 'null', '24 another account registers the same endpoint');
select is((select string_agg(user_id::text || '/' || session_id::text, ',') from public.web_push_subscriptions where endpoint = pg_temp.zw_ep(1)), pg_temp.zw_u(2) || '/' || pg_temp.zw_s(2), '25 it MOVED: one row, the new owner, the new session');

-- unregister
select is(pg_temp.zw_as(1, format('select public.unregister_web_push_subscription(%L)::text', pg_temp.zw_ep(1))), 'null', '26 removing someone else''s subscription is a silent no-op');
select is((select count(*) from public.web_push_subscriptions where endpoint = pg_temp.zw_ep(1)), 1::bigint, '27 and it is untouched');
select is(pg_temp.zw_as(2, format('select public.unregister_web_push_subscription(%L)::text', pg_temp.zw_ep(1))), 'null', '28 the owner removes it');
select is((select count(*) from public.web_push_subscriptions where endpoint = pg_temp.zw_ep(1)), 0::bigint, '29 gone');
select is(pg_temp.zw_as(2, format('select public.unregister_web_push_subscription(%L)::text', pg_temp.zw_ep(1))), 'null', '30 unregistering twice is idempotent');

-- at most five; rate limit
select pg_temp.zw_try(format('select private.register_web_push_subscription_core(%L, %L, %L, %L, %L)::text', pg_temp.zw_u(10), timestamptz '2026-06-15 10:00:00+00' + (i || ' minutes')::interval, pg_temp.zw_ep(100 + i), pg_temp.zw_key(), pg_temp.zw_auth())) from generate_series(1, 7) i;
select is((select string_agg(endpoint, ',' order by endpoint) from public.web_push_subscriptions where user_id = pg_temp.zw_u(10)), (select string_agg(pg_temp.zw_ep(100 + i), ',' order by i) from generate_series(3, 7) i), '31 at most five subscriptions per user: the newest five stay');
select pg_temp.zw_try(format('select private.register_web_push_subscription_core(%L, %L, %L, %L, %L)::text', pg_temp.zw_u(11), timestamptz '2026-06-15 12:00:00+00', pg_temp.zw_ep(200 + i), pg_temp.zw_key(), pg_temp.zw_auth())) from generate_series(1, 20) i;
select is(pg_temp.zw_try(format('select private.register_web_push_subscription_core(%L, %L, %L, %L, %L)::text', pg_temp.zw_u(11), timestamptz '2026-06-15 12:30:00+00', pg_temp.zw_ep(250), pg_temp.zw_key(), pg_temp.zw_auth())), 'ERR P0001 rate_limited', '32 the 21st new registration within the hour is refused');
select is(pg_temp.zw_try(format('select private.register_web_push_subscription_core(%L, %L, %L, %L, %L)::text', pg_temp.zw_u(11), timestamptz '2026-06-15 13:00:00+00', pg_temp.zw_ep(250), pg_temp.zw_key(), pg_temp.zw_auth())), '', '33 the next hour starts a new window');

-- account deletion request
select is(pg_temp.zw_reg(12, pg_temp.zw_ep(12)), 'null', '34 control: user 12 has a subscription');
update public.profiles set deletion_requested_at = timestamptz '2026-06-15 14:00:00+00' where id = pg_temp.zw_u(12);
select is((select count(*) from public.web_push_subscriptions where user_id = pg_temp.zw_u(12)), 0::bigint, '35 an account deletion request removes every subscription at once');
select is(pg_temp.zw_reg(12, pg_temp.zw_ep(13)), 'ERR 42501 not_authorized', '36 and the account cannot register another');

-- retention
insert into public.web_push_subscriptions (user_id, endpoint, p256dh, auth, session_id, updated_at) values
  (pg_temp.zw_u(9), pg_temp.zw_ep(901), pg_temp.zw_key(), pg_temp.zw_auth(), pg_temp.zw_s(9), timestamptz '2026-03-01 00:00+00'),
  (pg_temp.zw_u(9), pg_temp.zw_ep(902), pg_temp.zw_key(), pg_temp.zw_auth(), pg_temp.zw_s(9), timestamptz '2026-06-14 00:00+00'),
  (pg_temp.zw_u(9), pg_temp.zw_ep(903), pg_temp.zw_key(), pg_temp.zw_auth(), null, timestamptz '2026-06-14 00:00+00'),
  (pg_temp.zw_u(9), pg_temp.zw_ep(904), pg_temp.zw_key(), pg_temp.zw_auth(), pg_temp.zw_s(8), timestamptz '2026-06-14 00:00+00');
select ok(private.cleanup_job_history(timestamptz '2026-06-15 10:00+00') >= 3, '37 the daily cleanup runs');
select is((select string_agg(endpoint, ',') from public.web_push_subscriptions where user_id = pg_temp.zw_u(9)), pg_temp.zw_ep(902), '38 idle for 90 days, no session and another account''s session are pruned; a recent live one stays');

-- ===== eligibility and the second switch =======================================================================================================
delete from public.web_push_subscriptions where user_id::text like '00000000-0000-4000-8000-00000380%';
delete from public.push_token_rate where user_id::text like '00000000-0000-4000-8000-00000380%';
update public.notification_prefs set push_opt_in_at = timestamptz '2026-06-01 00:00+00' where user_id::text like '00000000-0000-4000-8000-00000380%';
-- user 1: web only. user 2: Expo only. user 3: both. user 4: web only.
insert into public.web_push_subscriptions (user_id, endpoint, p256dh, auth, session_id, updated_at)
  select pg_temp.zw_u(g), pg_temp.zw_ep(g), pg_temp.zw_key(), pg_temp.zw_auth(), pg_temp.zw_s(g), timestamptz '2026-06-14 00:00+00' from unnest(array[1, 3, 4]) g;
insert into public.push_tokens (token, user_id, platform, session_id, updated_at)
  select pg_temp.zw_tok(g), pg_temp.zw_u(g), 'ios', pg_temp.zw_s(g), timestamptz '2026-06-14 00:00+00' from unnest(array[2, 3]) g;
create function pg_temp.zw_can() returns text language sql as $$
  select coalesce(string_agg(g::text, ',' order by g), 'none') from generate_series(1, 4) g where private.can_receive_push(pg_temp.zw_u(g), timestamptz '2026-06-16 08:00+00') $$;

update public.app_config set web_push_enabled = false;
select is(pg_temp.zw_can(), '2,3', '39 switch off: only accounts with an Expo token are reachable, exactly as before');
update public.app_config set web_push_enabled = true;
select is(pg_temp.zw_can(), '1,2,3,4', '40 switch on: web-only accounts are reachable too');
select private.use_push_transports(array['expo']);
select is(pg_temp.zw_can(), '2,3', '41 a run that can only send Expo sees only Expo accounts');
select private.use_push_transports(array['web']);
select is(pg_temp.zw_can(), '1,3,4', '42 a run that can only send Web Push sees only accounts with a subscription');
update public.app_config set web_push_enabled = false;
select is(pg_temp.zw_can(), 'none', '43 naming web cannot override the switch');
update public.app_config set web_push_enabled = true;
select private.use_push_transports(null);
select is(pg_temp.zw_can(), '1,2,3,4', '44 clearing the transports restores the default');
select is(array[pg_temp.zw_try($$select private.use_push_transports(array['sms'])::text$$), pg_temp.zw_try($$select private.use_push_transports(array[]::text[])::text$$), pg_temp.zw_try($$select private.use_push_transports(array['web', null])::text$$)],
          array_fill('ERR 22023 invalid_request'::text, array[3]), '45 unknown, empty and null transports are refused');
update public.notification_prefs set push_opt_in_at = null where user_id = pg_temp.zw_u(1);
select is(pg_temp.zw_can(), '2,3,4', '46 no in-app opt-in, no web push');
update public.notification_prefs set push_opt_in_at = timestamptz '2026-06-01 00:00+00' where user_id = pg_temp.zw_u(1);
delete from auth.sessions where id = pg_temp.zw_s(1);
select is(pg_temp.zw_can(), '2,3,4', '47 the registering session is gone (sign-out, revocation): not reachable');
insert into auth.sessions (id, user_id) values (pg_temp.zw_s(1), pg_temp.zw_u(1));
update public.web_push_subscriptions set updated_at = timestamptz '2026-05-01 00:00+00' where user_id = pg_temp.zw_u(1);
select is(pg_temp.zw_can(), '2,3,4', '48 not re-registered for 14 days: not reachable');
update public.web_push_subscriptions set updated_at = timestamptz '2026-06-14 00:00+00' where user_id = pg_temp.zw_u(1);
update public.app_config set maintenance_mode = true;
select is(pg_temp.zw_can(), 'none', '49 maintenance mode stops both transports');
update public.app_config set maintenance_mode = false;

-- ===== claims =================================================================================================================================
create function pg_temp.zw_circle(p_n int, p_date date, p_at timestamptz, p_users int[]) returns void language plpgsql as $f$
declare u int;
begin
  insert into public.circles (id, name, owner_id, current_photo_limit, frozen_through_date) values (pg_temp.zw_k(p_n), 'zw' || p_n, pg_temp.zw_u(p_users[1]), 4, p_date - 1);
  insert into public.circle_photo_limits (circle_id, effective_from_date, photo_limit, set_by) values (pg_temp.zw_k(p_n), p_date - 1, 4, pg_temp.zw_u(p_users[1]));
  foreach u in array p_users loop
    insert into public.circle_memberships (circle_id, user_id, role, first_eligible_date) values (pg_temp.zw_k(p_n), pg_temp.zw_u(u), case when u = p_users[1] then 'owner' else 'member' end, p_date);
  end loop;
  perform private.ensure_frozen_as_of(pg_temp.zw_k(p_n), p_at);
end $f$;
create function pg_temp.zw_story(p_circle int) returns uuid language sql stable as $$ select id from public.daily_stories where circle_id = pg_temp.zw_k(p_circle) and local_date = date '2026-06-15' $$;
create function pg_temp.zw_post(p_circle int, p_user int, p_at timestamptz, p_slot int) returns uuid language plpgsql as $f$
declare v_id uuid := gen_random_uuid(); v_s public.daily_stories%rowtype;
begin
  select * into v_s from public.daily_stories where id = pg_temp.zw_story(p_circle);
  insert into public.daily_posts (id, circle_id, user_id, story_id, local_date, slot, section, status, request_id, captured_at, captured_at_source, width, height, display_path, thumb_path, committed_at)
  values (v_id, v_s.circle_id, pg_temp.zw_u(p_user), v_s.id, v_s.local_date, p_slot, p_slot, 'ready', gen_random_uuid(), p_at, 'camera_client', 1080, 1440,
          v_s.circle_id || '/' || v_s.local_date || '/' || pg_temp.zw_u(p_user) || '/' || v_id || '/display.webp', v_s.circle_id || '/' || v_s.local_date || '/' || pg_temp.zw_u(p_user) || '/' || v_id || '/thumb.webp', p_at);
  insert into public.daily_contributions (circle_id, user_id, local_date) values (v_s.circle_id, pg_temp.zw_u(p_user), v_s.local_date) on conflict do nothing;
  return v_id;
end $f$;
-- only this file's accounts, by number
create function pg_temp.zw_claims(p_at timestamptz) returns text language sql as $$
  select coalesce(string_agg(g::text || ':' || c.kind, ',' order by g), 'none') from private.notify_claim_work(p_at, 100) c join generate_series(1, 12) g on c.user_id = pg_temp.zw_u(g) $$;
create function pg_temp.zw_reset() returns void language plpgsql as $f$
begin
  update public.story_member_reveals set notify_status = 'pending', notify_skip_reason = null, notify_claim_id = null, notify_claimed_at = null, attempts = 0 where story_id = pg_temp.zw_story(1);
  delete from public.notification_claims where user_id::text like '00000000-0000-4000-8000-00000380%';
  delete from public.notification_daily_counts where user_id::text like '00000000-0000-4000-8000-00000380%';
end $f$;
create function pg_temp.zw_open() returns uuid[] language sql as $$
  select coalesce(array_agg(claim_id), '{}') from public.notification_claims where user_id::text like '00000000-0000-4000-8000-00000380%' and state = 'claimed' $$;
create function pg_temp.zw_claim_of(n int) returns uuid language sql as $$
  select claim_id from public.notification_claims where user_id = pg_temp.zw_u(n) $$;
create function pg_temp.zw_sub(n int) returns uuid language sql as $$
  select id from public.web_push_subscriptions where endpoint = pg_temp.zw_ep(n) $$;

select pg_temp.zw_circle(1, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[1, 2, 3, 4]);
select pg_temp.zw_post(1, 1, timestamptz '2026-06-15 07:00:00+00', 1), pg_temp.zw_post(1, 2, timestamptz '2026-06-15 13:00:00+00', 2);
select private.finalize_story_core(pg_temp.zw_story(1), timestamptz '2026-06-16 00:00:00+00');
select pg_temp.zw_reset();

update public.app_config set web_push_enabled = false;
select is(pg_temp.zw_claims(timestamptz '2026-06-16 08:00:00+00'), '2:highlight,3:highlight', '50 switch off: web-only members are not claimed');
select is((select string_agg(notify_status, ',' order by user_id) from public.story_member_reveals where story_id = pg_temp.zw_story(1) and user_id in (pg_temp.zw_u(1), pg_temp.zw_u(4))), 'pending,pending', '51 and their reveals stay pending, untouched');
select pg_temp.zw_reset();
update public.app_config set web_push_enabled = true;
select private.use_push_transports(array['expo']);
select is(pg_temp.zw_claims(timestamptz '2026-06-16 08:00:00+00'), '2:highlight,3:highlight', '52 switch on, Expo-only run: web-only members are not consumed');
select pg_temp.zw_reset();
select private.use_push_transports(array['web']);
select is(pg_temp.zw_claims(timestamptz '2026-06-16 08:00:00+00'), '1:highlight,3:highlight,4:highlight', '53 web-only run: the Expo-only member is not consumed');
select is((select notify_status from public.story_member_reveals where story_id = pg_temp.zw_story(1) and user_id = pg_temp.zw_u(2)), 'pending', '54 that member''s highlight stays pending for a run that can send it');
select pg_temp.zw_reset();
select private.use_push_transports(null);
select is(pg_temp.zw_claims(timestamptz '2026-06-16 08:00:00+00'), '1:highlight,2:highlight,3:highlight,4:highlight', '55 a run with both claims all four, one logical notification each');
select is((select coalesce(sum(n), 0) from public.notification_daily_counts where user_id = pg_temp.zw_u(3)), 1::bigint, '56 an account with a token AND a subscription costs one budget slot');
select is(pg_temp.zw_claims(timestamptz '2026-06-16 08:00:30+00'), 'none', '57 a second pass never re-claims');

-- ===== recheck: current targets, per transport ================================================================================================
create temp table zw_rc as select * from private.notify_recheck_core(timestamptz '2026-06-16 08:00:40+00', pg_temp.zw_open());
select is((select cardinality(tokens) || '/' || cardinality(platforms) || '/' || jsonb_array_length(web) from zw_rc where user_id = pg_temp.zw_u(1)), '0/0/1', '58 web-only: no tokens, one subscription');
select is((select cardinality(tokens) || '/' || cardinality(platforms) || '/' || jsonb_array_length(web) from zw_rc where user_id = pg_temp.zw_u(2)), '1/1/0', '59 Expo-only: its token, an empty web list');
select is((select cardinality(tokens) || '/' || cardinality(platforms) || '/' || jsonb_array_length(web) from zw_rc where user_id = pg_temp.zw_u(3)), '1/1/1', '60 both: both');
select is((select web -> 0 from zw_rc where user_id = pg_temp.zw_u(1)), jsonb_build_object('id', pg_temp.zw_sub(1), 'endpoint', pg_temp.zw_ep(1), 'p256dh', pg_temp.zw_key(), 'auth', pg_temp.zw_auth(), 'origin', null), '61 a target is exactly id, endpoint, the two keys and the origin the browser registered from (null when unknown)');
select is((select count(*) from private.notify_recheck_core(timestamptz '2026-06-16 08:00:41+00', array(select claim_id from zw_rc))), 0::bigint, '62 targets are handed out ONCE');
update public.notification_claims set state = 'claimed' where claim_id in (select claim_id from zw_rc);   -- fixture rewind
select private.use_push_transports(array['web']);
select is((select cardinality(tokens) || '/' || jsonb_array_length(web) from private.notify_recheck_core(timestamptz '2026-06-16 08:00:42+00', array[pg_temp.zw_claim_of(3)])), '0/1', '63 a web-only run is never handed an Expo token');
select private.use_push_transports(array['expo']);
update public.notification_claims set state = 'claimed' where claim_id = pg_temp.zw_claim_of(3);
select is((select cardinality(tokens) || '/' || jsonb_array_length(web) from private.notify_recheck_core(timestamptz '2026-06-16 08:00:43+00', array[pg_temp.zw_claim_of(3)])), '1/0', '64 an Expo-only run is never handed a subscription');
select private.use_push_transports(null);
-- the switch is turned off between claim and dispatch
update public.app_config set web_push_enabled = false;
select is((select count(*) from private.notify_recheck_core(timestamptz '2026-06-16 08:00:44+00', array[pg_temp.zw_claim_of(1)])), 0::bigint, '65 switched off after the claim: a web-only claim hands out nothing');
select is((select c.state || '/' || r.notify_status from public.notification_claims c join public.story_member_reveals r on r.user_id = c.user_id and r.story_id = pg_temp.zw_story(1) where c.user_id = pg_temp.zw_u(1)), 'released/pending', '66 and it is released unsent');
update public.app_config set web_push_enabled = true;
-- the browser changes hands between claim and dispatch
select is(pg_temp.zw_reg(5, pg_temp.zw_ep(4)), 'null', '67 another account takes over user 4''s endpoint');
select is((select count(*) from private.notify_recheck_core(timestamptz '2026-06-16 08:00:45+00', array[pg_temp.zw_claim_of(4)])), 0::bigint, '68 an endpoint reassigned after the claim is NEVER used for the old account');
-- quiet hours and toggles apply to web accounts
select pg_temp.zw_reset();
update public.notification_prefs set quiet_hours_start = '07:00', quiet_hours_end = '09:00' where user_id = pg_temp.zw_u(1);
select private.use_push_transports(array['web']);
select is(pg_temp.zw_claims(timestamptz '2026-06-16 08:30:00+00'), '3:highlight', '69 quiet hours hold back a web-only account');
select pg_temp.zw_reset();
update public.notification_prefs set quiet_hours_start = null, quiet_hours_end = null, highlight_ready_enabled = false where user_id = pg_temp.zw_u(1);
select is(pg_temp.zw_claims(timestamptz '2026-06-16 09:30:00+00'), '3:highlight', '70 the highlight toggle holds back a web-only account');
update public.notification_prefs set highlight_ready_enabled = true where user_id = pg_temp.zw_u(1);
select pg_temp.zw_reset();
insert into public.notification_daily_counts (user_id, local_date, n) values (pg_temp.zw_u(1), date '2026-06-16', 10);
select is(pg_temp.zw_claims(timestamptz '2026-06-16 09:30:00+00'), '3:highlight', '71 the daily cap applies to a web-only account');
select is((select notify_skip_reason from public.story_member_reveals where story_id = pg_temp.zw_story(1) and user_id = pg_temp.zw_u(1)), 'daily_cap', '72 and is recorded as such');
select private.use_push_transports(null);

-- ===== completion =============================================================================================================================
create function pg_temp.zw_fresh() returns uuid language plpgsql as $f$
declare v uuid;
begin
  perform pg_temp.zw_reset();
  insert into public.web_push_subscriptions (user_id, endpoint, p256dh, auth, session_id, updated_at)
    values (pg_temp.zw_u(1), pg_temp.zw_ep(1), pg_temp.zw_key(), pg_temp.zw_auth(), pg_temp.zw_s(1), timestamptz '2026-06-14 00:00+00') on conflict do nothing;
  perform private.notify_claim_work(timestamptz '2026-06-16 10:00:00+00', 100);
  select c.claim_id into v from public.notification_claims c where c.user_id = pg_temp.zw_u(1);
  perform private.notify_recheck_core(timestamptz '2026-06-16 10:00:05+00', array[v]);
  return v;
end $f$;
create function pg_temp.zw_complete(p_claim uuid, p_results jsonb, p_unconfirmed boolean default false) returns text language sql as $$
  select pg_temp.zw_try(format('select private.notify_complete_core(timestamptz ''2026-06-16 10:00:10+00'', %L, %L::jsonb, %L)', p_claim, p_results, p_unconfirmed)) $$;
create temp table zw_cl (id uuid);
insert into zw_cl select pg_temp.zw_fresh();
select is((select state from public.notification_claims where claim_id = (select id from zw_cl)), 'dispatching', '73 control: a web-only claim is dispatching');
select is(pg_temp.zw_complete((select id from zw_cl), jsonb_build_array(jsonb_build_object('sub', pg_temp.zw_sub(1), 'status', 'ok'))), 'sent', '74 an accepted web push completes the claim as sent');
select is((select notify_status from public.story_member_reveals where story_id = pg_temp.zw_story(1) and user_id = pg_temp.zw_u(1)), 'sent', '75 the reveal row is sent');
select is((select count(*) from public.push_deliveries where user_id = pg_temp.zw_u(1)), 0::bigint, '76 Web Push has no receipts: no delivery row is written');
select is(pg_temp.zw_complete((select id from zw_cl), '[]'::jsonb), 'ignored', '77 completing twice is a no-op');
truncate zw_cl; insert into zw_cl select pg_temp.zw_fresh();
select is(pg_temp.zw_complete((select id from zw_cl), jsonb_build_array(jsonb_build_object('sub', pg_temp.zw_sub(1), 'status', 'gone'))), 'no_registered_device', '78 404/410 on the only subscription: skipped, not sent');
select is((select count(*) from public.web_push_subscriptions where endpoint = pg_temp.zw_ep(1)), 0::bigint, '79 and the subscription is removed');
select is((select coalesce(sum(n), 0) from public.notification_daily_counts where user_id = pg_temp.zw_u(1)), 0::bigint, '80 with the budget slot refunded');
truncate zw_cl; insert into zw_cl select pg_temp.zw_fresh();
update public.web_push_subscriptions set updated_at = timestamptz '2026-06-16 10:00:07+00' where endpoint = pg_temp.zw_ep(1);
select is(pg_temp.zw_complete((select id from zw_cl), jsonb_build_array(jsonb_build_object('sub', pg_temp.zw_sub(1), 'status', 'gone'))), 'no_registered_device', '81 a gone answer for a subscription registered again after the dispatch...');
select is((select count(*) from public.web_push_subscriptions where endpoint = pg_temp.zw_ep(1)), 1::bigint, '82 ...does not remove it');
update public.web_push_subscriptions set updated_at = timestamptz '2026-06-14 00:00+00' where endpoint = pg_temp.zw_ep(1);
truncate zw_cl; insert into zw_cl select pg_temp.zw_fresh();
select is(pg_temp.zw_complete((select id from zw_cl), jsonb_build_array(jsonb_build_object('sub', pg_temp.zw_sub(3), 'status', 'gone'))), 'no_registered_device', '83 a result naming another account''s subscription...');
select is((select count(*) from public.web_push_subscriptions where endpoint = pg_temp.zw_ep(3)), 1::bigint, '84 ...never removes it');
truncate zw_cl; insert into zw_cl select pg_temp.zw_fresh();
select is(pg_temp.zw_complete((select id from zw_cl), jsonb_build_array(jsonb_build_object('sub', pg_temp.zw_sub(1), 'status', 'error'))), 'rejected', '85 a definitive refusal is skipped as rejected');
truncate zw_cl; insert into zw_cl select pg_temp.zw_fresh();
select is(pg_temp.zw_complete((select id from zw_cl), '[]'::jsonb, true), 'sent', '86 an ambiguous outcome is recorded as sent and never retried');
truncate zw_cl; insert into zw_cl select pg_temp.zw_fresh();
select is(pg_temp.zw_complete((select id from zw_cl), (select jsonb_agg(jsonb_build_object('sub', gen_random_uuid(), 'status', 'ok')) from generate_series(1, 6))), 'ERR 22023 invalid_request', '87 more than 5 web results are refused');
select is(array[pg_temp.zw_complete((select id from zw_cl), jsonb_build_array(jsonb_build_object('sub', 'nope', 'status', 'ok'))),
                pg_temp.zw_complete((select id from zw_cl), jsonb_build_array(jsonb_build_object('sub', gen_random_uuid(), 'status', 'weird'))),
                pg_temp.zw_complete((select id from zw_cl), jsonb_build_array(jsonb_build_object('sub', gen_random_uuid(), 'status', 'ok', 'token', pg_temp.zw_tok(3))))],
          array_fill('ERR 22023 invalid_request'::text, array[3]), '88 a malformed id, an unknown status and a mixed token/sub entry are refused');
select is((select state from public.notification_claims where claim_id = (select id from zw_cl)), 'dispatching', '89 and a refused call leaves the claim untouched');
select is(pg_temp.zw_complete((select id from zw_cl),
  (select jsonb_agg(jsonb_build_object('sub', gen_random_uuid(), 'status', 'ok')) from generate_series(1, 5))
  || (select jsonb_agg(jsonb_build_object('token', pg_temp.zw_tok(700 + g), 'status', 'ok', 'ticket_id', 'ticket-web-000' || g)) from generate_series(1, 5) g)), 'sent', '90 five Expo tickets and five web results fit in one completion');

-- ===== section reminders =======================================================================================================================
select pg_temp.zw_circle(2, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[6]);
update public.story_member_reveals set notify_status = 'skipped', notify_skip_reason = 'test_done', notify_claim_id = null, notify_claimed_at = null where story_id = pg_temp.zw_story(1);
insert into public.web_push_subscriptions (user_id, endpoint, p256dh, auth, session_id, updated_at) values (pg_temp.zw_u(6), pg_temp.zw_ep(6), pg_temp.zw_key(), pg_temp.zw_auth(), pg_temp.zw_s(6), timestamptz '2026-06-14 00:00+00');
update public.app_config set web_push_enabled = false;
select is(pg_temp.zw_claims(timestamptz '2026-06-15 10:01:00+00'), 'none', '91 switch off: a web-only member''s section reminder is not claimed');
update public.app_config set web_push_enabled = true;
select is(pg_temp.zw_claims(timestamptz '2026-06-15 10:02:00+00'), '6:capture', '92 switch on: it is');
select is((select jsonb_array_length(web) from private.notify_recheck_core(timestamptz '2026-06-15 10:02:05+00', array[pg_temp.zw_claim_of(6)])), 1, '93 and the recheck hands out the subscription');

-- ===== a run only picks rows it can send: Expo-only reminders do not use up the limit of a web-only run =======================================
select pg_temp.zw_circle(3, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[7]);
select pg_temp.zw_circle(4, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[8]);
insert into public.push_tokens (token, user_id, platform, session_id, updated_at) values (pg_temp.zw_tok(7), pg_temp.zw_u(7), 'ios', pg_temp.zw_s(7), timestamptz '2026-06-14 00:00+00');
insert into public.web_push_subscriptions (user_id, endpoint, p256dh, auth, session_id, updated_at) values (pg_temp.zw_u(8), pg_temp.zw_ep(8), pg_temp.zw_key(), pg_temp.zw_auth(), pg_temp.zw_s(8), timestamptz '2026-06-14 00:00+00');
-- the Expo-only member's reminder sorts first
update public.capture_reminders set send_at = timestamptz '2026-06-15 09:50:00+00' where story_id = pg_temp.zw_story(3) and user_id = pg_temp.zw_u(7) and k = 1;
update public.capture_reminders set send_at = timestamptz '2026-06-15 09:55:00+00' where story_id = pg_temp.zw_story(4) and user_id = pg_temp.zw_u(8) and k = 1;
select private.use_push_transports(array['web']);
select is((select coalesce(string_agg(user_id::text, ','), 'none') from private.claim_section_reminders(timestamptz '2026-06-15 10:03:00+00', 1)), pg_temp.zw_u(8)::text, '94 a web-only run with room for one row takes the web member, not the earlier Expo-only one');
select is((select status from public.capture_reminders where story_id = pg_temp.zw_story(3) and user_id = pg_temp.zw_u(7) and k = 1), 'pending', '95 and never touches the Expo-only reminder');
select private.use_push_transports(null);

-- ===== a dispatcher without VAPID secrets, while browsers are waiting, raises the alarm ======================================================
create function pg_temp.zw_alarm() returns text language plpgsql as $f$
declare v_nonce text;
begin
  update public.notification_state set credential_error_at = null where singleton;
  delete from public.notify_nonces where true;   -- a nonce the live scheduler left behind would block this one (rolled back)
  v_nonce := private.notify_issue_nonce(pg_catalog.clock_timestamp());
  perform private.api_notify_claim(v_nonce);
  return (select case when credential_error_at is null then 'quiet' else 'alarm' end from public.notification_state);
end $f$;
delete from public.web_push_subscriptions where user_id::text not like '00000000-0000-4000-8000-00000380%';   -- only this file's rows decide (rolled back)
update public.web_push_subscriptions set updated_at = clock_timestamp() - interval '15 days' where user_id::text like '00000000-0000-4000-8000-00000380%';   -- relative to the real clock, which api_notify_claim uses
select is(pg_temp.zw_alarm(), 'quiet', '96 switch on, but no subscription is live now: no alarm');
update public.web_push_subscriptions set updated_at = clock_timestamp() where endpoint = pg_temp.zw_ep(8);
select is(pg_temp.zw_alarm(), 'alarm', '97 switch on and a live, opted-in subscription: the Expo-pinned claim raises the alarm');
update public.app_config set web_push_enabled = false;
select is(pg_temp.zw_alarm(), 'quiet', '98 switch off: no alarm');
update public.app_config set web_push_enabled = true;
update public.notification_prefs set push_opt_in_at = null where user_id = pg_temp.zw_u(8);
select is(pg_temp.zw_alarm(), 'quiet', '99 a subscription without the in-app opt-in: no alarm');

-- ===== the original entry points stay Expo-only; monitoring; the maintenance gate ==============================================================
select private.use_push_transports(array['web']);
select is((select count(*) from private.api_notify_recheck(array[]::uuid[])) || '/' || coalesce(nullif(current_setting('ourviyo.push_transports', true), ''), 'default'), '0/default', '100 notify_recheck pins Expo for its own run and leaves no setting behind');
select ok(pg_get_functiondef('private.api_notify_claim(text)'::regprocedure) like '%use_push_transports(array[''expo''])%', '101 notify_claim is pinned to Expo (a dispatcher that does not know Web Push never claims web-only work)');
select ok((select s ->> 'web_push_enabled' = 'true' and (s ->> 'web_subscriptions')::int >= 1 and s ? 'tokens' from private.notify_status_core(clock_timestamp()) s), '102 status reports the switch and a count of subscriptions, nothing else about them');
update public.app_config set maintenance_mode = true;
select set_config('request.path', '/rpc/unregister_web_push_subscription', true);
select is(pg_temp.zw_try('select private.refuse_in_maintenance()::text'), '', '103 signing out of web push still works in maintenance');
select set_config('request.path', '/rpc/register_web_push_subscription', true);
select is(pg_temp.zw_try('select private.refuse_in_maintenance()::text'), 'ERR PT503 maintenance', '104 registering does not');

select * from finish();
rollback;
