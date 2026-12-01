-- Migration 6 of 7 (Phase 1C): access_predicates_and_policies.
-- story_manifests; the viewing predicates (caller from auth.uid() ONLY; a viewer-parameterized variant exists only
-- in private for service-role jobs and is executable by nobody); every remaining RLS policy; Storage policies for
-- the private `photos` bucket. docs/ARCHITECTURE.md section 6, docs/DATABASE_SCHEMA.md matrices.
--
-- Reveal rule (is_story_viewable): a viewer whose account deletion was not requested; current member of a non-deleted circle; story date >= the caller's CURRENT
-- period's first_eligible_date (late joiners and rejoiners never see earlier dates); story finalized with a
-- manifest (non-empty); the caller's reveal row has reveal_at <= the database clock.
-- Contributor profiles: column grants cannot hide timezone or the deletion flag per row, so other users' profiles
-- are NOT readable through the table; get_contributor_profiles() returns only id, display_name and avatar_path
-- for the caller and the contributors to stories the caller may view (deviation from a "limited view": the
-- documented security_invoker view cannot restrict columns per row).
-- Storage policies join the post row (the path is a convention, never trusted alone); DELETE has no client policy.
set local role postgres;

create unique index daily_posts_display_path_idx on public.daily_posts (display_path);
create unique index daily_posts_thumb_path_idx on public.daily_posts (thumb_path);

create table public.story_manifests (
  story_id uuid not null references public.daily_stories (id) on delete cascade,
  revision integer not null check (revision >= 1),
  manifest_version integer not null,
  generator_version text not null,
  manifest jsonb not null,
  created_at timestamptz not null default now(),
  primary key (story_id, revision)
);
alter table public.story_manifests enable row level security;
revoke all on table public.story_manifests from public, anon, authenticated, service_role;

-- ===== predicates ======================================================================================================
-- Core (explicit viewer and instant): used by jobs and tests, executable by no client role.
create function private.story_viewable(p_viewer uuid, p_story uuid, p_as_of timestamptz) returns boolean
language sql stable security definer set search_path = ''
as $$ select exists (
         select 1
           from public.daily_stories s
           join public.circles c on c.id = s.circle_id and c.deleted_at is null
           join public.profiles v on v.id = p_viewer and v.deletion_requested_at is null   -- a viewer being deleted sees nothing
           join public.circle_memberships m on m.circle_id = s.circle_id and m.user_id = p_viewer and m.left_at is null
           join public.story_member_reveals r on r.story_id = s.id and r.user_id = p_viewer
          where s.id = p_story
            and s.local_date >= m.first_eligible_date
            and s.status = 'finalized' and s.current_revision >= 1
            and r.reveal_at <= p_as_of) $$;

create function private.is_story_viewable(p_story uuid) returns boolean
language sql stable security definer set search_path = ''
as $$ select private.story_viewable((select auth.uid()), p_story, pg_catalog.clock_timestamp()) $$;

-- Author-access conditions: the caller authored the post, it is not deleted, its circle is not deleted and the
-- author's account deletion has not been requested. Former members keep this access (it ends with circle or account deletion).
create function private.is_author_accessible(p_post uuid) returns boolean
language sql stable security definer set search_path = ''
as $$ select exists (select 1 from public.daily_posts d
                       join public.circles c on c.id = d.circle_id and c.deleted_at is null
                       join public.profiles p on p.id = d.user_id and p.deletion_requested_at is null
                      where d.id = p_post and d.user_id = (select auth.uid()) and d.status <> 'deleted') $$;

-- Self, or a contributor (ready post) to a story the caller can view.
create function private.can_see_contributor(p_user uuid) returns boolean
language sql stable security definer set search_path = ''
as $$ select p_user = (select auth.uid())
          or exists (select 1 from public.daily_posts d
                      where d.user_id = p_user and d.status = 'ready' and private.is_story_viewable(d.story_id)) $$;

-- The caller's current period start for a circle (null when not a current member).
create function private.member_first_eligible(p_circle uuid) returns date
language sql stable security definer set search_path = ''
as $$ select m.first_eligible_date from public.circle_memberships m join public.circles c on c.id = m.circle_id
       where m.circle_id = p_circle and m.user_id = (select auth.uid()) and m.left_at is null and c.deleted_at is null $$;

-- A manifest is served only for a viewable story, for the CURRENT revision, and never while flagged stale.
create function private.is_manifest_servable(p_story uuid, p_revision integer) returns boolean
language sql stable security definer set search_path = ''
as $$ select private.is_story_viewable(p_story)
          and exists (select 1 from public.daily_stories s where s.id = p_story and s.current_revision = p_revision and s.manifest_stale_at is null) $$;

-- Storage: may the caller read this object? (author, or a ready post in a viewable story)
create function private.can_read_photo(p_name text) returns boolean
language sql stable security definer set search_path = ''
as $$ select exists (select 1 from public.daily_posts d
                      where (d.display_path = p_name or d.thumb_path = p_name)
                        and ((d.user_id = (select auth.uid()) and private.is_author_accessible(d.id))
                             or (d.status = 'ready' and private.is_story_viewable(d.story_id)))) $$;

-- Storage: may the caller write (insert or overwrite) this object? Matching PENDING, unexpired post of the caller,
-- window open on the server clock, current membership, circle alive, account not being deleted.
create function private.can_write_photo(p_name text) returns boolean
language sql stable security definer set search_path = ''
as $$ select exists (select 1 from public.daily_posts d
                       join public.member_day_windows w on w.story_id = d.story_id and w.user_id = d.user_id
                       join public.circles c on c.id = d.circle_id and c.deleted_at is null
                       join public.profiles p on p.id = d.user_id and p.deletion_requested_at is null
                      where d.user_id = (select auth.uid()) and d.status = 'pending'
                        and (d.display_path = p_name or d.thumb_path = p_name)
                        and d.expires_at > pg_catalog.clock_timestamp()
                        and w.has_window and w.opens_at <= pg_catalog.clock_timestamp() and pg_catalog.clock_timestamp() < w.closes_at
                        and exists (select 1 from public.circle_memberships m where m.circle_id = d.circle_id and m.user_id = d.user_id and m.left_at is null
                                       and m.first_eligible_date <= d.local_date)) $$;

-- Contributor profiles RPC (id, name, avatar only)
create function private.api_contributor_profiles() returns table (id uuid, display_name text, avatar_path text)
language sql stable security definer set search_path = ''
as $$ select p.id, p.display_name, p.avatar_path from public.profiles p where private.can_see_contributor(p.id) $$;
create function public.get_contributor_profiles() returns table (id uuid, display_name text, avatar_path text)
language sql stable security invoker set search_path = ''
as $$ select * from private.api_contributor_profiles() $$;

-- ===== table policies ==================================================================================================
grant select (id, circle_id, local_date, status, photo_limit, finalized_at, current_revision) on table public.daily_stories to authenticated;
create policy stories_viewable_read on public.daily_stories for select to authenticated
  using ((select private.is_story_viewable(id)));

grant select (id, circle_id, user_id, story_id, local_date, slot, status, replaces_post_id, caption, captured_at, captured_at_source,
              width, height, display_path, thumb_path, created_at, committed_at, expires_at)
  on table public.daily_posts to authenticated;
create policy posts_read on public.daily_posts for select to authenticated
  using ((user_id = (select auth.uid()) and (select private.is_author_accessible(id)))
         or (status = 'ready' and (select private.is_story_viewable(story_id))));

grant select on table public.daily_contributions to authenticated;
create policy contributions_member_read on public.daily_contributions for select to authenticated
  using (local_date >= (select private.member_first_eligible(circle_id)));

grant select (story_id, revision, manifest_version, generator_version, manifest, created_at) on table public.story_manifests to authenticated;
create policy manifests_servable_read on public.story_manifests for select to authenticated
  using ((select private.is_manifest_servable(story_id, revision)));

-- ===== Storage policies (bucket photos; DELETE is service-role only: no client policy) ========================
create policy photos_read on storage.objects for select to authenticated
  using (bucket_id = 'photos' and (select private.can_read_photo(name)));
create policy photos_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'photos' and (select private.can_write_photo(name)));
create policy photos_update on storage.objects for update to authenticated
  using (bucket_id = 'photos' and (select private.can_write_photo(name)))
  with check (bucket_id = 'photos' and (select private.can_write_photo(name)));

-- ===== grants ==============================================================================================================
revoke all on function
  private.story_viewable(uuid, uuid, timestamptz), private.is_story_viewable(uuid), private.is_author_accessible(uuid),
  private.can_see_contributor(uuid), private.member_first_eligible(uuid), private.is_manifest_servable(uuid, integer),
  private.can_read_photo(text), private.can_write_photo(text), private.api_contributor_profiles(), public.get_contributor_profiles()
  from public, anon, authenticated, service_role;
grant execute on function
  private.is_story_viewable(uuid), private.is_author_accessible(uuid), private.can_see_contributor(uuid),
  private.member_first_eligible(uuid), private.is_manifest_servable(uuid, integer),
  private.can_read_photo(text), private.can_write_photo(text), private.api_contributor_profiles(), public.get_contributor_profiles()
  to authenticated;

-- ===== corrective (security review of migrations 4-6): a rejoiner must not write into a gap date ==============
-- begin/commit/options now require local_date >= the CURRENT period's first_eligible_date (can_write_photo above does too).
create or replace function private.begin_submission_core(p_uid uuid, p_as_of timestamptz, p_circle uuid, p_request uuid, p_replaces uuid)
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
    join public.circle_memberships cm on cm.circle_id = s.circle_id and cm.user_id = p_uid and cm.left_at is null
                                     and s.local_date >= cm.first_eligible_date          -- current period only (no gap dates)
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

create or replace function private.commit_submission_core(p_uid uuid, p_as_of timestamptz, p_post uuid, p_width integer, p_height integer,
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

create or replace function private.get_submission_options_core(p_uid uuid, p_as_of timestamptz)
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
       where s.circle_id = r.cid and s.status = 'open'
         and s.local_date >= (select m.first_eligible_date from public.circle_memberships m where m.circle_id = r.cid and m.user_id = p_uid and m.left_at is null)
         and w.opens_at <= v_now and v_now < w.closes_at
       order by s.local_date desc limit 1;
  end loop;
end $$;

revoke all on function private.begin_submission_core(uuid, timestamptz, uuid, uuid, uuid),
  private.commit_submission_core(uuid, timestamptz, uuid, integer, integer, timestamptz, text),
  private.get_submission_options_core(uuid, timestamptz) from public, anon, authenticated, service_role;
