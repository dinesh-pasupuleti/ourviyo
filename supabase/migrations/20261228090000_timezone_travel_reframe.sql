-- Travel across time zones (usability fix, owner-approved 28 December 2026).
-- What was observed: a member who returned from India to Dallas and changed the profile zone saw the capture windows of the INDIAN day, shown on a
-- Central clock (6:30 PM-11:00 PM ... 8:00 AM-12:30 PM), for the rest of that day. The data was right by the old rule: a story is frozen when the circle's
-- EASTERNMOST member reaches its date, with every member's zone as it was at that moment, and "frozen windows never change". The day that was already
-- frozen when the zone changed therefore kept the old zone, and nothing told the member.
-- 1. private.reframe_member_windows: when a member's zone changes, the member's still-open frozen windows are moved into the new zone, but ONLY where
--    that cannot take anything away from anyone:
--      * the story is open (not finalizing or finalized) and the window has not closed;
--      * the member has no photo (pending or ready) in that story, so no quota, section or contribution is affected;
--      * the new window is a real window that closes at or after the old close and after now (a window is never shortened, never reopened, and a
--        date whose day is already over in the new zone is left alone);
--      * the chain stays ordered: each window opens no earlier than the member's previous window closed.
--    The story's close moves OUT when the new window closes later (the same rule as a same-day joiner: private.extend_story_close), the shared reveal
--    follows for rows nobody has been told about, and the member's pending capture reminders are re-planned. Everything else stays: finalized
--    stories, windows with photos, quotas, section numbers, posts, and reveals that were claimed or shown.
-- 2. set_timezone_core calls it after the change. It is also callable by the owner for a one-off repair of an already changed zone.
-- 3. get_schedule_notice(): for the CALLER, the open windows that still follow another zone (kept frozen because of photos, or an earlier close),
--    with the instant the schedule of the profile zone begins, so the app can say so instead of showing foreign times without a word.
-- Rollback: supabase/rollback/20261228090000_timezone_travel_reframe.sql
set local role postgres;

create function private.reframe_member_windows(p_uid uuid, p_as_of timestamptz, p_apply boolean default true)
returns table (story_id uuid, circle_id uuid, local_date date, old_tz text, new_tz text, old_opens_at timestamptz, new_opens_at timestamptz, old_closes_at timestamptz, new_closes_at timestamptz)
language plpgsql security definer set search_path = '' set lock_timeout = '5s'
as $$
#variable_conflict use_column
declare
  v_tz text;
  v_cfg public.app_config%rowtype;
  c record;
  r record;
  v_prev timestamptz;
  v_chain timestamptz;
  v_o timestamptz;
  v_c timestamptz;
  v_real boolean;
  v_a timestamptz;
begin
  select * into v_cfg from public.app_config;
  if not found or p_uid is null then return; end if;
  select p.timezone into v_tz from public.profiles p where p.id = p_uid and p.deletion_requested_at is null and p.onboarded_at is not null;
  if v_tz is null then return; end if;
  -- circle by circle, in id order, each under the circle lock that finalization and joining share
  for c in select m.circle_id as cid from public.circle_memberships m join public.circles ci on ci.id = m.circle_id and ci.deleted_at is null
            where m.user_id = p_uid and m.left_at is null order by m.circle_id loop
    perform 1 from public.circles ci where ci.id = c.cid and ci.deleted_at is null for update;
    if not found then continue; end if;
    v_chain := null;
    for r in select s.id as sid, s.local_date as d, w.tz as wtz, w.opens_at as o, w.closes_at as cl
               from public.daily_stories s join public.member_day_windows w on w.story_id = s.id and w.user_id = p_uid
              where s.circle_id = c.cid and s.status = 'open' and s.finalize_after > p_as_of and w.has_window and w.closes_at > p_as_of
              order by s.local_date loop
      -- a story the member's previous (unchanged) window still holds keeps that window as the lower bound of the next one
      select max(w2.closes_at) into v_prev from public.member_day_windows w2 join public.daily_stories s2 on s2.id = w2.story_id
       where s2.circle_id = c.cid and w2.user_id = p_uid and s2.local_date < r.d;
      v_prev := greatest(v_prev, v_chain);
      if r.wtz is distinct from v_tz then
        select x.opens_at, x.closes_at, x.has_window into v_o, v_c, v_real from private.window_for(v_tz, r.d, v_prev) x;
        v_a := (r.d + v_cfg.active_day_start) at time zone v_tz;
        if v_real and v_a < v_c and v_c > p_as_of and v_c >= r.cl
           and not exists (select 1 from public.daily_posts d where d.story_id = r.sid and d.user_id = p_uid and d.status in ('pending', 'ready')) then
          story_id := r.sid; circle_id := c.cid; local_date := r.d; old_tz := r.wtz; new_tz := v_tz;
          old_opens_at := r.o; new_opens_at := v_o; old_closes_at := r.cl; new_closes_at := v_c;
          return next;
          if p_apply then
            update public.member_day_windows w set tz = v_tz, opens_at = v_o, closes_at = v_c, active_opens_at = v_a
             where w.story_id = r.sid and w.user_id = p_uid;
            perform private.extend_story_close(r.sid, v_c);                           -- the close moves out, never in; the shared reveal follows for rows nobody was told about
            delete from public.capture_reminders x where x.story_id = r.sid and x.user_id = p_uid and x.status = 'pending';
            perform private.insert_section_reminders(r.sid, p_uid, p_as_of);
          end if;
          v_chain := v_c;
          continue;
        end if;
      end if;
      v_chain := greatest(v_chain, r.cl);
    end loop;
  end loop;
end $$;

-- The same rule as before for the zone change itself (validation, cooldown, audit row); the windows are re-framed after it.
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
  perform 1 from private.reframe_member_windows(p_uid, v_now, true);                      -- 2. circles (id order), then stories: still-open windows nobody has used
  return v_now + pg_catalog.make_interval(hours => v_cfg.timezone_change_cooldown_hours);
end $$;

-- ===== what the app shows when today's schedule still follows another zone ====================================================================
create function private.get_schedule_notice_core(p_uid uuid, p_as_of timestamptz)
returns table (circle_id uuid, local_date date, window_tz text, profile_tz text, window_closes_at timestamptz, next_starts_at timestamptz, server_now timestamptz)
language sql stable security definer set search_path = ''
as $$
  select t.circle_id, t.local_date, t.wtz, t.ptz, t.closes_at,
         greatest(coalesce(
           (select min(w3.active_opens_at) from public.member_day_windows w3 join public.daily_stories s3 on s3.id = w3.story_id
             where s3.circle_id = t.circle_id and w3.user_id = p_uid and s3.local_date > t.local_date and w3.tz = t.ptz and w3.has_window and w3.active_opens_at is not null),
           (t.local_date + 1 + t.active_start) at time zone t.ptz), t.closes_at),
         p_as_of
    from (select distinct on (s.circle_id) s.circle_id, s.local_date, w.tz as wtz, p.timezone as ptz, w.closes_at, cfg.active_day_start as active_start
            from public.daily_stories s
            join public.member_day_windows w on w.story_id = s.id and w.user_id = p_uid
            join public.profiles p on p.id = w.user_id
            join public.circle_memberships m on m.circle_id = s.circle_id and m.user_id = p_uid and m.left_at is null
            join public.circles ci on ci.id = s.circle_id and ci.deleted_at is null
            cross join (select a.active_day_start from public.app_config a) cfg
           where p_uid is not null and s.status = 'open' and w.has_window and w.opens_at <= p_as_of and p_as_of < w.closes_at
             and s.local_date >= m.first_eligible_date and w.tz <> p.timezone
           order by s.circle_id, s.local_date desc) t
   order by t.closes_at, t.circle_id $$;

create function private.api_get_schedule_notice()
returns table (circle_id uuid, local_date date, window_tz text, profile_tz text, window_closes_at timestamptz, next_starts_at timestamptz, server_now timestamptz)
language sql stable security definer set search_path = ''
as $$ select * from private.get_schedule_notice_core((select auth.uid()), pg_catalog.clock_timestamp()) $$;

create function public.get_schedule_notice()
returns table (circle_id uuid, local_date date, window_tz text, profile_tz text, window_closes_at timestamptz, next_starts_at timestamptz, server_now timestamptz)
language sql stable security invoker set search_path = ''
as $$ select * from private.api_get_schedule_notice() $$;

alter function private.reframe_member_windows(uuid, timestamptz, boolean) owner to postgres;
alter function private.set_timezone_core(uuid, timestamptz, text) owner to postgres;
alter function private.get_schedule_notice_core(uuid, timestamptz) owner to postgres;
alter function private.api_get_schedule_notice() owner to postgres;
revoke all on function private.reframe_member_windows(uuid, timestamptz, boolean), private.get_schedule_notice_core(uuid, timestamptz),
  private.api_get_schedule_notice(), public.get_schedule_notice() from public, anon, authenticated, service_role;
grant execute on function private.api_get_schedule_notice(), public.get_schedule_notice() to authenticated;
