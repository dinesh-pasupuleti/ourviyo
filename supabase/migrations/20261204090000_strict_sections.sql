-- Migration 19 (Phase 4): STRICT TIME-SECTION SUBMISSIONS (owner-approved product change; supersedes parts of D2, D4 and D11).
-- The active day of a member is their local 06:00 to local midnight (app_config.active_day_start, frozen per window as
-- active_opens_at). It is split into N equal ELAPSED-time sections, N = the story's frozen photo_limit (1, 4 or 6). N = 4 on a
-- normal day: 06:00-10:30, 10:30-15:00, 15:00-19:30, 19:30-24:00. Exactly one live contribution per member, per circle and per
-- section. A missed section expires permanently (no catch-up, borrowing, carry-over or early submission). Nothing can be
-- submitted from 00:00 to 06:00. A gallery photo must have been captured inside the ACTIVE destination section (never clamped);
-- a camera capture uses the server time. Replacement and removal work only while the ORIGINAL section is open;
-- delete_contribution (privacy) works any time but never reopens a section. Finalization, reveal and retention are unchanged.
--
-- Arithmetic: section boundaries are computed in integer microseconds on the instants (never on an interval, because day
-- components shift across DST): b(j) = open + floor(len_us * j / n) microseconds. The effective interval of section k is
-- [greatest(b(k-1), opens_at), least(b(k), closes_at)); it exists only if start < end. The active section is found by testing
-- containment over 1..N (half-open), never by flooring.
--
-- LEGACY: a window with active_opens_at NULL keeps the old whole-day rules, on the old code path. Windows already frozen at
-- deployment time are converted ONLY if they are not closed yet, have NO LIVE post (no ready and no pending post) for that
-- (story, member) and their story limit is 1, 4 or 6. Deleted and expired rows are allowed: they keep section and slot NULL,
-- so they never collide with daily_posts_section_idx or the churn cap (which only see rows that carry a section). A window
-- with a ready or a pending post stays legacy. Nothing is deleted, rewritten or invalidated.
--
-- Product assumptions PENDING OWNER CONFIRMATION (implemented as written):
--   (a) after remove_submission a member MAY submit again in the same still-open section (one live contribution at a time);
--   (b) a capture reminder is suppressed by the CURRENT state: a contribution removed later in the same section makes that
--       section's reminder eligible again while time remains;
--   (c) a travel-truncated section (window opened late) is submittable from opens_at.
-- Churn bound: five rows (any status) per member, circle, date and section, then section_attempts_exhausted.
-- Quiet hours: semantics are UNRESOLVED; private.in_quiet_hours is a placeholder that never suppresses anything.
set local role postgres;

-- ===== 1. schema ============================================================================================================
alter table public.app_config add column active_day_start time not null default '06:00' check (active_day_start >= time '00:00' and active_day_start < time '12:00');
comment on column public.app_config.reminder_window_start is 'DEPRECATED by strict sections (migration 19): reminders follow the sections; kept for legacy rows.';
comment on column public.app_config.reminder_window_end is 'DEPRECATED by strict sections (migration 19): reminders follow the sections; kept for legacy rows.';

alter table public.member_day_windows add column active_opens_at timestamptz;
alter table public.member_day_windows add constraint member_day_windows_active_check check (active_opens_at is null or active_opens_at < closes_at);

alter table public.daily_posts add column section smallint;
alter table public.daily_posts add constraint daily_posts_section_range_check check (section is null or section between 1 and 6);
alter table public.daily_posts add constraint daily_posts_section_slot_check check (section is null or status <> 'ready' or slot = section);
create unique index daily_posts_section_idx on public.daily_posts (circle_id, user_id, local_date, section)
  where section is not null and (status = 'ready' or (status = 'pending' and replaces_post_id is null));
grant select (section) on table public.daily_posts to authenticated;

alter table public.capture_reminders add column skip_reason text check (skip_reason is null or skip_reason ~ '^[a-z_]{1,40}$');

-- ===== 2. section arithmetic =================================================================================================
create function private.section_bounds(p_open timestamptz, p_close timestamptz, p_n integer)
returns table (k integer, starts_at timestamptz, ends_at timestamptz)
language sql stable set search_path = ''
as $$
  with l as (select ((extract(epoch from p_close) - extract(epoch from p_open)) * 1000000)::bigint as len)
  select g.k,
         p_open + ((l.len * (g.k - 1)::bigint) / p_n::bigint) * interval '1 microsecond',
         p_open + ((l.len * g.k::bigint) / p_n::bigint) * interval '1 microsecond'
    from l, pg_catalog.generate_series(1, p_n) g(k)
   where p_open is not null and p_close is not null and p_n >= 1
$$;

-- The sections that really exist for a window: clipped to [opens_at, closes_at), empty ones dropped (travel-shortened windows).
create function private.section_effective(p_active timestamptz, p_opens timestamptz, p_closes timestamptz, p_n integer)
returns table (k integer, starts_at timestamptz, ends_at timestamptz)
language sql stable set search_path = ''
as $$
  select b.k, greatest(b.starts_at, p_opens), least(b.ends_at, p_closes)
    from private.section_bounds(p_active, p_closes, p_n) b
   where p_active is not null and p_opens is not null and p_closes is not null          -- a legacy window (NULL) has no sections
     and greatest(b.starts_at, p_opens) < least(b.ends_at, p_closes)
$$;

-- Placeholder: quiet-hours semantics are UNRESOLVED (docs/PRD.md), so nothing is ever suppressed here.
create function private.in_quiet_hours(p_start time, p_end time, p_tz text, p_at timestamptz) returns boolean
language sql immutable set search_path = ''
as $$ select false $$;

-- reminders for the sections of one story (all members, or one): send_at = effective end - lead, kept only if it falls inside the
-- section and after p_as_of
create function private.insert_section_reminders(p_story uuid, p_user uuid, p_as_of timestamptz) returns void
language sql security definer set search_path = ''
as $$
  insert into public.capture_reminders (story_id, user_id, k, send_at)
  select w.story_id, w.user_id, e.k, e.ends_at - pg_catalog.make_interval(mins => c.reminder_lead_minutes)
    from public.member_day_windows w
    join public.daily_stories s on s.id = w.story_id
    cross join public.app_config c
    cross join lateral private.section_effective(w.active_opens_at, w.opens_at, w.closes_at, s.photo_limit::integer) e
   where w.story_id = p_story and (p_user is null or w.user_id = p_user) and w.has_window and w.active_opens_at is not null
     and e.ends_at - pg_catalog.make_interval(mins => c.reminder_lead_minutes) >= e.starts_at
     and e.ends_at - pg_catalog.make_interval(mins => c.reminder_lead_minutes) > p_as_of
  on conflict do nothing
$$;

-- ===== 3. freeze_date: strict windows and section reminders ==================================================================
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

-- ===== 4. begin_submission (strict when the window has active_opens_at) =====================================================
-- The return type is unchanged. The legacy branch (active_opens_at null) is the migration 18 behavior.
create or replace function private.begin_submission_core(p_uid uuid, p_as_of timestamptz, p_circle uuid, p_request uuid, p_replaces uuid,
                                              p_source text default 'camera', p_local text default null, p_offset integer default null)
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

-- ===== 5. commit_submission: the section must still be open ===================================================================
create or replace function private.commit_submission_core(p_uid uuid, p_as_of timestamptz, p_post uuid, p_width integer, p_height integer, p_caption text)
returns text
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '15s'
as $$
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
      from private.section_effective(v_win.active_opens_at, v_win.opens_at, v_win.closes_at, v_story.photo_limit::integer) e where e.k = v_post.section;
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
end $$;

-- ===== 6. remove_submission / delete_contribution ==================================================================================
create or replace function private.delete_post_core(p_uid uuid, p_as_of timestamptz, p_post uuid, p_enforce_deadline boolean)
returns void
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '15s'
as $$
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
  select * into v_story from public.daily_stories s where s.id = v_post.story_id for share;   -- 3. story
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
        from private.section_effective(v_win.active_opens_at, v_win.opens_at, v_win.closes_at, v_story.photo_limit::integer) e where e.k = v_post.section;
      if v_se is null or not (v_now < v_se) then raise exception 'section_closed' using errcode = 'P0001'; end if;
    end if;                                                                              -- abandoning a pending post stays allowed
  end if;
  update public.daily_posts d set status = 'deleted', deleted_at = v_now, slot = null where d.id = p_post;   -- the section stays recorded: it is never reopened
  delete from public.daily_contributions c
   where c.circle_id = v_post.circle_id and c.user_id = p_uid and c.local_date = v_post.local_date
     and not exists (select 1 from public.daily_posts d where d.circle_id = v_post.circle_id and d.user_id = p_uid
                        and d.local_date = v_post.local_date and d.status = 'ready');
end $$;

-- ===== 7. read RPCs with section information (return types change: drop and create) =========================================
drop function public.get_submission_state(uuid);
drop function private.api_get_submission_state(uuid);
drop function public.list_my_contributions(date, integer, timestamptz, uuid);
drop function private.api_list_my_contributions(date, integer, timestamptz, uuid);
drop function private.list_my_contributions_core(uuid, timestamptz, date, integer, timestamptz, uuid);
drop function public.get_submission_options();
drop function private.api_get_submission_options();
drop function private.get_submission_options_core(uuid, timestamptz);

create function private.api_get_submission_state(p_request uuid)
returns table (post_id uuid, status text, local_date date, expires_at timestamptz, captured_at_source text, section smallint, section_ends_at timestamptz)
language sql stable security definer set search_path = ''
as $$ select d.id, d.status, d.local_date, d.expires_at, d.captured_at_source, d.section, e.ends_at
        from public.daily_posts d
        join public.profiles p on p.id = d.user_id and p.deletion_requested_at is null
        left join public.daily_stories s on s.id = d.story_id
        left join public.member_day_windows w on w.story_id = d.story_id and w.user_id = d.user_id
        left join lateral private.section_effective(w.active_opens_at, w.opens_at, w.closes_at, s.photo_limit::integer) e on e.k = d.section
       where d.user_id = (select auth.uid()) and d.request_id = p_request $$;
create function public.get_submission_state(p_request uuid)
returns table (post_id uuid, status text, local_date date, expires_at timestamptz, captured_at_source text, section smallint, section_ends_at timestamptz)
language sql stable security invoker set search_path = ''
as $$ select * from private.api_get_submission_state(p_request) $$;

create function private.list_my_contributions_core(p_uid uuid, p_as_of timestamptz, p_before_date date, p_limit integer, p_before_committed timestamptz, p_before_id uuid)
returns table (post_id uuid, circle_id uuid, circle_name text, local_date date, slot smallint, section smallint, caption text, width integer, height integer,
               captured_at timestamptz, committed_at timestamptz, can_remove boolean, can_replace boolean)
language plpgsql stable security definer set search_path = ''
as $$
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
      left join lateral private.section_effective(w.active_opens_at, w.opens_at, w.closes_at, s.photo_limit::integer) e on e.k = d.section
      left join public.circle_memberships cm on cm.circle_id = d.circle_id and cm.user_id = d.user_id and cm.left_at is null
     where d.user_id = p_uid and d.status = 'ready'
       and (p_before_date is null or (d.local_date, d.committed_at, d.id) < (p_before_date, p_before_committed, p_before_id))
     order by d.local_date desc, d.committed_at desc, d.id desc
     limit least(greatest(coalesce(p_limit, 30), 1), 50);
end $$;
create function private.api_list_my_contributions(p_before_date date, p_limit integer, p_before_committed timestamptz, p_before_id uuid)
returns table (post_id uuid, circle_id uuid, circle_name text, local_date date, slot smallint, section smallint, caption text, width integer, height integer,
               captured_at timestamptz, committed_at timestamptz, can_remove boolean, can_replace boolean)
language sql stable security definer set search_path = ''
as $$ select * from private.list_my_contributions_core((select auth.uid()), null, p_before_date, p_limit, p_before_committed, p_before_id) $$;
create function public.list_my_contributions(p_before_date date default null, p_limit integer default 30, p_before_committed timestamptz default null, p_before_id uuid default null)
returns table (post_id uuid, circle_id uuid, circle_name text, local_date date, slot smallint, section smallint, caption text, width integer, height integer,
               captured_at timestamptz, committed_at timestamptz, can_remove boolean, can_replace boolean)
language sql stable security invoker set search_path = ''
as $$ select * from private.api_list_my_contributions(p_before_date, p_limit, p_before_committed, p_before_id) $$;

-- get_submission_options: one row per current circle whose window is open now (00:00-06:00 still returns the circle, with
-- current_section null). used = live contributions today; remaining = sections not yet ended and not occupied (legacy: limit minus used).
create function private.get_submission_options_core(p_uid uuid, p_as_of timestamptz)
returns table (circle_id uuid, local_date date, has_window boolean, opens_at timestamptz, closes_at timestamptz,
               photo_limit smallint, used integer, remaining integer,
               current_section smallint, section_starts_at timestamptz, section_ends_at timestamptz, section_available boolean,
               next_section_starts_at timestamptz, section_count smallint)
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '15s'
as $$
declare r record; v_now timestamptz := coalesce(p_as_of, pg_catalog.clock_timestamp());
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  perform private.lock_active_user(p_uid);                                              -- 1. user
  for r in select m.circle_id as cid from public.circle_memberships m join public.circles c on c.id = m.circle_id
            where m.user_id = p_uid and m.left_at is null and c.deleted_at is null order by m.circle_id loop
    if private.freeze_is_due(r.cid, v_now) then                                          -- request-time enforcement
      perform 1 from public.circles c where c.id = r.cid and c.deleted_at is null for update;   -- 2. circle exclusive
      perform private.ensure_frozen_as_of(r.cid, v_now);
    end if;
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
             case when w.active_opens_at is null then null else s.photo_limit end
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
               next_section_starts_at timestamptz, section_count smallint)
language sql security definer set search_path = ''
as $$ select * from private.get_submission_options_core((select auth.uid()), null) $$;
create function public.get_submission_options()
returns table (circle_id uuid, local_date date, has_window boolean, opens_at timestamptz, closes_at timestamptz,
               photo_limit smallint, used integer, remaining integer,
               current_section smallint, section_starts_at timestamptz, section_ends_at timestamptz, section_available boolean,
               next_section_starts_at timestamptz, section_count smallint)
language sql security invoker set search_path = ''
as $$ select * from private.api_get_submission_options() $$;

-- get_today_sections: one row per section of today for each of the caller's circles (strict windows only), at the server clock.
-- state: upcoming | open | used (own ready post) | missed | unavailable (the section does not exist in a travel-shortened window).
create function private.get_today_sections_core(p_uid uuid, p_as_of timestamptz)
returns table (circle_id uuid, local_date date, section smallint, section_count smallint, starts_at timestamptz, ends_at timestamptz,
               state text, post_id uuid, post_status text)
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '15s'
as $$
declare r record; v_now timestamptz := coalesce(p_as_of, pg_catalog.clock_timestamp());
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  perform private.lock_active_user(p_uid);                                              -- 1. user
  for r in select m.circle_id as cid from public.circle_memberships m join public.circles c on c.id = m.circle_id
            where m.user_id = p_uid and m.left_at is null and c.deleted_at is null order by m.circle_id loop
    if private.freeze_is_due(r.cid, v_now) then
      perform 1 from public.circles c where c.id = r.cid and c.deleted_at is null for update;   -- 2. circle exclusive
      perform private.ensure_frozen_as_of(r.cid, v_now);
    end if;
    return query
      select r.cid, t.local_date, g.k::smallint, t.photo_limit, coalesce(e.starts_at, b.starts_at), coalesce(e.ends_at, b.ends_at),
             case when p.status = 'ready' then 'used'
                  when e.k is null then 'unavailable'
                  when v_now < e.starts_at then 'upcoming'
                  when v_now < e.ends_at then 'open'
                  else 'missed' end,
             p.id, p.status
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
               state text, post_id uuid, post_status text)
language sql security definer set search_path = ''
as $$ select * from private.get_today_sections_core((select auth.uid()), null) $$;
create function public.get_today_sections()
returns table (circle_id uuid, local_date date, section smallint, section_count smallint, starts_at timestamptz, ends_at timestamptz,
               state text, post_id uuid, post_status text)
language sql volatile security invoker set search_path = ''
as $$ select * from private.api_get_today_sections() $$;

-- ===== 8. capture reminder candidates (service/definer only; no delivery, no permission prompt, no client grants) ===========
-- Rows whose section has ended are marked skipped. One output row per user and 15-minute bucket, with the per-section keys
-- 'capture:' || story || ':' || user || ':' || k (unique per section, so a duplicate send cannot be built from them).
create function private.capture_reminder_candidates(p_as_of timestamptz default pg_catalog.clock_timestamp())
returns table (user_id uuid, bucket_start timestamptz, keys text[], circle_ids uuid[])
language plpgsql security definer set search_path = ''
as $$
begin
  update public.capture_reminders r set status = 'skipped', skip_reason = 'section_ended'
    from public.daily_stories s, public.member_day_windows w
   where r.status = 'pending' and s.id = r.story_id and w.story_id = r.story_id and w.user_id = r.user_id and w.active_opens_at is not null
     and not exists (select 1 from private.section_effective(w.active_opens_at, w.opens_at, w.closes_at, s.photo_limit::integer) e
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
               and not private.in_quiet_hours(np.quiet_hours_start, np.quiet_hours_end, w.tz, p_as_of)) x
     group by x.user_id, x.bucket;
end $$;

-- ===== 9. backfill of windows that are still open and untouched (idempotent, guarded, never fails the migration) ==================
create function private.backfill_strict_windows(p_as_of timestamptz) returns integer
language plpgsql security definer set search_path = ''
as $$
declare v_stories uuid[]; v_users uuid[]; i integer; v_n integer := 0;
begin
  with cand as (
    select w.story_id, w.user_id, (s.local_date + c.active_day_start) at time zone w.tz as a
      from public.member_day_windows w
      join public.daily_stories s on s.id = w.story_id
      cross join public.app_config c
     where w.active_opens_at is null and w.has_window and w.closes_at > p_as_of and s.photo_limit in (1, 4, 6)
       and ((s.local_date + c.active_day_start) at time zone w.tz) < w.closes_at
       and not exists (select 1 from public.daily_posts d where d.story_id = w.story_id and d.user_id = w.user_id and d.status in ('ready', 'pending'))),
  upd as (
    update public.member_day_windows w set active_opens_at = cand.a from cand where w.story_id = cand.story_id and w.user_id = cand.user_id
    returning w.story_id, w.user_id)
  select pg_catalog.array_agg(upd.story_id), pg_catalog.array_agg(upd.user_id) into v_stories, v_users from upd;
  if v_stories is null then return 0; end if;
  for i in 1 .. pg_catalog.cardinality(v_stories) loop
    delete from public.capture_reminders r where r.story_id = v_stories[i] and r.user_id = v_users[i] and r.status in ('pending', 'skipped');   -- sent and claimed rows are never touched
    perform private.insert_section_reminders(v_stories[i], v_users[i], p_as_of);
    v_n := v_n + 1;
  end loop;
  return v_n;
end $$;

do $$
begin
  perform private.backfill_strict_windows(pg_catalog.clock_timestamp());
exception when others then
  raise warning 'strict-section backfill skipped (sqlstate %); existing windows keep the legacy rules', sqlstate;
end $$;

-- ===== 10. grants (re-applied after every create: the default-deny event trigger resets them) ==================================
revoke all on function
  private.section_bounds(timestamptz, timestamptz, integer), private.section_effective(timestamptz, timestamptz, timestamptz, integer),
  private.in_quiet_hours(time, time, text, timestamptz), private.insert_section_reminders(uuid, uuid, timestamptz),
  private.freeze_date(uuid, date, timestamptz),
  private.begin_submission_core(uuid, timestamptz, uuid, uuid, uuid, text, text, integer),
  private.commit_submission_core(uuid, timestamptz, uuid, integer, integer, text),
  private.delete_post_core(uuid, timestamptz, uuid, boolean),
  private.api_get_submission_state(uuid), public.get_submission_state(uuid),
  private.list_my_contributions_core(uuid, timestamptz, date, integer, timestamptz, uuid),
  private.api_list_my_contributions(date, integer, timestamptz, uuid), public.list_my_contributions(date, integer, timestamptz, uuid),
  private.get_submission_options_core(uuid, timestamptz), private.api_get_submission_options(), public.get_submission_options(),
  private.get_today_sections_core(uuid, timestamptz), private.api_get_today_sections(), public.get_today_sections(),
  private.capture_reminder_candidates(timestamptz), private.backfill_strict_windows(timestamptz)
  from public, anon, authenticated, service_role;
grant execute on function
  private.api_get_submission_state(uuid), public.get_submission_state(uuid),
  private.api_list_my_contributions(date, integer, timestamptz, uuid), public.list_my_contributions(date, integer, timestamptz, uuid),
  private.api_get_submission_options(), public.get_submission_options(),
  private.api_get_today_sections(), public.get_today_sections()
  to authenticated;
