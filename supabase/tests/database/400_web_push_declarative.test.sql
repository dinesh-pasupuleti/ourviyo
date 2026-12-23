-- Migration 20261221100000: the subscription's origin (for Declarative Web Push) and the device receipts. Synthetic data, rolled back.
begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
do $lock$ begin perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('ourviyo_scheduler_tick')); end $lock$;

select plan(30);

create function pg_temp.zp_u(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000400' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.zp_c(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000401' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.zp_s(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000402' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.zp_ep(i int) returns text language sql immutable as $$ select 'https://web.push.apple.com/zz-synthetic-400-' || i $$;
create function pg_temp.zp_key() returns text language sql immutable as $$ select 'BA' || repeat('x', 84) || 'A' $$;
create function pg_temp.zp_auth() returns text language sql immutable as $$ select repeat('y', 21) || 'A' $$;
create function pg_temp.zp_try(p_sql text) returns text language plpgsql as $f$
declare r text;
begin execute p_sql into r; return coalesce(r, 'null'); exception when others then if sqlstate in ('57014', '40P01', '40001') then raise; end if; return 'ERR ' || sqlstate; end $f$;
create function pg_temp.zp_as(p_role text, p_sql text) returns text language plpgsql as $f$
declare r text;
begin
  perform set_config('request.jwt.claims', json_build_object('role', p_role, 'sub', pg_temp.zp_u(1)::text, 'session_id', pg_temp.zp_s(1)::text)::text, true);
  perform set_config('role', p_role, true);
  begin execute p_sql into r; perform set_config('role', 'postgres', true); return coalesce(r, 'null');
  exception when others then perform set_config('role', 'postgres', true); return 'ERR ' || sqlstate; end;
end $f$;

insert into auth.users (id, email, raw_user_meta_data) select pg_temp.zp_u(g), 'zp-' || g || '@example.invalid', '{"timezone":"UTC"}'::jsonb from generate_series(1, 2) g;
insert into auth.sessions (id, user_id) select pg_temp.zp_s(g), pg_temp.zp_u(g) from generate_series(1, 2) g;
create function pg_temp.zp_reg(p_ep int, p_origin text, p_at timestamptz) returns void language sql as $$
  select private.register_web_push_subscription_core(pg_temp.zp_u(1), p_at, pg_temp.zp_ep(p_ep), pg_temp.zp_key(), pg_temp.zp_auth(), pg_temp.zp_s(1), p_origin) $$;
create function pg_temp.zp_origin(p_ep int) returns text language sql as $$ select coalesce(origin, 'null') from public.web_push_subscriptions where endpoint = pg_temp.zp_ep(p_ep) $$;

-- ===== the subscription's origin ==================================================================================================================
select pg_temp.zp_reg(1, 'https://app.example.test', timestamptz '2026-06-15 10:00+00');
select is(pg_temp.zp_origin(1), 'https://app.example.test', '1 a registration stores the origin it came from');
select pg_temp.zp_reg(2, null, timestamptz '2026-06-15 10:00+00');
select is(pg_temp.zp_origin(2), 'null', '2 without one it stays null (the classic payload is used)');
select pg_temp.zp_reg(3, 'http://insecure.example.test', timestamptz '2026-06-15 10:00+00');
select pg_temp.zp_reg(4, 'https://evil.example.test/path?x=1', timestamptz '2026-06-15 10:00+00');
select pg_temp.zp_reg(5, 'javascript:alert(1)', timestamptz '2026-06-15 10:00+00');
select is((select string_agg(pg_temp.zp_origin(i), ',' order by i) from generate_series(3, 5) i), 'null,null,null', '3 an origin that is not a bare https origin is dropped, not stored, and does not fail the registration');
select pg_temp.zp_reg(2, 'https://app.example.test', timestamptz '2026-06-15 10:00:10+00');
select is(pg_temp.zp_origin(2), 'https://app.example.test', '4 a refresh of the same subscription learns the origin (a row registered before this migration gets it when the app next opens)');
select pg_temp.zp_reg(2, null, timestamptz '2026-06-15 10:05+00');
select is(pg_temp.zp_origin(2), 'https://app.example.test', '5 a later refresh without one keeps what is known');
select pg_temp.zp_reg(2, 'https://other.example.test', timestamptz '2026-06-15 10:10+00');
select is(pg_temp.zp_origin(2), 'https://other.example.test', '6 and a different origin replaces it');
select throws_ok($$ insert into public.web_push_subscriptions (user_id, endpoint, p256dh, auth, origin) values ('00000000-0000-4000-8000-004000000002', 'https://web.push.apple.com/zz-x', 'BA' || repeat('x', 84) || 'A', repeat('y', 21) || 'A', 'https://a.test/x') $$, '23514', null, '7 the table itself refuses anything but a bare https origin');
select ok((select pg_catalog.count(*) from pg_proc p where p.oid in ('private.notify_recheck_base(timestamptz, uuid[])'::regprocedure, 'private.notify_recheck_social_core(timestamptz, uuid[])'::regprocedure)
                and p.prosrc ~ '''origin'', w\.origin') = 2, '8 the recheck (capture, highlight and social paths) hands the origin to the dispatcher with each subscription');

-- ===== device receipts ============================================================================================================================
insert into public.notification_claims (claim_id, user_id, local_date, kind, state) values
  (pg_temp.zp_c(1), pg_temp.zp_u(1), date '2026-06-15', 'capture', 'sent'),
  (pg_temp.zp_c(2), pg_temp.zp_u(1), date '2026-06-15', 'highlight', 'sent'),
  (pg_temp.zp_c(9), pg_temp.zp_u(2), date '2026-06-15', 'capture', 'sent');
create function pg_temp.zp_ev(p_claim uuid, p_stage text, p_kind text, p_at timestamptz, p_extra jsonb default '{}') returns jsonb language sql as $$
  select jsonb_build_object('claim', p_claim, 'stage', p_stage, 'kind', p_kind, 'at', (extract(epoch from p_at) * 1000)::bigint) || p_extra $$;
create function pg_temp.zp_rec(p_events jsonb, p_as_of timestamptz default timestamptz '2026-06-15 12:00+00') returns text language sql as $$
  select private.record_web_push_events_core(pg_temp.zp_u(1), p_as_of, p_events)::text $$;
create function pg_temp.zp_rows() returns text language sql as $$
  select coalesce(string_agg(right(claim_id::text, 1) || ':' || stage || ':' || kind, ',' order by claim_id, stage), 'none') from public.web_push_receipts $$;

select is(pg_temp.zp_rec(jsonb_build_array(pg_temp.zp_ev(pg_temp.zp_c(1), 'received', 'capture', timestamptz '2026-06-15 11:00+00', '{"vis": false, "ver": 2}'), pg_temp.zp_ev(pg_temp.zp_c(1), 'shown', 'capture', timestamptz '2026-06-15 11:00:01+00', '{"vis": false, "ver": 2}'))), '2', '9 the account''s own claim: both stages are recorded');
select is((select app_visible::text || '/' || worker_version from public.web_push_receipts where claim_id = pg_temp.zp_c(1) and stage = 'shown'), 'false/2', '10 with whether a window was visible and the worker version');
select is(pg_temp.zp_rec(jsonb_build_array(pg_temp.zp_ev(pg_temp.zp_c(1), 'shown', 'capture', timestamptz '2026-06-15 11:00:05+00'))), '0', '11 a repeat is ignored (one row per account, claim and stage)');
select is((select device_at from public.web_push_receipts where claim_id = pg_temp.zp_c(1) and stage = 'shown'), timestamptz '2026-06-15 11:00:01+00', '12 and does not overwrite the first report');
select is(pg_temp.zp_rec(jsonb_build_array(pg_temp.zp_ev(pg_temp.zp_c(9), 'shown', 'capture', timestamptz '2026-06-15 11:00+00'))), '0', '13 another account''s claim is ignored');
select is(pg_temp.zp_rec(jsonb_build_array(pg_temp.zp_ev(gen_random_uuid(), 'shown', 'capture', timestamptz '2026-06-15 11:00+00'))), '0', '14 so is a claim that does not exist');
select is(pg_temp.zp_rec(jsonb_build_array(
    '5'::jsonb, '"x"'::jsonb, '{}'::jsonb,
    pg_temp.zp_ev(pg_temp.zp_c(2), 'clicked', 'highlight', timestamptz '2026-06-15 11:00+00'),
    pg_temp.zp_ev(pg_temp.zp_c(2), 'shown', 'other', timestamptz '2026-06-15 11:00+00'),
    jsonb_build_object('claim', 'not-a-uuid', 'stage', 'shown', 'kind', 'capture', 'at', 1797600000000),
    jsonb_build_object('claim', pg_temp.zp_c(2), 'stage', 'shown', 'kind', 'highlight', 'at', '1797600000000'),
    pg_temp.zp_ev(pg_temp.zp_c(2), 'shown', 'highlight', timestamptz '2026-06-01 00:00+00'),
    pg_temp.zp_ev(pg_temp.zp_c(2), 'shown', 'highlight', timestamptz '2026-06-20 00:00+00'),
    pg_temp.zp_ev(pg_temp.zp_c(2), 'show_failed', 'highlight', timestamptz '2026-06-15 08:00+00'))), '1', '15 malformed entries, unknown stages or kinds, and clocks more than 7 days back or 1 day ahead are skipped one by one; the valid one still lands');
select is(pg_temp.zp_rows(), '1:received:capture,1:shown:capture,2:show_failed:highlight', '16 exactly what was valid');
select is(pg_temp.zp_try($$ select private.record_web_push_events_core(null, now(), '[]'::jsonb) $$), 'ERR 28000', '17 nobody signed in: refused');
select is(pg_temp.zp_try('select private.record_web_push_events_core(' || quote_literal(pg_temp.zp_u(1)) || '::uuid, timestamptz ''2026-06-15 12:00+00'', ''{}''::jsonb)'), 'ERR 22023', '18 not a list: refused');
select is(pg_temp.zp_try('select private.record_web_push_events_core(' || quote_literal(pg_temp.zp_u(1)) || '::uuid, timestamptz ''2026-06-15 12:00+00'', (select jsonb_agg(1) from generate_series(1, 31)))'), 'ERR 22023', '19 more than 30 at once: refused');
select is(pg_temp.zp_try('select private.record_web_push_events_core(' || quote_literal(pg_temp.zp_u(1)) || '::uuid, timestamptz ''2026-06-15 12:00+00'', (select jsonb_agg(1) from generate_series(1, 30)))'), '0', '20 exactly 30 is fine');
update public.web_push_receipts set reported_at = timestamptz '2026-05-01 00:00+00' where claim_id = pg_temp.zp_c(2);
select pg_temp.zp_rec('[]'::jsonb);
select is(pg_temp.zp_rows(), '1:received:capture,1:shown:capture', '21 reports older than 30 days are purged');

-- ===== who may call what ==========================================================================================================================
select is(pg_temp.zp_as('anon', 'select public.record_web_push_events(''[]''::jsonb)'), 'ERR 42501', '22 anon cannot report');
select is(pg_temp.zp_as('service_role', 'select public.record_web_push_events(''[]''::jsonb)'), 'ERR 42501', '23 nor can the service role');
select is(pg_temp.zp_as('authenticated', 'select public.record_web_push_events(''[]''::jsonb)'), '0', '24 a signed-in account can report (its session is live)');
select is(pg_temp.zp_as('authenticated', 'select count(*) from public.web_push_receipts'), 'ERR 42501', '25 and cannot read the receipts back');
select is(pg_temp.zp_as('authenticated', 'select private.record_web_push_events_core(null, now(), ''[]''::jsonb)'), 'ERR 42501', '26 the core is closed to every API role');
select ok(not has_function_privilege('anon', 'private.api_record_web_push_events(jsonb)', 'execute') and has_function_privilege('authenticated', 'private.api_record_web_push_events(jsonb)', 'execute') and not has_function_privilege('service_role', 'private.api_record_web_push_events(jsonb)', 'execute'), '27 the api function is for signed-in accounts only');
select ok(not has_function_privilege('public', 'public.record_web_push_events(jsonb)', 'execute') and not has_function_privilege('anon', 'private.register_web_push_subscription_core(uuid, timestamptz, text, text, text, uuid, text)', 'execute') and not has_function_privilege('authenticated', 'private.register_web_push_subscription_core(uuid, timestamptz, text, text, text, uuid, text)', 'execute'), '28 nothing is granted to PUBLIC, and the registration core stays closed');
select ok((select relrowsecurity from pg_class where oid = 'public.web_push_receipts'::regclass) and not has_table_privilege('authenticated', 'public.web_push_receipts', 'select') and not has_table_privilege('service_role', 'public.web_push_receipts', 'insert'), '29 row level security on, no API role has table access');
select is((select proconfig::text from pg_proc where oid = 'private.record_web_push_events_core(uuid, timestamptz, jsonb)'::regprocedure) || (select prosecdef::text from pg_proc where oid = 'private.record_web_push_events_core(uuid, timestamptz, jsonb)'::regprocedure), '{"search_path=\"\"",lock_timeout=5s,statement_timeout=8s}true', '30 security definer with an empty search_path and time limits');

select * from finish();
rollback;
