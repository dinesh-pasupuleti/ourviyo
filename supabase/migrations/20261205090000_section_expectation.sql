-- Migration 20 (Phase 4 follow-up to migration 19): SECTION EXPECTATION and SERVER CLOCK.
-- Review finding (truthfulness): begin_submission took no expected section, so a retry or a slow send across a section boundary was
-- silently filed in whatever section the server clock was in, and the app reported success.
--   * begin_submission gains p_expected_section and p_expected_date (both optional). The server still derives the section and the
--     story date from its own clock only and NEVER trusts these values: they can only REJECT (section_changed, P0001).
--       - new post in a strict window: refused if either differs from the ACTIVE section / story date. Nothing is created or changed
--         (the exception rolls back the whole call, including request-time expiry and any due freeze). With no active section the
--         earlier no_open_section is raised, as before.
--       - existing row for the same request id (idempotent retry): returned as before, also after a boundary, unless an expectation
--         contradicts the row's own section / date (section_changed, row untouched).
--       - replacements follow the same rule against the active section.
--       - legacy windows (and legacy rows) ignore both. A section outside 1..6 is always invalid_request (22023).
--   * get_submission_options and get_today_sections return server_now, the clock used for that circle's rows, read after the locks.
-- Forward only; migration 19 is not edited. The old begin signatures are dropped so the Data API has no overload ambiguity.
set local role postgres;

-- ===== 1. begin_submission =================================================================================================
drop function public.begin_submission(uuid, uuid, uuid, text, text, integer);
drop function private.api_begin_submission(uuid, uuid, uuid, text, text, integer);
drop function private.begin_submission_core(uuid, timestamptz, uuid, uuid, uuid, text, text, integer);

create function private.begin_submission_core(p_uid uuid, p_as_of timestamptz, p_circle uuid, p_request uuid, p_replaces uuid,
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
  if p_source = 'camera' then
    v_captured := v_now; v_csource := 'camera_server';                                   -- declared timestamps are ignored
  else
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
        v_csource := 'library_exif_offset';
      else
        select pg_catalog.count(distinct c.cand), pg_catalog.min(c.cand) into v_n, v_captured
          from (select (v_local at time zone 'UTC') - o.tzoff as cand
                  from (select distinct ((s at time zone v_win.tz) - (s at time zone 'UTC')) as tzoff
                          from pg_catalog.generate_series((v_local at time zone 'UTC') - interval '16 hours',
                                                          (v_local at time zone 'UTC') + interval '16 hours', interval '1 hour') s) o
                 where (((v_local at time zone 'UTC') - o.tzoff) at time zone v_win.tz) = v_local) c;
        if v_n <> 1 then raise exception 'capture_time_ambiguous' using errcode = '22023'; end if;
        v_csource := 'library_exif_local';
      end if;
    exception when sqlstate '22008' or sqlstate '22007' or sqlstate '22003' then
      raise exception 'capture_time_invalid' using errcode = '22023';
    end;
    if not v_strict then                                                                 -- legacy window rules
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
       and (p_source = 'camera' or v_existing.captured_at is not distinct from v_captured) then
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
    if p_source = 'library' then
      if v_captured > v_now + interval '2 minutes' then raise exception 'capture_in_future' using errcode = 'P0001'; end if;
      if v_captured < v_ss or v_captured >= v_se then raise exception 'capture_outside_section' using errcode = 'P0001'; end if;
    end if;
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

create function private.api_begin_submission(p_circle uuid, p_request uuid, p_replaces uuid default null, p_source text default 'camera',
                                             p_local text default null, p_offset integer default null,
                                             p_expected_section smallint default null, p_expected_date date default null)
returns table (post_id uuid, status text, local_date date, display_path text, thumb_path text, expires_at timestamptz)
language sql security definer set search_path = ''
as $$ select * from private.begin_submission_core((select auth.uid()), null, p_circle, p_request, p_replaces, p_source, p_local, p_offset,
                                                  p_expected_section, p_expected_date) $$;

create function public.begin_submission(p_circle uuid, p_request uuid, p_replaces uuid default null, p_capture_source text default 'camera',
                                        p_captured_local text default null, p_captured_offset_minutes integer default null,
                                        p_expected_section smallint default null, p_expected_date date default null)
returns table (post_id uuid, status text, local_date date, display_path text, thumb_path text, expires_at timestamptz)
language sql security invoker set search_path = ''
as $$ select * from private.api_begin_submission(p_circle, p_request, p_replaces, p_capture_source, p_captured_local, p_captured_offset_minutes,
                                                 p_expected_section, p_expected_date) $$;

-- ===== 2. read RPCs with the server clock (return types change: drop and create) ============================================
drop function public.get_submission_options();
drop function private.api_get_submission_options();
drop function private.get_submission_options_core(uuid, timestamptz);
drop function public.get_today_sections();
drop function private.api_get_today_sections();
drop function private.get_today_sections_core(uuid, timestamptz);

-- get_submission_options: as in migration 19, plus server_now (00:00-06:00 still returns the circle, with current_section null)
create function private.get_submission_options_core(p_uid uuid, p_as_of timestamptz)
returns table (circle_id uuid, local_date date, has_window boolean, opens_at timestamptz, closes_at timestamptz,
               photo_limit smallint, used integer, remaining integer,
               current_section smallint, section_starts_at timestamptz, section_ends_at timestamptz, section_available boolean,
               next_section_starts_at timestamptz, section_count smallint, server_now timestamptz)
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '15s'
as $$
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
                  else (select count(*)::integer from private.section_effective(w.active_opens_at, w.opens_at, w.closes_at, s.photo_limit::integer) e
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
        left join lateral (select e.k, e.starts_at, e.ends_at from private.section_effective(w.active_opens_at, w.opens_at, w.closes_at, s.photo_limit::integer) e
                            where w.active_opens_at is not null and e.starts_at <= v_now and v_now < e.ends_at) cur on true
        left join lateral (select min(e.starts_at) as starts_at from private.section_effective(w.active_opens_at, w.opens_at, w.closes_at, s.photo_limit::integer) e
                            where w.active_opens_at is not null and e.starts_at > v_now) nxt on true
       where s.circle_id = r.cid and s.status = 'open'
         and s.local_date >= (select m.first_eligible_date from public.circle_memberships m where m.circle_id = r.cid and m.user_id = p_uid and m.left_at is null)
         and w.opens_at <= v_now and v_now < w.closes_at
       order by s.local_date desc limit 1;
  end loop;
end $$;

create function private.api_get_submission_options()
returns table (circle_id uuid, local_date date, has_window boolean, opens_at timestamptz, closes_at timestamptz,
               photo_limit smallint, used integer, remaining integer,
               current_section smallint, section_starts_at timestamptz, section_ends_at timestamptz, section_available boolean,
               next_section_starts_at timestamptz, section_count smallint, server_now timestamptz)
language sql security definer set search_path = ''
as $$ select * from private.get_submission_options_core((select auth.uid()), null) $$;
create function public.get_submission_options()
returns table (circle_id uuid, local_date date, has_window boolean, opens_at timestamptz, closes_at timestamptz,
               photo_limit smallint, used integer, remaining integer,
               current_section smallint, section_starts_at timestamptz, section_ends_at timestamptz, section_available boolean,
               next_section_starts_at timestamptz, section_count smallint, server_now timestamptz)
language sql security invoker set search_path = ''
as $$ select * from private.api_get_submission_options() $$;

-- get_today_sections: as in migration 19, plus server_now (00:00-06:00 returns every section as upcoming)
create function private.get_today_sections_core(p_uid uuid, p_as_of timestamptz)
returns table (circle_id uuid, local_date date, section smallint, section_count smallint, starts_at timestamptz, ends_at timestamptz,
               state text, post_id uuid, post_status text, server_now timestamptz)
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '15s'
as $$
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
        from (select s.id as story_id, s.local_date, s.photo_limit, w.active_opens_at, w.opens_at, w.closes_at
                from public.daily_stories s join public.member_day_windows w on w.story_id = s.id and w.user_id = p_uid
               where s.circle_id = r.cid and s.status = 'open' and w.active_opens_at is not null
                 and s.local_date >= (select m.first_eligible_date from public.circle_memberships m where m.circle_id = r.cid and m.user_id = p_uid and m.left_at is null)
                 and w.opens_at <= v_now and v_now < w.closes_at
               order by s.local_date desc limit 1) t
        cross join lateral pg_catalog.generate_series(1, t.photo_limit::integer) g(k)
        left join lateral private.section_bounds(t.active_opens_at, t.closes_at, t.photo_limit::integer) b on b.k = g.k
        left join lateral private.section_effective(t.active_opens_at, t.opens_at, t.closes_at, t.photo_limit::integer) e on e.k = g.k
        left join lateral (select d.id, d.status from public.daily_posts d
                            where d.story_id = t.story_id and d.user_id = p_uid and d.section = g.k
                              and (d.status = 'ready' or (d.status = 'pending' and d.replaces_post_id is null and d.expires_at > v_now))
                            order by (d.status = 'ready') desc limit 1) p on true
       order by g.k;
  end loop;
end $$;

create function private.api_get_today_sections()
returns table (circle_id uuid, local_date date, section smallint, section_count smallint, starts_at timestamptz, ends_at timestamptz,
               state text, post_id uuid, post_status text, server_now timestamptz)
language sql security definer set search_path = ''
as $$ select * from private.get_today_sections_core((select auth.uid()), null) $$;
create function public.get_today_sections()
returns table (circle_id uuid, local_date date, section smallint, section_count smallint, starts_at timestamptz, ends_at timestamptz,
               state text, post_id uuid, post_status text, server_now timestamptz)
language sql volatile security invoker set search_path = ''
as $$ select * from private.api_get_today_sections() $$;

-- ===== 3. grants (re-applied after every create) =============================================================================
revoke all on function
  private.begin_submission_core(uuid, timestamptz, uuid, uuid, uuid, text, text, integer, smallint, date),
  private.api_begin_submission(uuid, uuid, uuid, text, text, integer, smallint, date),
  public.begin_submission(uuid, uuid, uuid, text, text, integer, smallint, date),
  private.get_submission_options_core(uuid, timestamptz), private.api_get_submission_options(), public.get_submission_options(),
  private.get_today_sections_core(uuid, timestamptz), private.api_get_today_sections(), public.get_today_sections()
  from public, anon, authenticated, service_role;
grant execute on function
  private.api_begin_submission(uuid, uuid, uuid, text, text, integer, smallint, date),
  public.begin_submission(uuid, uuid, uuid, text, text, integer, smallint, date),
  private.api_get_submission_options(), public.get_submission_options(),
  private.api_get_today_sections(), public.get_today_sections()
  to authenticated;
