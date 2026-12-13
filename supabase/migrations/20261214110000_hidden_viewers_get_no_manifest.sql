-- Migration 31 (Phase 7 review M1): the shared story manifest lists every photo id and the full count. A viewer who has a photo
-- hidden (a block either way, or their own report) could read them and infer the block. Such viewers now get no manifest, by
-- either route (get_story or the table), and cannot "report" a hidden photo to confirm that its id exists.
set local role postgres;

create function private.has_hidden_from_me(p_story uuid) returns boolean
language sql stable security definer set search_path = ''
as $$ select exists (select 1 from private.story_visible_posts(p_story) p
                      where private.hidden_from((select auth.uid()), p.user_id, p.post_id)) $$;
revoke all on function private.has_hidden_from_me(uuid) from public, anon, authenticated, service_role;
grant execute on function private.has_hidden_from_me(uuid) to authenticated;

drop policy manifests_servable_read on public.story_manifests;
create policy manifests_servable_read on public.story_manifests for select to authenticated
  using ((select private.is_manifest_servable(story_id, revision)) and not private.has_hidden_from_me(story_id));

create or replace function private.report_photo_core(p_uid uuid, p_as_of timestamptz, p_post uuid, p_reason text, p_note text) returns void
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
  if not found or not private.story_viewable(p_uid, v_post.story_id, p_as_of) or private.hidden_from(p_uid, v_post.user_id, v_post.id) then
    raise exception 'not_available' using errcode = 'P0002';
  end if;
  if (select pg_catalog.count(*) from public.photo_reports r where r.reporter_id = p_uid and r.created_at > p_as_of - interval '24 hours') >= 20 then
    raise exception 'limit_reached' using errcode = 'P0001';
  end if;
  insert into public.photo_reports (reporter_id, post_id, reported_user_id, circle_id, reason, note)
  values (p_uid, v_post.id, v_post.user_id, v_post.circle_id, p_reason, nullif(pg_catalog.btrim(p_note), ''))
  on conflict do nothing;
end $$;

create or replace function private.get_story_core(p_uid uuid, p_as_of timestamptz, p_story uuid) returns jsonb
language plpgsql stable security definer set search_path = '' set statement_timeout = '8s'
as $$
declare v_s public.daily_stories%rowtype; v_circle text; v_manifest jsonb; v_reveal timestamptz; v_posts jsonb; v_people jsonb; v_hidden boolean;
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
  v_hidden := exists (select 1 from private.story_visible_posts(p_story) p where private.hidden_from(p_uid, p.user_id, p.post_id));
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'id', p.post_id, 'user_id', p.user_id, 'width', p.width, 'height', p.height, 'caption', p.caption,
           'chapter', case p.chapter when 1 then 'morning' when 2 then 'afternoon' when 3 then 'evening' else 'night' end,
           'order', p.ord) order by p.ord), '[]'::jsonb)
    into v_posts from private.story_visible_posts(p_story) p where not private.hidden_from(p_uid, p.user_id, p.post_id);
  if v_posts = '[]'::jsonb then raise exception 'not_available' using errcode = 'P0002'; end if;   -- nothing visible: same as no story (review L1)
  -- A manifest names every photo, so a viewer with anything hidden never receives it: ids and counts would reveal a block.
  if v_hidden then v_manifest := null; end if;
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
    'revision', v_s.current_revision, 'updating', v_s.manifest_stale_at is not null or (v_manifest is null and not v_hidden),
    'reveal_at', v_reveal, 'manifest', v_manifest, 'posts', v_posts, 'contributors', v_people);
end $$;
