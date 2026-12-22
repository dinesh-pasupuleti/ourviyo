-- Removes the engagement milestone (reactions, comments, streak, rewinds). get_story is restored first; the data in the new tables is dropped.
set local role postgres;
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
    -- A viewer with anything hidden gets their OWN manifest, built from the photos they may see only (scenes regrouped, pacing and layouts for that
  -- count), so it names no hidden id or caption and its counts do not reveal a block. Only when the shared manifest is fresh: otherwise 'updating'.
  if v_hidden and v_manifest is not null then
    v_manifest := private.manifest_document(private.build_manifest_for_viewer_v1(p_story, p_uid), v_s.current_revision);
  end if;
  -- a manifest must list exactly the visible photos; otherwise it is withheld and the collage is used (review L1)
  if v_manifest is not null and (select pg_catalog.array_agg(x order by x) from pg_catalog.jsonb_array_elements_text(v_manifest -> 'collage' -> 'order') x)
                             is distinct from (select pg_catalog.array_agg(a.post_id::text order by a.post_id::text) from private.story_visible_posts(p_story) a
                                  where not private.hidden_from(p_uid, a.user_id, a.post_id)) then   -- exactly what THIS viewer may see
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

drop trigger if exists daily_posts_drop_interactions on public.daily_posts;
drop function if exists public.set_photo_reaction(uuid, text), public.get_photo_social(uuid[]), public.list_photo_reactions(uuid), public.add_photo_comment(uuid, text),
  public.list_photo_comments(uuid, timestamptz, integer), public.delete_photo_comment(uuid), public.report_comment(uuid, text, text), public.get_circle_streak(uuid),
  public.list_week_rewinds(uuid, integer);
drop function if exists private.api_set_photo_reaction(uuid, text), private.api_get_photo_social(uuid[]), private.api_list_photo_reactions(uuid), private.api_add_photo_comment(uuid, text),
  private.api_list_photo_comments(uuid, timestamptz, integer), private.api_delete_photo_comment(uuid), private.api_report_comment(uuid, text, text), private.api_get_circle_streak(uuid),
  private.api_list_week_rewinds(uuid, integer), private.list_week_rewinds_core(uuid, timestamptz, uuid, integer), private.get_rewind_core(uuid, timestamptz, uuid),
  private.rewind_pick_core(uuid, timestamptz, uuid, date), private.get_circle_streak_core(uuid, timestamptz, uuid), private.report_comment_core(uuid, timestamptz, uuid, text, text),
  private.delete_photo_comment_core(uuid, uuid), private.list_photo_comments_core(uuid, timestamptz, uuid, timestamptz, integer), private.add_photo_comment_core(uuid, timestamptz, uuid, text),
  private.list_photo_reactions_core(uuid, timestamptz, uuid), private.get_photo_social_core(uuid, timestamptz, uuid[]), private.set_photo_reaction_core(uuid, timestamptz, uuid, text),
  private.drop_photo_interactions(), private.comment_allowed(text), private.collapse_repeats(text), private.social_post(uuid, timestamptz, uuid),
  private.take_interaction_slot(uuid, text, integer, integer), private.build_manifest_for_posts_v1(uuid, uuid, date, uuid[]), private.items_for_posts_v1(uuid[]);
drop table if exists public.weekly_rewinds, public.profanity_terms, public.interaction_counters, public.comment_reports, public.photo_comments, public.photo_reactions;
