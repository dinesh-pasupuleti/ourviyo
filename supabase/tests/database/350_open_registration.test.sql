-- Migration 34: open registration, the exact account cap, the signed-out status and the archived invite list.
begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;

select plan(36);

update public.app_config set registration_mode = 'open', max_accounts = 100000;

create function pg_temp.zo_hook(p text) returns text language sql as $$
  select coalesce(private.before_user_created_hook(jsonb_build_object('user', jsonb_build_object('email', p))) -> 'error' ->> 'message', 'allowed') $$;
create function pg_temp.zo_try(p_sql text) returns text language plpgsql as $f$
begin execute p_sql; return 'ok'; exception when others then if sqlstate in ('57014', '40P01', '40001') then raise; end if; return sqlerrm; end $f$;
create function pg_temp.zo_user(n int, p_demo boolean default false, p_confirmed boolean default true) returns text language sql as $$
  select pg_temp.zo_try(format($q$insert into auth.users (id, email, raw_user_meta_data, raw_app_meta_data, email_confirmed_at) values (%L, %L, '{"timezone":"UTC"}', %L, %s)$q$,
    '00000000-0000-4000-8000-0000035' || lpad(n::text, 5, '0'), 'zo-' || n || '@example.invalid', case when p_demo then '{"ourviyo_demo": true}' else '{}' end, case when p_confirmed then 'now()' else 'null' end)) $$;

select is(pg_temp.zo_hook('anyone@example.invalid'), 'allowed', '1 any address may sign up when registration is open');
select is(pg_temp.zo_hook(' Anyone@Example.invalid '), 'allowed', '2 case and spaces do not matter');
select is(pg_temp.zo_hook(null), 'signup_email_required', '3 a sign-up without an address is refused');
select is(pg_temp.zo_hook('   '), 'signup_email_required', '4 so is a blank one');

-- the cap: demo accounts do not count, real ones fill it exactly
insert into auth.users (id, email, raw_user_meta_data) values ('00000000-0000-4000-8000-000003500001', 'zo-demo@example.invalid', '{"timezone":"UTC"}'::jsonb);
insert into private.demo_accounts (user_id, login_until) values ('00000000-0000-4000-8000-000003500001', null);
update public.app_config set max_accounts = (select count(*) from auth.users u where u.email_confirmed_at is not null and not private.is_demo_account(u.id)) + 2;
select is(public.registration_status(), 'open', '5 two places free: open');
select is(pg_temp.zo_user(10), 'ok', '6 the first new account is created');
select is(pg_temp.zo_user(11), 'ok', '7 the second fills the cap exactly');
select is(public.registration_status(), 'full', '8 now full');
select is(pg_temp.zo_hook('anyone@example.invalid'), 'signup_full', '9 the hook refuses at the cap');
select is(pg_temp.zo_user(12), 'signup_full', '10 and the trigger refuses even when the hook was bypassed');
select is(pg_temp.zo_user(13, true), 'ok', '11 a demo account is never refused by the cap');
select is((select count(*)::int from auth.users where email like 'zo-1_@example.invalid'), 3, '12 exactly the accounts allowed exist');

-- the owner's pause switch wins over everything
update public.app_config set registration_mode = 'closed';
select is(public.registration_status(), 'paused', '13 paused');
select is(pg_temp.zo_hook('anyone@example.invalid'), 'signup_closed', '14 the hook admits nobody');
select is(pg_temp.zo_user(14), 'signup_closed', '15 nor does the trigger');
update public.app_config set registration_mode = 'open', max_accounts = 100000;
select is(pg_temp.zo_user(15), 'ok', '16 resuming admits people again');
select is(pg_temp.zo_try($$update public.app_config set registration_mode = 'invite'$$) like '%check constraint%', true, '17 the old invite mode no longer exists');

-- the signed-out status is global and the only thing anon can run
select is(has_function_privilege('anon', 'public.registration_status()', 'execute'), true, '18 the signed-out app can ask');
select is(has_table_privilege('anon', 'private.signup_allowlist_archive', 'select') or has_table_privilege('authenticated', 'private.signup_allowlist_archive', 'select')
          or has_table_privilege('service_role', 'private.signup_allowlist_archive', 'select'), false, '19 clients cannot read the archived invite list');
select is(to_regclass('public.signup_allowlist') is null and to_regclass('private.signup_allowlist_archive') is not null, true, '20 the invite list is archived, not public');
select ok(has_function_privilege('supabase_auth_admin', 'private.before_user_created_hook(jsonb)', 'execute')
          and not has_function_privilege('authenticated', 'private.before_user_created_hook(jsonb)', 'execute')
          and not has_function_privilege('anon', 'private.before_user_created_hook(jsonb)', 'execute'), '21 only Auth can run the hook');
select is(has_function_privilege('anon', 'private.registration_state()', 'execute') or has_function_privilege('authenticated', 'private.auth_users_enforce_cap()', 'execute'), false, '22 helpers are not callable by clients');
select is((select column_default from information_schema.columns where table_schema = 'public' and table_name = 'app_config' and column_name = 'registration_mode'),
          '''open''::text', '23 registration is open by default');
select is((select count(*)::int from pg_trigger where tgrelid = 'auth.users'::regclass and tgname = 'auth_users_enforce_cap'), 1, '24 the cap trigger is installed');

-- only confirmed accounts count (migration 35): unconfirmed sign-ups cannot fill the cap, and the cap is exact at confirmation
update public.app_config set max_accounts = (select count(*) from auth.users u where u.email_confirmed_at is not null and not private.is_demo_account(u.id) and coalesce(u.raw_app_meta_data ->> 'ourviyo_demo', '') <> 'true') + 1;
select is(pg_temp.zo_user(20, false, false) || ',' || pg_temp.zo_user(21, false, false) || ',' || pg_temp.zo_user(22, false, false), 'ok,ok,ok', '25 unconfirmed sign-ups do not use up places');
select is(public.registration_status(), 'open', '26 so registration stays open');
select is(pg_temp.zo_try($$update auth.users set email_confirmed_at = now() where email = 'zo-20@example.invalid'$$), 'ok', '27 the first to confirm takes the last place');
select is(pg_temp.zo_try($$update auth.users set email_confirmed_at = now() where email = 'zo-21@example.invalid'$$), 'signup_full', '28 the next confirmation is refused at the cap');
update public.app_config set max_accounts = 100000, registration_mode = 'closed';
select is(pg_temp.zo_try($$update auth.users set email_confirmed_at = now() where email = 'zo-22@example.invalid'$$), 'signup_closed', '29 a pending sign-up cannot be confirmed while registrations are paused');

-- the initial limit of 25 (migration 36), exactly, from a clean count; rolled back like everything here
update auth.users set email_confirmed_at = null where email_confirmed_at is not null;
update public.app_config set registration_mode = 'open', max_accounts = default;
select is((select max_accounts from public.app_config), 25, '30 the default limit is 25');
insert into auth.users (id, email, raw_user_meta_data)
  select gen_random_uuid(), 'zo-pending-' || g || '@example.invalid', '{"timezone":"UTC"}'::jsonb from generate_series(1, 30) g;
select is(public.registration_status(), 'open', '31 thirty unconfirmed accounts use none of the 25 places');
select is(pg_temp.zo_user(40, true), 'ok', '32 a confirmed demo account is created');
update auth.users set email_confirmed_at = now() where email in (select 'zo-pending-' || g || '@example.invalid' from generate_series(1, 24) g);
select is(public.registration_status(), 'open', '33 24 confirmed accounts, plus demo accounts, leave one place');
select is(pg_temp.zo_try($$update auth.users set email_confirmed_at = now() where email = 'zo-pending-25@example.invalid'$$), 'ok', '34 the 25th confirms');
select is(pg_temp.zo_try($$update auth.users set email_confirmed_at = now() where email = 'zo-pending-26@example.invalid'$$), 'signup_full', '35 the 26th is refused');
update public.app_config set max_accounts = 26;
select is(pg_temp.zo_try($$update auth.users set email_confirmed_at = now() where email = 'zo-pending-26@example.invalid'$$), 'ok', '36 the owner can raise the limit and the 26th then confirms');

select * from finish();
rollback;
