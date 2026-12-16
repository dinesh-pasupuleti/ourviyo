-- Rollback of migration 34 (owner-run, in the SQL editor or with supabase db query). It restores invite-only sign-up from the
-- archived list. Existing accounts are untouched. Also disable CAPTCHA only if you want to (it is independent of this).
-- The before-user-created hook stays enabled in the Auth configuration; it reads the restored list.
-- It undoes migrations 34 and 35 (36 is only a column default and may stay). It does not edit the migration history, so straight
-- after it run:  supabase migration repair --status reverted 20261217090000 20261218090000 20261219090000 --remote="$REF"
-- or the CLI will believe they are still applied and `db push` will not put them back.
-- Rehearsed on development 16 December 2026 (down, assertions, up 34 to 36, assertions, aborted).
-- After rolling back, revert the guard-test edits of migration 34 as well (010 #8, 020, 030, 120 #80, 180 #19 and #25) and delete test 350.
begin;
set local role postgres;
drop trigger if exists auth_users_enforce_cap_on_confirm on auth.users;   -- migration 35
drop trigger if exists auth_users_enforce_cap on auth.users;
drop function if exists private.auth_users_enforce_cap_on_confirm();
drop function if exists private.auth_users_enforce_cap();
select cron.unschedule('ourviyo_purge_unconfirmed') where exists (select 1 from cron.job where jobname = 'ourviyo_purge_unconfirmed');
drop function if exists private.purge_unconfirmed_signups();
drop function if exists public.registration_status();
drop function if exists private.api_registration_status();
revoke usage on schema private from anon;
alter table private.signup_allowlist_archive rename to signup_allowlist;
alter table private.signup_allowlist set schema public;
alter table public.app_config drop constraint app_config_registration_mode_check;
update public.app_config set registration_mode = 'invite' where registration_mode = 'open';
alter table public.app_config
  add constraint app_config_registration_mode_check check (registration_mode in ('invite', 'closed')),
  alter column registration_mode set default 'invite';
create or replace function private.before_user_created_hook(event jsonb) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_email text := pg_catalog.lower(pg_catalog.btrim(event -> 'user' ->> 'email'));
  v_mode text;
  v_max integer;
  v_refusal text;
begin
  select c.registration_mode, c.max_accounts into v_mode, v_max from public.app_config c;
  if not found or v_mode = 'closed' then
    v_refusal := 'signup_closed';
  elsif v_mode = 'invite' and (v_email is null or not exists (select 1 from public.signup_allowlist a
                                 where a.email_sha256 = pg_catalog.sha256(pg_catalog.convert_to(v_email, 'UTF8')))) then
    v_refusal := 'signup_not_allowed';
  elsif (select pg_catalog.count(*) from auth.users u where not private.is_demo_account(u.id)) >= v_max then
    v_refusal := 'signup_full';
  end if;
  if v_refusal is null then return '{}'::jsonb; end if;
  return pg_catalog.jsonb_build_object('error', pg_catalog.jsonb_build_object('http_code', 403, 'message', v_refusal));
end $$;
drop function if exists private.registration_state();
revoke all on function private.before_user_created_hook(jsonb) from public, anon, authenticated, service_role;
grant execute on function private.before_user_created_hook(jsonb) to supabase_auth_admin;
notify pgrst, 'reload schema';
commit;
