-- Fix of the same-day joining change (production incident of 22 December 2026): a joiner's window was CUT at the story's existing close, so a
-- California member of a Kolkata/New York circle got six 2.5-hour sections ending at 21:00 instead of six 3-hour sections ending at midnight.
-- Rule restored: EVERY member's normal window is their own local 06:00 to local midnight, with N equal sections (6 photos: 3 h, 4 photos: 4.5 h),
-- however late they join. Joining only decides which sections are still ahead; it never moves, shortens or redistributes them.
--   * private.extend_story_close(story, f): an OPEN story closes when its last window closes (the freeze rule, F = max closes_at). A joiner whose
--     day ends later moves the close out; reveal rows that have not been notified are recomputed (they can only move later; nobody has seen the
--     story yet because it is not finalized). A story is never closed earlier and a finalized story is never touched.
--   * admit_member_to_open_days uses the joiner's natural window (window_for) and extends the close.
--   * private.repair_short_open_windows(as_of): repairs windows of OPEN stories whose end is before their member's local midnight (only the cut
--     above can cause that): closes_at back to the natural end, the story close extended, reveals recomputed, the member's PENDING reminders rebuilt
--     for the natural sections (future send times only; sent or skipped rows stay). Photos, sections used and quotas are untouched.
-- Rollback: supabase/rollback/20261222130000_natural_windows_for_late_joiners.sql (restores the previous admission function; repaired rows stay).
set local role postgres;

create function private.extend_story_close(p_story uuid, p_f timestamptz) returns void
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

create function private.repair_short_open_windows(p_as_of timestamptz) returns integer
language plpgsql security definer set search_path = '' set lock_timeout = '5s'
as $$
declare r record; q record; v_n integer := 0; v_f timestamptz;
begin
  for r in select distinct s.circle_id from public.daily_stories s join public.member_day_windows w on w.story_id = s.id
            where s.status = 'open' and s.finalize_after > p_as_of and w.has_window and w.active_opens_at is not null
              and w.closes_at < private.local_midnight(w.tz, s.local_date + 1) loop
    perform 1 from public.circles c where c.id = r.circle_id and c.deleted_at is null for update;     -- circle lock (finalization shares it)
    if not found then continue; end if;
    for q in select s.id as story_id, s.local_date, w.user_id, w.tz
               from public.daily_stories s join public.member_day_windows w on w.story_id = s.id
              where s.circle_id = r.circle_id and s.status = 'open' and s.finalize_after > p_as_of and w.has_window and w.active_opens_at is not null
                and w.closes_at < private.local_midnight(w.tz, s.local_date + 1) loop
      update public.member_day_windows w set closes_at = private.local_midnight(q.tz, q.local_date + 1) where w.story_id = q.story_id and w.user_id = q.user_id;
      delete from public.capture_reminders cr where cr.story_id = q.story_id and cr.user_id = q.user_id and cr.status = 'pending';
      perform private.insert_section_reminders(q.story_id, q.user_id, p_as_of);
      select max(w.closes_at) filter (where w.has_window) into v_f from public.member_day_windows w where w.story_id = q.story_id;
      perform private.extend_story_close(q.story_id, v_f);
      v_n := v_n + 1;
    end loop;
  end loop;
  return v_n;
end $$;

alter function private.extend_story_close(uuid, timestamptz) owner to postgres;
alter function private.admit_member_to_open_days(uuid, uuid, timestamptz) owner to postgres;
alter function private.repair_short_open_windows(timestamptz) owner to postgres;
revoke all on function private.extend_story_close(uuid, timestamptz), private.admit_member_to_open_days(uuid, uuid, timestamptz),
  private.repair_short_open_windows(timestamptz) from public, anon, authenticated, service_role;

do $$ begin raise notice 'short windows repaired: %', private.repair_short_open_windows(pg_catalog.clock_timestamp()); end $$;
