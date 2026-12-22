-- Restores the individual local reveal writers and the 08:00 default. Rows already moved to the shared reveal stay as they are.
set local role postgres;
alter table public.app_config alter column reveal_local_time set default '08:00';
update public.app_config set reveal_local_time = time '08:00';

create or replace function private.freeze_date(p_circle uuid, p_d date, p_as_of timestamptz) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_story uuid;
  v_limit smallint := private.photo_limit_for(p_circle, p_d);
  v_f timestamptz;
  v_cfg public.app_config%rowtype;
begin
  select * into v_cfg from public.app_config;
  if not found or v_limit is null then raise exception 'freeze_inputs_missing' using errcode = 'P0001'; end if;

  insert into public.daily_stories (circle_id, local_date, photo_limit, freeze_at, finalize_after)
    values (p_circle, p_d, v_limit, p_as_of, p_as_of) returning id into v_story;

  -- active_opens_at = the member's local active_day_start on that date, FROZEN here (NULL when there is no real window)
  insert into public.member_day_windows (story_id, user_id, tz, has_window, opens_at, closes_at, active_opens_at)
  -- an active start that is not before the close can never produce sections: such a window is stored as EMPTY (has_window = false),
  -- never as a legacy (NULL) whole-day window
  select v_story, m.user_id, p.timezone, w.has_window and a.t < w.closes_at, w.opens_at, w.closes_at,
         case when w.has_window and a.t < w.closes_at then a.t end
    from public.circle_memberships m
    join public.profiles p on p.id = m.user_id
    cross join lateral private.window_for(p.timezone, p_d,
        (select max(w2.closes_at) from public.member_day_windows w2
           join public.daily_stories s2 on s2.id = w2.story_id
          where s2.circle_id = p_circle and w2.user_id = m.user_id and s2.local_date < p_d)) w
    cross join lateral (select (p_d + v_cfg.active_day_start) at time zone p.timezone as t) a
   where m.circle_id = p_circle and m.left_at is null and m.first_eligible_date <= p_d;

  -- F: the latest close among REAL windows (an empty window never holds the story); all empty -> the freeze instant
  select coalesce(max(w.closes_at) filter (where w.has_window), max(w.closes_at), p_as_of) into v_f
    from public.member_day_windows w where w.story_id = v_story;
  update public.daily_stories s set finalize_after = v_f where s.id = v_story;

  insert into public.story_member_reveals (story_id, user_id, reveal_at)
  select w.story_id, w.user_id, private.reveal_instant(w.tz, v_f, v_cfg.reveal_local_time)
    from public.member_day_windows w where w.story_id = v_story;

  perform private.insert_section_reminders(v_story, null, p_as_of);
  return v_story;
end $$;

create or replace function private.extend_story_close(p_story uuid, p_f timestamptz) returns void
language plpgsql security definer set search_path = ''
as $$
declare v_time time := (select c.reveal_local_time from public.app_config c);
begin
  update public.daily_stories s set finalize_after = p_f where s.id = p_story and s.status = 'open' and s.finalize_after < p_f;
  if not found then return; end if;
  update public.story_member_reveals r set reveal_at = greatest(r.reveal_at, private.reveal_instant(w.tz, p_f, v_time))
    from public.member_day_windows w
   where r.story_id = p_story and w.story_id = p_story and w.user_id = r.user_id and r.notified_at is null and r.notify_claimed_at is null;
end $$;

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
    select w.opens_at, w.closes_at into v_o, v_c from private.window_for(v_tz, r.local_date, v_prev) w;   -- the member's NATURAL window: never cut at the story close
    v_a := (r.local_date + v_cfg.active_day_start) at time zone v_tz;
    continue when not (v_o < v_c and v_a < v_c and v_c > p_as_of);                 -- nothing of this day is left for the member
    insert into public.member_day_windows (story_id, user_id, tz, has_window, opens_at, closes_at, active_opens_at)
      values (r.id, p_user, v_tz, true, v_o, v_c, v_a) on conflict do nothing;
    -- the story closes when its LAST window closes (F = max closes_at, as at freeze): a later window moves an open story's close out, never in
    perform private.extend_story_close(r.id, v_c);
    insert into public.story_member_reveals (story_id, user_id, reveal_at)
      values (r.id, p_user, private.reveal_instant(v_tz, greatest(r.finalize_after, v_c), v_cfg.reveal_local_time)) on conflict do nothing;
    perform private.insert_section_reminders(r.id, p_user, p_as_of);
    v_first := coalesce(v_first, r.local_date);
  end loop;

  if v_first is not null then
    update public.circle_memberships m set first_eligible_date = least(m.first_eligible_date, v_first)
     where m.circle_id = p_circle and m.user_id = p_user and m.left_at is null;
  end if;
  return v_first;
end $$;

drop function if exists private.shared_reveal_at(uuid);
alter function private.extend_story_close(uuid, timestamptz) owner to postgres;
alter function private.admit_member_to_open_days(uuid, uuid, timestamptz) owner to postgres;
alter function private.freeze_date(uuid, date, timestamptz) owner to postgres;
revoke all on function private.extend_story_close(uuid, timestamptz), private.admit_member_to_open_days(uuid, uuid, timestamptz), private.freeze_date(uuid, date, timestamptz) from public, anon, authenticated, service_role;
