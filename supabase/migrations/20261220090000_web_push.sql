-- Web Push for the iPhone web app (docs/PWA.md). NOT for `main` before the owner approves that branch.
--   * web_push_subscriptions: server-only rows (endpoint + the browser's two public encryption values), bound to the registering auth session
--     exactly like push_tokens; written only through register_web_push_subscription / unregister_web_push_subscription.
--   * app_config.web_push_enabled: a second switch, OFF by default. While it is off, subscriptions are invisible to eligibility, claims and
--     dispatch: everything behaves as before this migration. notifications_enabled still switches off both transports.
--   * a run names the transports it can send ('expo', 'web'). The original notify_claim / notify_recheck are pinned to 'expo', so a
--     dispatcher that knows nothing about Web Push never claims work for a web-only account; notify_claim_transports and
--     notify_recheck_targets are the Web Push aware entry points. The tick's due check sees every enabled transport.
--   * Web Push has no receipts: notify_complete accepts { "sub": <subscription id>, "status": "ok"|"gone"|"error" } and writes no delivery row.
-- Every other function replaced below keeps its previous body except for the marked web lines. Rollback: supabase/rollback/.
set local role postgres;

alter table public.app_config add column web_push_enabled boolean not null default false;

-- The push services browsers use, and nothing else. The dispatcher checks the same list again before every request.
create function private.is_web_push_endpoint(p_endpoint text) returns boolean
language sql immutable set search_path = ''
as $$ select p_endpoint is not null and pg_catalog.length(p_endpoint) <= 2048
         and p_endpoint ~ '^https://(web\.push\.apple\.com|fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.notify\.windows\.com)/[A-Za-z0-9._~!$&''()*+,;=:@%/?-]+$' $$;

create table public.web_push_subscriptions (
  id uuid primary key default gen_random_uuid(),                                          -- what dispatch results refer to; replaced whenever the row changes owner or keys
  user_id uuid not null references public.profiles (id) on delete cascade,
  endpoint text not null unique check (private.is_web_push_endpoint(endpoint)),
  p256dh text not null check (p256dh ~ '^B[A-P][A-Za-z0-9_-]{84}[AEIMQUYcgkosw048]$'),    -- 65 bytes, first byte 0x04, unpadded base64url
  auth text not null check (auth ~ '^[A-Za-z0-9_-]{21}[AQgw]$'),                          -- 16 bytes, unpadded base64url
  session_id uuid,                                                                        -- the auth session that registered it
  updated_at timestamptz not null default now()
);
create index web_push_subscriptions_user_idx on public.web_push_subscriptions (user_id);
alter table public.web_push_subscriptions enable row level security;
revoke all on table public.web_push_subscriptions from public, anon, authenticated, service_role;

-- ===== transports ==============================================================================================================================
-- A transaction-local setting that can only NARROW delivery: unset means every transport, and 'web' additionally needs the switch.
create function private.push_transport_on(p_transport text) returns boolean
language sql stable security definer set search_path = ''
as $$
  select case when p_transport = 'web' and not coalesce((select c.web_push_enabled from public.app_config c), false) then false
              else p_transport = any (pg_catalog.string_to_array(coalesce(nullif(pg_catalog.current_setting('ourviyo.push_transports', true), ''), 'expo,web'), ',')) end $$;
create function private.use_push_transports(p_transports text[]) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if p_transports is not null and (pg_catalog.cardinality(p_transports) < 1 or pg_catalog.array_position(p_transports, null) is not null
       or not p_transports <@ array['expo', 'web']) then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  perform pg_catalog.set_config('ourviyo.push_transports', coalesce(pg_catalog.array_to_string(p_transports, ','), ''), true);
end $$;

-- ===== registration ============================================================================================================================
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
create function private.api_register_web_push_subscription(p_endpoint text, p_p256dh text, p_auth text) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if not private.session_is_live() then raise exception 'not_authorized' using errcode = '42501'; end if;
  perform private.register_web_push_subscription_core((select auth.uid()), null, p_endpoint, p_p256dh, p_auth, ((select auth.jwt() ->> 'session_id'))::uuid);
end $$;
create function public.register_web_push_subscription(p_endpoint text, p_p256dh text, p_auth text) returns void
language sql volatile security invoker set search_path = ''
as $$ select private.api_register_web_push_subscription(p_endpoint, p_p256dh, p_auth) $$;

create function private.unregister_web_push_subscription_core(p_uid uuid, p_endpoint text) returns void
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '8s'
as $$
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  delete from public.web_push_subscriptions w where w.endpoint = p_endpoint and w.user_id = p_uid;   -- only the caller's own; idempotent
end $$;
create function private.api_unregister_web_push_subscription(p_endpoint text) returns void
language sql security definer set search_path = ''
as $$ select private.unregister_web_push_subscription_core((select auth.uid()), p_endpoint) $$;
create function public.unregister_web_push_subscription(p_endpoint text) returns void
language sql volatile security invoker set search_path = ''
as $$ select private.api_unregister_web_push_subscription(p_endpoint) $$;

-- ===== eligibility: an account is reachable through any enabled transport (previous body: migration 26) ========================================
create or replace function private.has_live_push_token(p_uid uuid, p_as_of timestamptz) returns boolean
language sql stable security definer set search_path = ''
as $$ select (private.push_transport_on('expo')
              and exists (select 1 from public.push_tokens t join auth.sessions s on s.id = t.session_id and s.user_id = t.user_id
                           where t.user_id = p_uid and (s.not_after is null or s.not_after > p_as_of)
                             and t.updated_at > p_as_of - interval '14 days'))
          or (private.push_transport_on('web')
              and exists (select 1 from public.web_push_subscriptions w join auth.sessions s on s.id = w.session_id and s.user_id = w.user_id
                           where w.user_id = p_uid and (s.not_after is null or s.not_after > p_as_of)
                             and w.updated_at > p_as_of - interval '14 days')) $$;

-- ===== account deletion request (previous body: migration 26, plus one delete)
create or replace function private.profiles_drop_push_tokens() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.deletion_requested_at is not null and old.deletion_requested_at is null then
    delete from public.push_tokens t where t.user_id = new.id;
    delete from public.web_push_subscriptions w where w.user_id = new.id;
  end if;
  return new;
end $$;

-- ===== retention (previous body: migration 26, plus two deletes)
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
  delete from public.web_push_subscriptions w where w.updated_at < p_as_of - interval '90 days';
  get diagnostics v_m = row_count; v_n := v_n + v_m;
  delete from public.web_push_subscriptions w where not exists (select 1 from auth.sessions s where s.id = w.session_id and s.user_id = w.user_id);
  get diagnostics v_m = row_count; v_n := v_n + v_m;
  return v_n;
end $$;

-- ===== reminder claim (previous body: migration 27; only the "has a device" condition changed)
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
         and ((private.push_transport_on('expo') and exists (select 1 from public.push_tokens t where t.user_id = r.user_id))
              or (private.push_transport_on('web') and exists (select 1 from public.web_push_subscriptions ws where ws.user_id = r.user_id)))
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

-- ===== recheck (previous body: migration 27; adds the `web` column and the transport conditions). A changed result type needs drop + create
drop function private.notify_recheck_core(timestamptz, uuid[]);
create function private.notify_recheck_core(p_as_of timestamptz, p_claims uuid[])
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

-- ===== the original entry points, pinned to Expo (same signatures and results as migration 27)
create or replace function private.api_notify_claim(p_nonce text) returns table (claim_id uuid, user_id uuid, kind text, story_id uuid)
language plpgsql security definer set search_path = ''
as $$
begin
  perform private.notify_consume_nonce(pg_catalog.clock_timestamp(), p_nonce);
  -- this is the entry point of a dispatcher without VAPID secrets: with Web Push switched on and browsers waiting, the heartbeat must say so
  if exists (select 1 from public.app_config c where c.notifications_enabled and c.web_push_enabled)
     and exists (select 1 from public.web_push_subscriptions w
                   join auth.sessions s on s.id = w.session_id and s.user_id = w.user_id
                   join public.notification_prefs np on np.user_id = w.user_id and np.push_opt_in_at is not null
                  where (s.not_after is null or s.not_after > pg_catalog.clock_timestamp()) and w.updated_at > pg_catalog.clock_timestamp() - interval '14 days') then
    perform private.notify_note_credential_error(pg_catalog.clock_timestamp());
  end if;
  perform private.use_push_transports(array['expo']);
  return query select * from private.notify_claim_work(pg_catalog.clock_timestamp(), 100);
  perform private.use_push_transports(null);
end $$;
create or replace function private.api_notify_recheck(p_claims uuid[]) returns table (claim_id uuid, user_id uuid, kind text, story_id uuid, tag text, tokens text[], platforms text[], ttl_seconds integer)
language plpgsql security definer set search_path = ''
as $$
begin
  perform private.use_push_transports(array['expo']);
  return query select r.claim_id, r.user_id, r.kind, r.story_id, r.tag, r.tokens, r.platforms, r.ttl_seconds from private.notify_recheck_core(pg_catalog.clock_timestamp(), p_claims) r;
  perform private.use_push_transports(null);
end $$;

-- ===== completion (previous body: migration 27; adds Web Push results)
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

-- ===== monitoring: counts only (previous body: migration 27, plus two keys)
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
    'tokens', (select pg_catalog.count(*) from public.push_tokens),
    'web_push_enabled', (select c.web_push_enabled from public.app_config c),
    'web_subscriptions', (select pg_catalog.count(*) from public.web_push_subscriptions)) $$;

-- ===== maintenance gate (previous body: migration 33; sign-out can still remove a web subscription)
create or replace function private.refuse_in_maintenance() returns void
language plpgsql stable security definer set search_path = ''
as $$
begin
  if exists (select 1 from public.app_config c where c.maintenance_mode)
     and coalesce(pg_catalog.current_setting('request.path', true), '') not in
         ('/rpc/app_status', '/rpc/request_account_deletion', '/rpc/get_deletion_status', '/rpc/unregister_push_token', '/rpc/unregister_web_push_subscription') then
    raise exception 'maintenance' using errcode = 'PT503';
  end if;
end $$;

-- ===== Web Push aware dispatcher entry points (service_role only) =============================================================================
create function private.api_notify_claim_transports(p_nonce text, p_transports text[]) returns table (claim_id uuid, user_id uuid, kind text, story_id uuid)
language plpgsql security definer set search_path = ''
as $$
begin
  perform private.notify_consume_nonce(pg_catalog.clock_timestamp(), p_nonce);
  if p_transports is null then raise exception 'invalid_request' using errcode = '22023'; end if;
  perform private.use_push_transports(p_transports);
  -- a run without the Expo credential leaves native-only work pending; if there are devices that need it, the heartbeat must say so
  if not 'expo' = any (p_transports)
     and exists (select 1 from public.app_config c where c.notifications_enabled)
     and exists (select 1 from public.push_tokens t
                   join auth.sessions s on s.id = t.session_id and s.user_id = t.user_id
                   join public.notification_prefs np on np.user_id = t.user_id and np.push_opt_in_at is not null
                  where (s.not_after is null or s.not_after > pg_catalog.clock_timestamp()) and t.updated_at > pg_catalog.clock_timestamp() - interval '14 days') then
    perform private.notify_note_credential_error(pg_catalog.clock_timestamp());
  end if;
  return query select * from private.notify_claim_work(pg_catalog.clock_timestamp(), 100);
  perform private.use_push_transports(null);
end $$;
create function public.notify_claim_transports(p_nonce text, p_transports text[]) returns table (claim_id uuid, user_id uuid, kind text, story_id uuid)
language sql volatile security invoker set search_path = ''
as $$ select * from private.api_notify_claim_transports(p_nonce, p_transports) $$;

create function private.api_notify_recheck_targets(p_claims uuid[], p_transports text[]) returns table (claim_id uuid, user_id uuid, kind text, story_id uuid, tag text, tokens text[], platforms text[], ttl_seconds integer, web jsonb)
language plpgsql security definer set search_path = ''
as $$
begin
  if p_transports is null then raise exception 'invalid_request' using errcode = '22023'; end if;
  perform private.use_push_transports(p_transports);
  return query select * from private.notify_recheck_core(pg_catalog.clock_timestamp(), p_claims);
  perform private.use_push_transports(null);
end $$;
create function public.notify_recheck_targets(p_claims uuid[], p_transports text[]) returns table (claim_id uuid, user_id uuid, kind text, story_id uuid, tag text, tokens text[], platforms text[], ttl_seconds integer, web jsonb)
language sql volatile security invoker set search_path = ''
as $$ select * from private.api_notify_recheck_targets(p_claims, p_transports) $$;

-- ===== grants (after every create and replace: the default-deny trigger resets them) ==========================================================
revoke all on function
  private.is_web_push_endpoint(text), private.push_transport_on(text), private.use_push_transports(text[]),
  private.register_web_push_subscription_core(uuid, timestamptz, text, text, text, uuid), private.api_register_web_push_subscription(text, text, text), public.register_web_push_subscription(text, text, text),
  private.unregister_web_push_subscription_core(uuid, text), private.api_unregister_web_push_subscription(text), public.unregister_web_push_subscription(text),
  private.api_notify_claim_transports(text, text[]), public.notify_claim_transports(text, text[]),
  private.api_notify_recheck_targets(uuid[], text[]), public.notify_recheck_targets(uuid[], text[]),
  private.has_live_push_token(uuid, timestamptz), private.profiles_drop_push_tokens(), private.cleanup_job_history(timestamptz),
  private.claim_section_reminders(timestamptz, integer), private.api_notify_claim(text), private.notify_recheck_core(timestamptz, uuid[]), private.api_notify_recheck(uuid[]),
  private.notify_complete_core(timestamptz, uuid, jsonb, boolean), private.notify_status_core(timestamptz), private.refuse_in_maintenance()
  from public, anon, authenticated, service_role;
grant execute on function
  private.api_register_web_push_subscription(text, text, text), public.register_web_push_subscription(text, text, text),
  private.api_unregister_web_push_subscription(text), public.unregister_web_push_subscription(text),
  private.refuse_in_maintenance()
  to authenticated;
grant execute on function
  private.api_notify_claim(text), private.api_notify_recheck(uuid[]),
  private.api_notify_claim_transports(text, text[]), public.notify_claim_transports(text, text[]),
  private.api_notify_recheck_targets(uuid[], text[]), public.notify_recheck_targets(uuid[], text[])
  to service_role;

notify pgrst, 'reload schema';
