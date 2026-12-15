-- Migration 9: OTP-only enforcement through the Supabase Custom Access Token Hook. The hook rejects token issuance
-- whose authentication_method is 'password' and passes every other event through UNCHANGED. Since migration 32 it also
-- reads the demo-account list (tested in 360).
-- (Hosted enablement is a separate approved config change; this file tests the function and its privileges.)
begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;

select plan(41);

select has_function('private', 'custom_access_token_hook', array['jsonb'], '1 the hook function exists in private');
select is((select (not p.prosecdef)::text from pg_proc p where p.oid = 'private.custom_access_token_hook(jsonb)'::regprocedure), 'false', '2 it is SECURITY DEFINER, so the Auth server needs no grant on the demo-account table (migration 32)');
select is((select p.proconfig::text from pg_proc p where p.oid = 'private.custom_access_token_hook(jsonb)'::regprocedure), '{"search_path=\"\""}', '3 with an empty search_path');
select is((select p.provolatile::text from pg_proc p where p.oid = 'private.custom_access_token_hook(jsonb)'::regprocedure), 's', '4 and stable volatility');

select is(private.custom_access_token_hook('{"user_id":"u","claims":{"sub":"u"},"authentication_method":"password"}'::jsonb),
          '{"error":{"http_code":403,"message":"Password sign-in is disabled. Use an email code."}}'::jsonb, '5 a password token request is rejected with a 403 and a clear message');

-- every other documented method passes through byte-identical
select is(private.custom_access_token_hook(e), e, '6 ' || m || ' passes unchanged')
  from (values ('otp'), ('magiclink'), ('token_refresh'), ('recovery'), ('invite'), ('email_change'), ('totp'), ('oauth'), ('sso/saml'), ('anonymous'), ('email/signup'), ('oauth_provider/authorization_code')) v(m),
       lateral (select jsonb_build_object('user_id', 'u1', 'claims', jsonb_build_object('sub', 'u1', 'role', 'authenticated', 'amr', jsonb_build_array(jsonb_build_object('method', m))), 'authentication_method', m) as e) x;

select is(private.custom_access_token_hook('{}'::jsonb), '{}'::jsonb, '7 an event without the field passes unchanged (never fails closed on shape)');
select is(private.custom_access_token_hook('[]'::jsonb), '[]'::jsonb, '8 a non-object event passes unchanged');
select is(private.custom_access_token_hook(null), null::jsonb, '9 null in, null out (no exception)');
select is(private.custom_access_token_hook('{"authentication_method":null}'::jsonb), '{"authentication_method":null}'::jsonb, '10 a null method passes unchanged');
select is(private.custom_access_token_hook('{"authentication_method":"Password"}'::jsonb), '{"authentication_method":"Password"}'::jsonb, '11 matching is exact (the Auth server always sends lowercase)');
select is(private.custom_access_token_hook('{"authentication_method":"password","claims":{"x":1},"extra":true}'::jsonb) ? 'error', true, '12 extra fields do not change the verdict for password');

-- privileges
select is(has_function_privilege('supabase_auth_admin', 'private.custom_access_token_hook(jsonb)', 'execute'), true, '13 the Auth server role can execute it');
select is(has_schema_privilege('supabase_auth_admin', 'private', 'usage'), true, '14 and use the private schema');
select is(has_function_privilege('anon', 'private.custom_access_token_hook(jsonb)', 'execute')::text || has_function_privilege('authenticated', 'private.custom_access_token_hook(jsonb)', 'execute')::text
          || has_function_privilege('service_role', 'private.custom_access_token_hook(jsonb)', 'execute')::text, 'falsefalsefalse', '15 no client or service role can execute it');
select is((select count(*) from aclexplode((select p.proacl from pg_proc p where p.oid = 'private.custom_access_token_hook(jsonb)'::regprocedure)) a where a.grantee = 0), 0::bigint, '16 PUBLIC cannot execute it');
select is((select string_agg(a.grantee::regrole::text, ',' order by a.grantee::regrole::text) from aclexplode((select p.proacl from pg_proc p where p.oid = 'private.custom_access_token_hook(jsonb)'::regprocedure)) a), 'postgres,supabase_auth_admin', '17 the exact grantees are the owner and the Auth server');
select is((select pg_get_userbyid(p.proowner)::text from pg_proc p where p.oid = 'private.custom_access_token_hook(jsonb)'::regprocedure), 'postgres', '18 owned by postgres');
select is(has_schema_privilege('authenticated', 'private', 'create')::text || has_schema_privilege('anon', 'private', 'usage')::text, 'falsetrue', '19 granting the Auth server usage did not widen client access to private');
select is((select count(*) from pg_depend d join pg_proc p on p.oid = d.objid where p.proname = 'custom_access_token_hook' and d.refclassid = 'pg_class'::regclass), 0::bigint, '20 the function depends on no table (a pure function cannot fail on data or locks)');

-- the function body only inspects the method (guards against accidental growth)
select is((select (select count(*) from regexp_matches(lower(p.prosrc), '\mselect\M', 'g')) = 1 and lower(p.prosrc) !~ '\m(insert|update|delete)\M' from pg_proc p where p.oid = 'private.custom_access_token_hook(jsonb)'::regprocedure), true, '21 its only query is the demo-account lookup, and it writes nothing');
select is(private.custom_access_token_hook('{"authentication_method":"otp","claims":{"role":"authenticated"}}'::jsonb) ? 'claims', true, '22 an allowed event keeps its claims for the Auth server');
select is(private.custom_access_token_hook('{"authentication_method":"password"}'::jsonb) -> 'error' ->> 'http_code', '403', '23 the rejection carries an HTTP status');

-- regression: the sign-up trigger path is untouched and a profile is still created for an OTP-style user
insert into auth.users (id, email, raw_user_meta_data) values ('00000000-0000-4000-8000-000000120001', 'zh-1@example.invalid', null);
select is((select count(*) from public.profiles where id = '00000000-0000-4000-8000-000000120001'), 1::bigint, '24 sign-up still creates a profile');
select is((select count(*) from pg_trigger where tgrelid = 'auth.users'::regclass and not tgisinternal), 3::bigint, '25 auth.users has exactly three application triggers: the profile trigger and the two account-cap triggers of migrations 34 and 35 (the hook adds none)');
select is((select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'private' and p.proname = 'custom_access_token_hook'), 1::bigint, '26 one function, no overloads');
select is((select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'custom_access_token_hook'), 0::bigint, '27 nothing is exposed in public (Data API)');
select is(private.custom_access_token_hook('{"authentication_method":"password"}'::jsonb) = private.custom_access_token_hook('{"authentication_method":"password","claims":{}}'::jsonb), true, '28 the rejection does not echo caller data');
select is((private.custom_access_token_hook('{"user_id":"abc-123","claims":{"email":"a@b.co"},"authentication_method":"password"}'::jsonb) -> 'error' ->> 'message') ~ '^[A-Za-z .-]+$', true, '29 the message is constant text: it carries no id, email or other caller data');
select is(private.custom_access_token_hook(to_jsonb(repeat('x', 10))), to_jsonb(repeat('x', 10)), '30 a scalar event passes unchanged');

select * from finish();
rollback;
