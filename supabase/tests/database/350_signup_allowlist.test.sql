-- Migration 29: the invite-only sign-up hook.
begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;

select plan(6);

insert into public.signup_allowlist (email_sha256) values (sha256(convert_to('invited@example.invalid', 'UTF8')));

create function pg_temp.za_hook(p text) returns text language sql as $$
  select coalesce(private.before_user_created_hook(jsonb_build_object('user', jsonb_build_object('email', p))) -> 'error' ->> 'message', 'allowed') $$;

select is(pg_temp.za_hook('invited@example.invalid'), 'allowed', '1 a listed address may sign up');
select is(pg_temp.za_hook(' Invited@Example.invalid '), 'allowed', '2 case and spaces do not matter');
select is(pg_temp.za_hook('stranger@example.invalid'), 'signup_not_allowed', '3 an unlisted address is refused');
select is(pg_temp.za_hook(null), 'signup_not_allowed', '4 a sign-up without an address is refused');
select ok(has_function_privilege('supabase_auth_admin', 'private.before_user_created_hook(jsonb)', 'execute'), '5 Auth can run the hook');
select ok(not has_table_privilege('authenticated', 'public.signup_allowlist', 'select') and not has_table_privilege('anon', 'public.signup_allowlist', 'select'), '6 clients cannot read the list');

select * from finish();
rollback;
