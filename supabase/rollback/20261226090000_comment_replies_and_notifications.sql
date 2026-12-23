-- Rollback of 20261226090000_comment_replies_and_notifications.sql (development; production was never migrated by this change).
-- DESTRUCTIVE for the new data only: replies, tombstones, outbox rows, social allowance counters and the new preferences are deleted;
-- every top-level comment, reaction and existing notification setting is kept.
begin;
drop trigger if exists profiles_anonymize_comments on public.profiles;
drop trigger if exists photo_comments_drop_orphan_tombstone on public.photo_comments;
drop trigger if exists photo_comments_check_parent on public.photo_comments;

-- the dispatcher back to its previous bodies
drop function if exists public.notify_claim_targets(uuid[]);
drop function if exists private.api_notify_claim_targets(uuid[]);
drop function private.notify_recheck_core(timestamptz, uuid[]);
alter function private.notify_recheck_base(timestamptz, uuid[]) rename to notify_recheck_core;
drop function private.notify_recheck_social_core(timestamptz, uuid[]);
drop function private.notify_work_due(timestamptz);
alter function private.notify_work_due_base(timestamptz) rename to notify_work_due;
drop function private.social_work_due(timestamptz);
drop function private.notify_claim_work(timestamptz, integer);
alter function private.notify_claim_work_base(timestamptz, integer) rename to notify_claim_work;
delete from public.notification_claims where kind in ('comment', 'reply');
delete from public.push_deliveries where kind in ('comment', 'reply');
create or replace function private.notify_close_claim(p_claim uuid, p_state text) returns void
language plpgsql security definer set search_path = ''
as $$
declare v_u uuid; v_d date;
begin
  update public.notification_claims c set state = p_state where c.claim_id = p_claim and c.state in ('claimed', 'dispatching') returning c.user_id, c.local_date into v_u, v_d;
  if found and p_state in ('skipped', 'released') then perform private.notification_budget_refund(v_u, v_d); end if;   -- refunded at most once; a 'lost' or 'sent' claim keeps its slot
end $$;
create or replace function private.notify_complete_core(p_as_of timestamptz, p_claim uuid, p_results jsonb, p_unconfirmed boolean default false) returns text
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '15s'
as $$
declare e jsonb; v_kind text; v_user uuid; v_ok integer := 0; v_dead integer := 0; v_other integer := 0; v_final text; v_disp timestamptz;
begin
  select n.kind, n.user_id, n.dispatched_at into v_kind, v_user, v_disp from public.notification_claims n where n.claim_id = p_claim and n.state = 'dispatching' for update;
  if not found then return 'ignored'; end if;                                                    -- already settled, or never dispatched: idempotent
  if p_results is not null and jsonb_typeof(p_results) <> 'array' then raise exception 'invalid_request' using errcode = '22023'; end if;
  -- at most 5 Expo tickets (one per device token) and at most 5 Web Push results (one per subscription)
  if (select pg_catalog.count(*) filter (where x ? 'sub') > 5 or pg_catalog.count(*) filter (where not x ? 'sub') > 5
        from jsonb_array_elements(coalesce(p_results, '[]'::jsonb)) x) then raise exception 'invalid_request' using errcode = '22023'; end if;
  for e in select * from jsonb_array_elements(coalesce(p_results, '[]'::jsonb)) loop
    if jsonb_typeof(e) = 'object' and e ? 'sub' then
      -- Web Push: identified by the subscription row id that the recheck handed out. No ticket and no receipt, so nothing goes to push_deliveries.
      if e ? 'token' or jsonb_typeof(e -> 'sub') <> 'string' or (e ->> 'sub') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then raise exception 'invalid_request' using errcode = '22023'; end if;
      if e ->> 'status' = 'ok' then v_ok := v_ok + 1;
      elsif e ->> 'status' = 'gone' then
        delete from public.web_push_subscriptions w where w.id = (e ->> 'sub')::uuid and w.user_id = v_user and w.updated_at <= coalesce(v_disp, p_as_of);   -- only that account's own row
        v_dead := v_dead + 1;
      elsif e ->> 'status' = 'error' then v_other := v_other + 1;
      else raise exception 'invalid_request' using errcode = '22023';
      end if;
      continue;
    end if;
    if jsonb_typeof(e) <> 'object' or jsonb_typeof(e -> 'token') <> 'string' or (e ->> 'token') !~ '^Expo(nent)?PushToken\[[A-Za-z0-9_-]{10,200}\]$' then raise exception 'invalid_request' using errcode = '22023'; end if;
    if e ->> 'status' = 'ok' then
      if (e ->> 'ticket_id') is null or char_length(e ->> 'ticket_id') not between 8 and 80 then raise exception 'invalid_request' using errcode = '22023'; end if;
      insert into public.push_deliveries (user_id, token_hash, kind, ticket_id, created_at)
        values (v_user, pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(e ->> 'token', 'UTF8')), 'hex'), v_kind, e ->> 'ticket_id', p_as_of);
      v_ok := v_ok + 1;
    elsif e ->> 'status' = 'error' then
      if (e ->> 'error') = 'DeviceNotRegistered' then
        delete from public.push_tokens t where t.token = e ->> 'token' and t.user_id = v_user and t.updated_at <= coalesce(v_disp, p_as_of);   -- only that account's own token row
        v_dead := v_dead + 1;
      else v_other := v_other + 1;
      end if;
    else raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  if v_ok > 0 or coalesce(p_unconfirmed, false) then v_final := 'sent';
  elsif v_dead > 0 and v_other = 0 then v_final := 'no_registered_device';
  else v_final := 'rejected';
  end if;
  if v_final = 'sent' then
    update public.capture_reminders x set status = 'sent', sent_at = p_as_of where x.notify_claim_id = p_claim and x.status = 'claimed';
    update public.story_member_reveals x set notify_status = 'sent', notified_at = p_as_of where x.notify_claim_id = p_claim and x.notify_status = 'claimed';
    perform private.notify_close_claim(p_claim, 'sent');
  else
    update public.capture_reminders x set status = 'skipped', skip_reason = v_final where x.notify_claim_id = p_claim and x.status = 'claimed';
    update public.story_member_reveals x set notify_status = 'skipped', notify_skip_reason = v_final where x.notify_claim_id = p_claim and x.notify_status = 'claimed';
    perform private.notify_close_claim(p_claim, 'skipped');
  end if;
  return v_final;
end $$;
create or replace function private.notify_release_core(p_as_of timestamptz, p_claim uuid) returns text
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '15s'
as $$
declare v_kind text; v_n integer;
begin
  select n.kind into v_kind from public.notification_claims n where n.claim_id = p_claim and n.state in ('claimed', 'dispatching') for update;
  if not found then return 'ignored'; end if;
  if v_kind = 'capture' then
    update public.capture_reminders x set status = 'pending', claimed_at = null, notify_claim_id = null, attempts = x.attempts + 1
     where x.notify_claim_id = p_claim and x.status = 'claimed' and x.attempts < 2;
    get diagnostics v_n = row_count;
    update public.capture_reminders x set status = 'skipped', skip_reason = 'delivery_failed' where x.notify_claim_id = p_claim and x.status = 'claimed';
  else
    update public.story_member_reveals x set notify_status = 'pending', notify_claimed_at = null, notify_claim_id = null
     where x.notify_claim_id = p_claim and x.notify_status = 'claimed' and x.attempts < 5;
    get diagnostics v_n = row_count;
    update public.story_member_reveals x set notify_status = 'skipped', notify_skip_reason = 'delivery_failed' where x.notify_claim_id = p_claim and x.notify_status = 'claimed';
  end if;
  perform private.notify_close_claim(p_claim, case when v_n > 0 then 'released' else 'skipped' end);
  return case when v_n > 0 then 'released' else 'skipped' end;
end $$;
create or replace function private.sweep_notification_claims(p_as_of timestamptz) returns integer
language plpgsql security definer set search_path = ''
as $$
declare v_n integer := 0; c record;
begin
  -- never handed out: provably unsent, so the bounded release applies (back to pending, budget refunded)
  for c in select n.claim_id as cid from public.notification_claims n where n.state = 'claimed' and n.created_at <= p_as_of - interval '10 minutes' order by n.created_at limit 200 for update skip locked loop
    perform private.notify_release_core(p_as_of, c.cid);
  end loop;
  -- handed out and never settled: Expo may or may not have accepted it, so it is NEVER retried and its budget slot is kept
  for c in select n.claim_id as cid from public.notification_claims n where n.state = 'dispatching' and n.created_at <= p_as_of - interval '10 minutes' order by n.created_at limit 200 for update skip locked loop
    update public.capture_reminders x set status = 'skipped', skip_reason = 'dispatch_lost' where x.notify_claim_id = c.cid and x.status = 'claimed';
    update public.story_member_reveals x set notify_status = 'skipped', notify_skip_reason = 'dispatch_lost' where x.notify_claim_id = c.cid and x.notify_status = 'claimed';
    perform private.notify_close_claim(c.cid, 'lost');
    v_n := v_n + 1;
  end loop;
  return v_n;
end $$;
create or replace function private.add_photo_comment_core(p_uid uuid, p_as_of timestamptz, p_post uuid, p_body text) returns jsonb
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '8s'
as $$
declare v_body text := pg_catalog.btrim(coalesce(p_body, '')); v_id uuid; v_at timestamptz; v_name text;
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  perform private.lock_active_user(p_uid);
  if pg_catalog.char_length(v_body) < 1 or pg_catalog.char_length(v_body) > 200
     or v_body ~ '^[[:space:]​-‏‪-‮⁠-⁩﻿]*$'                 -- nothing visible
     or v_body ~ '[\u0001-\u0008\u000b-\u001f\u007f‪-‮⁦-⁩]'            -- control and bidi override characters
  then raise exception 'invalid_request' using errcode = '22023'; end if;
  perform 1 from public.daily_posts d where d.id = p_post for share;      -- a concurrent delete either finished (then the check below fails) or waits for us
  if private.social_post(p_uid, p_as_of, p_post) is null then raise exception 'not_available' using errcode = 'P0002'; end if;
  if not private.comment_allowed(v_body) then raise exception 'comment_not_allowed' using errcode = 'P0001'; end if;
  if (select pg_catalog.count(*) from public.photo_comments c where c.post_id = p_post and c.user_id = p_uid) >= 20 then raise exception 'limit_reached' using errcode = 'P0001'; end if;
  perform private.take_interaction_slot(p_uid, 'comment_10min', 600, 60);
  perform private.take_interaction_slot(p_uid, 'comment_day', 86400, 300);
  insert into public.photo_comments (post_id, user_id, body) values (p_post, p_uid, v_body) returning id, created_at into v_id, v_at;
  select pr.display_name into v_name from public.profiles pr where pr.id = p_uid;
  return pg_catalog.jsonb_build_object('id', v_id, 'user_id', p_uid, 'display_name', v_name, 'body', v_body, 'created_at', v_at, 'mine', true);
end $$;
create or replace function private.list_photo_comments_core(p_uid uuid, p_as_of timestamptz, p_post uuid, p_before timestamptz, p_limit integer)
returns table (id uuid, user_id uuid, display_name text, body text, created_at timestamptz, mine boolean)
language plpgsql stable security definer set search_path = '' set statement_timeout = '8s'
as $$
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if private.social_post(p_uid, p_as_of, p_post) is null then raise exception 'not_available' using errcode = 'P0002'; end if;
  return query
    select c.id, c.user_id, pr.display_name, c.body, c.created_at, (c.user_id = p_uid)
      from public.photo_comments c join public.profiles pr on pr.id = c.user_id and pr.deletion_requested_at is null
     where c.post_id = p_post and (p_before is null or c.created_at < p_before)
       and (c.user_id = p_uid or not private.hidden_from(p_uid, c.user_id, null))
       and not exists (select 1 from public.comment_reports cr where cr.reporter_id = p_uid and cr.comment_id = c.id)
     order by c.created_at desc, c.id desc limit least(greatest(coalesce(p_limit, 30), 1), 50);
end $$;
create or replace function private.delete_photo_comment_core(p_uid uuid, p_comment uuid) returns void
language plpgsql security definer set search_path = '' set statement_timeout = '8s'
as $$
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  delete from public.photo_comments c where c.id = p_comment and c.user_id = p_uid;         -- only your own; anything else is a silent no-op
end $$;
create or replace function private.get_photo_social_core(p_uid uuid, p_as_of timestamptz, p_posts uuid[])
returns table (post_id uuid, reactions jsonb, mine text, comment_count integer)
language plpgsql stable security definer set search_path = '' set statement_timeout = '8s'
as $$
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if p_posts is null or pg_catalog.cardinality(p_posts) > 200 then raise exception 'invalid_request' using errcode = '22023'; end if;
  return query
    with p as (select d.id, d.user_id, d.story_id from public.daily_posts d where d.id = any (p_posts) and d.status = 'ready'),
         ok as materialized (select distinct x.story_id from p x where private.story_viewable(p_uid, x.story_id, p_as_of)),
         vis as (select x.id from p x join ok on ok.story_id = x.story_id where x.user_id = p_uid or not private.hidden_from(p_uid, x.user_id, x.id))
    select v.id,
           coalesce((select pg_catalog.jsonb_object_agg(g.reaction, g.n) from (
                       select r.reaction, pg_catalog.count(*)::integer as n from public.photo_reactions r
                        where r.post_id = v.id and (r.user_id = p_uid or not private.hidden_from(p_uid, r.user_id, null))
                          and exists (select 1 from public.profiles pf where pf.id = r.user_id and pf.deletion_requested_at is null) group by r.reaction) g), '{}'::jsonb),
           (select r.reaction from public.photo_reactions r where r.post_id = v.id and r.user_id = p_uid),
           (select pg_catalog.count(*)::integer from public.photo_comments c
             where c.post_id = v.id and (c.user_id = p_uid or not private.hidden_from(p_uid, c.user_id, null))
               and exists (select 1 from public.profiles pf where pf.id = c.user_id and pf.deletion_requested_at is null)
               and not exists (select 1 from public.comment_reports cr where cr.reporter_id = p_uid and cr.comment_id = c.id))
      from vis v;
end $$;
-- client entry points and helpers
drop function if exists public.set_social_notification_prefs(boolean, boolean);
drop function if exists private.api_set_social_notification_prefs(boolean, boolean);
drop function if exists private.set_social_notification_prefs_core(uuid, boolean, boolean, timestamptz);
drop function if exists public.social_notifications_available();
drop function if exists private.api_social_notifications_available();
drop function if exists public.list_comment_replies(uuid, timestamptz, integer);
drop function if exists private.api_list_comment_replies(uuid, timestamptz, integer);
drop function if exists private.list_comment_replies_core(uuid, timestamptz, uuid, timestamptz, integer);
drop function if exists public.list_photo_threads(uuid, timestamptz, integer);
drop function if exists private.api_list_photo_threads(uuid, timestamptz, integer);
drop function if exists private.list_photo_threads_core(uuid, timestamptz, uuid, timestamptz, integer);
drop function if exists public.add_photo_reply(uuid, text);
drop function if exists private.api_add_photo_reply(uuid, text);
drop function if exists private.add_photo_reply_core(uuid, timestamptz, uuid, text);
drop function if exists private.queue_social_notification(text, uuid, uuid, uuid, uuid, uuid, timestamptz);
drop function if exists private.comment_visible_to(uuid, uuid, uuid);
drop function if exists private.social_budget_refund(uuid, date);
drop function if exists private.social_budget_take(uuid, timestamptz, text);
drop table if exists public.social_notification_counts;
drop table if exists public.social_notifications;
drop function if exists private.photo_comments_anonymize_on_profile_delete();
drop function if exists private.photo_comments_drop_orphan_tombstone();
drop function if exists private.photo_comments_check_parent();

-- comments back to their original shape (replies and tombstones are removed)
delete from public.photo_comments where parent_id is not null;
delete from public.photo_comments where deleted_at is not null;
alter table public.photo_comments drop constraint photo_comments_shape;
alter table public.photo_comments drop column parent_id, drop column reply_to_id, drop column reply_to_user_id, drop column deleted_at;
alter table public.photo_comments alter column user_id set not null;
alter table public.photo_comments add constraint photo_comments_body_check check (char_length(body) between 1 and 200 and body = btrim(body));

alter table public.notification_claims drop constraint notification_claims_kind_check;
alter table public.notification_claims add constraint notification_claims_kind_check check (kind in ('capture', 'highlight', 'test'));
alter table public.push_deliveries drop constraint push_deliveries_kind_check;
alter table public.push_deliveries add constraint push_deliveries_kind_check check (kind in ('capture', 'highlight', 'test'));
alter table public.notification_prefs drop column comment_notifications_enabled, drop column reply_notifications_enabled, drop column social_asked_at;
alter table public.app_config drop column comment_notifications_enabled, drop column social_notification_daily_cap, drop column social_notify_delay_seconds, drop column social_notify_cooldown_seconds;
commit;
