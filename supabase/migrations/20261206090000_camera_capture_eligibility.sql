-- Migration 21 (Phase 4, docs/PHASE4_PLAN.md section 0.11): CAMERA CAPTURE ELIGIBILITY and REMINDER CLAIM.
-- Owner change (2026-12-04): a camera photo captured in a previous section must be rejected; it was previously timed by the server at
-- send. In STRICT windows (member_day_windows.active_opens_at not null) p_capture_source = 'camera' now REQUIRES a capture time
-- (p_captured_local, optional p_captured_offset_minutes) validated exactly like a gallery time: inside the active section
-- [start, end) and at most 2 minutes ahead of the server clock (capture_time_missing, capture_time_invalid,
-- capture_time_ambiguous, capture_in_future, capture_outside_section). The server never substitutes its own or the request time.
-- Stored: captured_at = the validated instant, captured_at_source = 'camera_client'. An idempotent retry must repeat that instant.
-- LEGACY windows are unchanged (camera uses the server time, 'camera_server', declared timestamps ignored). commit_submission is
-- unchanged: it already requires the post's own section to be open, so capture and commit fall in the same section.
-- Client capture times are declared by the client and can be manipulated: this is eligibility, not tamper-proof verification.
--
-- Deployment note: after this migration a client that sends no camera capture time gets capture_time_missing in strict windows,
-- and a retry (with a time) of a camera post begun before this migration (source camera_server) is idempotency_conflict. Such a
-- pending post can still be committed.
--
-- Also: private.claim_section_reminders, an at-most-once claim over the capture reminder rows (no delivery, no client grant).
-- Forward only; migrations 19 and 20 are not edited. Signatures of the existing functions are unchanged.
set local role postgres;

-- ===== 1. captured_at_source: add camera_client (all existing values kept) ================================================
alter table public.daily_posts drop constraint daily_posts_captured_at_source_check;
alter table public.daily_posts add constraint daily_posts_captured_at_source_check
  check (captured_at_source in ('client', 'server', 'camera_server', 'camera_client', 'library_exif_offset', 'library_exif_local'));

-- ===== 2. begin_submission core (same signature; the api and public wrappers are unchanged) ================================
create or replace function private.begin_submission_core(p_uid uuid, p_as_of timestamptz, p_circle uuid, p_request uuid, p_replaces uuid,
                                              p_source text default 'camera', p_local text default null, p_offset integer default null,
                                              p_expected_section smallint default null, p_expected_date date default null)
returns table (post_id uuid, status text, local_date date, display_path text, thumb_path text, expires_at timestamptz)
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '15s'
as $$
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
      from private.section_effective(v_win.active_opens_at, v_win.opens_at, v_win.closes_at, v_story.photo_limit::integer) e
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
end $$;

-- ===== 3. capture reminder claim ==========================================================================================
-- At most once per section: a row leaves 'pending' when it is claimed and nothing ever returns a 'claimed' or 'sent' row to
-- 'pending' (removing a contribution never touches a reminder row, so an UNSENT row of the open section simply becomes due
-- again). If a delivery fails after the claim the reminder is lost, never repeated. The filters are those of
-- private.capture_reminder_candidates (which stays as a read of what is due; keep the two in step: file 270 compares them).
-- Unlike the candidate query this function changes only the rows it returns: it never marks a row skipped.
-- 'for update of r skip locked' lets parallel workers claim disjoint rows; the CTE is materialized so the limit holds.
create function private.claim_section_reminders(p_as_of timestamptz, p_limit integer default 100)
returns table (reminder_key text, user_id uuid, circle_id uuid, story_id uuid, section smallint, send_at timestamptz, bucket_start timestamptz)
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '15s'
as $$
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
        join lateral private.section_effective(w.active_opens_at, w.opens_at, w.closes_at, s.photo_limit::integer) e on e.k = r.k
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
end $$;

-- ===== 4. grants (re-applied after every create or replace: the default-deny event trigger resets them) ====================
-- Neither function is executable by any client role, service_role included.
revoke all on function
  private.begin_submission_core(uuid, timestamptz, uuid, uuid, uuid, text, text, integer, smallint, date),
  private.claim_section_reminders(timestamptz, integer)
  from public, anon, authenticated, service_role;
