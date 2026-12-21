-- Rollback of 20261222130000: restores the cut-at-close admission function. Repaired windows, extended closes and rebuilt reminders stay (valid data).
set local role postgres;
create or replace function private.admit_member_to_open_days(p_circle uuid, p_user uuid, p_as_of timestamptz) returns date
language plpgsql security definer set search_path = '' set lock_timeout = '5s'
as $$
declare
  v_cfg public.app_config%rowtype;
  v_tz text;
  v_local date;
  v_first date;
  v_prev timestamptz;
  v_o timestamptz;
  v_c timestamptz;
  v_a timestamptz;
  r record;
begin
  select * into v_cfg from public.app_config;
  if not found then return null; end if;
  perform 1 from public.circles c where c.id = p_circle and c.deleted_at is null for update;     -- circle lock (finalization shares it)
  if not found then return null; end if;
  if not exists (select 1 from public.circle_memberships m where m.circle_id = p_circle and m.user_id = p_user and m.left_at is null) then
    return null;
  end if;
  select p.timezone into v_tz from public.profiles p
   where p.id = p_user and p.deletion_requested_at is null and p.onboarded_at is not null;
  if v_tz is null then return null; end if;
  v_local := private.local_date_for(v_tz, p_as_of);

  for r in select s.id, s.local_date, s.finalize_after from public.daily_stories s
            where s.circle_id = p_circle and s.status = 'open' and s.finalize_after > p_as_of and s.local_date >= v_local
              and not exists (select 1 from public.member_day_windows w where w.story_id = s.id and w.user_id = p_user)
            order by s.local_date limit 3 loop
    select max(w2.closes_at) into v_prev
      from public.member_day_windows w2 join public.daily_stories s2 on s2.id = w2.story_id
     where s2.circle_id = p_circle and w2.user_id = p_user and s2.local_date < r.local_date;
    select w.opens_at, least(w.closes_at, r.finalize_after) into v_o, v_c from private.window_for(v_tz, r.local_date, v_prev) w;
    v_a := (r.local_date + v_cfg.active_day_start) at time zone v_tz;
    continue when not (v_o < v_c and v_a < v_c and v_c > p_as_of);                 -- nothing of this day is left for the member
    insert into public.member_day_windows (story_id, user_id, tz, has_window, opens_at, closes_at, active_opens_at)
      values (r.id, p_user, v_tz, true, v_o, v_c, v_a) on conflict do nothing;
    insert into public.story_member_reveals (story_id, user_id, reveal_at)
      values (r.id, p_user, private.reveal_instant(v_tz, r.finalize_after, v_cfg.reveal_local_time)) on conflict do nothing;
    perform private.insert_section_reminders(r.id, p_user, p_as_of);
    v_first := coalesce(v_first, r.local_date);
  end loop;

  if v_first is not null then
    update public.circle_memberships m set first_eligible_date = least(m.first_eligible_date, v_first)
     where m.circle_id = p_circle and m.user_id = p_user and m.left_at is null;
  end if;
  return v_first;
end $$;
alter function private.admit_member_to_open_days(uuid, uuid, timestamptz) owner to postgres;
revoke all on function private.admit_member_to_open_days(uuid, uuid, timestamptz) from public, anon, authenticated, service_role;
drop function if exists private.repair_short_open_windows(timestamptz);
drop function if exists private.extend_story_close(uuid, timestamptz);
