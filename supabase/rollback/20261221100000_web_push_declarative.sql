-- Rollback of 20261221100000_web_push_declarative.sql: the functions as 20261220090000_web_push.sql defined them.
set local role postgres;

drop function if exists public.record_web_push_events(jsonb);
drop function if exists private.api_record_web_push_events(jsonb);
drop function if exists private.record_web_push_events_core(uuid, timestamptz, jsonb);
drop table if exists public.web_push_receipts;

drop function private.register_web_push_subscription_core(uuid, timestamptz, text, text, text, uuid, text);
create function private.register_web_push_subscription_core(p_uid uuid, p_as_of timestamptz, p_endpoint text, p_p256dh text, p_auth text, p_session uuid default null) returns void
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '8s'
as $$
declare v_now timestamptz := coalesce(p_as_of, pg_catalog.clock_timestamp()); v_calls integer;
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  perform private.lock_active_user(p_uid);                                              -- refuses an account being deleted
  if exists (select 1 from public.web_push_subscriptions w where w.endpoint = p_endpoint and w.user_id = p_uid and w.p256dh = p_p256dh and w.auth = p_auth) then
    -- a routine refresh of the caller's own, unchanged subscription: not counted against the rate limit, at most one write a minute
    update public.web_push_subscriptions w set updated_at = v_now, session_id = p_session
     where w.endpoint = p_endpoint and w.user_id = p_uid
       and (w.updated_at <= v_now - interval '1 minute' or w.session_id is distinct from p_session);
    return;
  end if;
  insert into public.push_token_rate as r (user_id, window_start, calls) values (p_uid, pg_catalog.date_trunc('hour', v_now), 1)   -- shared with register_push_token
    on conflict (user_id, window_start) do update set calls = r.calls + 1 returning r.calls into v_calls;
  if v_calls > 20 then raise exception 'rate_limited' using errcode = 'P0001'; end if;
  if not private.is_web_push_endpoint(p_endpoint) then raise exception 'invalid_endpoint' using errcode = '22023'; end if;
  if p_p256dh is null or p_p256dh !~ '^B[A-P][A-Za-z0-9_-]{84}[AEIMQUYcgkosw048]$' or p_auth is null or p_auth !~ '^[A-Za-z0-9_-]{21}[AQgw]$' then
    raise exception 'invalid_keys' using errcode = '22023';                             -- checked here, so a constraint error can never echo the values
  end if;
  -- an endpoint that belonged to another account MOVES to the caller (the browser changed hands); a new id, so that nothing still in flight
  -- for the previous owner or the previous keys can remove this registration
  insert into public.web_push_subscriptions as w (user_id, endpoint, p256dh, auth, session_id, updated_at) values (p_uid, p_endpoint, p_p256dh, p_auth, p_session, v_now)
    on conflict (endpoint) do update set id = gen_random_uuid(), user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, session_id = excluded.session_id, updated_at = excluded.updated_at;
  delete from public.web_push_subscriptions w                                           -- at most 5 per user: the oldest are dropped
   where w.user_id = p_uid and w.id in (select x.id from public.web_push_subscriptions x where x.user_id = p_uid order by x.updated_at desc, x.id offset 5);
end $$;
create or replace function private.api_register_web_push_subscription(p_endpoint text, p_p256dh text, p_auth text) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if not private.session_is_live() then raise exception 'not_authorized' using errcode = '42501'; end if;
  perform private.register_web_push_subscription_core((select auth.uid()), null, p_endpoint, p_p256dh, p_auth, ((select auth.jwt() ->> 'session_id'))::uuid);
end $$;
create or replace function private.notify_recheck_core(p_as_of timestamptz, p_claims uuid[])
returns table (claim_id uuid, user_id uuid, kind text, story_id uuid, tag text, tokens text[], platforms text[], ttl_seconds integer, web jsonb)
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '15s'
as $$
#variable_conflict use_column
declare
  v_cfg public.app_config%rowtype; c record; v_left integer; v_ttl integer; v_story uuid; v_tokens text[]; v_plat text[]; v_web jsonb; v_count integer;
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
    -- the CURRENT tokens and web subscriptions of this account only, for the transports of this run
    v_tokens := null; v_plat := null; v_web := null;
    if private.push_transport_on('web') then
      select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', w.id, 'endpoint', w.endpoint, 'p256dh', w.p256dh, 'auth', w.auth) order by w.updated_at desc, w.id)
        into v_web from public.web_push_subscriptions w join auth.sessions s on s.id = w.session_id and s.user_id = w.user_id
       where w.user_id = c.uid and (s.not_after is null or s.not_after > p_as_of) and w.updated_at > p_as_of - interval '14 days';
    end if;
    select pg_catalog.array_agg(t.token order by t.updated_at desc, t.token), pg_catalog.array_agg(t.platform order by t.updated_at desc, t.token)
      into v_tokens, v_plat from public.push_tokens t join auth.sessions s on s.id = t.session_id and s.user_id = t.user_id
     where private.push_transport_on('expo') and t.user_id = c.uid and (s.not_after is null or s.not_after > p_as_of) and t.updated_at > p_as_of - interval '14 days';                 -- only tokens whose registering session is still alive
    if v_tokens is null and v_web is null then
      update public.capture_reminders x set status = 'pending', claimed_at = null, notify_claim_id = null where x.notify_claim_id = c.cid and x.status = 'claimed';   -- no usable token: unsent, stays eligible
      update public.story_member_reveals x set notify_status = 'pending', notify_claimed_at = null, notify_claim_id = null where x.notify_claim_id = c.cid and x.notify_status = 'claimed';
      perform private.notify_close_claim(c.cid, 'released');
      continue;
    end if;
    update public.notification_claims n set state = 'dispatching', dispatched_at = p_as_of where n.claim_id = c.cid;      -- tokens are handed out ONCE: a second recheck of this claim returns nothing
    claim_id := c.cid; user_id := c.uid; kind := c.k; story_id := v_story; tag := private.notification_tag(c.uid);
    tokens := coalesce(v_tokens, '{}'); platforms := coalesce(v_plat, '{}'); web := coalesce(v_web, '[]'::jsonb); ttl_seconds := v_ttl;
    return next;
  end loop;
end $$;

alter table public.web_push_subscriptions drop column origin;

revoke all on function
  private.register_web_push_subscription_core(uuid, timestamptz, text, text, text, uuid), private.api_register_web_push_subscription(text, text, text), private.notify_recheck_core(timestamptz, uuid[])
  from public, anon, authenticated, service_role;
grant execute on function private.api_register_web_push_subscription(text, text, text) to authenticated;

notify pgrst, 'reload schema';
