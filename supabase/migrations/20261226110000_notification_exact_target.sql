-- Comment and reply notifications open the exact item (usability fix, owner-approved 2026-12-23).
-- 1. notify_claim_targets also returns item_id: the comment or reply itself (comment_id stays the thread root, as before).
-- 2. locate_comment(p_comment): for the signed-in viewer, where an item sits (photo, thread root, and cursors that make the existing paged lists
--    start at it), so the app can reach it beyond the first page without reading every page. The same access rule as the lists applies, and every
--    reason it cannot be shown (not visible, blocked, reported by the viewer, deleted, no access to the photo, leaving account) is one identical error.
-- Additive: old apps never call it; an older Edge Function ignores item_id.

drop function public.notify_claim_targets(uuid[]);
drop function private.api_notify_claim_targets(uuid[]);

create function private.api_notify_claim_targets(p_claims uuid[]) returns table (claim_id uuid, story_id uuid, post_id uuid, comment_id uuid, item_id uuid)
language plpgsql security definer set search_path = ''
as $$
#variable_conflict use_column
begin
  if p_claims is null or pg_catalog.cardinality(p_claims) > 200 then raise exception 'invalid_request' using errcode = '22023'; end if;
  return query
    select n.claim_id, (pg_catalog.array_agg(x.story_id))[1], (pg_catalog.array_agg(x.post_id))[1], (pg_catalog.array_agg(x.root_id))[1], (pg_catalog.array_agg(x.comment_id))[1]
      from public.notification_claims n join public.social_notifications x on x.claim_id = n.claim_id and x.state = 'claimed'
     where n.claim_id = any (p_claims) and n.state = 'dispatching' and n.kind in ('comment', 'reply')
     group by n.claim_id having pg_catalog.count(*) = 1;
end $$;
create function public.notify_claim_targets(p_claims uuid[]) returns table (claim_id uuid, story_id uuid, post_id uuid, comment_id uuid, item_id uuid)
language sql volatile security invoker set search_path = ''
as $$ select * from private.api_notify_claim_targets(p_claims) $$;

create function private.locate_comment_core(p_uid uuid, p_as_of timestamptz, p_comment uuid) returns jsonb
language plpgsql stable security definer set search_path = '' set statement_timeout = '8s'
as $$
declare v_c public.photo_comments%rowtype; v_root public.photo_comments%rowtype;
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  select * into v_c from public.photo_comments c where c.id = p_comment;
  if not found or v_c.deleted_at is not null or private.social_post(p_uid, p_as_of, v_c.post_id) is null
     or not private.comment_visible_to(p_uid, v_c.id, v_c.user_id) then
    raise exception 'not_available' using errcode = 'P0002';
  end if;
  if v_c.parent_id is null then
    return pg_catalog.jsonb_build_object('post_id', v_c.post_id, 'root_id', v_c.id, 'is_reply', false, 'thread_before', v_c.created_at + interval '1 microsecond');
  end if;
  select * into v_root from public.photo_comments r where r.id = v_c.parent_id;
  if not found then raise exception 'not_available' using errcode = 'P0002'; end if;
  -- the thread root may itself be hidden from this viewer: the list then shows the same neutral placeholder as always, so nothing is revealed here
  return pg_catalog.jsonb_build_object('post_id', v_c.post_id, 'root_id', v_root.id, 'is_reply', true,
                                       'thread_before', v_root.created_at + interval '1 microsecond', 'replies_after', v_c.created_at - interval '1 microsecond');
end $$;
create function private.api_locate_comment(p_comment uuid) returns jsonb
language sql stable security definer set search_path = ''
as $$ select private.locate_comment_core((select auth.uid()), pg_catalog.clock_timestamp(), p_comment) $$;
create function public.locate_comment(p_comment uuid) returns jsonb
language sql stable security invoker set search_path = ''
as $$ select private.api_locate_comment(p_comment) $$;

alter function private.api_notify_claim_targets(uuid[]) owner to postgres;
alter function private.locate_comment_core(uuid, timestamptz, uuid) owner to postgres;
alter function private.api_locate_comment(uuid) owner to postgres;

revoke all on function private.api_notify_claim_targets(uuid[]), public.notify_claim_targets(uuid[]), private.locate_comment_core(uuid, timestamptz, uuid),
  private.api_locate_comment(uuid), public.locate_comment(uuid) from public, anon, authenticated, service_role;
grant execute on function private.api_notify_claim_targets(uuid[]), public.notify_claim_targets(uuid[]) to service_role;
grant execute on function private.api_locate_comment(uuid), public.locate_comment(uuid) to authenticated;
