-- Rollback of migration 20261220090000_web_push (owner-run, in the SQL editor or with supabase db query). DELETES every Web Push
-- subscription; Expo tokens, preferences, claims and history are untouched. Every replaced function gets its previous body back, verbatim.
-- Order: first unset the three WEB_PUSH_* secrets (or redeploy the previous send-notifications), then run this, then run
--   supabase migration repair --status reverted 20261220090000 --remote="$REF"
-- After rolling back, revert the guard-test edit in 020 and delete test 380.
begin;
set local role postgres;
drop function public.notify_recheck_targets(uuid[], text[]);
drop function private.api_notify_recheck_targets(uuid[], text[]);
drop function public.notify_claim_transports(text, text[]);
drop function private.api_notify_claim_transports(text, text[]);
drop function public.register_web_push_subscription(text, text, text);
drop function private.api_register_web_push_subscription(text, text, text);
drop function private.register_web_push_subscription_core(uuid, timestamptz, text, text, text, uuid);
drop function public.unregister_web_push_subscription(text);
drop function private.api_unregister_web_push_subscription(text);
drop function private.unregister_web_push_subscription_core(uuid, text);
drop function private.notify_recheck_core(timestamptz, uuid[]);
create function private.notify_recheck_core(p_as_of timestamptz, p_claims uuid[])
returns table (claim_id uuid, user_id uuid, kind text, story_id uuid, tag text, tokens text[], platforms text[], ttl_seconds integer)
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '15s'
as $$
#variable_conflict use_column
declare
  v_cfg public.app_config%rowtype; c record; v_left integer; v_ttl integer; v_story uuid; v_tokens text[]; v_plat text[]; v_count integer;
begin
  select * into v_cfg from public.app_config;
  if p_claims is null or pg_catalog.cardinality(p_claims) > 200 then raise exception 'invalid_request' using errcode = '22023'; end if;
  for c in select n.claim_id as cid, n.user_id as uid, n.kind as k from public.notification_claims n where n.claim_id = any (p_claims) and n.state = 'claimed' order by n.created_at, n.claim_id for update of n loop
    -- account, switch and preferences first
    if not v_cfg.notifications_enabled then                                                   -- switched off in the meantime: nothing was sent, so keep everything for later
      update public.capture_reminders x set status = 'pending', claimed_at = null, notify_claim_id = null where x.notify_claim_id = c.cid and x.status = 'claimed';
      update public.story_member_reveals x set notify_status = 'pending', notify_claimed_at = null, notify_claim_id = null where x.notify_claim_id = c.cid and x.notify_status = 'claimed';
      perform private.notify_close_claim(c.cid, 'released');
      continue;
    end if;
    if not exists (select 1 from public.notification_prefs np where np.user_id = c.uid and np.push_opt_in_at is not null)   -- never without the in-app opt-in
       or not exists (select 1 from public.profiles p where p.id = c.uid and p.deletion_requested_at is null and p.onboarded_at is not null)   -- never to an account that has not onboarded
       or not coalesce((select case when c.k = 'capture' then np.capture_reminders_enabled else np.highlight_ready_enabled end from public.notification_prefs np where np.user_id = c.uid), true) then
      update public.capture_reminders x set status = 'skipped', skip_reason = 'recheck_account_or_prefs' where x.notify_claim_id = c.cid and x.status = 'claimed';
      update public.story_member_reveals x set notify_status = 'skipped', notify_skip_reason = 'recheck_account_or_prefs' where x.notify_claim_id = c.cid and x.notify_status = 'claimed';
      perform private.notify_close_claim(c.cid, 'skipped');
      continue;
    end if;
    if c.k = 'capture' then
      -- (1) the section is over or about to be (or the story is no longer open): closed for good
      update public.capture_reminders x set status = 'skipped', skip_reason = 'section_ended'
       where x.notify_claim_id = c.cid and x.status = 'claimed'
         and not exists (select 1 from public.daily_stories s
                           join public.member_day_windows w on w.story_id = s.id and w.user_id = x.user_id and w.has_window and w.active_opens_at is not null
                           join lateral private.section_effective(w.active_opens_at, w.opens_at, w.closes_at, s.photo_limit::integer) e on e.k = x.k
                           join public.circles ci on ci.id = s.circle_id and ci.deleted_at is null
                          where s.id = x.story_id and s.status = 'open' and p_as_of < e.ends_at - interval '60 seconds');
      -- (2) quiet hours (at the send instant or now): DROPPED, never deferred
      update public.capture_reminders x set status = 'skipped', skip_reason = 'quiet_hours'
        from public.member_day_windows w, public.notification_prefs np
       where x.notify_claim_id = c.cid and x.status = 'claimed' and w.story_id = x.story_id and w.user_id = x.user_id and np.user_id = x.user_id
         and (private.in_quiet_hours(np.quiet_hours_start, np.quiet_hours_end, w.tz, p_as_of) or private.in_quiet_hours(np.quiet_hours_start, np.quiet_hours_end, w.tz, x.send_at));
      -- (3) anything else that is only transiently ineligible (the section was filled, the member left): provably unsent, so the row goes back to
      --     pending untouched and stays eligible if the situation reverses (a removed photo makes the section reminder-eligible again)
      update public.capture_reminders x set status = 'pending', claimed_at = null, notify_claim_id = null
       where x.notify_claim_id = c.cid and x.status = 'claimed'
         and not (exists (select 1 from public.daily_stories s where s.id = x.story_id
                            and exists (select 1 from public.circle_memberships m where m.circle_id = s.circle_id and m.user_id = x.user_id and m.left_at is null and m.first_eligible_date <= s.local_date)
                            and not exists (select 1 from public.daily_posts d where d.circle_id = s.circle_id and d.user_id = x.user_id and d.local_date = s.local_date and d.section = x.k and d.status = 'ready')));
      select pg_catalog.count(*)::integer, pg_catalog.min(pg_catalog.floor(extract(epoch from (e.ends_at - p_as_of)))::integer)
        into v_count, v_left
        from public.capture_reminders x
        join public.daily_stories s on s.id = x.story_id
        join public.member_day_windows w on w.story_id = s.id and w.user_id = x.user_id
        join lateral private.section_effective(w.active_opens_at, w.opens_at, w.closes_at, s.photo_limit::integer) e on e.k = x.k
       where x.notify_claim_id = c.cid and x.status = 'claimed';
      v_story := null; v_ttl := greatest(60, coalesce(v_left, 60));                              -- never delivered after the earliest section ends
    else
      -- quiet hours saved since the claim: DEFER (back to pending, sent when they end, still bounded by the stale cutoff)
      update public.story_member_reveals x set notify_status = 'pending', notify_claimed_at = null, notify_claim_id = null
        from public.profiles pr
        left join public.notification_prefs np on np.user_id = pr.id
       where x.notify_claim_id = c.cid and x.notify_status = 'claimed' and pr.id = x.user_id
         and private.in_quiet_hours(np.quiet_hours_start, np.quiet_hours_end, coalesce((select w.tz from public.member_day_windows w where w.story_id = x.story_id and w.user_id = x.user_id), pr.timezone, 'UTC'), p_as_of);
      update public.story_member_reveals x set notify_status = 'skipped', notify_skip_reason = 'recheck_ineligible'
       where x.notify_claim_id = c.cid and x.notify_status = 'claimed'
         and not (private.story_viewable(x.user_id, x.story_id, p_as_of)
                  and exists (select 1 from private.story_visible_posts(x.story_id))
                  and x.reveal_at > p_as_of - pg_catalog.make_interval(hours => v_cfg.stale_notification_hours));
      select pg_catalog.count(*)::integer, case when pg_catalog.count(*) = 1 then pg_catalog.min(x.story_id::text)::uuid else null end,
             coalesce(pg_catalog.min(pg_catalog.floor(extract(epoch from (x.reveal_at + pg_catalog.make_interval(hours => v_cfg.stale_notification_hours) - p_as_of)))::integer), 60)
        into v_count, v_story, v_ttl
        from public.story_member_reveals x where x.notify_claim_id = c.cid and x.notify_status = 'claimed';
      v_ttl := greatest(60, v_ttl);
    end if;
    if coalesce(v_count, 0) = 0 then perform private.notify_close_claim(c.cid, case when c.k = 'highlight' then 'released' else 'skipped' end); continue; end if;
    -- the CURRENT tokens of this account only
    select pg_catalog.array_agg(t.token order by t.updated_at desc, t.token), pg_catalog.array_agg(t.platform order by t.updated_at desc, t.token)
      into v_tokens, v_plat from public.push_tokens t join auth.sessions s on s.id = t.session_id and s.user_id = t.user_id
     where t.user_id = c.uid and (s.not_after is null or s.not_after > p_as_of) and t.updated_at > p_as_of - interval '14 days';                 -- only tokens whose registering session is still alive
    if v_tokens is null then
      update public.capture_reminders x set status = 'pending', claimed_at = null, notify_claim_id = null where x.notify_claim_id = c.cid and x.status = 'claimed';   -- no usable token: unsent, stays eligible
      update public.story_member_reveals x set notify_status = 'pending', notify_claimed_at = null, notify_claim_id = null where x.notify_claim_id = c.cid and x.notify_status = 'claimed';
      perform private.notify_close_claim(c.cid, 'released');
      continue;
    end if;
    update public.notification_claims n set state = 'dispatching', dispatched_at = p_as_of where n.claim_id = c.cid;      -- tokens are handed out ONCE: a second recheck of this claim returns nothing
    claim_id := c.cid; user_id := c.uid; kind := c.k; story_id := v_story; tag := private.notification_tag(c.uid);
    tokens := v_tokens; platforms := v_plat; ttl_seconds := v_ttl;
    return next;
  end loop;
end $$;
create or replace function private.api_notify_recheck(p_claims uuid[]) returns table (claim_id uuid, user_id uuid, kind text, story_id uuid, tag text, tokens text[], platforms text[], ttl_seconds integer)
language sql security definer set search_path = ''
as $$ select * from private.notify_recheck_core(pg_catalog.clock_timestamp(), p_claims) $$;
create or replace function private.api_notify_claim(p_nonce text) returns table (claim_id uuid, user_id uuid, kind text, story_id uuid)
language plpgsql security definer set search_path = ''
as $$
begin
  perform private.notify_consume_nonce(pg_catalog.clock_timestamp(), p_nonce);
  return query select * from private.notify_claim_work(pg_catalog.clock_timestamp(), 100);
end $$;
create or replace function private.has_live_push_token(p_uid uuid, p_as_of timestamptz) returns boolean
language sql stable security definer set search_path = ''
as $$ select exists (select 1 from public.push_tokens t join auth.sessions s on s.id = t.session_id and s.user_id = t.user_id
                      where t.user_id = p_uid and (s.not_after is null or s.not_after > p_as_of)
                        and t.updated_at > p_as_of - interval '14 days') $$;
create or replace function private.profiles_drop_push_tokens() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.deletion_requested_at is not null and old.deletion_requested_at is null then
    delete from public.push_tokens t where t.user_id = new.id;
  end if;
  return new;
end $$;
create or replace function private.cleanup_job_history(p_as_of timestamptz default pg_catalog.clock_timestamp()) returns integer
language plpgsql security definer set search_path = ''
as $$
declare v_n integer := 0; v_m integer;
begin
  delete from cron.job_run_details r where coalesce(r.end_time, r.start_time) < p_as_of - interval '7 days';
  get diagnostics v_m = row_count; v_n := v_n + v_m;
  delete from public.invite_attempts a where a.attempted_at < p_as_of - interval '7 days';
  get diagnostics v_m = row_count; v_n := v_n + v_m;
  delete from public.deletion_jobs d where d.status = 'done' and d.finished_at < p_as_of - interval '30 days';
  get diagnostics v_m = row_count; v_n := v_n + v_m;
  delete from public.job_runs j where j.started_at < p_as_of - interval '30 days';
  get diagnostics v_m = row_count; v_n := v_n + v_m;
  delete from public.ownership_transfer_requests t where t.status <> 'pending' and t.resolved_at < p_as_of - interval '30 days';
  get diagnostics v_m = row_count; v_n := v_n + v_m;
  delete from public.image_access_rate q where q.window_start < p_as_of - interval '1 day';
  get diagnostics v_m = row_count; v_n := v_n + v_m;
  delete from public.push_token_rate q where q.window_start < p_as_of - interval '1 day';
  get diagnostics v_m = row_count; v_n := v_n + v_m;
  delete from public.push_deliveries d where d.created_at < p_as_of - interval '2 days';
  get diagnostics v_m = row_count; v_n := v_n + v_m;
  delete from public.notification_daily_counts c where c.local_date < (p_as_of - interval '3 days')::date;
  get diagnostics v_m = row_count; v_n := v_n + v_m;
  delete from public.push_tokens t where t.updated_at < p_as_of - interval '90 days';   -- a device that never came back
  get diagnostics v_m = row_count; v_n := v_n + v_m;
  delete from public.push_tokens t where not exists (select 1 from auth.sessions s where s.id = t.session_id and s.user_id = t.user_id);   -- session ended (sign-out, revocation, account switch) or never recorded
  get diagnostics v_m = row_count; v_n := v_n + v_m;
  return v_n;
end $$;
create or replace function private.claim_section_reminders(p_as_of timestamptz, p_limit integer default 100)
returns table (reminder_key text, user_id uuid, circle_id uuid, story_id uuid, section smallint, send_at timestamptz, bucket_start timestamptz)
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '15s'
as $$
#variable_conflict use_column
begin
  if p_as_of is null or p_limit is null or p_limit not between 1 and 1000 then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  return query
    with due as materialized (
      select r.story_id, r.user_id, r.k, s.circle_id
        from public.capture_reminders r
        join public.daily_stories s on s.id = r.story_id and s.status = 'open'
        join public.member_day_windows w on w.story_id = r.story_id and w.user_id = r.user_id and w.has_window and w.active_opens_at is not null
        join lateral private.section_effective(w.active_opens_at, w.opens_at, w.closes_at, s.photo_limit::integer) e on e.k = r.k
        join public.circles c on c.id = s.circle_id and c.deleted_at is null
        join public.profiles p on p.id = r.user_id and p.deletion_requested_at is null
        left join public.notification_prefs np on np.user_id = r.user_id
       where r.status = 'pending' and r.send_at <= p_as_of and p_as_of < e.ends_at
         and exists (select 1 from public.circle_memberships m where m.circle_id = s.circle_id and m.user_id = r.user_id
                        and m.left_at is null and m.first_eligible_date <= s.local_date)
         and coalesce(np.capture_reminders_enabled, true)
         and exists (select 1 from public.push_tokens t where t.user_id = r.user_id)
         and np.push_opt_in_at is not null                                             -- never claim for an account that has not opted in inside the app (it stays pending, untouched, eligible if it opts in before the section ends)
         and not exists (select 1 from public.daily_posts d where d.circle_id = s.circle_id and d.user_id = r.user_id
                            and d.local_date = s.local_date and d.section = r.k and d.status = 'ready')
         and not private.in_quiet_hours(np.quiet_hours_start, np.quiet_hours_end, w.tz, p_as_of)
       order by r.send_at, r.story_id, r.user_id, r.k
       limit p_limit
         for update of r skip locked
    ), claimed as (
      update public.capture_reminders r set status = 'claimed', claimed_at = p_as_of
        from due
       where r.story_id = due.story_id and r.user_id = due.user_id and r.k = due.k and r.status = 'pending'
      returning r.story_id, r.user_id, r.k, r.send_at, due.circle_id
    )
    select 'capture:' || x.story_id::text || ':' || x.user_id::text || ':' || x.k::text, x.user_id, x.circle_id, x.story_id, x.k, x.send_at,
           pg_catalog.to_timestamp(pg_catalog.floor(extract(epoch from x.send_at) / 900) * 900)
      from claimed x
     order by x.send_at, x.story_id, x.user_id, x.k;
end $$;
create or replace function private.notify_complete_core(p_as_of timestamptz, p_claim uuid, p_results jsonb, p_unconfirmed boolean default false) returns text
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '15s'
as $$
declare e jsonb; v_kind text; v_user uuid; v_ok integer := 0; v_dead integer := 0; v_other integer := 0; v_final text; v_disp timestamptz;
begin
  select n.kind, n.user_id, n.dispatched_at into v_kind, v_user, v_disp from public.notification_claims n where n.claim_id = p_claim and n.state = 'dispatching' for update;
  if not found then return 'ignored'; end if;                                                    -- already settled, or never dispatched: idempotent
  if p_results is not null and (jsonb_typeof(p_results) <> 'array' or jsonb_array_length(p_results) > 5) then raise exception 'invalid_request' using errcode = '22023'; end if;
  for e in select * from jsonb_array_elements(coalesce(p_results, '[]'::jsonb)) loop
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
create or replace function private.notify_status_core(p_as_of timestamptz) returns jsonb
language sql stable security definer set search_path = ''
as $$
  select pg_catalog.jsonb_build_object(
    'enabled', (select c.notifications_enabled from public.app_config c),
    'claimed_open', (select pg_catalog.count(*) from public.notification_claims n where n.state = 'claimed'),
    'claimed_stuck', (select pg_catalog.count(*) from public.notification_claims n where n.state = 'claimed' and n.created_at <= p_as_of - interval '10 minutes'),
    'receipts_pending', (select pg_catalog.count(*) from public.push_deliveries d where d.receipt_checked_at is null),
    'receipts_late', (select pg_catalog.count(*) from public.push_deliveries d where d.receipt_checked_at is null and d.created_at <= p_as_of - interval '45 minutes'),
    'last_dispatch_age_seconds', (select pg_catalog.floor(extract(epoch from (p_as_of - s.last_dispatch_at)))::integer from public.notification_state s),
    'credential_error_age_seconds', (select pg_catalog.floor(extract(epoch from (p_as_of - s.credential_error_at)))::integer from public.notification_state s),
    'tokens', (select pg_catalog.count(*) from public.push_tokens)) $$;
create or replace function private.refuse_in_maintenance() returns void
language plpgsql stable security definer set search_path = ''
as $$
begin
  if exists (select 1 from public.app_config c where c.maintenance_mode)
     and coalesce(pg_catalog.current_setting('request.path', true), '') not in
         ('/rpc/app_status', '/rpc/request_account_deletion', '/rpc/get_deletion_status', '/rpc/unregister_push_token') then
    raise exception 'maintenance' using errcode = 'PT503';
  end if;
end $$;
drop function private.use_push_transports(text[]);
drop function private.push_transport_on(text);
drop table public.web_push_subscriptions;
drop function private.is_web_push_endpoint(text);
alter table public.app_config drop column web_push_enabled;
revoke all on function
  private.has_live_push_token(uuid, timestamptz), private.profiles_drop_push_tokens(), private.cleanup_job_history(timestamptz),
  private.claim_section_reminders(timestamptz, integer), private.api_notify_claim(text), private.notify_recheck_core(timestamptz, uuid[]), private.api_notify_recheck(uuid[]),
  private.notify_complete_core(timestamptz, uuid, jsonb, boolean), private.notify_status_core(timestamptz), private.refuse_in_maintenance()
  from public, anon, authenticated, service_role;
grant execute on function private.refuse_in_maintenance() to authenticated;
grant execute on function private.api_notify_claim(text), private.api_notify_recheck(uuid[]) to service_role;
notify pgrst, 'reload schema';
commit;
