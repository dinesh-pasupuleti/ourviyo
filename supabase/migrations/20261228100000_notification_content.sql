-- Meaningful comment and reply notifications that open the exact photo (usability fix, owner-approved 28 December 2026).
-- Before: every comment or reply push said "New comment" / "Someone commented on your photo", and a push that held several items opened Home.
-- 1. notify_claim_content (service role only, like notify_claim_targets): for a claim the dispatcher holds, the numbers and the few words the text needs:
--      items (how many), posts (how many photos), the actor's display name ONLY when there is exactly one item, the circle name ONLY when every item is in
--      one circle, and the target (story, photo, thread root, exact item = the newest) when every item is on ONE photo.
--    Authorization is checked again here, for every item, at the moment of use: the recipient still has access to the photo (private.social_post), nobody has
--    blocked anybody (private.hidden_from), the actor is a current member of the photo's circle and is not leaving, and the comment is live. An item that fails
--    is not counted and its name is never read. Comment text, captions, photos and member lists are never returned.
-- 2. Device receipts: web_push_receipts accepted only capture and highlight (comment and reply receipts were silently dropped, so a comment push could not be
--    traced on a phone) and had no stage for a tap. Both are widened; nothing else about the table changes.
-- Rollback: supabase/rollback/20261228100000_notification_content.sql
set local role postgres;

create function private.api_notify_claim_content(p_claims uuid[])
returns table (claim_id uuid, story_id uuid, post_id uuid, comment_id uuid, item_id uuid, item_count integer, post_count integer, actor_name text, circle_name text)
language plpgsql security definer set search_path = '' set statement_timeout = '8s'
as $$
#variable_conflict use_column
begin
  if p_claims is null or pg_catalog.cardinality(p_claims) > 200 then raise exception 'invalid_request' using errcode = '22023'; end if;
  return query
    with items as (
      select x.claim_id as cid, x.id, x.story_id, x.post_id, x.root_id, x.comment_id, x.actor_id, x.created_at, p.circle_id
        from public.notification_claims n
        join public.social_notifications x on x.claim_id = n.claim_id and x.state = 'claimed'
        join public.daily_posts p on p.id = x.post_id
        join public.photo_comments m on m.id = x.comment_id and m.deleted_at is null and m.user_id = x.actor_id
       where n.claim_id = any (p_claims) and n.state = 'dispatching' and n.kind in ('comment', 'reply')
         and not (private.social_post(x.recipient_id, pg_catalog.clock_timestamp(), x.post_id) is null)
         and not private.hidden_from(x.recipient_id, x.actor_id, null)
         and exists (select 1 from public.circle_memberships cm where cm.circle_id = p.circle_id and cm.user_id = x.actor_id and cm.left_at is null)
         and exists (select 1 from public.profiles a where a.id = x.actor_id and a.deletion_requested_at is null)
    ), newest as (
      select distinct on (i.cid) i.cid, i.story_id, i.post_id, i.root_id, i.comment_id, i.actor_id, i.circle_id
        from items i order by i.cid, i.created_at desc, i.id desc
    ), agg as (
      select i.cid, pg_catalog.count(*)::integer as n, pg_catalog.count(distinct i.post_id)::integer as posts, pg_catalog.count(distinct i.circle_id)::integer as circles
        from items i group by i.cid
    )
    select a.cid, case when a.posts = 1 then w.story_id end, case when a.posts = 1 then w.post_id end, case when a.posts = 1 then w.root_id end,
           case when a.posts = 1 then w.comment_id end, a.n, a.posts,
           case when a.n = 1 then (select pg_catalog.left(pr.display_name, 50) from public.profiles pr where pr.id = w.actor_id) end,
           case when a.circles = 1 then (select pg_catalog.left(ci.name, 50) from public.circles ci where ci.id = w.circle_id and ci.deleted_at is null) end
      from agg a join newest w on w.cid = a.cid;
end $$;
create function public.notify_claim_content(p_claims uuid[])
returns table (claim_id uuid, story_id uuid, post_id uuid, comment_id uuid, item_id uuid, item_count integer, post_count integer, actor_name text, circle_name text)
language sql volatile security invoker set search_path = ''
as $$ select * from private.api_notify_claim_content(p_claims) $$;

-- ===== device receipts: comment and reply kinds, and the tap =======================================================================================
alter table public.web_push_receipts drop constraint web_push_receipts_stage_check;
alter table public.web_push_receipts add constraint web_push_receipts_stage_check check (stage in ('received', 'shown', 'show_failed', 'clicked'));
alter table public.web_push_receipts drop constraint web_push_receipts_kind_check;
alter table public.web_push_receipts add constraint web_push_receipts_kind_check check (kind in ('capture', 'highlight', 'comment', 'reply'));

create or replace function private.record_web_push_events_core(p_uid uuid, p_as_of timestamptz, p_events jsonb) returns integer
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '8s'
as $$
declare e jsonb; v_n integer := 0; v_rows integer; v_at timestamptz;
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if p_events is null or pg_catalog.jsonb_typeof(p_events) <> 'array' or pg_catalog.jsonb_array_length(p_events) > 30 then raise exception 'invalid_request' using errcode = '22023'; end if;
  for e in select * from pg_catalog.jsonb_array_elements(p_events) loop
    continue when pg_catalog.jsonb_typeof(e) <> 'object'                                -- a malformed entry is skipped, never an error: it must not block the others
      or pg_catalog.jsonb_typeof(e -> 'claim') is distinct from 'string' or (e ->> 'claim') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      or (e ->> 'stage') is null or (e ->> 'stage') not in ('received', 'shown', 'show_failed', 'clicked')
      or (e ->> 'kind') is null or (e ->> 'kind') not in ('capture', 'highlight', 'comment', 'reply')
      or pg_catalog.jsonb_typeof(e -> 'at') is distinct from 'number' or (e ->> 'at') !~ '^[0-9]{12,14}$';
    v_at := pg_catalog.to_timestamp(((e ->> 'at')::numeric) / 1000);
    continue when v_at < p_as_of - interval '7 days' or v_at > p_as_of + interval '1 day';
    insert into public.web_push_receipts (user_id, claim_id, stage, kind, device_at, reported_at, app_visible, worker_version)
      select p_uid, (e ->> 'claim')::uuid, e ->> 'stage', e ->> 'kind', v_at, p_as_of,
             case when pg_catalog.jsonb_typeof(e -> 'vis') = 'boolean' then (e ->> 'vis')::boolean end,
             case when pg_catalog.jsonb_typeof(e -> 'ver') = 'number' and (e ->> 'ver') ~ '^[0-9]{1,4}$' then (e ->> 'ver')::smallint end
       where exists (select 1 from public.notification_claims n where n.claim_id = (e ->> 'claim')::uuid and n.user_id = p_uid)   -- only claims issued to this account
      on conflict do nothing;
    get diagnostics v_rows = row_count;
    v_n := v_n + v_rows;
  end loop;
  delete from public.web_push_receipts r where r.user_id = p_uid and r.reported_at < p_as_of - interval '30 days';
  return v_n;
end $$;

alter function private.api_notify_claim_content(uuid[]) owner to postgres;
alter function private.record_web_push_events_core(uuid, timestamptz, jsonb) owner to postgres;
revoke all on function private.api_notify_claim_content(uuid[]), public.notify_claim_content(uuid[]), private.record_web_push_events_core(uuid, timestamptz, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function private.api_notify_claim_content(uuid[]), public.notify_claim_content(uuid[]) to service_role;
