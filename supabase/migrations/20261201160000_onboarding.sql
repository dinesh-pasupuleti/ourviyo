-- Migration 8 (Phase 2): onboarding. DO NOT APPLY before the owner confirms the Phase 1C gate (scripts/test-db.sh).
-- complete_onboarding (name, time zone, 18+ self-declaration, idempotent, recovers a missing profile) and
-- set_timezone (24-hour server-enforced cooldown). Decisions: docs/PRD.md D10 (approved 2026-12-01).
--   * The 18+ declaration is stored as a timestamp only (age_confirmed_at); no date of birth is collected.
--   * The initial time-zone choice is audited (reason 'onboarding') and NEVER starts the cooldown clock:
--     the cooldown is measured from profiles.timezone_changed_at, which only set_timezone writes.
--   * A time-zone change never alters frozen windows: member_day_windows keep their own snapshot (tz, instants);
--     the new zone applies from each circle's next unfrozen date (docs/ARCHITECTURE.md section 4).
--   * Circle entry points do NOT yet require onboarding (would be invasive for this migration); tracked as a
--     Phase 3 gate in docs/ROADMAP.md.
set local role postgres;

alter table public.profiles
  add column onboarded_at timestamptz,
  add column age_confirmed_at timestamptz,
  add constraint profiles_onboarded_requires_age check (onboarded_at is null or age_confirmed_at is not null);
-- Display names: no control or bidirectional-override characters (impersonation), and not blank. Applies to the direct
-- display_name update grant as well as to complete_onboarding.
alter table public.profiles
  add constraint profiles_display_name_safe check (pg_catalog.btrim(display_name) <> '' and display_name !~ '[[:cntrl:]\u200B-\u200F\u202A-\u202E\u2066-\u2069]');
alter table public.timezone_changes
  add column reason text not null default 'change' check (reason in ('onboarding', 'change'));
alter table public.app_config
  add column timezone_change_cooldown_hours smallint not null default 24 check (timezone_change_cooldown_hours >= 0);

-- sign-up trigger: idempotent (a replay or a recovery never fails sign-up)
create or replace function private.handle_new_user() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_name text := nullif(pg_catalog.left(pg_catalog.btrim(coalesce(new.raw_user_meta_data ->> 'display_name', '')), 50), '');
  v_tz text := new.raw_user_meta_data ->> 'timezone';
begin
  insert into public.profiles (id, display_name, timezone)
  values (new.id, coalesce(v_name, 'New member'), case when private.is_valid_timezone(v_tz) then v_tz else 'UTC' end)
  on conflict (id) do nothing;
  insert into public.notification_prefs (user_id) values (new.id) on conflict (user_id) do nothing;
  return new;
end $$;
revoke all on function private.handle_new_user() from public, anon, authenticated, service_role;

create function private.complete_onboarding_core(p_uid uuid, p_as_of timestamptz, p_display_name text, p_time_zone text, p_age_confirmed boolean)
returns void
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '15s'
as $$
declare
  v_name text := pg_catalog.btrim(coalesce(p_display_name, ''));
  v_now timestamptz := coalesce(p_as_of, pg_catalog.clock_timestamp());
  v_p public.profiles%rowtype;
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  -- recovery: a missing profile row (sign-up trigger skipped or failed) is recreated idempotently
  if exists (select 1 from auth.users u where u.id = p_uid) then
    insert into public.profiles (id) values (p_uid) on conflict (id) do nothing;
    insert into public.notification_prefs (user_id) values (p_uid) on conflict (user_id) do nothing;
  end if;
  perform private.lock_active_user(p_uid);                                              -- 1. user
  select * into v_p from public.profiles p where p.id = p_uid;
  if v_p.onboarded_at is not null then return; end if;                                  -- idempotent: already done
  if p_age_confirmed is distinct from true then raise exception 'age_confirmation_required' using errcode = '22023'; end if;
  if pg_catalog.char_length(v_name) not between 1 and 50 or v_name ~ '[[:cntrl:]\u200B-\u200F\u202A-\u202E\u2066-\u2069]' then raise exception 'invalid_name' using errcode = '22023'; end if;
  if not private.is_valid_timezone(p_time_zone) then raise exception 'invalid_timezone' using errcode = '22023'; end if;
  update public.profiles p set display_name = v_name, timezone = p_time_zone, onboarded_at = v_now, age_confirmed_at = v_now
   where p.id = p_uid;                                                                  -- timezone_changed_at stays null: no cooldown yet
  insert into public.timezone_changes (user_id, old_tz, new_tz, reason, changed_at) values (p_uid, v_p.timezone, p_time_zone, 'onboarding', v_now);
end $$;

-- Returns the instant the next change is allowed (null when the zone is unchanged).
create function private.set_timezone_core(p_uid uuid, p_as_of timestamptz, p_time_zone text) returns timestamptz
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '15s'
as $$
declare
  v_now timestamptz := coalesce(p_as_of, pg_catalog.clock_timestamp());
  v_cfg public.app_config%rowtype;
  v_p public.profiles%rowtype;
  v_next timestamptz;
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  perform private.lock_active_user(p_uid);                                              -- 1. user
  select * into v_cfg from public.app_config;
  if not found then raise exception 'config_missing' using errcode = 'P0001'; end if;
  select * into v_p from public.profiles p where p.id = p_uid;
  if v_p.onboarded_at is null then raise exception 'not_onboarded' using errcode = 'P0001'; end if;
  if not private.is_valid_timezone(p_time_zone) then raise exception 'invalid_timezone' using errcode = '22023'; end if;
  if p_time_zone = v_p.timezone then return null; end if;                                -- no change, no cooldown consumed
  if v_p.timezone_changed_at is not null then
    v_next := v_p.timezone_changed_at + pg_catalog.make_interval(hours => v_cfg.timezone_change_cooldown_hours);
    if v_now < v_next then
      raise exception 'timezone_cooldown' using errcode = 'P0001', detail = pg_catalog.ceil(extract(epoch from (v_next - v_now)))::text;
    end if;
  end if;
  update public.profiles p set timezone = p_time_zone, timezone_changed_at = v_now where p.id = p_uid;
  insert into public.timezone_changes (user_id, old_tz, new_tz, reason, changed_at) values (p_uid, v_p.timezone, p_time_zone, 'change', v_now);
  return v_now + pg_catalog.make_interval(hours => v_cfg.timezone_change_cooldown_hours);
end $$;

create function private.api_complete_onboarding(p_display_name text, p_time_zone text, p_age_confirmed boolean) returns void
language sql security definer set search_path = ''
as $$ select private.complete_onboarding_core((select auth.uid()), null, p_display_name, p_time_zone, p_age_confirmed) $$;
create function private.api_set_timezone(p_time_zone text) returns timestamptz
language sql security definer set search_path = ''
as $$ select private.set_timezone_core((select auth.uid()), null, p_time_zone) $$;
create function public.complete_onboarding(p_display_name text, p_time_zone text, p_age_confirmed boolean) returns void
language sql security invoker set search_path = ''
as $$ select private.api_complete_onboarding(p_display_name, p_time_zone, p_age_confirmed) $$;
create function public.set_timezone(p_time_zone text) returns timestamptz
language sql security invoker set search_path = ''
as $$ select private.api_set_timezone(p_time_zone) $$;

revoke all on function
  private.complete_onboarding_core(uuid, timestamptz, text, text, boolean), private.set_timezone_core(uuid, timestamptz, text),
  private.api_complete_onboarding(text, text, boolean), private.api_set_timezone(text),
  public.complete_onboarding(text, text, boolean), public.set_timezone(text)
  from public, anon, authenticated, service_role;
grant execute on function
  private.api_complete_onboarding(text, text, boolean), private.api_set_timezone(text),
  public.complete_onboarding(text, text, boolean), public.set_timezone(text)
  to authenticated;
