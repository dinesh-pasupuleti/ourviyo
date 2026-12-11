-- Migration 23 (Phase 5, stage 5.2): read API for highlights and memories, and image authorization after reveal.
-- docs/PHASE5_PLAN.md sections 2.5, 2.6 and 3. Every function takes the actor from auth.uid() (public invoker wrapper ->
-- private definer api_* -> core with an explicit user and instant used only by tests and the wrapper). No viewer, user or time
-- parameter is accepted from a client.
--   * get_story(story): one uniform 'not_available' unless private.story_viewable(caller, story, now) (finalized, non-empty,
--     the caller's reveal reached, current membership from the first eligible date, circle alive, caller not being deleted).
--     Returns meta, the CURRENT manifest only when not stale (fail closed), the ready posts (id, author, size, caption,
--     chapter, order) and contributor display names. Authors whose account deletion was requested are excluded at once.
--   * list_memories(circle?, before_date?, before_story?, limit): viewable stories newest first, keyset (local_date, id).
--   * list_memory_months(circle?): month and count of viewable stories (date navigation).
--   * get_highlight_status(): per current circle: the newest story revealed less than 24 hours ago ('ready'), or a story whose
--     collection has ended and whose reveal is still ahead ('arriving': the caller's own reveal time and who contributed, which
--     D6 already allows; no counts of photos, no captions, no images).
--   * authorize_image_access: ready posts of OTHER members are authorized when the story is viewable by the caller now.
--     Everything else is unchanged (own posts, limits, silent skip, server-derived paths, authors being deleted excluded).
set local role postgres;

-- ===== shared predicate pieces ===============================================================================================
-- Ready posts that may be shown in a viewable story: authors whose account deletion was requested are excluded immediately.
create function private.story_visible_posts(p_story uuid)
returns table (post_id uuid, user_id uuid, width integer, height integer, caption text, chapter smallint, ord integer)
language sql stable security definer set search_path = ''
as $$
  select d.id, d.user_id, d.width, d.height, d.caption, i.chapter, i.ord
    from private.story_items_v1(p_story) i
    join public.daily_posts d on d.id = i.post_id and d.status = 'ready'
    join public.profiles pr on pr.id = d.user_id and pr.deletion_requested_at is null $$;

-- ===== get_story =============================================================================================================
create function private.get_story_core(p_uid uuid, p_as_of timestamptz, p_story uuid) returns jsonb
language plpgsql stable security definer set search_path = '' set statement_timeout = '8s'
as $$
declare v_s public.daily_stories%rowtype; v_circle text; v_manifest jsonb; v_reveal timestamptz; v_posts jsonb; v_people jsonb;
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if p_story is null or not private.story_viewable(p_uid, p_story, p_as_of) then
    raise exception 'not_available' using errcode = 'P0002';                             -- one answer for missing, early and forbidden
  end if;
  select * into v_s from public.daily_stories s where s.id = p_story;
  select c.name into v_circle from public.circles c where c.id = v_s.circle_id;
  select r.reveal_at into v_reveal from public.story_member_reveals r where r.story_id = p_story and r.user_id = p_uid;
  if v_s.manifest_stale_at is null then                                                   -- never serve a stale manifest
    select m.manifest into v_manifest from public.story_manifests m where m.story_id = p_story and m.revision = v_s.current_revision;
  end if;
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'id', p.post_id, 'user_id', p.user_id, 'width', p.width, 'height', p.height, 'caption', p.caption,
           'chapter', case p.chapter when 1 then 'morning' when 2 then 'afternoon' when 3 then 'evening' else 'night' end,
           'order', p.ord) order by p.ord), '[]'::jsonb)
    into v_posts from private.story_visible_posts(p_story) p;
  if v_posts = '[]'::jsonb then raise exception 'not_available' using errcode = 'P0002'; end if;   -- nothing visible: same as no story (review L1)
  -- a manifest must list exactly the visible photos; otherwise it is withheld and the collage is used (review L1)
  if v_manifest is not null and (select pg_catalog.array_agg(x order by x) from pg_catalog.jsonb_array_elements_text(v_manifest -> 'collage' -> 'order') x)
                             is distinct from (select pg_catalog.array_agg(e ->> 'id' order by e ->> 'id') from pg_catalog.jsonb_array_elements(v_posts) e) then
    v_manifest := null;
  end if;
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('user_id', pr.id, 'display_name', pr.display_name) order by pr.id), '[]'::jsonb)
    into v_people
    from public.profiles pr
   where pr.id in (select p.user_id from private.story_visible_posts(p_story) p);
  return pg_catalog.jsonb_build_object(
    'story_id', v_s.id, 'circle_id', v_s.circle_id, 'circle_name', v_circle, 'local_date', v_s.local_date,
    'revision', v_s.current_revision, 'updating', v_s.manifest_stale_at is not null or v_manifest is null,
    'reveal_at', v_reveal, 'manifest', v_manifest, 'posts', v_posts, 'contributors', v_people);
end $$;
create function private.api_get_story(p_story uuid) returns jsonb
language sql stable security definer set search_path = ''
as $$ select private.get_story_core((select auth.uid()), pg_catalog.clock_timestamp(), p_story) $$;
create function public.get_story(p_story uuid) returns jsonb
language sql stable security invoker set search_path = ''
as $$ select private.api_get_story(p_story) $$;

-- ===== list_memories =========================================================================================================
create function private.list_memories_core(p_uid uuid, p_as_of timestamptz, p_circle uuid, p_before_date date, p_before_story uuid, p_limit integer)
returns table (story_id uuid, circle_id uuid, circle_name text, local_date date, photo_count integer, contributor_count integer,
               cover_post_id uuid, reveal_at timestamptz, is_new boolean, updating boolean)
language plpgsql stable security definer set search_path = '' set statement_timeout = '8s'
as $$
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if (p_before_date is null) <> (p_before_story is null) or p_limit is null or p_limit < 1 or p_limit > 50 then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  return query
    select z.id, z.circle_id, z.name, z.local_date, agg.n, agg.people, agg.cover, z.reveal_at, z.reveal_at > p_as_of - interval '24 hours', z.stale
      from (select s.id, s.circle_id, c.name, s.local_date, r.reveal_at, s.manifest_stale_at is not null as stale
              from public.daily_stories s
              join public.circles c on c.id = s.circle_id and c.deleted_at is null
              join public.circle_memberships m on m.circle_id = s.circle_id and m.user_id = p_uid and m.left_at is null
              join public.story_member_reveals r on r.story_id = s.id and r.user_id = p_uid
             where s.status = 'finalized' and s.current_revision >= 1 and s.local_date >= m.first_eligible_date and r.reveal_at <= p_as_of
               and (p_circle is null or s.circle_id = p_circle)
               and (p_before_date is null or (s.local_date, s.id) < (p_before_date, p_before_story))
               and exists (select 1 from public.daily_posts d join public.profiles ap on ap.id = d.user_id and ap.deletion_requested_at is null
                            where d.story_id = s.id and d.status = 'ready')                   -- cheap, indexed (review L4)
               and private.story_viewable(p_uid, s.id, p_as_of)                             -- the single predicate, as the final word
             order by s.local_date desc, s.id desc
             limit p_limit) z
      cross join lateral (select pg_catalog.count(*)::integer as n, pg_catalog.count(distinct v.user_id)::integer as people,
                                 (pg_catalog.array_agg(v.post_id order by v.ord))[1] as cover          -- first available photo (P5-D4)
                            from private.story_visible_posts(z.id) v) agg
     order by z.local_date desc, z.id desc;
end $$;
create function private.api_list_memories(p_circle uuid, p_before_date date, p_before_story uuid, p_limit integer)
returns table (story_id uuid, circle_id uuid, circle_name text, local_date date, photo_count integer, contributor_count integer,
               cover_post_id uuid, reveal_at timestamptz, is_new boolean, updating boolean)
language sql stable security definer set search_path = ''
as $$ select * from private.list_memories_core((select auth.uid()), pg_catalog.clock_timestamp(), p_circle, p_before_date, p_before_story, p_limit) $$;
create function public.list_memories(p_circle uuid default null, p_before_date date default null, p_before_story uuid default null, p_limit integer default 30)
returns table (story_id uuid, circle_id uuid, circle_name text, local_date date, photo_count integer, contributor_count integer,
               cover_post_id uuid, reveal_at timestamptz, is_new boolean, updating boolean)
language sql stable security invoker set search_path = ''
as $$ select * from private.api_list_memories(p_circle, p_before_date, p_before_story, p_limit) $$;

-- ===== list_memory_months ====================================================================================================
create function private.list_memory_months_core(p_uid uuid, p_as_of timestamptz, p_circle uuid)
returns table (month date, stories integer)
language plpgsql stable security definer set search_path = '' set statement_timeout = '8s'
as $$
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  return query
    select pg_catalog.date_trunc('month', s.local_date)::date, pg_catalog.count(*)::integer
      from public.daily_stories s
      join public.circles c on c.id = s.circle_id and c.deleted_at is null
      join public.circle_memberships m on m.circle_id = s.circle_id and m.user_id = p_uid and m.left_at is null
      join public.story_member_reveals r on r.story_id = s.id and r.user_id = p_uid
     where s.status = 'finalized' and s.current_revision >= 1 and s.local_date >= m.first_eligible_date and r.reveal_at <= p_as_of
       and (p_circle is null or s.circle_id = p_circle)
       and exists (select 1 from public.daily_posts d join public.profiles ap on ap.id = d.user_id and ap.deletion_requested_at is null
                    where d.story_id = s.id and d.status = 'ready')
       and private.story_viewable(p_uid, s.id, p_as_of)
     group by 1 order by 1 desc;
end $$;
create function private.api_list_memory_months(p_circle uuid) returns table (month date, stories integer)
language sql stable security definer set search_path = ''
as $$ select * from private.list_memory_months_core((select auth.uid()), pg_catalog.clock_timestamp(), p_circle) $$;
create function public.list_memory_months(p_circle uuid default null) returns table (month date, stories integer)
language sql stable security invoker set search_path = ''
as $$ select * from private.api_list_memory_months(p_circle) $$;

-- ===== get_highlight_status ==================================================================================================
create function private.get_highlight_status_core(p_uid uuid, p_as_of timestamptz)
returns table (circle_id uuid, state text, story_id uuid, local_date date, reveal_at timestamptz, cover_post_id uuid, contributor_ids uuid[])
language plpgsql stable security definer set search_path = '' set statement_timeout = '8s'
as $$
declare r record; v record;
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if not exists (select 1 from public.profiles p where p.id = p_uid and p.deletion_requested_at is null) then return; end if;
  for r in select m.circle_id as cid, m.first_eligible_date as fed
             from public.circle_memberships m join public.circles c on c.id = m.circle_id and c.deleted_at is null
            where m.user_id = p_uid and m.left_at is null order by m.circle_id loop
    -- ready: the newest viewable story revealed to this viewer less than 24 hours ago
    select s.id, s.local_date, rv.reveal_at into v
      from public.daily_stories s join public.story_member_reveals rv on rv.story_id = s.id and rv.user_id = p_uid
     where s.circle_id = r.cid and s.status = 'finalized' and rv.reveal_at <= p_as_of and rv.reveal_at > p_as_of - interval '24 hours'
       and private.story_viewable(p_uid, s.id, p_as_of) and exists (select 1 from private.story_visible_posts(s.id))
     order by s.local_date desc limit 1;
    if found then
      circle_id := r.cid; state := 'ready'; story_id := v.id; local_date := v.local_date; reveal_at := v.reveal_at;
      cover_post_id := (select x.post_id from private.story_visible_posts(v.id) x order by x.ord limit 1);
      contributor_ids := null;
      return next;                                       -- a circle may show both: yesterday's highlight and today's arriving one (review L6)
    end if;
    -- arriving: collection ended (past F), reveal still ahead for this viewer, at least one contribution (who, not what: D6)
    select s.id, s.local_date, rv.reveal_at into v
      from public.daily_stories s join public.story_member_reveals rv on rv.story_id = s.id and rv.user_id = p_uid
     where s.circle_id = r.cid and s.local_date >= r.fed and s.status in ('open', 'finalized') and s.finalize_after <= p_as_of
       and rv.reveal_at > p_as_of
       and exists (select 1 from public.daily_contributions dc join public.profiles ap on ap.id = dc.user_id and ap.deletion_requested_at is null
                    where dc.circle_id = s.circle_id and dc.local_date = s.local_date)
     order by s.local_date desc limit 1;
    if found then
      circle_id := r.cid; state := 'arriving'; story_id := null; local_date := v.local_date; reveal_at := v.reveal_at; cover_post_id := null;
      contributor_ids := (select pg_catalog.array_agg(dc.user_id order by dc.user_id) from public.daily_contributions dc
                           join public.profiles ap on ap.id = dc.user_id and ap.deletion_requested_at is null       -- review L2
                           where dc.circle_id = r.cid and dc.local_date = v.local_date);
      return next;
    end if;
  end loop;
end $$;
create function private.api_get_highlight_status()
returns table (circle_id uuid, state text, story_id uuid, local_date date, reveal_at timestamptz, cover_post_id uuid, contributor_ids uuid[])
language sql stable security definer set search_path = ''
as $$ select * from private.get_highlight_status_core((select auth.uid()), pg_catalog.clock_timestamp()) $$;
create function public.get_highlight_status()
returns table (circle_id uuid, state text, story_id uuid, local_date date, reveal_at timestamptz, cover_post_id uuid, contributor_ids uuid[])
language sql stable security invoker set search_path = ''
as $$ select * from private.api_get_highlight_status() $$;

-- ===== authorize_image_access: other members' ready posts after the caller's reveal =========================================
create or replace function private.authorize_image_access_core(p_uid uuid, p_as_of timestamptz, p_post_ids uuid[], p_variant text)
returns table (post_id uuid, path text)
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '15s'
as $$
declare
  v_now timestamptz := coalesce(p_as_of, pg_catalog.clock_timestamp());
  v_win timestamptz := pg_catalog.date_trunc('minute', coalesce(p_as_of, pg_catalog.clock_timestamp()));
  v_calls integer;
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  -- a still-valid token of an account being deleted (or already deleted) gets nothing
  if not exists (select 1 from public.profiles p where p.id = p_uid and p.deletion_requested_at is null) then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  -- the limit is checked first, before any input is looked at
  insert into public.image_access_rate as r (user_id, window_start, calls) values (p_uid, v_win, 1)
    on conflict (user_id, window_start) do update set calls = r.calls + 1
    returning r.calls into v_calls;
  if v_calls > 60 then raise exception 'rate_limited' using errcode = 'P0001'; end if;

  if p_variant is null or p_variant not in ('display', 'thumb') then raise exception 'invalid_variant' using errcode = '22023'; end if;
  if p_post_ids is null or pg_catalog.cardinality(p_post_ids) > 50 then raise exception 'invalid_request' using errcode = '22023'; end if;

  -- ready posts only (never pending, expired or deleted/replaced); circle alive; author's account not being deleted; and either the
  -- caller's own post (former and removed members keep their own retained posts) or a post of a story the caller can view NOW
  -- (finalized, non-empty, the caller's reveal reached, current member from the first eligible date). Others: skipped silently.
  return query
    select d.id, case when p_variant = 'display' then d.display_path else d.thumb_path end
      from public.daily_posts d
      join public.circles c on c.id = d.circle_id and c.deleted_at is null
      join public.profiles pr on pr.id = d.user_id and pr.deletion_requested_at is null
     where d.id in (select distinct u.id from pg_catalog.unnest(p_post_ids) as u(id) where u.id is not null)
       and d.status = 'ready'
       and (d.user_id = p_uid or private.story_viewable(p_uid, d.story_id, v_now))
       and (case when p_variant = 'display' then d.display_path else d.thumb_path end) is not null
     order by d.id;
end $$;

-- ===== review M1: authors whose account deletion was requested disappear from the older RLS paths too ======================
-- (Before Phase 5 no story was ever viewable, so these policies were unreachable for other members.)
-- profiles RLS hides other users' rows from the caller, so the author check needs a definer helper (returns a boolean only)
create function private.is_author_active(p_user uuid) returns boolean
language sql stable security definer set search_path = ''
as $$ select exists (select 1 from public.profiles p where p.id = p_user and p.deletion_requested_at is null) $$;
drop policy posts_read on public.daily_posts;
create policy posts_read on public.daily_posts for select to authenticated
  using ((user_id = (select auth.uid()) and (select private.is_author_accessible(id)))
         or (status = 'ready' and (select private.is_story_viewable(story_id)) and private.is_author_active(user_id)));
create or replace function private.can_see_contributor(p_user uuid) returns boolean
language sql stable security definer set search_path = ''
as $$ select p_user = (select auth.uid())
          or exists (select 1 from public.daily_posts d join public.profiles ap on ap.id = d.user_id and ap.deletion_requested_at is null
                      where d.user_id = p_user and d.status = 'ready' and private.is_story_viewable(d.story_id)) $$;
-- An account deletion request marks every finalized story with a ready post by that author stale in the same transaction, so
-- no manifest listing the author is served (RLS and get_story) and the tick rebuilds it without them (generator v1 excludes them).
-- Lock order: the request holds the user's profile row (level 1) and then updates story rows (level 3); it skips the circle level,
-- which the approved order allows. Regeneration never waits (NOWAIT).
create function private.profiles_mark_author_stories_stale() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.deletion_requested_at is not null and old.deletion_requested_at is null then
    update public.daily_stories s set manifest_stale_at = greatest(coalesce(s.manifest_stale_at, '-infinity'::timestamptz), pg_catalog.clock_timestamp())
     where s.status = 'finalized'
       and s.id in (select d.story_id from public.daily_posts d where d.user_id = new.id and d.status = 'ready');
  end if;
  return new;
end $$;
create trigger profiles_mark_author_stories_stale after update of deletion_requested_at on public.profiles
  for each row execute function private.profiles_mark_author_stories_stale();

-- ===== grants (re-applied after every create: the default-deny event trigger resets them) ==================================
revoke all on function
  private.story_visible_posts(uuid),
  private.get_story_core(uuid, timestamptz, uuid), private.api_get_story(uuid), public.get_story(uuid),
  private.list_memories_core(uuid, timestamptz, uuid, date, uuid, integer), private.api_list_memories(uuid, date, uuid, integer),
  public.list_memories(uuid, date, uuid, integer),
  private.list_memory_months_core(uuid, timestamptz, uuid), private.api_list_memory_months(uuid), public.list_memory_months(uuid),
  private.get_highlight_status_core(uuid, timestamptz), private.api_get_highlight_status(), public.get_highlight_status(),
  private.authorize_image_access_core(uuid, timestamptz, uuid[], text),
  private.can_see_contributor(uuid), private.profiles_mark_author_stories_stale(), private.is_author_active(uuid)
  from public, anon, authenticated, service_role;
grant execute on function
  private.api_get_story(uuid), public.get_story(uuid),
  private.api_list_memories(uuid, date, uuid, integer), public.list_memories(uuid, date, uuid, integer),
  private.api_list_memory_months(uuid), public.list_memory_months(uuid),
  private.api_get_highlight_status(), public.get_highlight_status(),
  private.can_see_contributor(uuid),                                   -- unchanged grant, re-applied after create or replace
  private.is_author_active(uuid)                                       -- used by the posts_read policy
  to authenticated;
