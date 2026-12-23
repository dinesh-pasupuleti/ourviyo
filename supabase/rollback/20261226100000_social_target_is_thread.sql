-- restores the first version: the target is the comment or reply itself
create or replace function private.api_notify_claim_targets(p_claims uuid[]) returns table (claim_id uuid, story_id uuid, post_id uuid, comment_id uuid)
language plpgsql security definer set search_path = ''
as $$
#variable_conflict use_column
begin
  if p_claims is null or pg_catalog.cardinality(p_claims) > 200 then raise exception 'invalid_request' using errcode = '22023'; end if;
  return query
    select n.claim_id, (pg_catalog.array_agg(x.story_id))[1], (pg_catalog.array_agg(x.post_id))[1], (pg_catalog.array_agg(x.comment_id))[1]
      from public.notification_claims n join public.social_notifications x on x.claim_id = n.claim_id and x.state = 'claimed'
     where n.claim_id = any (p_claims) and n.state = 'dispatching' and n.kind in ('comment', 'reply')
     group by n.claim_id having pg_catalog.count(*) = 1;
end $$;
