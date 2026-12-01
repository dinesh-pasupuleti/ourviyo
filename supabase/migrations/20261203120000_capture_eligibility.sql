-- Migration 18 (Phase 4): capture eligibility. docs/PHASE4_PLAN.md section 0 (decision 7) and 0.1 items 2 and 3; PRD D4.
-- A gallery photo must have been taken TODAY, meaning inside the destination circle's frozen member-day window
-- (opens_at <= t < closes_at, and not in the future beyond a 2-minute skew). Old, future, missing, invalid or ambiguous
-- capture times are REJECTED with a specific error and never clamped. A camera capture uses the server clock read under the
-- locks. Validation runs in begin_submission, before any pending row exists or any slot is used; the validated instant and its
-- source are stored on the pending row and commit_submission no longer takes a client time.
-- Client-reported times (EXIF, offsets) are not tamper-proof: a user who edits metadata or declares capture_source = 'camera'
-- passes this check. It is a best-effort eligibility gate, not proof of authenticity (docs/ARCHITECTURE.md section 5).
-- Zone-less library times resolve in the window's FROZEN zone (member_day_windows.tz), so a traveller whose zone froze
-- before the trip resolves by the old zone; an explicit offset is always preferred. DST: a local time that does not exist
-- (gap) or exists twice (fold) in that zone is refused as capture_time_ambiguous.
-- The zone-less local time arrives as TEXT in exactly the shape YYYY-MM-DD[T ]HH:MI:SS[.ffffff] (no zone suffix, no keywords such as
-- now or today): a typed timestamp parameter would let PostgREST and Postgres accept words, zone suffixes (silently dropped) and other formats.
-- Also adds list_my_contributions (own ready posts, older days) and get_submission_state (reconcile an ambiguous response).
set local role postgres;

-- ===== 1. captured_at_source values =====================================================================================
do $$
declare r record;
begin
  for r in select c.conname from pg_catalog.pg_constraint c
            where c.conrelid = 'public.daily_posts'::regclass and c.contype = 'c' and pg_catalog.pg_get_constraintdef(c.oid) like '%captured_at_source%' loop
    execute pg_catalog.format('alter table public.daily_posts drop constraint %I', r.conname);
  end loop;
end $$;
alter table public.daily_posts add constraint daily_posts_captured_at_source_check
  check (captured_at_source in ('client', 'server', 'camera_server', 'library_exif_offset', 'library_exif_local'));

-- ===== 2. drop the old overloads (PostgREST must never see two) ============================================================
drop function public.begin_submission(uuid, uuid, uuid);
drop function private.api_begin_submission(uuid, uuid, uuid);
drop function private.begin_submission_core(uuid, timestamptz, uuid, uuid, uuid);
drop function public.commit_submission(uuid, integer, integer, timestamptz, text);
drop function private.api_commit_submission(uuid, integer, integer, timestamptz, text);
drop function private.commit_submission_core(uuid, timestamptz, uuid, integer, integer, timestamptz, text);

-- ===== 3. begin_submission ================================================================================================
-- The new arguments have defaults so a camera begin is the same call as before.
create function private.begin_submission_core(p_uid uuid, p_as_of timestamptz, p_circle uuid, p_request uuid, p_replaces uuid,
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
  v_now := coalesce(p_as_of, pg_catalog.clock_timestamp());                              -- the deadline is read under the locks
  if not (v_win.opens_at <= v_now and v_now < v_win.closes_at) then raise exception 'no_open_window' using errcode = 'P0001'; end if;

  -- ===== capture eligibility: validated before anything is written =====
  if p_source = 'camera' then
    v_captured := v_now; v_csource := 'camera_server';                                   -- declared timestamps are ignored
  else
    if p_local is null then
      raise exception 'capture_time_missing' using errcode = '22023';
    end if;
    -- exactly YYYY-MM-DD[T ]HH:MI:SS[.f{1,6}]: no zone suffix, no keywords (now, today, epoch ...), no other format
    if p_local !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}[T ][0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?$' then raise exception 'capture_time_invalid' using errcode = '22023'; end if;
    begin
      v_local := p_local::timestamp;
      -- the cast normalizes impossible values (hour 24 becomes the next day); refuse anything that did not round-trip
      if pg_catalog.to_char(v_local, 'YYYY-MM-DD HH24:MI:SS') <> pg_catalog.replace(pg_catalog.substr(p_local, 1, 19), 'T', ' ') then
        raise exception 'capture_time_invalid' using errcode = '22023';
      end if;
      if p_offset is not null then
        if p_offset not between -840 and 840 or p_offset % 15 <> 0 then raise exception 'capture_time_invalid' using errcode = '22023'; end if;
        v_captured := (v_local at time zone 'UTC') - pg_catalog.make_interval(mins => p_offset);
        v_csource := 'library_exif_offset';
      else
        -- resolve in the window's frozen zone. The real instant lies within 14 hours of the local time read as UTC, so sample the
        -- zone's offsets hourly across +-16 h and keep only the candidates that convert back to the same local time:
        -- 0 = the local time does not exist (DST gap), 2 = it exists twice (fold), 1 = unambiguous.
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
    if v_captured > v_now + interval '2 minutes' then raise exception 'capture_in_future' using errcode = 'P0001'; end if;
    if v_captured < v_win.opens_at or v_captured >= v_win.closes_at then raise exception 'capture_outside_window' using errcode = 'P0001'; end if;
  end if;

  -- request-time expiry: an expired pending can never hold a slot or capacity
  update public.daily_posts d set status = 'expired'
   where d.circle_id = p_circle and d.user_id = p_uid and d.story_id = v_sid and d.status = 'pending' and d.expires_at <= v_now;

  -- idempotency per (user, request): same circle, target and capture returns the existing row, anything else is a conflict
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

  select * into v_paths from private.post_paths(p_circle, v_story.local_date, p_uid, v_id);
  begin
    insert into public.daily_posts (id, circle_id, user_id, story_id, local_date, slot, status, request_id, replaces_post_id,
                                    display_path, thumb_path, created_at, expires_at, captured_at, captured_at_source)
      values (v_id, p_circle, p_uid, v_sid, v_story.local_date, v_slot, 'pending', p_request, p_replaces,
              v_paths.display_path, v_paths.thumb_path, v_now, v_now + pg_catalog.make_interval(mins => v_cfg.pending_upload_ttl_minutes),
              v_captured, v_csource)
      returning * into v_row;
  exception when unique_violation then
    raise exception 'replacement_in_progress' using errcode = 'P0001';
  end;
  return query select v_row.id, v_row.status, v_row.local_date, v_row.display_path, v_row.thumb_path, v_row.expires_at;
end $$;

create function private.api_begin_submission(p_circle uuid, p_request uuid, p_replaces uuid default null, p_source text default 'camera',
                                             p_local text default null, p_offset integer default null)
returns table (post_id uuid, status text, local_date date, display_path text, thumb_path text, expires_at timestamptz)
language sql security definer set search_path = ''
as $$ select * from private.begin_submission_core((select auth.uid()), null, p_circle, p_request, p_replaces, p_source, p_local, p_offset) $$;

create function public.begin_submission(p_circle uuid, p_request uuid, p_replaces uuid default null, p_capture_source text default 'camera',
                                        p_captured_local text default null, p_captured_offset_minutes integer default null)
returns table (post_id uuid, status text, local_date date, display_path text, thumb_path text, expires_at timestamptz)
language sql security invoker set search_path = ''
as $$ select * from private.api_begin_submission(p_circle, p_request, p_replaces, p_capture_source, p_captured_local, p_captured_offset_minutes) $$;

-- ===== 4. commit_submission: no client time =================================================================================
create function private.commit_submission_core(p_uid uuid, p_as_of timestamptz, p_post uuid, p_width integer, p_height integer, p_caption text)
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
    update public.daily_posts d set status = 'deleted', deleted_at = v_now, slot = null where d.id = v_target.id;   -- frees the slot; trigger flags the manifest
  end if;

  -- the capture time and its source were validated and stored at begin; a pending row from before migration 18 has none
  update public.daily_posts d set status = 'ready', slot = v_slot, width = p_width, height = p_height, caption = v_caption,
         captured_at = coalesce(v_post.captured_at, v_now), captured_at_source = coalesce(v_post.captured_at_source, 'server'), committed_at = v_now
   where d.id = p_post;
  insert into public.daily_contributions (circle_id, user_id, local_date) values (v_circle, p_uid, v_post.local_date)
    on conflict do nothing;
  return 'ready';
end $$;

create function private.api_commit_submission(p_post uuid, p_width integer, p_height integer, p_caption text default null)
returns text
language sql security definer set search_path = ''
as $$ select private.commit_submission_core((select auth.uid()), null, p_post, p_width, p_height, p_caption) $$;
create function public.commit_submission(p_post uuid, p_width integer, p_height integer, p_caption text default null)
returns text
language sql security invoker set search_path = ''
as $$ select private.api_commit_submission(p_post, p_width, p_height, p_caption) $$;

-- ===== 5. get_submission_state: reconcile an ambiguous begin or commit response =============================================
create function private.api_get_submission_state(p_request uuid)
returns table (post_id uuid, status text, local_date date, expires_at timestamptz, captured_at_source text)
language sql stable security definer set search_path = ''
as $$ select d.id, d.status, d.local_date, d.expires_at, d.captured_at_source
        from public.daily_posts d join public.profiles p on p.id = d.user_id and p.deletion_requested_at is null
       where d.user_id = (select auth.uid()) and d.request_id = p_request $$;
create function public.get_submission_state(p_request uuid)
returns table (post_id uuid, status text, local_date date, expires_at timestamptz, captured_at_source text)
language sql stable security invoker set search_path = ''
as $$ select * from private.api_get_submission_state(p_request) $$;

-- ===== 6. list_my_contributions: own ready posts, any day ====================================================================
-- Keyset: (local_date, committed_at, id) descending; pass the last row's three values together as p_before_date, p_before_committed
-- and p_before_id (all three or none, else invalid_request). The id is the final tie-break, so rows that share a commit time are never skipped.
-- circle_name is returned only while the caller is a CURRENT member (null for a former or removed member).
-- Accessibility = the author-accessible conditions (circle alive, account not being deleted), so former and removed members
-- still see their own retained posts and soft-deleted circles show nothing.
create function private.list_my_contributions_core(p_uid uuid, p_as_of timestamptz, p_before_date date, p_limit integer, p_before_committed timestamptz, p_before_id uuid)
returns table (post_id uuid, circle_id uuid, circle_name text, local_date date, slot smallint, caption text, width integer, height integer,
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
    select d.id, d.circle_id, case when cm.user_id is not null then c.name end, d.local_date, d.slot, d.caption, d.width, d.height, d.captured_at, d.committed_at,
           (cm.user_id is not null and w.closes_at is not null and v_now < w.closes_at) as can_remove,
           (cm.user_id is not null and s.status = 'open' and coalesce(w.has_window, false) and w.opens_at <= v_now and v_now < w.closes_at
            and d.local_date >= cm.first_eligible_date) as can_replace
      from public.daily_posts d
      join public.circles c on c.id = d.circle_id and c.deleted_at is null
      join public.profiles pr on pr.id = d.user_id and pr.deletion_requested_at is null
      join public.daily_stories s on s.id = d.story_id
      left join public.member_day_windows w on w.story_id = d.story_id and w.user_id = d.user_id
      left join public.circle_memberships cm on cm.circle_id = d.circle_id and cm.user_id = d.user_id and cm.left_at is null
     where d.user_id = p_uid and d.status = 'ready'
       and (p_before_date is null or (d.local_date, d.committed_at, d.id) < (p_before_date, p_before_committed, p_before_id))
     order by d.local_date desc, d.committed_at desc, d.id desc
     limit least(greatest(coalesce(p_limit, 30), 1), 50);
end $$;
create function private.api_list_my_contributions(p_before_date date, p_limit integer, p_before_committed timestamptz, p_before_id uuid)
returns table (post_id uuid, circle_id uuid, circle_name text, local_date date, slot smallint, caption text, width integer, height integer,
               captured_at timestamptz, committed_at timestamptz, can_remove boolean, can_replace boolean)
language sql stable security definer set search_path = ''
as $$ select * from private.list_my_contributions_core((select auth.uid()), null, p_before_date, p_limit, p_before_committed, p_before_id) $$;
create function public.list_my_contributions(p_before_date date default null, p_limit integer default 30, p_before_committed timestamptz default null, p_before_id uuid default null)
returns table (post_id uuid, circle_id uuid, circle_name text, local_date date, slot smallint, caption text, width integer, height integer,
               captured_at timestamptz, committed_at timestamptz, can_remove boolean, can_replace boolean)
language sql stable security invoker set search_path = ''
as $$ select * from private.api_list_my_contributions(p_before_date, p_limit, p_before_committed, p_before_id) $$;

-- ===== 7. grants (re-applied after every create: the default-deny event trigger resets them) ===============================
revoke all on function
  private.begin_submission_core(uuid, timestamptz, uuid, uuid, uuid, text, text, integer),
  private.api_begin_submission(uuid, uuid, uuid, text, text, integer),
  public.begin_submission(uuid, uuid, uuid, text, text, integer),
  private.commit_submission_core(uuid, timestamptz, uuid, integer, integer, text),
  private.api_commit_submission(uuid, integer, integer, text), public.commit_submission(uuid, integer, integer, text),
  private.api_get_submission_state(uuid), public.get_submission_state(uuid),
  private.list_my_contributions_core(uuid, timestamptz, date, integer, timestamptz, uuid),
  private.api_list_my_contributions(date, integer, timestamptz, uuid), public.list_my_contributions(date, integer, timestamptz, uuid)
  from public, anon, authenticated, service_role;
grant execute on function
  private.api_begin_submission(uuid, uuid, uuid, text, text, integer), public.begin_submission(uuid, uuid, uuid, text, text, integer),
  private.api_commit_submission(uuid, integer, integer, text), public.commit_submission(uuid, integer, integer, text),
  private.api_get_submission_state(uuid), public.get_submission_state(uuid),
  private.api_list_my_contributions(date, integer, timestamptz, uuid), public.list_my_contributions(date, integer, timestamptz, uuid)
  to authenticated;
