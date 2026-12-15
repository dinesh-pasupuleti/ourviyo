-- Migration 34: open registration. Anyone may create an account with an email code; no address needs approval first.
-- Circles stay private (joined only with a circle invitation). What still limits sign-up: the owner's pause switch
-- (registration_mode = 'closed'), the account cap (max_accounts, demo accounts not counted), CAPTCHA and Auth's rate limits
-- (Auth configuration), and the 18+ declaration at onboarding.
--   * The cap is enforced strictly by a trigger on auth.users that serializes sign-ups with an advisory lock. The Auth hook
--     is the early refusal; the trigger is what makes "12" exact when requests race.
--   * Demo (app-review) accounts are created by the admin API with app_metadata.ourviyo_demo = true, which no client can set;
--     they neither count against the cap nor are refused by it.
--   * The old invite list is kept as private.signup_allowlist_archive (SHA-256 digests only, no client access) for rollback;
--     a later migration drops it once open registration is settled. Rollback: supabase/rollback/20261217090000_open_registration_down.sql.
--   * public.registration_status() tells the app, before anyone signs in, whether new accounts can be made: 'open', 'full' or
--     'paused'. It says nothing about any address.
set local role postgres;

-- ===== mode ================================================================================================================
alter table public.app_config drop constraint app_config_registration_mode_check;
update public.app_config set registration_mode = 'open' where registration_mode = 'invite';
alter table public.app_config
  add constraint app_config_registration_mode_check check (registration_mode in ('open', 'closed')),
  alter column registration_mode set default 'open';

-- ===== keep the old list for rollback ======================================================================================
alter table public.signup_allowlist set schema private;
alter table private.signup_allowlist rename to signup_allowlist_archive;

-- ===== one definition of "can a new account be made now" ====================================================================
create function private.registration_state() returns text
language sql stable security definer set search_path = ''
as $$
  select case
    when not exists (select 1 from public.app_config c) then 'paused'                                      -- no configuration: never open by accident
    when (select c.registration_mode from public.app_config c) <> 'open' then 'paused'
    when (select pg_catalog.count(*) from auth.users u where not private.is_demo_account(u.id)) >= (select c.max_accounts from public.app_config c) then 'full'
    else 'open' end $$;

create or replace function private.before_user_created_hook(event jsonb) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_email text := pg_catalog.lower(pg_catalog.btrim(event -> 'user' ->> 'email'));
  v_state text;
  v_refusal text;
begin
  if event -> 'user' -> 'app_metadata' ->> 'ourviyo_demo' = 'true' then return '{}'::jsonb; end if;
  v_state := private.registration_state();
  if v_state = 'paused' then
    v_refusal := 'signup_closed';
  elsif v_email is null or v_email = '' then
    v_refusal := 'signup_email_required';
  elsif v_state = 'full' then
    v_refusal := 'signup_full';
  end if;
  if v_refusal is null then return '{}'::jsonb; end if;
  return pg_catalog.jsonb_build_object('error', pg_catalog.jsonb_build_object('http_code', 403, 'message', v_refusal));
end $$;

-- ===== the exact cap: sign-ups take turns ==================================================================================
-- Auth inserts the user in its own transaction; the lock is held until that transaction ends, and the count is read after the
-- lock is granted, so a second sign-up always sees the first one's row.
create function private.auth_users_enforce_cap() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare v_state text;
begin
  if new.raw_app_meta_data ->> 'ourviyo_demo' = 'true' then return new; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('ourviyo_signup'));
  v_state := private.registration_state();
  if v_state <> 'open' then
    raise exception '%', case v_state when 'full' then 'signup_full' else 'signup_closed' end using errcode = 'P0001';
  end if;
  return new;
end $$;
create trigger auth_users_enforce_cap before insert on auth.users
  for each row execute function private.auth_users_enforce_cap();

-- ===== what the signed-out app is told =====================================================================================
create function private.api_registration_status() returns text
language sql stable security definer set search_path = ''
as $$ select private.registration_state() $$;
create function public.registration_status() returns text
language sql stable security invoker set search_path = ''
as $$ select private.api_registration_status() $$;

-- grants (after every create: the default-deny trigger resets them)
revoke all on function private.registration_state(), private.before_user_created_hook(jsonb), private.auth_users_enforce_cap(),
  private.api_registration_status(), public.registration_status() from public, anon, authenticated, service_role;
grant execute on function private.before_user_created_hook(jsonb) to supabase_auth_admin;
grant usage on schema private to anon;   -- only so the signed-out app can call the one function below
grant execute on function private.api_registration_status(), public.registration_status() to anon, authenticated;
notify pgrst, 'reload schema';
