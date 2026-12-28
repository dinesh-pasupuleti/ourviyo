-- Rollback of 20261228100000_notification_content. The Edge Function that calls notify_claim_content must be redeployed to the previous version FIRST
-- (it falls back to the fixed text when the function is missing, so the order is safe either way).
drop function if exists public.notify_claim_content(uuid[]);
drop function if exists private.api_notify_claim_content(uuid[]);
delete from public.web_push_receipts where stage = 'clicked' or kind in ('comment', 'reply');
alter table public.web_push_receipts drop constraint web_push_receipts_stage_check;
alter table public.web_push_receipts add constraint web_push_receipts_stage_check check (stage in ('received', 'shown', 'show_failed'));
alter table public.web_push_receipts drop constraint web_push_receipts_kind_check;
alter table public.web_push_receipts add constraint web_push_receipts_kind_check check (kind in ('capture', 'highlight'));
-- record_web_push_events_core: restore the two lists of the previous body (migration 20261221100000)
create or replace function private.record_web_push_events_core(p_uid uuid, p_as_of timestamptz, p_events jsonb) returns integer
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '8s'
as $$
declare e jsonb; v_n integer := 0; v_rows integer; v_at timestamptz;
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if p_events is null or pg_catalog.jsonb_typeof(p_events) <> 'array' or pg_catalog.jsonb_array_length(p_events) > 30 then raise exception 'invalid_request' using errcode = '22023'; end if;
  for e in select * from pg_catalog.jsonb_array_elements(p_events) loop
    continue when pg_catalog.jsonb_typeof(e) <> 'object'
      or pg_catalog.jsonb_typeof(e -> 'claim') is distinct from 'string' or (e ->> 'claim') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      or (e ->> 'stage') is null or (e ->> 'stage') not in ('received', 'shown', 'show_failed')
      or (e ->> 'kind') is null or (e ->> 'kind') not in ('capture', 'highlight')
      or pg_catalog.jsonb_typeof(e -> 'at') is distinct from 'number' or (e ->> 'at') !~ '^[0-9]{12,14}$';
    v_at := pg_catalog.to_timestamp(((e ->> 'at')::numeric) / 1000);
    continue when v_at < p_as_of - interval '7 days' or v_at > p_as_of + interval '1 day';
    insert into public.web_push_receipts (user_id, claim_id, stage, kind, device_at, reported_at, app_visible, worker_version)
      select p_uid, (e ->> 'claim')::uuid, e ->> 'stage', e ->> 'kind', v_at, p_as_of,
             case when pg_catalog.jsonb_typeof(e -> 'vis') = 'boolean' then (e ->> 'vis')::boolean end,
             case when pg_catalog.jsonb_typeof(e -> 'ver') = 'number' and (e ->> 'ver') ~ '^[0-9]{1,4}$' then (e ->> 'ver')::smallint end
       where exists (select 1 from public.notification_claims n where n.claim_id = (e ->> 'claim')::uuid and n.user_id = p_uid)
      on conflict do nothing;
    get diagnostics v_rows = row_count;
    v_n := v_n + v_rows;
  end loop;
  delete from public.web_push_receipts r where r.user_id = p_uid and r.reported_at < p_as_of - interval '30 days';
  return v_n;
end $$;
alter function private.record_web_push_events_core(uuid, timestamptz, jsonb) owner to postgres;
revoke all on function private.record_web_push_events_core(uuid, timestamptz, jsonb) from public, anon, authenticated, service_role;
