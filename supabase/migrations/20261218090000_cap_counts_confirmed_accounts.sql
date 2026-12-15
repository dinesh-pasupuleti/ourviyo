-- Migration 35 (security review of migration 34, finding H1): only CONFIRMED accounts count toward the cap.
-- Asking for a sign-in code creates an unconfirmed account row at once; if those counted, a stranger solving the CAPTCHA a dozen
-- times could fill the cap with addresses nobody confirmed and lock everyone else out. Now:
--   * registration_state() counts confirmed, non-demo accounts (demo = demo_accounts row or the admin-only app_metadata flag).
--   * the cap stays exact: a BEFORE UPDATE trigger takes the same sign-up lock when an address is confirmed for the first time and
--     refuses it if registrations are then full or paused; the insert trigger still serializes admin-created (already confirmed) users.
--   * accounts that were never confirmed and never signed in are removed after 24 hours (hourly, 100 at a time).
set local role postgres;

create or replace function private.registration_state() returns text
language sql stable security definer set search_path = ''
as $$
  select case
    when not exists (select 1 from public.app_config c) then 'paused'
    when (select c.registration_mode from public.app_config c) <> 'open' then 'paused'
    when (select pg_catalog.count(*) from auth.users u
           where u.email_confirmed_at is not null and not private.is_demo_account(u.id)
             and coalesce(u.raw_app_meta_data ->> 'ourviyo_demo', '') <> 'true')
         >= (select c.max_accounts from public.app_config c) then 'full'
    else 'open' end $$;

create function private.auth_users_enforce_cap_on_confirm() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare v_state text;
begin
  if new.raw_app_meta_data ->> 'ourviyo_demo' = 'true' or private.is_demo_account(new.id) then return new; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('ourviyo_signup'));
  v_state := private.registration_state();
  if v_state <> 'open' then
    raise exception '%', case v_state when 'full' then 'signup_full' else 'signup_closed' end using errcode = 'P0001';
  end if;
  return new;
end $$;
create trigger auth_users_enforce_cap_on_confirm before update of email_confirmed_at on auth.users
  for each row when (old.email_confirmed_at is null and new.email_confirmed_at is not null)
  execute function private.auth_users_enforce_cap_on_confirm();

create function private.purge_unconfirmed_signups() returns integer
language plpgsql security definer set search_path = ''
as $$
declare v_n integer;
begin
  with gone as (
    delete from auth.users u
     where u.id in (select x.id from auth.users x
                     where x.email_confirmed_at is null and x.last_sign_in_at is null
                       and x.created_at < pg_catalog.clock_timestamp() - interval '24 hours'
                       and not private.is_demo_account(x.id)
                     order by x.created_at limit 100)
    returning 1)
  select pg_catalog.count(*) into v_n from gone;
  return v_n;
end $$;

revoke all on function private.registration_state(), private.auth_users_enforce_cap_on_confirm(), private.purge_unconfirmed_signups()
  from public, anon, authenticated, service_role;
select cron.schedule('ourviyo_purge_unconfirmed', '23 * * * *', 'select private.purge_unconfirmed_signups()');
