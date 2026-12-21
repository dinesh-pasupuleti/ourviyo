-- Strictly fixed LOCAL WALL-CLOCK sections, all year (owner decision of 22 December 2026).
-- Section k of N always starts and ends at the same local clock times: 6 photos 06-09-12-15-18-21-24, 4 photos 06:00-10:30-15:00-19:30-24:00,
-- 1 photo 06:00-24:00, for every member in their own zone, however and whenever they joined. Joining only drops sections already over.
-- Until now the sections were equal slices of the ELAPSED time between the window's two instants. That is identical on every normal day (US, EU,
-- India, Australia clock changes happen between 01:00 and 03:00, outside 06:00-24:00), and differs only on the few days a year when a zone's
-- clocks change inside that span (Greenland, Chile and Easter Island, Cairo, Havana, Beirut, Azores: late evening or midnight). On such a day the
-- elapsed slices drifted off the clock (for example 09:10 instead of 09:00); now the boundaries are the wall times and only the section that contains
-- the clock change is an hour longer or shorter in elapsed time.
--   * section_bounds(open, close, n, tz) and section_effective(active, opens, closes, n, tz): the wall-clock grid in zone tz, converted to instants
--     with the tz database, then clipped to [opens_at, closes_at) with empty sections dropped, exactly as before. With tz = NULL the previous
--     elapsed-time behavior is kept (the 4-argument forms stay for old callers).
--   * the eleven functions that place sections now pass the window's own frozen zone (member_day_windows.tz): submit, commit, delete, state,
--     options, Today, history, reminders (scheduling, claiming, recheck). Windows, section numbers, posts, quotas and reveal rows are untouched.
-- Rollback: supabase/rollback/20261222140000_wall_clock_sections.sql (restores the previous function bodies).
set local role postgres;

create function private.section_bounds(p_open timestamptz, p_close timestamptz, p_n integer, p_tz text)
returns table (k integer, starts_at timestamptz, ends_at timestamptz)
language sql stable set search_path = ''
as $$
  with w as (select (p_open at time zone p_tz) as ws),
       s as (select w.ws, (pg_catalog.date_trunc('day', w.ws) + interval '1 day') as we from w),
       l as (select s.ws, ((extract(epoch from (s.we - s.ws))) * 1000000)::bigint as len from s)
  select g.k,
         ((l.ws + ((l.len * (g.k - 1)::bigint) / p_n::bigint) * interval '1 microsecond') at time zone p_tz),
         ((l.ws + ((l.len * g.k::bigint) / p_n::bigint) * interval '1 microsecond') at time zone p_tz)
    from l, pg_catalog.generate_series(1, p_n) g(k)
   where p_tz is not null and p_open is not null and p_close is not null and p_n >= 1
  union all
  select b.k, b.starts_at, b.ends_at from private.section_bounds(p_open, p_close, p_n) b where p_tz is null
$$;

create function private.section_effective(p_active timestamptz, p_opens timestamptz, p_closes timestamptz, p_n integer, p_tz text)
returns table (k integer, starts_at timestamptz, ends_at timestamptz)
language sql stable set search_path = ''
as $$
  select b.k, greatest(b.starts_at, p_opens), least(b.ends_at, p_closes)
    from private.section_bounds(p_active, p_closes, p_n, p_tz) b
   where p_active is not null and p_opens is not null and p_closes is not null          -- a legacy window (NULL) has no sections
     and greatest(b.starts_at, p_opens) < least(b.ends_at, p_closes)
$$;
alter function private.section_bounds(timestamptz, timestamptz, integer, text) owner to postgres;
alter function private.section_effective(timestamptz, timestamptz, timestamptz, integer, text) owner to postgres;
revoke all on function private.section_bounds(timestamptz, timestamptz, integer, text), private.section_effective(timestamptz, timestamptz, timestamptz, integer, text)
  from public, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION private.api_get_submission_state(p_request uuid)
 RETURNS TABLE(post_id uuid, status text, local_date date, expires_at timestamp with time zone, captured_at_source text, section smallint, section_ends_at timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$ select d.id, d.status, d.local_date, d.expires_at, d.captured_at_source, d.section, e.ends_at
        from public.daily_posts d
        join public.profiles p on p.id = d.user_id and p.deletion_requested_at is null
        left join public.daily_stories s on s.id = d.story_id
        left join public.member_day_windows w on w.story_id = d.story_id and w.user_id = d.user_id
        left join lateral private.section_effective(w.active_opens_at, w.opens_at, w.closes_at, s.photo_limit::integer, w.tz) e on e.k = d.section
       where d.user_id = (select auth.uid()) and d.request_id = p_request $function$;

CREATE OR REPLACE FUNCTION private.begin_submission_core(p_uid uuid, p_as_of timestamp with time zone, p_circle uuid, p_request uuid, p_replaces uuid, p_source text DEFAULT 'camera'::text, p_local text DEFAULT NULL::text, p_offset integer DEFAULT NULL::integer, p_expected_section smallint DEFAULT NULL::smallint, p_expected_date date DEFAULT NULL::date)
 RETURNS TABLE(post_id uuid, status text, local_date date, display_path text, thumb_path text, expires_at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET lock_timeout TO '5s'
 SET statement_timeout TO '15s'
AS $function$
declare
  v_now timestamptz;
  v_cfg public.app_config%rowtype;
  v_sid uuid;
  v_story public.daily_stories%rowtype;
  v_win public.member_day_windows%rowtype;
  v_existing public.daily_posts%rowtype;
  v_target public.daily_posts%rowtype;
  v_slot smallint;
  v_id uuid := gen_random_uuid();
  v_paths record;
  v_row public.daily_posts%rowtype;
  v_captured timestamptz;
  v_csource text;
  v_n integer;
  v_local timestamp;
  v_strict boolean;
  v_k integer;
  v_ss timestamptz;
  v_se timestamptz;
  v_section smallint;
  v_expires timestamptz;
  v_cname text;
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if p_request is null or p_circle is null then raise exception 'invalid_request' using errcode = '22023'; end if;
  if p_source is null or p_source not in ('camera', 'library') then raise exception 'invalid_capture_source' using errcode = '22023'; end if;
  if p_expected_section is not null and p_expected_section not between 1 and 6 then raise exception 'invalid_request' using errcode = '22023'; end if;
  perform private.lock_active_user(p_uid);                                              -- 1. user
  select * into v_cfg from public.app_config;
  if not found then raise exception 'config_missing' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.circle_memberships m where m.circle_id = p_circle and m.user_id = p_uid and m.left_at is null) then
    raise exception 'not_authorized' using errcode = '42501';   -- unlocked pre-check: strangers never contend for circle locks
  end if;
  perform private.lock_circle_for_submission(p_circle, coalesce(p_as_of, pg_catalog.clock_timestamp()));   -- 2. circle
  if not exists (select 1 from public.circle_memberships m where m.circle_id = p_circle and m.user_id = p_uid and m.left_at is null) then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  v_now := coalesce(p_as_of, pg_catalog.clock_timestamp());
  select s.id into v_sid from public.daily_stories s
    join public.member_day_windows w on w.story_id = s.id and w.user_id = p_uid
    join public.circle_memberships cm on cm.circle_id = s.circle_id and cm.user_id = p_uid and cm.left_at is null
                                     and s.local_date >= cm.first_eligible_date          -- current period only (no gap dates)
   where s.circle_id = p_circle and s.status = 'open' and w.has_window and w.opens_at <= v_now and v_now < w.closes_at
   order by s.local_date desc limit 1;
  if v_sid is null then raise exception 'no_open_window' using errcode = 'P0001'; end if;
  select * into v_story from public.daily_stories s where s.id = v_sid for share;       -- 3. story
  select * into v_win from public.member_day_windows w where w.story_id = v_sid and w.user_id = p_uid for update;   -- 4. member-day
  v_now := coalesce(p_as_of, pg_catalog.clock_timestamp());                              -- the clock is read under the locks
  if not (v_win.opens_at <= v_now and v_now < v_win.closes_at) then raise exception 'no_open_window' using errcode = 'P0001'; end if;
  v_strict := v_win.active_opens_at is not null;

  -- ===== capture time: resolved first (before the idempotency lookup) =====
  if p_source = 'camera' and not v_strict then
    v_captured := v_now; v_csource := 'camera_server';                                   -- legacy window: declared timestamps are ignored
  else
    -- library (any window) and camera in a strict window: the declared time is required and validated; the server clock and the
    -- request time are never substituted for it
    if p_local is null then raise exception 'capture_time_missing' using errcode = '22023'; end if;
    -- exactly YYYY-MM-DD[T ]HH:MI:SS[.f{1,6}]: no zone suffix, no keywords (now, today, epoch ...), no other format
    if p_local !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}[T ][0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?$' then raise exception 'capture_time_invalid' using errcode = '22023'; end if;
    begin
      v_local := p_local::timestamp;
      if pg_catalog.to_char(v_local, 'YYYY-MM-DD HH24:MI:SS') <> pg_catalog.replace(pg_catalog.substr(p_local, 1, 19), 'T', ' ') then
        raise exception 'capture_time_invalid' using errcode = '22023';
      end if;
      if p_offset is not null then
        if p_offset not between -840 and 840 or p_offset % 15 <> 0 then raise exception 'capture_time_invalid' using errcode = '22023'; end if;
        v_captured := (v_local at time zone 'UTC') - pg_catalog.make_interval(mins => p_offset);
        v_csource := case when p_source = 'camera' then 'camera_client' else 'library_exif_offset' end;
      else
        select pg_catalog.count(distinct c.cand), pg_catalog.min(c.cand) into v_n, v_captured
          from (select (v_local at time zone 'UTC') - o.tzoff as cand
                  from (select distinct ((s at time zone v_win.tz) - (s at time zone 'UTC')) as tzoff
                          from pg_catalog.generate_series((v_local at time zone 'UTC') - interval '16 hours',
                                                          (v_local at time zone 'UTC') + interval '16 hours', interval '1 hour') s) o
                 where (((v_local at time zone 'UTC') - o.tzoff) at time zone v_win.tz) = v_local) c;
        if v_n <> 1 then raise exception 'capture_time_ambiguous' using errcode = '22023'; end if;
        v_csource := case when p_source = 'camera' then 'camera_client' else 'library_exif_local' end;
      end if;
    exception when sqlstate '22008' or sqlstate '22007' or sqlstate '22003' then
      raise exception 'capture_time_invalid' using errcode = '22023';
    end;
    if not v_strict then                                                                 -- legacy window rules (library only here)
      if v_captured > v_now + interval '2 minutes' then raise exception 'capture_in_future' using errcode = 'P0001'; end if;
      if v_captured < v_win.opens_at or v_captured >= v_win.closes_at then raise exception 'capture_outside_window' using errcode = 'P0001'; end if;
    end if;
  end if;

  -- request-time expiry: an expired pending can never hold a slot, a section or capacity
  update public.daily_posts d set status = 'expired'
   where d.circle_id = p_circle and d.user_id = p_uid and d.story_id = v_sid and d.status = 'pending' and d.expires_at <= v_now;

  -- idempotency per (user, request): same circle, target and capture returns the existing row (BEFORE any section check, so a
  -- retry after a section boundary still gets the original answer); anything else is a conflict
  select * into v_existing from public.daily_posts d where d.user_id = p_uid and d.request_id = p_request;
  if found then
    if v_existing.circle_id = p_circle and v_existing.replaces_post_id is not distinct from p_replaces
       and v_existing.captured_at_source is not distinct from v_csource
       and (v_csource = 'camera_server' or v_existing.captured_at is not distinct from v_captured) then   -- only a server-timed (legacy) camera capture is not compared
      -- the request id already fixed the section: a contradicting expectation is refused (legacy rows carry no section and ignore it)
      if v_existing.section is not null and ((p_expected_section is not null and p_expected_section <> v_existing.section)
                                             or (p_expected_date is not null and p_expected_date <> v_existing.local_date)) then
        raise exception 'section_changed' using errcode = 'P0001';
      end if;
      return query select v_existing.id, v_existing.status, v_existing.local_date, v_existing.display_path, v_existing.thumb_path, v_existing.expires_at;
      return;
    end if;
    raise exception 'idempotency_conflict' using errcode = 'P0001';
  end if;

  v_expires := v_now + pg_catalog.make_interval(mins => v_cfg.pending_upload_ttl_minutes);
  if v_strict then
    -- the ACTIVE section at the server clock (containment test, half-open)
    select e.k, e.starts_at, e.ends_at into v_k, v_ss, v_se
      from private.section_effective(v_win.active_opens_at, v_win.opens_at, v_win.closes_at, v_story.photo_limit::integer, v_win.tz) e
     where e.starts_at <= v_now and v_now < e.ends_at;
    if v_k is null then raise exception 'no_open_section' using errcode = 'P0001'; end if;
    -- the caller's expectation can only REJECT; the section and date come from the server clock alone. Checked before every other
    -- section rule so a slow send reports the real reason; raising rolls the whole call back (no row, slot or churn count)
    if (p_expected_section is not null and p_expected_section <> v_k)
       or (p_expected_date is not null and p_expected_date <> v_story.local_date) then
      raise exception 'section_changed' using errcode = 'P0001';
    end if;
    v_section := v_k;
    -- camera and library alike: the capture must be inside the ACTIVE section (never clamped, never replaced)
    if v_captured > v_now + interval '2 minutes' then raise exception 'capture_in_future' using errcode = 'P0001'; end if;
    if v_captured < v_ss or v_captured >= v_se then raise exception 'capture_outside_section' using errcode = 'P0001'; end if;
    v_expires := least(v_expires, v_se);                                                 -- never outlives its section
    -- churn bound: at most 5 rows (any status) per member, circle, date and section; retries of one request never get here
    if (select count(*) from public.daily_posts d where d.circle_id = p_circle and d.user_id = p_uid and d.local_date = v_story.local_date
                                                       and d.section = v_section) >= 5 then
      raise exception 'section_attempts_exhausted' using errcode = 'P0001';
    end if;
    if p_replaces is null then
      if exists (select 1 from public.daily_posts d where d.circle_id = p_circle and d.user_id = p_uid and d.local_date = v_story.local_date
                    and d.section = v_section and d.status = 'ready') then
        raise exception 'section_already_used' using errcode = 'P0001';
      end if;
      if exists (select 1 from public.daily_posts d where d.circle_id = p_circle and d.user_id = p_uid and d.local_date = v_story.local_date
                    and d.section = v_section and d.status = 'pending' and d.replaces_post_id is null and d.expires_at > v_now) then
        raise exception 'section_in_progress' using errcode = 'P0001';
      end if;
      v_slot := v_section;
    else
      select * into v_target from public.daily_posts d
       where d.id = p_replaces and d.user_id = p_uid and d.circle_id = p_circle and d.story_id = v_sid and d.status = 'ready' for update;
      if not found then raise exception 'not_found' using errcode = 'P0002'; end if;
      if v_target.section is distinct from v_section then raise exception 'section_closed' using errcode = 'P0001'; end if;
      v_slot := null;                                                                    -- the replacement takes the slot at commit
    end if;
  else
    v_section := null;
    if p_replaces is null then
      if (select count(*) from public.daily_posts d
           where d.circle_id = p_circle and d.user_id = p_uid and d.story_id = v_sid
             and (d.status = 'ready' or (d.status = 'pending' and d.replaces_post_id is null and d.expires_at > v_now))) >= v_story.photo_limit then
        raise exception 'daily_limit_reached' using errcode = 'P0001';
      end if;
      select min(g) into v_slot from pg_catalog.generate_series(1, v_story.photo_limit) g
       where not exists (select 1 from public.daily_posts d where d.circle_id = p_circle and d.user_id = p_uid
                           and d.local_date = v_story.local_date and d.slot = g and d.status in ('pending', 'ready'));
      if v_slot is null then raise exception 'daily_limit_reached' using errcode = 'P0001'; end if;
    else
      select * into v_target from public.daily_posts d
       where d.id = p_replaces and d.user_id = p_uid and d.circle_id = p_circle and d.story_id = v_sid and d.status = 'ready' for update;
      if not found then raise exception 'not_found' using errcode = 'P0002'; end if;
    end if;
  end if;

  select * into v_paths from private.post_paths(p_circle, v_story.local_date, p_uid, v_id);
  begin
    insert into public.daily_posts (id, circle_id, user_id, story_id, local_date, slot, section, status, request_id, replaces_post_id,
                                    display_path, thumb_path, created_at, expires_at, captured_at, captured_at_source)
      values (v_id, p_circle, p_uid, v_sid, v_story.local_date, v_slot, v_section, 'pending', p_request, p_replaces,
              v_paths.display_path, v_paths.thumb_path, v_now, v_expires, v_captured, v_csource)
      returning * into v_row;
  exception when unique_violation then
    get stacked diagnostics v_cname = constraint_name;
    if v_cname = 'daily_posts_one_pending_replacement_idx' then raise exception 'replacement_in_progress' using errcode = 'P0001'; end if;
    if v_cname = 'daily_posts_section_idx' then raise exception 'section_already_used' using errcode = 'P0001'; end if;
    if v_cname = 'daily_posts_slot_idx' then
      raise exception '%', case when v_strict then 'section_in_progress' else 'daily_limit_reached' end using errcode = 'P0001';
    end if;
    if v_cname = 'daily_posts_user_id_request_id_key' then raise exception 'idempotency_conflict' using errcode = 'P0001'; end if;
    raise;
  end;
  return query select v_row.id, v_row.status, v_row.local_date, v_row.display_path, v_row.thumb_path, v_row.expires_at;
end $function$;

CREATE OR REPLACE FUNCTION private.capture_reminder_candidates(p_as_of timestamp with time zone DEFAULT clock_timestamp())
 RETURNS TABLE(user_id uuid, bucket_start timestamp with time zone, keys text[], circle_ids uuid[])
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  update public.capture_reminders r set status = 'skipped', skip_reason = 'section_ended'
    from public.daily_stories s, public.member_day_windows w
   where r.status = 'pending' and s.id = r.story_id and w.story_id = r.story_id and w.user_id = r.user_id and w.active_opens_at is not null
     and not exists (select 1 from private.section_effective(w.active_opens_at, w.opens_at, w.closes_at, s.photo_limit::integer, w.tz) e
                      where e.k = r.k and p_as_of < e.ends_at);
  return query
    select x.user_id, x.bucket, pg_catalog.array_agg(x.key order by x.key), pg_catalog.array_agg(distinct x.circle_id)
      from (select r.user_id,
                   pg_catalog.to_timestamp(pg_catalog.floor(extract(epoch from r.send_at) / 900) * 900) as bucket,
                   'capture:' || r.story_id::text || ':' || r.user_id::text || ':' || r.k::text as key,
                   s.circle_id
              from public.capture_reminders r
              join public.daily_stories s on s.id = r.story_id and s.status = 'open'
              join public.member_day_windows w on w.story_id = r.story_id and w.user_id = r.user_id and w.has_window and w.active_opens_at is not null
              join lateral private.section_effective(w.active_opens_at, w.opens_at, w.closes_at, s.photo_limit::integer, w.tz) e on e.k = r.k
              join public.circles c on c.id = s.circle_id and c.deleted_at is null
              join public.profiles p on p.id = r.user_id and p.deletion_requested_at is null
              left join public.notification_prefs np on np.user_id = r.user_id
             where r.status = 'pending' and r.send_at <= p_as_of and p_as_of < e.ends_at
               and exists (select 1 from public.circle_memberships m where m.circle_id = s.circle_id and m.user_id = r.user_id
                              and m.left_at is null and m.first_eligible_date <= s.local_date)
               and coalesce(np.capture_reminders_enabled, true)
               and exists (select 1 from public.push_tokens t where t.user_id = r.user_id)
               and not exists (select 1 from public.daily_posts d where d.circle_id = s.circle_id and d.user_id = r.user_id
                                  and d.local_date = s.local_date and d.section = r.k and d.status = 'ready')
               and not private.in_quiet_hours(np.quiet_hours_start, np.quiet_hours_end, w.tz, p_as_of)) x
     group by x.user_id, x.bucket;
end $function$;

CREATE OR REPLACE FUNCTION private.claim_section_reminders(p_as_of timestamp with time zone, p_limit integer DEFAULT 100)
 RETURNS TABLE(reminder_key text, user_id uuid, circle_id uuid, story_id uuid, section smallint, send_at timestamp with time zone, bucket_start timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET lock_timeout TO '5s'
 SET statement_timeout TO '15s'
AS $function$
#variable_conflict use_column
begin
  if p_as_of is null or p_limit is null or p_limit not between 1 and 1000 then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  return query
    with due as materialized (
      select r.story_id, r.user_id, r.k, s.circle_id
        from public.capture_reminders r
        join public.daily_stories s on s.id = r.story_id and s.status = 'open'
        join public.member_day_windows w on w.story_id = r.story_id and w.user_id = r.user_id and w.has_window and w.active_opens_at is not null
        join lateral private.section_effective(w.active_opens_at, w.opens_at, w.closes_at, s.photo_limit::integer, w.tz) e on e.k = r.k
        join public.circles c on c.id = s.circle_id and c.deleted_at is null
        join public.profiles p on p.id = r.user_id and p.deletion_requested_at is null
        left join public.notification_prefs np on np.user_id = r.user_id
       where r.status = 'pending' and r.send_at <= p_as_of and p_as_of < e.ends_at
         and exists (select 1 from public.circle_memberships m where m.circle_id = s.circle_id and m.user_id = r.user_id
                        and m.left_at is null and m.first_eligible_date <= s.local_date)
         and coalesce(np.capture_reminders_enabled, true)
         and ((private.push_transport_on('expo') and exists (select 1 from public.push_tokens t where t.user_id = r.user_id))
              or (private.push_transport_on('web') and exists (select 1 from public.web_push_subscriptions ws where ws.user_id = r.user_id)))
         and np.push_opt_in_at is not null                                             -- never claim for an account that has not opted in inside the app (it stays pending, untouched, eligible if it opts in before the section ends)
         and not exists (select 1 from public.daily_posts d where d.circle_id = s.circle_id and d.user_id = r.user_id
                            and d.local_date = s.local_date and d.section = r.k and d.status = 'ready')
         and not private.in_quiet_hours(np.quiet_hours_start, np.quiet_hours_end, w.tz, p_as_of)
       order by r.send_at, r.story_id, r.user_id, r.k
       limit p_limit
         for update of r skip locked
    ), claimed as (
      update public.capture_reminders r set status = 'claimed', claimed_at = p_as_of
        from due
       where r.story_id = due.story_id and r.user_id = due.user_id and r.k = due.k and r.status = 'pending'
      returning r.story_id, r.user_id, r.k, r.send_at, due.circle_id
    )
    select 'capture:' || x.story_id::text || ':' || x.user_id::text || ':' || x.k::text, x.user_id, x.circle_id, x.story_id, x.k, x.send_at,
           pg_catalog.to_timestamp(pg_catalog.floor(extract(epoch from x.send_at) / 900) * 900)
      from claimed x
     order by x.send_at, x.story_id, x.user_id, x.k;
end $function$;

CREATE OR REPLACE FUNCTION private.commit_submission_core(p_uid uuid, p_as_of timestamp with time zone, p_post uuid, p_width integer, p_height integer, p_caption text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET lock_timeout TO '5s'
 SET statement_timeout TO '15s'
AS $function$
declare
  v_now timestamptz;
  v_cfg public.app_config%rowtype;
  v_circle uuid;
  v_story_id uuid;
  v_story public.daily_stories%rowtype;
  v_win public.member_day_windows%rowtype;
  v_post public.daily_posts%rowtype;
  v_target public.daily_posts%rowtype;
  v_caption text := nullif(pg_catalog.btrim(coalesce(p_caption, '')), '');
  v_slot smallint;
  v_se timestamptz;
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  perform private.lock_active_user(p_uid);                                              -- 1. user
  select d.circle_id, d.story_id into v_circle, v_story_id from public.daily_posts d where d.id = p_post and d.user_id = p_uid;
  if v_circle is null then raise exception 'not_found' using errcode = 'P0002'; end if;
  perform 1 from public.circles c where c.id = v_circle and c.deleted_at is null for share;   -- 2. circle (share, no freeze needed)
  if not found then raise exception 'not_authorized' using errcode = '42501'; end if;
  select * into v_story from public.daily_stories s where s.id = v_story_id for share;  -- 3. story
  select * into v_win from public.member_day_windows w where w.story_id = v_story_id and w.user_id = p_uid for update;   -- 4. member-day
  v_now := coalesce(p_as_of, pg_catalog.clock_timestamp());                              -- read AFTER the locks are held
  select * into v_cfg from public.app_config;
  if not found then raise exception 'config_missing' using errcode = 'P0001'; end if;
  select * into v_post from public.daily_posts d where d.id = p_post for update;

  if v_post.status = 'ready' then                                                        -- repeated commit: no-op if identical
    if v_post.width = p_width and v_post.height = p_height and v_post.caption is not distinct from v_caption then return 'ready'; end if;
    raise exception 'already_committed' using errcode = 'P0001';
  end if;
  if v_post.status <> 'pending' then raise exception 'not_pending' using errcode = 'P0001'; end if;
  if v_post.section is not null then                                                     -- strict: the ORIGINAL section must still be open
    select e.ends_at into v_se
      from private.section_effective(v_win.active_opens_at, v_win.opens_at, v_win.closes_at, v_story.photo_limit::integer, v_win.tz) e where e.k = v_post.section;
    if v_se is null or not (v_now < v_se) then raise exception 'section_closed' using errcode = 'P0001'; end if;
  end if;
  if v_post.expires_at <= v_now then raise exception 'pending_expired' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.circle_memberships m where m.circle_id = v_circle and m.user_id = p_uid and m.left_at is null
                and m.first_eligible_date <= v_post.local_date) then
    raise exception 'not_authorized' using errcode = '42501';   -- includes a rejoiner committing a pre-rejoin (gap) date
  end if;
  if v_story.status <> 'open' or not v_win.has_window or not (v_win.opens_at <= v_now and v_now < v_win.closes_at) then
    raise exception 'window_closed' using errcode = 'P0001';
  end if;
  if p_width is null or p_height is null or p_width not between 1 and 10000 or p_height not between 1 and 10000 then
    raise exception 'invalid_dimensions' using errcode = '22023';
  end if;
  if v_caption is not null and pg_catalog.char_length(v_caption) > v_cfg.caption_max_chars then    -- code points, spaces-only trim
    raise exception 'invalid_caption' using errcode = '22023';
  end if;
  if (select count(*) from storage.objects o where o.bucket_id = 'photos' and o.name in (v_post.display_path, v_post.thumb_path)) <> 2 then
    raise exception 'objects_missing' using errcode = 'P0001';
  end if;

  v_slot := v_post.slot;
  if v_post.replaces_post_id is not null then
    select * into v_target from public.daily_posts d
     where d.id = v_post.replaces_post_id and d.user_id = p_uid and d.circle_id = v_circle and d.status = 'ready' for update;
    if not found then raise exception 'replacement_target_gone' using errcode = 'P0001'; end if;
    v_slot := v_target.slot;
    update public.daily_posts d set status = 'deleted', deleted_at = v_now, slot = null where d.id = v_target.id;   -- the target goes first; its section stays recorded
  end if;
  if v_post.section is not null then v_slot := v_post.section; end if;                   -- strict: slot = section

  update public.daily_posts d set status = 'ready', slot = v_slot, width = p_width, height = p_height, caption = v_caption,
         captured_at = coalesce(v_post.captured_at, v_now), captured_at_source = coalesce(v_post.captured_at_source, 'server'), committed_at = v_now
   where d.id = p_post;
  insert into public.daily_contributions (circle_id, user_id, local_date) values (v_circle, p_uid, v_post.local_date)
    on conflict do nothing;
  return 'ready';
end $function$;

CREATE OR REPLACE FUNCTION private.delete_post_core(p_uid uuid, p_as_of timestamp with time zone, p_post uuid, p_enforce_deadline boolean)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET lock_timeout TO '5s'
 SET statement_timeout TO '15s'
AS $function$
declare
  v_now timestamptz;
  v_post public.daily_posts%rowtype;
  v_win public.member_day_windows%rowtype;
  v_story public.daily_stories%rowtype;
  v_se timestamptz;
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  perform private.lock_active_user(p_uid);                                              -- 1. user (refuses an account being deleted)
  select * into v_post from public.daily_posts d where d.id = p_post and d.user_id = p_uid;
  if not found or v_post.status not in ('ready', 'pending') then raise exception 'not_found' using errcode = 'P0002'; end if;
  perform 1 from public.circles c where c.id = v_post.circle_id and c.deleted_at is null for share;   -- 2. author access ends with the circle
  if not found then raise exception 'not_authorized' using errcode = '42501'; end if;
  -- 3. story: NO KEY UPDATE, because the stale trigger below updates this row (a share lock followed by an update deadlocks
  --    when two deletions meet in one finalized story). Commits still take FOR SHARE and simply wait a few milliseconds.
  select * into v_story from public.daily_stories s where s.id = v_post.story_id for no key update;
  select * into v_win from public.member_day_windows w where w.story_id = v_post.story_id and w.user_id = p_uid for update;   -- 4. member-day
  v_now := coalesce(p_as_of, pg_catalog.clock_timestamp());
  select * into v_post from public.daily_posts d where d.id = p_post for update;
  if v_post.status not in ('ready', 'pending') then raise exception 'not_found' using errcode = 'P0002'; end if;
  if p_enforce_deadline then
    if not exists (select 1 from public.circle_memberships m where m.circle_id = v_post.circle_id and m.user_id = p_uid and m.left_at is null) then
      raise exception 'not_authorized' using errcode = '42501';
    end if;
    if not (v_now < v_win.closes_at) then raise exception 'window_closed' using errcode = 'P0001'; end if;
    if v_post.status = 'ready' and v_post.section is not null then                       -- strict: only while the ORIGINAL section is open
      select e.ends_at into v_se
        from private.section_effective(v_win.active_opens_at, v_win.opens_at, v_win.closes_at, v_story.photo_limit::integer, v_win.tz) e where e.k = v_post.section;
      if v_se is null or not (v_now < v_se) then raise exception 'section_closed' using errcode = 'P0001'; end if;
    end if;                                                                              -- abandoning a pending post stays allowed
  end if;
  update public.daily_posts d set status = 'deleted', deleted_at = v_now, slot = null where d.id = p_post;   -- the section stays recorded: it is never reopened
  delete from public.daily_contributions c
   where c.circle_id = v_post.circle_id and c.user_id = p_uid and c.local_date = v_post.local_date
     and not exists (select 1 from public.daily_posts d where d.circle_id = v_post.circle_id and d.user_id = p_uid
                        and d.local_date = v_post.local_date and d.status = 'ready');
end $function$;

CREATE OR REPLACE FUNCTION private.get_submission_options_core(p_uid uuid, p_as_of timestamp with time zone)
 RETURNS TABLE(circle_id uuid, local_date date, has_window boolean, opens_at timestamp with time zone, closes_at timestamp with time zone, photo_limit smallint, used integer, remaining integer, current_section smallint, section_starts_at timestamp with time zone, section_ends_at timestamp with time zone, section_available boolean, next_section_starts_at timestamp with time zone, section_count smallint, server_now timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET lock_timeout TO '5s'
 SET statement_timeout TO '15s'
AS $function$
declare r record; v_now timestamptz;
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  perform private.lock_active_user(p_uid);                                              -- 1. user
  for r in select m.circle_id as cid from public.circle_memberships m join public.circles c on c.id = m.circle_id
            where m.user_id = p_uid and m.left_at is null and c.deleted_at is null order by m.circle_id loop
    if private.freeze_is_due(r.cid, coalesce(p_as_of, pg_catalog.clock_timestamp())) then      -- request-time enforcement
      perform 1 from public.circles c where c.id = r.cid and c.deleted_at is null for update;   -- 2. circle exclusive
      perform private.ensure_frozen_as_of(r.cid, coalesce(p_as_of, pg_catalog.clock_timestamp()));
    end if;
    v_now := coalesce(p_as_of, pg_catalog.clock_timestamp());                            -- the clock is read AFTER the locks
    return query
      select r.cid, s.local_date, coalesce(w.has_window, false), w.opens_at, w.closes_at, s.photo_limit,
             u.used,
             case when w.active_opens_at is null then greatest(0, s.photo_limit - u.used)
                  else (select count(*)::integer from private.section_effective(w.active_opens_at, w.opens_at, w.closes_at, s.photo_limit::integer, w.tz) e
                         where e.ends_at > v_now
                           and not exists (select 1 from public.daily_posts d where d.story_id = s.id and d.user_id = p_uid and d.section = e.k
                                              and (d.status = 'ready' or (d.status = 'pending' and d.replaces_post_id is null and d.expires_at > v_now)))) end,
             cur.k::smallint, cur.starts_at, cur.ends_at,
             case when w.active_opens_at is null then (s.photo_limit - u.used) > 0
                  else (cur.k is not null and not exists (select 1 from public.daily_posts d where d.story_id = s.id and d.user_id = p_uid and d.section = cur.k
                                                             and (d.status = 'ready' or (d.status = 'pending' and d.replaces_post_id is null and d.expires_at > v_now)))) end,
             nxt.starts_at,
             case when w.active_opens_at is null then null else s.photo_limit end,
             v_now
        from public.daily_stories s
        join public.member_day_windows w on w.story_id = s.id and w.user_id = p_uid
        cross join lateral (select count(*)::integer as used from public.daily_posts d
                             where d.story_id = s.id and d.user_id = p_uid
                               and (d.status = 'ready' or (d.status = 'pending' and d.replaces_post_id is null and d.expires_at > v_now))) u
        left join lateral (select e.k, e.starts_at, e.ends_at from private.section_effective(w.active_opens_at, w.opens_at, w.closes_at, s.photo_limit::integer, w.tz) e
                            where w.active_opens_at is not null and e.starts_at <= v_now and v_now < e.ends_at) cur on true
        left join lateral (select min(e.starts_at) as starts_at from private.section_effective(w.active_opens_at, w.opens_at, w.closes_at, s.photo_limit::integer, w.tz) e
                            where w.active_opens_at is not null and e.starts_at > v_now) nxt on true
       where s.circle_id = r.cid and s.status = 'open'
         and s.local_date >= (select m.first_eligible_date from public.circle_memberships m where m.circle_id = r.cid and m.user_id = p_uid and m.left_at is null)
         and w.opens_at <= v_now and v_now < w.closes_at
       order by s.local_date desc limit 1;
  end loop;
end $function$;

CREATE OR REPLACE FUNCTION private.get_today_sections_core(p_uid uuid, p_as_of timestamp with time zone)
 RETURNS TABLE(circle_id uuid, local_date date, section smallint, section_count smallint, starts_at timestamp with time zone, ends_at timestamp with time zone, state text, post_id uuid, post_status text, server_now timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET lock_timeout TO '5s'
 SET statement_timeout TO '15s'
AS $function$
declare r record; v_now timestamptz;
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  perform private.lock_active_user(p_uid);                                              -- 1. user
  for r in select m.circle_id as cid from public.circle_memberships m join public.circles c on c.id = m.circle_id
            where m.user_id = p_uid and m.left_at is null and c.deleted_at is null order by m.circle_id loop
    if private.freeze_is_due(r.cid, coalesce(p_as_of, pg_catalog.clock_timestamp())) then      -- request-time enforcement
      perform 1 from public.circles c where c.id = r.cid and c.deleted_at is null for update;   -- 2. circle exclusive
      perform private.ensure_frozen_as_of(r.cid, coalesce(p_as_of, pg_catalog.clock_timestamp()));
    end if;
    v_now := coalesce(p_as_of, pg_catalog.clock_timestamp());                            -- the clock is read AFTER the locks
    return query
      select r.cid, t.local_date, g.k::smallint, t.photo_limit, coalesce(e.starts_at, b.starts_at), coalesce(e.ends_at, b.ends_at),
             case when p.status = 'ready' then 'used'
                  when e.k is null then 'unavailable'
                  when v_now < e.starts_at then 'upcoming'
                  when v_now < e.ends_at then 'open'
                  else 'missed' end,
             p.id, p.status, v_now
        from (select s.id as story_id, s.local_date, s.photo_limit, w.active_opens_at, w.opens_at, w.closes_at, w.tz
                from public.daily_stories s join public.member_day_windows w on w.story_id = s.id and w.user_id = p_uid
               where s.circle_id = r.cid and s.status = 'open' and w.active_opens_at is not null
                 and s.local_date >= (select m.first_eligible_date from public.circle_memberships m where m.circle_id = r.cid and m.user_id = p_uid and m.left_at is null)
                 and w.opens_at <= v_now and v_now < w.closes_at
               order by s.local_date desc limit 1) t
        cross join lateral pg_catalog.generate_series(1, t.photo_limit::integer) g(k)
        left join lateral private.section_bounds(t.active_opens_at, t.closes_at, t.photo_limit::integer, t.tz) b on b.k = g.k
        left join lateral private.section_effective(t.active_opens_at, t.opens_at, t.closes_at, t.photo_limit::integer, t.tz) e on e.k = g.k
        left join lateral (select d.id, d.status from public.daily_posts d
                            where d.story_id = t.story_id and d.user_id = p_uid and d.section = g.k
                              and (d.status = 'ready' or (d.status = 'pending' and d.replaces_post_id is null and d.expires_at > v_now))
                            order by (d.status = 'ready') desc limit 1) p on true
       order by g.k;
  end loop;
end $function$;

CREATE OR REPLACE FUNCTION private.insert_section_reminders(p_story uuid, p_user uuid, p_as_of timestamp with time zone)
 RETURNS void
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
  insert into public.capture_reminders (story_id, user_id, k, send_at)
  select w.story_id, w.user_id, e.k, e.ends_at - pg_catalog.make_interval(mins => c.reminder_lead_minutes)
    from public.member_day_windows w
    join public.daily_stories s on s.id = w.story_id
    cross join public.app_config c
    cross join lateral private.section_effective(w.active_opens_at, w.opens_at, w.closes_at, s.photo_limit::integer, w.tz) e
   where w.story_id = p_story and (p_user is null or w.user_id = p_user) and w.has_window and w.active_opens_at is not null
     and e.ends_at - pg_catalog.make_interval(mins => c.reminder_lead_minutes) >= e.starts_at
     and e.ends_at - pg_catalog.make_interval(mins => c.reminder_lead_minutes) > p_as_of
  on conflict do nothing
$function$;

CREATE OR REPLACE FUNCTION private.list_my_contributions_core(p_uid uuid, p_as_of timestamp with time zone, p_before_date date, p_limit integer, p_before_committed timestamp with time zone, p_before_id uuid)
 RETURNS TABLE(post_id uuid, circle_id uuid, circle_name text, local_date date, slot smallint, section smallint, caption text, width integer, height integer, captured_at timestamp with time zone, committed_at timestamp with time zone, can_remove boolean, can_replace boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_now timestamptz := coalesce(p_as_of, pg_catalog.clock_timestamp());
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if (p_before_date is null) <> (p_before_committed is null) or (p_before_date is null) <> (p_before_id is null) then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  return query
    select d.id, d.circle_id, case when cm.user_id is not null then c.name end, d.local_date, d.slot, d.section, d.caption, d.width, d.height, d.captured_at, d.committed_at,
           case when d.section is not null then (cm.user_id is not null and e.ends_at is not null and v_now < e.ends_at)
                else (cm.user_id is not null and w.closes_at is not null and v_now < w.closes_at) end as can_remove,
           case when d.section is not null then (cm.user_id is not null and s.status = 'open' and e.ends_at is not null and v_now < e.ends_at and d.local_date >= cm.first_eligible_date)
                else (cm.user_id is not null and s.status = 'open' and coalesce(w.has_window, false) and w.opens_at <= v_now and v_now < w.closes_at
                      and d.local_date >= cm.first_eligible_date) end as can_replace
      from public.daily_posts d
      join public.circles c on c.id = d.circle_id and c.deleted_at is null
      join public.profiles pr on pr.id = d.user_id and pr.deletion_requested_at is null
      join public.daily_stories s on s.id = d.story_id
      left join public.member_day_windows w on w.story_id = d.story_id and w.user_id = d.user_id
      left join lateral private.section_effective(w.active_opens_at, w.opens_at, w.closes_at, s.photo_limit::integer, w.tz) e on e.k = d.section
      left join public.circle_memberships cm on cm.circle_id = d.circle_id and cm.user_id = d.user_id and cm.left_at is null
     where d.user_id = p_uid and d.status = 'ready'
       and (p_before_date is null or (d.local_date, d.committed_at, d.id) < (p_before_date, p_before_committed, p_before_id))
     order by d.local_date desc, d.committed_at desc, d.id desc
     limit least(greatest(coalesce(p_limit, 30), 1), 50);
end $function$;

CREATE OR REPLACE FUNCTION private.notify_recheck_core(p_as_of timestamp with time zone, p_claims uuid[])
 RETURNS TABLE(claim_id uuid, user_id uuid, kind text, story_id uuid, tag text, tokens text[], platforms text[], ttl_seconds integer, web jsonb)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET lock_timeout TO '5s'
 SET statement_timeout TO '15s'
AS $function$
#variable_conflict use_column
declare
  v_cfg public.app_config%rowtype; c record; v_left integer; v_ttl integer; v_story uuid; v_tokens text[]; v_plat text[]; v_web jsonb; v_count integer; v_first timestamptz;
begin
  select * into v_cfg from public.app_config;
  if p_claims is null or pg_catalog.cardinality(p_claims) > 200 then raise exception 'invalid_request' using errcode = '22023'; end if;
  for c in select n.claim_id as cid, n.user_id as uid, n.kind as k from public.notification_claims n where n.claim_id = any (p_claims) and n.state = 'claimed' order by n.created_at, n.claim_id for update of n loop
    -- account, switch and preferences first
    if not v_cfg.notifications_enabled then                                                   -- switched off in the meantime: nothing was sent, so keep everything for later
      update public.capture_reminders x set status = 'pending', claimed_at = null, notify_claim_id = null where x.notify_claim_id = c.cid and x.status = 'claimed';
      update public.story_member_reveals x set notify_status = 'pending', notify_claimed_at = null, notify_claim_id = null where x.notify_claim_id = c.cid and x.notify_status = 'claimed';
      perform private.notify_close_claim(c.cid, 'released');
      continue;
    end if;
    if not exists (select 1 from public.notification_prefs np where np.user_id = c.uid and np.push_opt_in_at is not null)   -- never without the in-app opt-in
       or not exists (select 1 from public.profiles p where p.id = c.uid and p.deletion_requested_at is null and p.onboarded_at is not null)   -- never to an account that has not onboarded
       or not coalesce((select case when c.k = 'capture' then np.capture_reminders_enabled else np.highlight_ready_enabled end from public.notification_prefs np where np.user_id = c.uid), true) then
      update public.capture_reminders x set status = 'skipped', skip_reason = 'recheck_account_or_prefs' where x.notify_claim_id = c.cid and x.status = 'claimed';
      update public.story_member_reveals x set notify_status = 'skipped', notify_skip_reason = 'recheck_account_or_prefs' where x.notify_claim_id = c.cid and x.notify_status = 'claimed';
      perform private.notify_close_claim(c.cid, 'skipped');
      continue;
    end if;
    if c.k = 'capture' then
      -- (1) the section is over or about to be (or the story is no longer open): closed for good
      update public.capture_reminders x set status = 'skipped', skip_reason = 'section_ended'
       where x.notify_claim_id = c.cid and x.status = 'claimed'
         and not exists (select 1 from public.daily_stories s
                           join public.member_day_windows w on w.story_id = s.id and w.user_id = x.user_id and w.has_window and w.active_opens_at is not null
                           join lateral private.section_effective(w.active_opens_at, w.opens_at, w.closes_at, s.photo_limit::integer, w.tz) e on e.k = x.k
                           join public.circles ci on ci.id = s.circle_id and ci.deleted_at is null
                          where s.id = x.story_id and s.status = 'open' and p_as_of < e.ends_at - interval '60 seconds');
      -- (2) quiet hours (at the send instant or now): DROPPED, never deferred
      update public.capture_reminders x set status = 'skipped', skip_reason = 'quiet_hours'
        from public.member_day_windows w, public.notification_prefs np
       where x.notify_claim_id = c.cid and x.status = 'claimed' and w.story_id = x.story_id and w.user_id = x.user_id and np.user_id = x.user_id
         and (private.in_quiet_hours(np.quiet_hours_start, np.quiet_hours_end, w.tz, p_as_of) or private.in_quiet_hours(np.quiet_hours_start, np.quiet_hours_end, w.tz, x.send_at));
      -- (3) anything else that is only transiently ineligible (the section was filled, the member left): provably unsent, so the row goes back to
      --     pending untouched and stays eligible if the situation reverses (a removed photo makes the section reminder-eligible again)
      update public.capture_reminders x set status = 'pending', claimed_at = null, notify_claim_id = null
       where x.notify_claim_id = c.cid and x.status = 'claimed'
         and not (exists (select 1 from public.daily_stories s where s.id = x.story_id
                            and exists (select 1 from public.circle_memberships m where m.circle_id = s.circle_id and m.user_id = x.user_id and m.left_at is null and m.first_eligible_date <= s.local_date)
                            and not exists (select 1 from public.daily_posts d where d.circle_id = s.circle_id and d.user_id = x.user_id and d.local_date = s.local_date and d.section = x.k and d.status = 'ready')));
      select pg_catalog.count(*)::integer, pg_catalog.min(pg_catalog.floor(extract(epoch from (e.ends_at - p_as_of)))::integer), pg_catalog.min(x.send_at)
        into v_count, v_left, v_first
        from public.capture_reminders x
        join public.daily_stories s on s.id = x.story_id
        join public.member_day_windows w on w.story_id = s.id and w.user_id = x.user_id
        join lateral private.section_effective(w.active_opens_at, w.opens_at, w.closes_at, s.photo_limit::integer, w.tz) e on e.k = x.k
       where x.notify_claim_id = c.cid and x.status = 'claimed';
      v_story := null;
      -- the text says the window closes in 30 minutes: the push may be delivered at most 5 minutes after it was due, never later
      v_ttl := greatest(60, least(coalesce(v_left, 60), 300 - pg_catalog.floor(extract(epoch from (p_as_of - coalesce(v_first, p_as_of))))::integer));                              -- never delivered after the earliest section ends
    else
      -- quiet hours saved since the claim: DEFER (back to pending, sent when they end, still bounded by the stale cutoff)
      update public.story_member_reveals x set notify_status = 'pending', notify_claimed_at = null, notify_claim_id = null
        from public.profiles pr
        left join public.notification_prefs np on np.user_id = pr.id
       where x.notify_claim_id = c.cid and x.notify_status = 'claimed' and pr.id = x.user_id
         and private.in_quiet_hours(np.quiet_hours_start, np.quiet_hours_end, coalesce((select w.tz from public.member_day_windows w where w.story_id = x.story_id and w.user_id = x.user_id), pr.timezone, 'UTC'), p_as_of);
      update public.story_member_reveals x set notify_status = 'skipped', notify_skip_reason = 'recheck_ineligible'
       where x.notify_claim_id = c.cid and x.notify_status = 'claimed'
         and not (private.story_viewable(x.user_id, x.story_id, p_as_of)
                  and exists (select 1 from private.story_visible_posts(x.story_id))
                  and x.reveal_at > p_as_of - pg_catalog.make_interval(hours => v_cfg.stale_notification_hours));
      select pg_catalog.count(*)::integer, case when pg_catalog.count(*) = 1 then pg_catalog.min(x.story_id::text)::uuid else null end,
             coalesce(pg_catalog.min(pg_catalog.floor(extract(epoch from (x.reveal_at + pg_catalog.make_interval(hours => v_cfg.stale_notification_hours) - p_as_of)))::integer), 60)
        into v_count, v_story, v_ttl
        from public.story_member_reveals x where x.notify_claim_id = c.cid and x.notify_status = 'claimed';
      v_ttl := greatest(60, v_ttl);
    end if;
    if coalesce(v_count, 0) = 0 then perform private.notify_close_claim(c.cid, case when c.k = 'highlight' then 'released' else 'skipped' end); continue; end if;
    -- the CURRENT tokens and web subscriptions of this account only, for the transports of this run
    v_tokens := null; v_plat := null; v_web := null;
    if private.push_transport_on('web') then
      select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', w.id, 'endpoint', w.endpoint, 'p256dh', w.p256dh, 'auth', w.auth, 'origin', w.origin) order by w.updated_at desc, w.id)
        into v_web from public.web_push_subscriptions w join auth.sessions s on s.id = w.session_id and s.user_id = w.user_id
       where w.user_id = c.uid and (s.not_after is null or s.not_after > p_as_of) and w.updated_at > p_as_of - interval '14 days';
    end if;
    select pg_catalog.array_agg(t.token order by t.updated_at desc, t.token), pg_catalog.array_agg(t.platform order by t.updated_at desc, t.token)
      into v_tokens, v_plat from public.push_tokens t join auth.sessions s on s.id = t.session_id and s.user_id = t.user_id
     where private.push_transport_on('expo') and t.user_id = c.uid and (s.not_after is null or s.not_after > p_as_of) and t.updated_at > p_as_of - interval '14 days';                 -- only tokens whose registering session is still alive
    if v_tokens is null and v_web is null then
      update public.capture_reminders x set status = 'pending', claimed_at = null, notify_claim_id = null where x.notify_claim_id = c.cid and x.status = 'claimed';   -- no usable token: unsent, stays eligible
      update public.story_member_reveals x set notify_status = 'pending', notify_claimed_at = null, notify_claim_id = null where x.notify_claim_id = c.cid and x.notify_status = 'claimed';
      perform private.notify_close_claim(c.cid, 'released');
      continue;
    end if;
    update public.notification_claims n set state = 'dispatching', dispatched_at = p_as_of where n.claim_id = c.cid;      -- tokens are handed out ONCE: a second recheck of this claim returns nothing
    claim_id := c.cid; user_id := c.uid; kind := c.k; story_id := v_story; tag := private.notification_tag(c.uid);
    tokens := coalesce(v_tokens, '{}'); platforms := coalesce(v_plat, '{}'); web := coalesce(v_web, '[]'::jsonb); ttl_seconds := v_ttl;
    return next;
  end loop;
end $function$;

-- keep the client grants exactly as before (replacing this function dropped its authenticated grant)
alter function private.api_get_submission_state(uuid) owner to postgres;
revoke all on function private.api_get_submission_state(uuid) from public, anon, authenticated, service_role;
grant execute on function private.api_get_submission_state(uuid) to authenticated;
