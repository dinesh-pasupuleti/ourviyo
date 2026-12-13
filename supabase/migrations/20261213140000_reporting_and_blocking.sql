-- Migration 28 (Phase 7, Cycle 2): photo reporting and member blocking.
--   * A block is mutual in effect: neither person sees the other's photos, captions or contribution marks, in any circle. The
--     other person is not told. Names stay visible in member lists. Leaving or removal works as before.
--   * A report hides that photo from the reporter at once and is kept for the operator (no client can read reports).
--   * Both are enforced on every read path: table policies, Storage, image signing, stories, memories and highlight cards.
set local role postgres;

create table public.member_blocks (
  blocker_id uuid not null references public.profiles (id) on delete cascade,
  blocked_id uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker_id, blocked_id),
  check (blocker_id <> blocked_id)
);
create index member_blocks_blocked_idx on public.member_blocks (blocked_id);
alter table public.member_blocks enable row level security;
revoke all on table public.member_blocks from public, anon, authenticated, service_role;

create table public.photo_reports (
  id uuid primary key default gen_random_uuid(),
  reporter_id uuid not null references public.profiles (id) on delete cascade,
  post_id uuid references public.daily_posts (id) on delete set null,
  reported_user_id uuid references public.profiles (id) on delete set null,
  circle_id uuid,
  reason text not null check (reason in ('sexual', 'violence', 'harassment', 'privacy', 'other')),
  note text check (note is null or char_length(note) <= 500),
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  unique (reporter_id, post_id)
);
create index photo_reports_open_idx on public.photo_reports (created_at) where resolved_at is null;
alter table public.photo_reports enable row level security;
revoke all on table public.photo_reports from public, anon, authenticated, service_role;

-- ===== the one predicate ==================================================================================================
create function private.hidden_from(p_viewer uuid, p_author uuid, p_post uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select p_viewer is distinct from p_author
     and (exists (select 1 from public.member_blocks b
                   where (b.blocker_id = p_viewer and b.blocked_id = p_author) or (b.blocker_id = p_author and b.blocked_id = p_viewer))
          or exists (select 1 from public.photo_reports r where r.reporter_id = p_viewer and r.post_id = p_post)) $$;
create function private.is_hidden_from_me(p_author uuid, p_post uuid) returns boolean
language sql stable security definer set search_path = ''
as $$ select private.hidden_from((select auth.uid()), p_author, p_post) $$;

-- ===== client actions (the actor is only auth.uid()) ======================================================================
create function private.block_member_core(p_uid uuid, p_user uuid) returns void
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '8s'
as $$
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  perform private.lock_active_user(p_uid);
  if p_user is null or p_user = p_uid or not exists (
       select 1 from public.circle_memberships a
         join public.circle_memberships b on b.circle_id = a.circle_id and b.user_id = p_user and b.left_at is null
         join public.circles c on c.id = a.circle_id and c.deleted_at is null
        where a.user_id = p_uid and a.left_at is null) then
    raise exception 'not_available' using errcode = 'P0002';
  end if;
  if (select pg_catalog.count(*) from public.member_blocks m where m.blocker_id = p_uid) >= 100 then
    raise exception 'limit_reached' using errcode = 'P0001';
  end if;
  insert into public.member_blocks (blocker_id, blocked_id) values (p_uid, p_user) on conflict do nothing;
end $$;

create function private.unblock_member_core(p_uid uuid, p_user uuid) returns void
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '8s'
as $$
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  delete from public.member_blocks m where m.blocker_id = p_uid and m.blocked_id = p_user;
end $$;

create function private.list_blocked_members_core(p_uid uuid) returns table (user_id uuid, display_name text)
language plpgsql stable security definer set search_path = '' set statement_timeout = '8s'
as $$
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  return query select p.id, p.display_name from public.member_blocks m join public.profiles p on p.id = m.blocked_id
                where m.blocker_id = p_uid order by m.created_at desc, p.id;
end $$;

create function private.report_photo_core(p_uid uuid, p_as_of timestamptz, p_post uuid, p_reason text, p_note text) returns void
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '8s'
as $$
declare v_post public.daily_posts%rowtype;
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  perform private.lock_active_user(p_uid);
  if p_reason is null or p_reason not in ('sexual', 'violence', 'harassment', 'privacy', 'other') or coalesce(pg_catalog.char_length(p_note), 0) > 500 then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if exists (select 1 from public.photo_reports r where r.reporter_id = p_uid and r.post_id = p_post) then return; end if;
  -- only a photo the caller may view now; one answer for missing, early, own and forbidden
  select * into v_post from public.daily_posts d where d.id = p_post and d.status = 'ready' and d.user_id <> p_uid;
  if not found or not private.story_viewable(p_uid, v_post.story_id, p_as_of) then
    raise exception 'not_available' using errcode = 'P0002';
  end if;
  if (select pg_catalog.count(*) from public.photo_reports r where r.reporter_id = p_uid and r.created_at > p_as_of - interval '24 hours') >= 20 then
    raise exception 'limit_reached' using errcode = 'P0001';
  end if;
  insert into public.photo_reports (reporter_id, post_id, reported_user_id, circle_id, reason, note)
  values (p_uid, v_post.id, v_post.user_id, v_post.circle_id, p_reason, nullif(pg_catalog.btrim(p_note), ''))
  on conflict do nothing;
end $$;

create function private.api_block_member(p_user uuid) returns void
language sql volatile security definer set search_path = ''
as $$ select private.block_member_core((select auth.uid()), p_user) $$;
create function public.block_member(p_user uuid) returns void
language sql volatile security invoker set search_path = ''
as $$ select private.api_block_member(p_user) $$;
create function private.api_unblock_member(p_user uuid) returns void
language sql volatile security definer set search_path = ''
as $$ select private.unblock_member_core((select auth.uid()), p_user) $$;
create function public.unblock_member(p_user uuid) returns void
language sql volatile security invoker set search_path = ''
as $$ select private.api_unblock_member(p_user) $$;
create function private.api_list_blocked_members() returns table (user_id uuid, display_name text)
language sql stable security definer set search_path = ''
as $$ select * from private.list_blocked_members_core((select auth.uid())) $$;
create function public.list_blocked_members() returns table (user_id uuid, display_name text)
language sql stable security invoker set search_path = ''
as $$ select * from private.api_list_blocked_members() $$;
create function private.api_report_photo(p_post uuid, p_reason text, p_note text) returns void
language sql volatile security definer set search_path = ''
as $$ select private.report_photo_core((select auth.uid()), pg_catalog.clock_timestamp(), p_post, p_reason, p_note) $$;
create function public.report_photo(p_post uuid, p_reason text, p_note text default null) returns void
language sql volatile security invoker set search_path = ''
as $$ select private.api_report_photo(p_post, p_reason, p_note) $$;

-- ===== every read path ====================================================================================================
-- (Clients have no Storage SELECT policy since migration 16: photos are reachable only through the signing function below.)
drop policy posts_read on public.daily_posts;
create policy posts_read on public.daily_posts for select to authenticated
  using ((user_id = (select auth.uid()) and (select private.is_author_accessible(id)))
         or (status = 'ready' and (select private.is_story_viewable(story_id)) and private.is_author_active(user_id)
             and not private.is_hidden_from_me(user_id, id)));
drop policy contributions_member_read on public.daily_contributions;
create policy contributions_member_read on public.daily_contributions for select to authenticated
  using (local_date >= (select private.member_first_eligible(circle_id)) and not private.is_hidden_from_me(user_id, null));

create or replace function private.get_story_core(p_uid uuid, p_as_of timestamptz, p_story uuid) returns jsonb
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
    into v_posts from private.story_visible_posts(p_story) p where not private.hidden_from(p_uid, p.user_id, p.post_id);
  if v_posts = '[]'::jsonb then raise exception 'not_available' using errcode = 'P0002'; end if;   -- nothing visible: same as no story (review L1)
  -- a manifest must list exactly the visible photos; otherwise it is withheld and the collage is used (review L1)
  if v_manifest is not null and (select pg_catalog.array_agg(x order by x) from pg_catalog.jsonb_array_elements_text(v_manifest -> 'collage' -> 'order') x)
                             is distinct from (select pg_catalog.array_agg(a.post_id::text order by a.post_id::text) from private.story_visible_posts(p_story) a) then
    v_manifest := null;
  end if;
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('user_id', pr.id, 'display_name', pr.display_name) order by pr.id), '[]'::jsonb)
    into v_people
    from public.profiles pr
   where pr.id in (select p.user_id from private.story_visible_posts(p_story) p where not private.hidden_from(p_uid, p.user_id, p.post_id));
  return pg_catalog.jsonb_build_object(
    'story_id', v_s.id, 'circle_id', v_s.circle_id, 'circle_name', v_circle, 'local_date', v_s.local_date,
    'revision', v_s.current_revision, 'updating', v_s.manifest_stale_at is not null or v_manifest is null,
    'reveal_at', v_reveal, 'manifest', v_manifest, 'posts', v_posts, 'contributors', v_people);
end $$;

create or replace function private.list_memories_core(p_uid uuid, p_as_of timestamptz, p_circle uuid, p_before_date date, p_before_story uuid, p_limit integer)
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
                            where d.story_id = s.id and d.status = 'ready' and not private.hidden_from(p_uid, d.user_id, d.id))
               and private.story_viewable(p_uid, s.id, p_as_of)                             -- the single predicate, as the final word
             order by s.local_date desc, s.id desc
             limit p_limit) z
      cross join lateral (select pg_catalog.count(*)::integer as n, pg_catalog.count(distinct v.user_id)::integer as people,
                                 (pg_catalog.array_agg(v.post_id order by v.ord))[1] as cover          -- first available photo (P5-D4)
                            from private.story_visible_posts(z.id) v where not private.hidden_from(p_uid, v.user_id, v.post_id)) agg
     order by z.local_date desc, z.id desc;
end $$;

create or replace function private.list_memory_months_core(p_uid uuid, p_as_of timestamptz, p_circle uuid)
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
                    where d.story_id = s.id and d.status = 'ready' and not private.hidden_from(p_uid, d.user_id, d.id))
       and private.story_viewable(p_uid, s.id, p_as_of)
     group by 1 order by 1 desc;
end $$;

create or replace function private.get_highlight_status_core(p_uid uuid, p_as_of timestamptz)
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
       and private.story_viewable(p_uid, s.id, p_as_of)
       and exists (select 1 from private.story_visible_posts(s.id) y where not private.hidden_from(p_uid, y.user_id, y.post_id))
     order by s.local_date desc limit 1;
    if found then
      circle_id := r.cid; state := 'ready'; story_id := v.id; local_date := v.local_date; reveal_at := v.reveal_at;
      cover_post_id := (select x.post_id from private.story_visible_posts(v.id) x where not private.hidden_from(p_uid, x.user_id, x.post_id) order by x.ord limit 1);
      contributor_ids := null;
      return next;                                       -- a circle may show both: yesterday's highlight and today's arriving one (review L6)
    end if;
    -- arriving: collection ended (past F), reveal still ahead for this viewer, at least one contribution (who, not what: D6)
    select s.id, s.local_date, rv.reveal_at into v
      from public.daily_stories s join public.story_member_reveals rv on rv.story_id = s.id and rv.user_id = p_uid
     where s.circle_id = r.cid and s.local_date >= r.fed and s.status in ('open', 'finalized') and s.finalize_after <= p_as_of
       and rv.reveal_at > p_as_of
       and exists (select 1 from public.daily_contributions dc join public.profiles ap on ap.id = dc.user_id and ap.deletion_requested_at is null
                    where dc.circle_id = s.circle_id and dc.local_date = s.local_date and not private.hidden_from(p_uid, dc.user_id, null))
     order by s.local_date desc limit 1;
    if found then
      circle_id := r.cid; state := 'arriving'; story_id := null; local_date := v.local_date; reveal_at := v.reveal_at; cover_post_id := null;
      contributor_ids := (select pg_catalog.array_agg(dc.user_id order by dc.user_id) from public.daily_contributions dc
                           join public.profiles ap on ap.id = dc.user_id and ap.deletion_requested_at is null       -- review L2
                           where dc.circle_id = r.cid and dc.local_date = v.local_date and not private.hidden_from(p_uid, dc.user_id, null));
      return next;
    end if;
  end loop;
end $$;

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
       and (d.user_id = p_uid or (private.story_viewable(p_uid, d.story_id, v_now) and not private.hidden_from(p_uid, d.user_id, d.id)))
       and (case when p_variant = 'display' then d.display_path else d.thumb_path end) is not null
     order by d.id;
end $$;

-- ===== grants (after every create: the default-deny trigger resets them) =================================================
revoke all on function
  private.hidden_from(uuid,uuid,uuid),
  private.is_hidden_from_me(uuid,uuid),
  private.get_story_core(uuid,timestamptz,uuid),
  private.list_memories_core(uuid,timestamptz,uuid,date,uuid,integer),
  private.list_memory_months_core(uuid,timestamptz,uuid),
  private.get_highlight_status_core(uuid,timestamptz),
  private.authorize_image_access_core(uuid,timestamptz,uuid[],text),
  private.block_member_core(uuid,uuid),
  private.api_block_member(uuid),
  public.block_member(uuid),
  private.unblock_member_core(uuid,uuid),
  private.api_unblock_member(uuid),
  public.unblock_member(uuid),
  private.list_blocked_members_core(uuid),
  private.api_list_blocked_members(),
  public.list_blocked_members(),
  private.report_photo_core(uuid,timestamptz,uuid,text,text),
  private.api_report_photo(uuid,text,text),
  public.report_photo(uuid,text,text)
  from public, anon, authenticated, service_role;
grant execute on function
  private.is_hidden_from_me(uuid,uuid),
  private.api_block_member(uuid),
  public.block_member(uuid),
  private.api_unblock_member(uuid),
  public.unblock_member(uuid),
  private.api_list_blocked_members(),
  public.list_blocked_members(),
  private.api_report_photo(uuid,text,text),
  public.report_photo(uuid,text,text)
  to authenticated;
