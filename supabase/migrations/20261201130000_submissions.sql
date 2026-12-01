-- Migration 5 of 7 (Phase 1C): submissions.
-- daily_posts (one independent record per circle), daily_contributions, the pending/commit pipeline
-- (begin_submission, commit_submission, remove_submission, delete_contribution, get_submission_options), the
-- manifest-stale trigger, and the private `photos` bucket. docs/ARCHITECTURE.md section 5; locks section 9.
--
-- Structure: each operation has a private CORE taking (user, as_of) that is executable by NO client role and is
-- used by tests and jobs, and a private api_* function (allow-listed to authenticated, auth.uid() only,
-- as_of = null so the deadline clock is read AFTER the locks are held) that public invoker wrappers call.
-- Lock order: user -> circle -> story -> member-day window. A circle EXCLUSIVE lock when a freeze is due (the
-- freeze runs), otherwise a circle SHARE lock; a freeze that becomes due after the share lock aborts with 40001
-- (retry) instead of upgrading in place. Story SHARE, then the member-day window row FOR UPDATE.
-- RLS policies on daily_posts / daily_contributions and the Storage policies arrive in migration 6; until then
-- both tables and the bucket are default-deny for every client role.
set local role postgres;

create table public.daily_posts (
  id uuid primary key default gen_random_uuid(),
  circle_id uuid not null references public.circles (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  story_id uuid not null references public.daily_stories (id) on delete cascade,
  local_date date not null,
  slot smallint check (slot between 1 and 6),
  status text not null check (status in ('pending', 'ready', 'deleted', 'expired')),
  request_id uuid not null,
  replaces_post_id uuid references public.daily_posts (id) on delete set null,
  caption text check (caption is null or char_length(caption) between 1 and 500),
  captured_at timestamptz,
  captured_at_source text check (captured_at_source in ('client', 'server')),
  width integer check (width between 1 and 10000),
  height integer check (height between 1 and 10000),
  display_path text not null,
  thumb_path text not null,
  created_at timestamptz not null default clock_timestamp(),
  committed_at timestamptz,
  expires_at timestamptz,
  deleted_at timestamptz,
  unique (user_id, request_id),
  check (status <> 'ready' or (committed_at is not null and width is not null and height is not null
                               and captured_at is not null and slot is not null))
);
create unique index daily_posts_slot_idx on public.daily_posts (circle_id, user_id, local_date, slot)
  where status in ('pending', 'ready') and slot is not null;
create unique index daily_posts_one_pending_replacement_idx on public.daily_posts (replaces_post_id)
  where status = 'pending' and replaces_post_id is not null;
create index daily_posts_story_idx on public.daily_posts (story_id) where status = 'ready';
create index daily_posts_pending_idx on public.daily_posts (expires_at) where status = 'pending';

create table public.daily_contributions (
  circle_id uuid not null references public.circles (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  local_date date not null,
  primary key (circle_id, user_id, local_date)
);

alter table public.daily_posts enable row level security;
alter table public.daily_contributions enable row level security;
revoke all on table public.daily_posts, public.daily_contributions from public, anon, authenticated, service_role;

-- private photos bucket: no public access, bounded size, WebP only (policies: migration 6)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('photos', 'photos', false, 1048576, array['image/webp'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit,
                               allowed_mime_types = excluded.allowed_mime_types;

-- ===== manifest stale flag: set in the SAME transaction as any post deletion (fail closed) ====================
create function private.daily_posts_mark_stale() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.status = 'deleted' and old.status is distinct from 'deleted' then
    update public.daily_stories s set manifest_stale_at = coalesce(s.manifest_stale_at, pg_catalog.clock_timestamp())
     where s.id = new.story_id and s.status in ('finalizing', 'finalized');
  end if;
  return new;
end $$;
create trigger daily_posts_mark_stale after update of status on public.daily_posts
  for each row execute function private.daily_posts_mark_stale();

-- ===== helpers ===================================================================================================
-- Is a freeze due for this circle at this instant? (same predicate as ensure_frozen_as_of; unlocked, read-only)
create function private.freeze_is_due(p_circle uuid, p_as_of timestamptz) returns boolean
language sql stable security invoker set search_path = ''
as $$ select exists (select 1 from public.circles c
                       join public.circle_memberships m on m.circle_id = c.id and m.left_at is null
                       join public.profiles p on p.id = m.user_id
                      where c.id = p_circle and c.deleted_at is null
                        and m.first_eligible_date <= c.frozen_through_date + 1
                        and private.local_date_for(p.timezone, p_as_of) >= c.frozen_through_date + 1) $$;

-- Circle lock for submission operations: EXCLUSIVE (and freeze) when due, otherwise SHARE; never upgrades.
create function private.lock_circle_for_submission(p_circle uuid, p_as_of timestamptz) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if private.freeze_is_due(p_circle, p_as_of) then
    perform 1 from public.circles c where c.id = p_circle and c.deleted_at is null for update;
    if not found then raise exception 'not_authorized' using errcode = '42501'; end if;
    perform private.ensure_frozen_as_of(p_circle, p_as_of);
  else
    perform 1 from public.circles c where c.id = p_circle and c.deleted_at is null for share;
    if not found then raise exception 'not_authorized' using errcode = '42501'; end if;
    if private.freeze_is_due(p_circle, p_as_of) then
      raise exception 'freeze_due_retry' using errcode = '40001';
    end if;
  end if;
end $$;

create function private.post_paths(p_circle uuid, p_date date, p_user uuid, p_post uuid, out display_path text, out thumb_path text)
language sql immutable set search_path = ''
as $$ select p_circle::text || '/' || p_date::text || '/' || p_user::text || '/' || p_post::text || '/display.webp',
              p_circle::text || '/' || p_date::text || '/' || p_user::text || '/' || p_post::text || '/thumb.webp' $$;

-- ===== begin_submission =============================================================================================
create function private.begin_submission_core(p_uid uuid, p_as_of timestamptz, p_circle uuid, p_request uuid, p_replaces uuid)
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
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if p_request is null or p_circle is null then raise exception 'invalid_request' using errcode = '22023'; end if;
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
   where s.circle_id = p_circle and s.status = 'open' and w.has_window and w.opens_at <= v_now and v_now < w.closes_at
   order by s.local_date desc limit 1;
  if v_sid is null then raise exception 'no_open_window' using errcode = 'P0001'; end if;
  select * into v_story from public.daily_stories s where s.id = v_sid for share;       -- 3. story
  select * into v_win from public.member_day_windows w where w.story_id = v_sid and w.user_id = p_uid for update;   -- 4. member-day
  v_now := coalesce(p_as_of, pg_catalog.clock_timestamp());                              -- the deadline is read under the locks
  if not (v_win.opens_at <= v_now and v_now < v_win.closes_at) then raise exception 'no_open_window' using errcode = 'P0001'; end if;

  -- request-time expiry: an expired pending can never hold a slot or capacity
  update public.daily_posts d set status = 'expired'
   where d.circle_id = p_circle and d.user_id = p_uid and d.story_id = v_sid and d.status = 'pending' and d.expires_at <= v_now;

  -- idempotency per (user, request): same circle and target returns the existing row, anything else is a conflict
  select * into v_existing from public.daily_posts d where d.user_id = p_uid and d.request_id = p_request;
  if found then
    if v_existing.circle_id = p_circle and v_existing.replaces_post_id is not distinct from p_replaces then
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
                                    display_path, thumb_path, created_at, expires_at)
      values (v_id, p_circle, p_uid, v_sid, v_story.local_date, v_slot, 'pending', p_request, p_replaces,
              v_paths.display_path, v_paths.thumb_path, v_now, v_now + pg_catalog.make_interval(mins => v_cfg.pending_upload_ttl_minutes))
      returning * into v_row;
  exception when unique_violation then
    raise exception 'replacement_in_progress' using errcode = 'P0001';
  end;
  return query select v_row.id, v_row.status, v_row.local_date, v_row.display_path, v_row.thumb_path, v_row.expires_at;
end $$;

-- ===== commit_submission ============================================================================================
create function private.commit_submission_core(p_uid uuid, p_as_of timestamptz, p_post uuid, p_width integer, p_height integer,
                                               p_captured_at timestamptz, p_caption text)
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
  v_source text;
  v_captured timestamptz;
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
  if not exists (select 1 from public.circle_memberships m where m.circle_id = v_circle and m.user_id = p_uid and m.left_at is null) then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  if v_story.status <> 'open' or not v_win.has_window or not (v_win.opens_at <= v_now and v_now < v_win.closes_at) then
    raise exception 'window_closed' using errcode = 'P0001';
  end if;
  if p_width is null or p_height is null or p_width not between 1 and 10000 or p_height not between 1 and 10000 then
    raise exception 'invalid_dimensions' using errcode = '22023';
  end if;
  if v_caption is not null and pg_catalog.char_length(v_caption) > v_cfg.caption_max_chars then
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

  if p_captured_at is not null and p_captured_at >= v_win.opens_at and p_captured_at <= v_now and p_captured_at < v_win.closes_at then
    v_captured := p_captured_at; v_source := 'client';
  else
    v_captured := v_now; v_source := 'server';                                           -- the commit time is inside the window by the check above
  end if;
  update public.daily_posts d set status = 'ready', slot = v_slot, width = p_width, height = p_height, caption = v_caption,
         captured_at = v_captured, captured_at_source = v_source, committed_at = v_now
   where d.id = p_post;
  insert into public.daily_contributions (circle_id, user_id, local_date) values (v_circle, p_uid, v_post.local_date)
    on conflict do nothing;
  return 'ready';
end $$;

-- ===== remove_submission (before the deadline) and delete_contribution (any time) ===============================
create function private.delete_post_core(p_uid uuid, p_as_of timestamptz, p_post uuid, p_enforce_deadline boolean)
returns void
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '15s'
as $$
declare
  v_now timestamptz;
  v_post public.daily_posts%rowtype;
  v_win public.member_day_windows%rowtype;
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  perform private.lock_active_user(p_uid);                                              -- 1. user (refuses an account being deleted)
  select * into v_post from public.daily_posts d where d.id = p_post and d.user_id = p_uid;
  if not found or v_post.status not in ('ready', 'pending') then raise exception 'not_found' using errcode = 'P0002'; end if;
  perform 1 from public.circles c where c.id = v_post.circle_id and c.deleted_at is null for share;   -- 2. author access ends with the circle
  if not found then raise exception 'not_authorized' using errcode = '42501'; end if;
  perform 1 from public.daily_stories s where s.id = v_post.story_id for share;          -- 3. story
  select * into v_win from public.member_day_windows w where w.story_id = v_post.story_id and w.user_id = p_uid for update;   -- 4. member-day
  v_now := coalesce(p_as_of, pg_catalog.clock_timestamp());
  select * into v_post from public.daily_posts d where d.id = p_post for update;
  if v_post.status not in ('ready', 'pending') then raise exception 'not_found' using errcode = 'P0002'; end if;
  if p_enforce_deadline then
    if not exists (select 1 from public.circle_memberships m where m.circle_id = v_post.circle_id and m.user_id = p_uid and m.left_at is null) then
      raise exception 'not_authorized' using errcode = '42501';
    end if;
    if not (v_now < v_win.closes_at) then raise exception 'window_closed' using errcode = 'P0001'; end if;
  end if;
  update public.daily_posts d set status = 'deleted', deleted_at = v_now, slot = null where d.id = p_post;
  delete from public.daily_contributions c
   where c.circle_id = v_post.circle_id and c.user_id = p_uid and c.local_date = v_post.local_date
     and not exists (select 1 from public.daily_posts d where d.circle_id = v_post.circle_id and d.user_id = p_uid
                        and d.local_date = v_post.local_date and d.status = 'ready');
end $$;

-- ===== get_submission_options: deadlines and remaining capacity per current circle ================================
create function private.get_submission_options_core(p_uid uuid, p_as_of timestamptz)
returns table (circle_id uuid, local_date date, has_window boolean, opens_at timestamptz, closes_at timestamptz,
               photo_limit smallint, used integer, remaining integer)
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
             (select count(*)::integer from public.daily_posts d
               where d.story_id = s.id and d.user_id = p_uid
                 and (d.status = 'ready' or (d.status = 'pending' and d.replaces_post_id is null and d.expires_at > v_now))),
             greatest(0, s.photo_limit - (select count(*)::integer from public.daily_posts d
               where d.story_id = s.id and d.user_id = p_uid
                 and (d.status = 'ready' or (d.status = 'pending' and d.replaces_post_id is null and d.expires_at > v_now))))
        from public.daily_stories s join public.member_day_windows w on w.story_id = s.id and w.user_id = p_uid
       where s.circle_id = r.cid and s.status = 'open' and w.opens_at <= v_now and v_now < w.closes_at
       order by s.local_date desc limit 1;
  end loop;
end $$;

-- ===== client-facing implementations (auth.uid() only; deadline clock read under the locks) =====================
create function private.api_begin_submission(p_circle uuid, p_request uuid, p_replaces uuid default null)
returns table (post_id uuid, status text, local_date date, display_path text, thumb_path text, expires_at timestamptz)
language sql security definer set search_path = ''
as $$ select * from private.begin_submission_core((select auth.uid()), null, p_circle, p_request, p_replaces) $$;
create function private.api_commit_submission(p_post uuid, p_width integer, p_height integer, p_captured_at timestamptz default null, p_caption text default null)
returns text
language sql security definer set search_path = ''
as $$ select private.commit_submission_core((select auth.uid()), null, p_post, p_width, p_height, p_captured_at, p_caption) $$;
create function private.api_remove_submission(p_post uuid) returns void
language sql security definer set search_path = ''
as $$ select private.delete_post_core((select auth.uid()), null, p_post, true) $$;
create function private.api_delete_contribution(p_post uuid) returns void
language sql security definer set search_path = ''
as $$ select private.delete_post_core((select auth.uid()), null, p_post, false) $$;
create function private.api_get_submission_options()
returns table (circle_id uuid, local_date date, has_window boolean, opens_at timestamptz, closes_at timestamptz,
               photo_limit smallint, used integer, remaining integer)
language sql security definer set search_path = ''
as $$ select * from private.get_submission_options_core((select auth.uid()), null) $$;

create function public.begin_submission(p_circle uuid, p_request uuid, p_replaces uuid default null)
returns table (post_id uuid, status text, local_date date, display_path text, thumb_path text, expires_at timestamptz)
language sql security invoker set search_path = ''
as $$ select * from private.api_begin_submission(p_circle, p_request, p_replaces) $$;
create function public.commit_submission(p_post uuid, p_width integer, p_height integer, p_captured_at timestamptz default null, p_caption text default null)
returns text
language sql security invoker set search_path = ''
as $$ select private.api_commit_submission(p_post, p_width, p_height, p_captured_at, p_caption) $$;
create function public.remove_submission(p_post uuid) returns void
language sql security invoker set search_path = ''
as $$ select private.api_remove_submission(p_post) $$;
create function public.delete_contribution(p_post uuid) returns void
language sql security invoker set search_path = ''
as $$ select private.api_delete_contribution(p_post) $$;
create function public.get_submission_options()
returns table (circle_id uuid, local_date date, has_window boolean, opens_at timestamptz, closes_at timestamptz,
               photo_limit smallint, used integer, remaining integer)
language sql security invoker set search_path = ''
as $$ select * from private.api_get_submission_options() $$;

-- ===== grants ========================================================================================================
revoke all on function
  private.daily_posts_mark_stale(), private.freeze_is_due(uuid, timestamptz), private.lock_circle_for_submission(uuid, timestamptz),
  private.post_paths(uuid, date, uuid, uuid),
  private.begin_submission_core(uuid, timestamptz, uuid, uuid, uuid),
  private.commit_submission_core(uuid, timestamptz, uuid, integer, integer, timestamptz, text),
  private.delete_post_core(uuid, timestamptz, uuid, boolean),
  private.get_submission_options_core(uuid, timestamptz),
  private.api_begin_submission(uuid, uuid, uuid), private.api_commit_submission(uuid, integer, integer, timestamptz, text),
  private.api_remove_submission(uuid), private.api_delete_contribution(uuid), private.api_get_submission_options(),
  public.begin_submission(uuid, uuid, uuid), public.commit_submission(uuid, integer, integer, timestamptz, text),
  public.remove_submission(uuid), public.delete_contribution(uuid), public.get_submission_options()
  from public, anon, authenticated, service_role;
grant execute on function
  private.api_begin_submission(uuid, uuid, uuid), private.api_commit_submission(uuid, integer, integer, timestamptz, text),
  private.api_remove_submission(uuid), private.api_delete_contribution(uuid), private.api_get_submission_options(),
  public.begin_submission(uuid, uuid, uuid), public.commit_submission(uuid, integer, integer, timestamptz, text),
  public.remove_submission(uuid), public.delete_contribution(uuid), public.get_submission_options()
  to authenticated;
