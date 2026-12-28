-- Rollback of 20261228090000_timezone_travel_reframe: restores set_timezone_core (no re-frame) and removes the new functions.
-- Windows that were already re-framed keep their new zone (they are valid windows); nothing else changed.
drop function if exists public.get_schedule_notice();
drop function if exists private.api_get_schedule_notice();
drop function if exists private.get_schedule_notice_core(uuid, timestamptz);
create or replace function private.set_timezone_core(p_uid uuid, p_as_of timestamptz, p_time_zone text) returns timestamptz
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '15s'
as $$
declare
  v_now timestamptz := coalesce(p_as_of, pg_catalog.clock_timestamp());
  v_cfg public.app_config%rowtype;
  v_p public.profiles%rowtype;
  v_next timestamptz;
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  perform private.lock_active_user(p_uid);
  select * into v_cfg from public.app_config;
  if not found then raise exception 'config_missing' using errcode = 'P0001'; end if;
  select * into v_p from public.profiles p where p.id = p_uid;
  if v_p.onboarded_at is null then raise exception 'not_onboarded' using errcode = 'P0001'; end if;
  if not private.is_valid_timezone(p_time_zone) then raise exception 'invalid_timezone' using errcode = '22023'; end if;
  if p_time_zone = v_p.timezone then return null; end if;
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
drop function if exists private.reframe_member_windows(uuid, timestamptz, boolean);
