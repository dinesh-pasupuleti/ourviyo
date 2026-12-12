-- Migration 27 (Phase 6, stage 6.2): notification dispatch backend. docs/PHASE6_PLAN.md sections 5 to 8 and 11.
-- The Edge Function `send-notifications` is the only caller of the service-role entry points below; clients get nothing here.
--   notify_claim(nonce)        consume the single-use scheduler nonce, then CLAIM work: highlight-ready first, then section reminders
--                              (the Phase 4 `claim_section_reminders`), each user's due items consolidated into ONE logical notification,
--                              taken against the per-user daily budget (cap 10; reminders may use at most cap-1, so a highlight always fits)
--   notify_recheck(claims)     IMMEDIATELY BEFORE dispatch: re-evaluate membership, preferences, account status, quiet hours, section
--                              eligibility (still open, still unfilled) and story accessibility; failing items are skipped, the budget refunded;
--                              returns the user's CURRENT tokens (a token reassigned to another account is never used for the old one)
--   notify_complete(claim, r)  record accepted tickets, mark rows sent, invalidate tokens Expo reports as not registered
--   notify_release(claim, why) ONLY for a request Expo provably did not accept (nothing was sent): back to pending, bounded retries;
--                              an ambiguous outcome is never released (at-most-once logical claims)
--   notify_receipts_due / notify_settle_receipts   receipts about 15 minutes after sending, token invalidation, error classes only
--   invoke_notifications       the tick's cheap "is anything due" check, the nonce and the single pg_net call (header = the nonce only)
-- Everything is executable by service_role only (public wrappers over private definer functions), audited in 020.
set local role postgres;

-- ===== schema ===============================================================================================================================
alter table public.capture_reminders add column notify_claim_id uuid;
alter table public.story_member_reveals add column notify_claim_id uuid;
create index capture_reminders_claim_idx on public.capture_reminders (notify_claim_id) where notify_claim_id is not null;
create index story_member_reveals_claim_idx on public.story_member_reveals (notify_claim_id) where notify_claim_id is not null;

-- one row per logical notification: the budget is taken once and refunded at most once (the state transition guards it)
create table public.notification_claims (
  claim_id uuid primary key,
  user_id uuid not null references public.profiles (id) on delete cascade,
  local_date date not null,
  kind text not null check (kind in ('capture', 'highlight', 'test')),
  state text not null default 'claimed' check (state in ('claimed', 'dispatching', 'sent', 'skipped', 'released', 'lost')),   -- dispatching: tokens were handed to the dispatcher (never again)
  created_at timestamptz not null default now()
);
create index notification_claims_open_idx on public.notification_claims (created_at) where state in ('claimed', 'dispatching');
alter table public.push_deliveries add column receipt_claimed_until timestamptz;
alter table public.notification_claims add column dispatched_at timestamptz;   -- when the tokens were handed out: a not-registered answer never deletes a token registered after it
alter table public.notification_claims enable row level security;
revoke all on table public.notification_claims from public, anon, authenticated, service_role;

create table public.notify_nonces (
  nonce_hash bytea primary key,
  issued_at timestamptz not null,
  expires_at timestamptz not null
);
create unique index notify_nonces_one_idx on public.notify_nonces ((true));                  -- at most one outstanding nonce
alter table public.notify_nonces enable row level security;
revoke all on table public.notify_nonces from public, anon, authenticated, service_role;

create table public.notification_state (
  singleton boolean primary key default true check (singleton),
  last_dispatch_at timestamptz,
  credential_error_at timestamptz                                             -- the dispatcher reported a refused or invalid push credential (the owner must act)
);
insert into public.notification_state default values;
alter table public.notification_state enable row level security;
revoke all on table public.notification_state from public, anon, authenticated, service_role;

-- ===== daily budget (logical notifications per user per local day; highlight priority) ==================================================
-- local day = the user's profile zone at the claim instant. Reminders may use at most cap-1 slots, highlights up to the cap.
create function private.notification_budget_take(p_user uuid, p_as_of timestamptz, p_kind text) returns date
language plpgsql security definer set search_path = ''
as $$
declare v_cap integer; v_limit integer; v_date date; v_n smallint;
begin
  select c.daily_notification_cap into v_cap from public.app_config c;
  v_limit := case when p_kind = 'capture' then v_cap - 1 else v_cap end;
  if v_limit < 1 then return null; end if;
  select (p_as_of at time zone coalesce(p.timezone, 'UTC'))::date into v_date from public.profiles p where p.id = p_user;
  if v_date is null then return null; end if;
  insert into public.notification_daily_counts as d (user_id, local_date, n) values (p_user, v_date, 1)
    on conflict (user_id, local_date) do update set n = d.n + 1 where d.n < v_limit
    returning d.n into v_n;
  return case when v_n is null then null else v_date end;                                        -- null: no budget left
end $$;
create function private.notification_budget_refund(p_user uuid, p_date date) returns void
language sql security definer set search_path = ''
as $$ update public.notification_daily_counts d set n = greatest(d.n - 1, 0)::smallint where d.user_id = p_user and d.local_date = p_date $$;

-- Capture reminders are DROPPED, never deferred, when (a) their send instant or the evaluation instant falls inside the member's quiet hours, or
-- (b) they are more than 35 minutes late (a dispatcher outage, or notifications switched on after the instant): no backlog is ever delivered.
-- Filled sections and departed members are NOT closed here: a removed photo makes its section reminder-eligible again (approved strict-section
-- rule), so those rows are only filtered (claim, due check, recheck). Called by the tick (no HTTP needed) and by every claim run.
create function private.drop_unsendable_reminders(p_as_of timestamptz) returns integer
language plpgsql security definer set search_path = ''
as $$
declare v_n integer;
begin
  update public.capture_reminders x
     set status = 'skipped', skip_reason = case when x.send_at <= p_as_of - interval '35 minutes' then 'late' else 'quiet_hours' end
   where x.status = 'pending' and x.send_at <= p_as_of
     and (x.send_at <= p_as_of - interval '35 minutes'
          or exists (select 1 from public.member_day_windows w join public.notification_prefs np on np.user_id = x.user_id and np.quiet_hours_start is not null
                      where w.story_id = x.story_id and w.user_id = x.user_id and w.has_window
                        and (private.in_quiet_hours(np.quiet_hours_start, np.quiet_hours_end, w.tz, p_as_of)
                             or private.in_quiet_hours(np.quiet_hours_start, np.quiet_hours_end, w.tz, x.send_at))));
  get diagnostics v_n = row_count;
  return v_n;
end $$;

-- NOTE: `capture_reminder_candidates` (Phase 4, a read-only analysis function with no production caller) is deliberately NOT given this condition; delivery uses only this claim.
-- The Phase 4 reminder claim, with ONE added condition: the account must have opted in inside the app. Rows of accounts that have not are therefore never
-- claimed at all (no claim-and-hand-back churn); they stay pending and become claimable the moment the account opts in, while the section is still open.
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

-- A token is DELIVERABLE only for an account that opted in inside the app AND whose registering session is alive and recent (see has_live_push_token).
create function private.can_receive_push(p_uid uuid, p_as_of timestamptz) returns boolean
language sql stable security definer set search_path = ''
as $$ select private.has_live_push_token(p_uid, p_as_of)
          and exists (select 1 from public.notification_prefs np where np.user_id = p_uid and np.push_opt_in_at is not null) $$;

-- ===== claim ==================================================================================================================================
-- Work claim with an explicit instant (the nonce is consumed by the wrapper below). Returns one row per LOGICAL notification.
create function private.notify_claim_work(p_as_of timestamptz, p_limit integer default 100)
returns table (claim_id uuid, user_id uuid, kind text, story_id uuid)
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '20s'
as $$
#variable_conflict use_column
declare
  v_cfg public.app_config%rowtype; r record; v_claim uuid; v_date date;
begin
  select * into v_cfg from public.app_config;
  if not v_cfg.notifications_enabled then return; end if;                                       -- the kill switch: claim nothing

  -- stale highlights are never sent (the owner-approved 12 hour cutoff); empty stories never are
  update public.story_member_reveals x set notify_status = 'skipped', notify_skip_reason = 'stale'
   where x.notify_status = 'pending' and x.reveal_at <= p_as_of - pg_catalog.make_interval(hours => v_cfg.stale_notification_hours);
  update public.story_member_reveals x set notify_status = 'skipped', notify_skip_reason = 'empty_story'
    from public.daily_stories s where s.id = x.story_id and s.status = 'empty' and x.notify_status = 'pending';

  perform private.drop_unsendable_reminders(p_as_of);                                          -- quiet hours (at send time or now) and lateness: dropped, never deferred

  -- ----- highlight-ready: one logical notification per user, all that became due ------------------------------------------------------
  for r in
    select d.user_id as uid, pg_catalog.array_agg(d.story_id order by d.reveal_at, d.story_id) as stories
      from (select x.user_id, x.story_id, x.reveal_at
              from public.story_member_reveals x
              join public.daily_stories s on s.id = x.story_id and s.status = 'finalized' and s.current_revision >= 1
              join public.profiles p on p.id = x.user_id and p.deletion_requested_at is null and p.onboarded_at is not null
              left join public.member_day_windows w on w.story_id = x.story_id and w.user_id = x.user_id
              left join public.notification_prefs np on np.user_id = x.user_id
             where x.notify_status = 'pending' and x.reveal_at <= p_as_of
               and coalesce(np.highlight_ready_enabled, true)
               and private.can_receive_push(x.user_id, p_as_of)
               and private.story_viewable(x.user_id, x.story_id, p_as_of)                       -- accessible NOW (membership, D17, circle, finalized)
               and exists (select 1 from private.story_visible_posts(x.story_id))               -- non-empty
               and not private.in_quiet_hours(np.quiet_hours_start, np.quiet_hours_end, coalesce(w.tz, p.timezone, 'UTC'), p_as_of)
             order by x.reveal_at, x.story_id, x.user_id
             limit p_limit
               for update of x skip locked) d
     group by d.user_id order by min(d.reveal_at)
  loop
    v_date := private.notification_budget_take(r.uid, p_as_of, 'highlight');
    v_claim := gen_random_uuid();
    if v_date is null then
      update public.story_member_reveals x set notify_status = 'skipped', notify_skip_reason = 'daily_cap'
       where x.user_id = r.uid and x.story_id = any (r.stories) and x.notify_status = 'pending';
      continue;
    end if;
    insert into public.notification_claims (claim_id, user_id, local_date, kind, created_at) values (v_claim, r.uid, v_date, 'highlight', p_as_of);
    update public.story_member_reveals x set notify_status = 'claimed', notify_claimed_at = p_as_of, notify_claim_id = v_claim, attempts = x.attempts + 1
     where x.user_id = r.uid and x.story_id = any (r.stories) and x.notify_status = 'pending';
    claim_id := v_claim; user_id := r.uid; kind := 'highlight';
    story_id := case when pg_catalog.cardinality(r.stories) = 1 then r.stories[1] else null end;   -- a single story deep-links to it; several go to Home
    return next;
  end loop;

  -- ----- section reminders: the Phase 4 at-most-once claim, then consolidate per user and take the budget --------------------------------
  for r in
    select c.user_id as uid, pg_catalog.array_agg(c.story_id order by c.send_at, c.section) as stories, pg_catalog.array_agg(c.section order by c.send_at, c.section) as sections
      from private.claim_section_reminders(p_as_of, p_limit) c
     group by c.user_id
  loop
    if not private.can_receive_push(r.uid, p_as_of) then                                    -- no usable token now: hand the rows back untouched (they stay eligible)
      update public.capture_reminders x set status = 'pending', claimed_at = null
        from rows from (pg_catalog.unnest(r.stories), pg_catalog.unnest(r.sections)) as u (sid, k)
       where x.story_id = u.sid and x.k = u.k and x.user_id = r.uid and x.status = 'claimed' and x.notify_claim_id is null;
      continue;
    end if;
    v_date := private.notification_budget_take(r.uid, p_as_of, 'capture');
    v_claim := gen_random_uuid();
    if v_date is null then
      update public.capture_reminders x set status = 'skipped', skip_reason = 'daily_cap'
        from rows from (pg_catalog.unnest(r.stories), pg_catalog.unnest(r.sections)) as u (sid, k)
       where x.story_id = u.sid and x.k = u.k and x.user_id = r.uid and x.status = 'claimed' and x.notify_claim_id is null;
      continue;
    end if;
    insert into public.notification_claims (claim_id, user_id, local_date, kind, created_at) values (v_claim, r.uid, v_date, 'capture', p_as_of);
    update public.capture_reminders x set notify_claim_id = v_claim
      from rows from (pg_catalog.unnest(r.stories), pg_catalog.unnest(r.sections)) as u (sid, k)
     where x.story_id = u.sid and x.k = u.k and x.user_id = r.uid and x.status = 'claimed' and x.notify_claim_id is null;
    claim_id := v_claim; user_id := r.uid; kind := 'capture'; story_id := null;
    return next;
  end loop;
  update public.notification_state set last_dispatch_at = p_as_of;                              -- liveness: the dispatcher ran (written last, so concurrent claimers are not serialized by it)
end $$;

-- the nonce wrapper (one outstanding nonce, single use, 2 minutes; the header carries nothing else)
create function private.notify_issue_nonce(p_as_of timestamptz default pg_catalog.clock_timestamp()) returns text
language plpgsql security definer set search_path = ''
as $$
declare v_nonce text := pg_catalog.replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
begin
  delete from public.notify_nonces n where n.expires_at <= p_as_of;
  begin
    insert into public.notify_nonces (nonce_hash, issued_at, expires_at)
      values (pg_catalog.sha256(pg_catalog.convert_to(v_nonce, 'UTF8')), p_as_of, p_as_of + interval '2 minutes');
  exception when unique_violation then return null;
  end;
  return v_nonce;
end $$;
create function private.notify_consume_nonce(p_as_of timestamptz, p_nonce text) returns void
language plpgsql security definer set search_path = ''
as $$
declare v_hit boolean;
begin
  if p_nonce is null or p_nonce !~ '^[0-9a-f]{64}$' then raise exception 'invalid_nonce' using errcode = '28000'; end if;
  with gone as (delete from public.notify_nonces n where n.nonce_hash = pg_catalog.sha256(pg_catalog.convert_to(p_nonce, 'UTF8')) and n.expires_at > p_as_of returning 1)
  select exists (select 1 from gone) into v_hit;
  if not v_hit then raise exception 'invalid_nonce' using errcode = '28000'; end if;
end $$;
create function private.api_notify_claim(p_nonce text) returns table (claim_id uuid, user_id uuid, kind text, story_id uuid)
language plpgsql security definer set search_path = ''
as $$
begin
  perform private.notify_consume_nonce(pg_catalog.clock_timestamp(), p_nonce);
  return query select * from private.notify_claim_work(pg_catalog.clock_timestamp(), 100);
end $$;
create function public.notify_claim(p_nonce text) returns table (claim_id uuid, user_id uuid, kind text, story_id uuid)
language sql volatile security invoker set search_path = ''
as $$ select * from private.api_notify_claim(p_nonce) $$;

-- ===== recheck immediately before dispatch ====================================================================================================
-- For each claim: drop every item that is no longer eligible, refund and close claims left empty, and return what may be sent NOW:
-- the user's CURRENT tokens (so a token reassigned to another account after the claim is never used) and the push lifetime.
create function private.notify_close_claim(p_claim uuid, p_state text) returns void
language plpgsql security definer set search_path = ''
as $$
declare v_u uuid; v_d date;
begin
  update public.notification_claims c set state = p_state where c.claim_id = p_claim and c.state in ('claimed', 'dispatching') returning c.user_id, c.local_date into v_u, v_d;
  if found and p_state in ('skipped', 'released') then perform private.notification_budget_refund(v_u, v_d); end if;   -- refunded at most once; a 'lost' or 'sent' claim keeps its slot
end $$;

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
create function private.api_notify_recheck(p_claims uuid[]) returns table (claim_id uuid, user_id uuid, kind text, story_id uuid, tag text, tokens text[], platforms text[], ttl_seconds integer)
language sql security definer set search_path = ''
as $$ select * from private.notify_recheck_core(pg_catalog.clock_timestamp(), p_claims) $$;
create function public.notify_recheck(p_claims uuid[]) returns table (claim_id uuid, user_id uuid, kind text, story_id uuid, tag text, tokens text[], platforms text[], ttl_seconds integer)
language sql volatile security invoker set search_path = ''
as $$ select * from private.api_notify_recheck(p_claims) $$;

-- ===== completion ============================================================================================================================
-- p_results: [{ "token": "...", "status": "ok"|"error", "ticket_id": "...", "error": "DeviceNotRegistered" }]; p_unconfirmed: the request
-- may or may not have reached Expo (timeout, lost response): the claim stays CLAIMED-AS-SENT and is never retried (at-most-once).
create function private.notify_complete_core(p_as_of timestamptz, p_claim uuid, p_results jsonb, p_unconfirmed boolean default false) returns text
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
create function private.api_notify_complete(p_claim uuid, p_results jsonb, p_unconfirmed boolean) returns text
language sql security definer set search_path = ''
as $$ select private.notify_complete_core(pg_catalog.clock_timestamp(), p_claim, p_results, p_unconfirmed) $$;
create function public.notify_complete(p_claim uuid, p_results jsonb, p_unconfirmed boolean default false) returns text
language sql volatile security invoker set search_path = ''
as $$ select private.api_notify_complete(p_claim, p_results, p_unconfirmed) $$;

-- Release ONLY when Expo provably accepted nothing (a JSON "errors" answer with HTTP 429 or 5xx and no tickets). Reminders: at most 2
-- releases, never after the section ended; highlights: at most 5 attempts. Otherwise the items are skipped, never retried.
create function private.notify_release_core(p_as_of timestamptz, p_claim uuid) returns text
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
create function private.api_notify_release(p_claim uuid) returns text
language sql security definer set search_path = ''
as $$ select private.notify_release_core(pg_catalog.clock_timestamp(), p_claim) $$;
create function public.notify_release(p_claim uuid) returns text
language sql volatile security invoker set search_path = ''
as $$ select private.api_notify_release(p_claim) $$;

-- ===== receipts ===============================================================================================================================
create function private.notify_receipts_due_core(p_as_of timestamptz, p_limit integer default 1000) returns table (id uuid, ticket_id text)
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '15s'
as $$
begin
  if p_limit is null or p_limit not between 1 and 1000 then raise exception 'invalid_request' using errcode = '22023'; end if;
  -- receipts that never appeared within 24 hours are closed with a class
  update public.push_deliveries d set receipt_checked_at = p_as_of, outcome = 'no_receipt' where d.receipt_checked_at is null and d.created_at < p_as_of - interval '24 hours';
  return query
    with due as (select d.id from public.push_deliveries d
                  where d.receipt_checked_at is null and d.created_at <= p_as_of - interval '15 minutes' and (d.receipt_claimed_until is null or d.receipt_claimed_until <= p_as_of)
                  order by d.created_at limit p_limit for update skip locked)
    update public.push_deliveries d set receipt_claimed_until = p_as_of + interval '10 minutes' from due where d.id = due.id returning d.id, d.ticket_id;   -- a lease: ids Expo has no receipt for yet are asked again
end $$;
create function private.api_notify_receipts_due(p_limit integer) returns table (id uuid, ticket_id text)
language sql security definer set search_path = ''
as $$ select * from private.notify_receipts_due_core(pg_catalog.clock_timestamp(), p_limit) $$;
create function public.notify_receipts_due(p_limit integer default 1000) returns table (id uuid, ticket_id text)
language sql volatile security invoker set search_path = ''
as $$ select * from private.api_notify_receipts_due(p_limit) $$;

-- p_results: [{ "id": "<delivery id>", "status": "ok"|"error", "error": "DeviceNotRegistered" }]; a token is invalidated only when the
-- stored hash of a CURRENT token of that same user matches
create function private.notify_settle_receipts_core(p_results jsonb) returns integer
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '15s'
as $$
declare e jsonb; v_n integer := 0; v_err text; v_changed integer;
begin
  if p_results is null or jsonb_typeof(p_results) <> 'array' or jsonb_array_length(p_results) > 1000 then raise exception 'invalid_request' using errcode = '22023'; end if;
  for e in select * from jsonb_array_elements(p_results) loop
    if jsonb_typeof(e) <> 'object' or (e ->> 'id') !~ '^[0-9a-f-]{36}$' then raise exception 'invalid_request' using errcode = '22023'; end if;
    v_err := case when (e ->> 'status') = 'ok' then 'ok' when coalesce(e ->> 'error', '') ~ '^[A-Za-z]{1,40}$' then pg_catalog.lower(e ->> 'error') else 'error' end;
    update public.push_deliveries d set outcome = v_err, receipt_checked_at = pg_catalog.clock_timestamp() where d.id = (e ->> 'id')::uuid and d.receipt_claimed_until is not null and d.receipt_checked_at is null;
    get diagnostics v_changed = row_count;
    if v_err = 'devicenotregistered' and v_changed = 1 then                                      -- only the call that settled the row (a replay deletes nothing)
      delete from public.push_tokens t using public.push_deliveries d
       where d.id = (e ->> 'id')::uuid and d.receipt_checked_at is not null and t.updated_at <= d.created_at and t.user_id = d.user_id and pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(t.token, 'UTF8')), 'hex') = d.token_hash;
    end if;
    v_n := v_n + 1;
  end loop;
  return v_n;
end $$;
create function private.api_notify_settle_receipts(p_results jsonb) returns integer
language sql security definer set search_path = ''
as $$ select private.notify_settle_receipts_core(p_results) $$;
create function public.notify_settle_receipts(p_results jsonb) returns integer
language sql volatile security invoker set search_path = ''
as $$ select private.api_notify_settle_receipts(p_results) $$;

-- ===== credential errors (the dispatcher reports; the tick turns red) =========================================================================
create function private.notify_note_credential_error(p_as_of timestamptz) returns void
language sql security definer set search_path = ''
as $$ update public.notification_state set credential_error_at = p_as_of $$;
create function private.api_notify_note_credential_error() returns void
language sql security definer set search_path = ''
as $$ select private.notify_note_credential_error(pg_catalog.clock_timestamp()) $$;
create function public.notify_note_credential_error() returns void
language sql volatile security invoker set search_path = ''
as $$ select private.api_notify_note_credential_error() $$;

-- ===== monitoring: counts only ================================================================================================================
create function private.notify_status_core(p_as_of timestamptz) returns jsonb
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
create function private.api_notify_status() returns jsonb
language sql stable security definer set search_path = ''
as $$ select private.notify_status_core(pg_catalog.clock_timestamp()) $$;
create function public.notify_status() returns jsonb
language sql stable security invoker set search_path = ''
as $$ select private.api_notify_status() $$;

-- ===== the tick: sweep lost claims, the cheap due check, the single pg_net call ================================================================
-- A claim whose dispatcher died after claiming cannot be shown to be unsent, so it is NEVER retried: after 10 minutes it is closed as lost.
create function private.sweep_notification_claims(p_as_of timestamptz) returns integer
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

create function private.notify_work_due(p_as_of timestamptz) returns boolean
language sql stable security definer set search_path = ''
as $$
  select ((select c.notifications_enabled from public.app_config c) and (
    exists (select 1 from public.capture_reminders r join public.daily_stories s on s.id = r.story_id and s.status = 'open'
              join public.member_day_windows w on w.story_id = r.story_id and w.user_id = r.user_id and w.has_window
              left join public.notification_prefs np on np.user_id = r.user_id
             where r.status = 'pending' and r.send_at <= p_as_of and r.send_at > p_as_of - interval '35 minutes'
               and coalesce(np.capture_reminders_enabled, true)
               and not private.in_quiet_hours(np.quiet_hours_start, np.quiet_hours_end, w.tz, p_as_of)
               and private.can_receive_push(r.user_id, p_as_of)
               and exists (select 1 from public.circle_memberships m where m.circle_id = s.circle_id and m.user_id = r.user_id and m.left_at is null and m.first_eligible_date <= s.local_date)
               and not exists (select 1 from public.daily_posts d where d.circle_id = s.circle_id and d.user_id = r.user_id and d.local_date = s.local_date and d.section = r.k and d.status = 'ready'))
    or exists (select 1 from public.story_member_reveals x join public.daily_stories s on s.id = x.story_id and s.status = 'finalized'
                 join public.profiles pr on pr.id = x.user_id and pr.deletion_requested_at is null and pr.onboarded_at is not null
                 left join public.member_day_windows w on w.story_id = x.story_id and w.user_id = x.user_id
                 left join public.notification_prefs np on np.user_id = x.user_id
                where x.notify_status = 'pending' and x.reveal_at <= p_as_of and x.reveal_at > p_as_of - pg_catalog.make_interval(hours => (select c.stale_notification_hours from public.app_config c))
                  and coalesce(np.highlight_ready_enabled, true)
                  and not private.in_quiet_hours(np.quiet_hours_start, np.quiet_hours_end, coalesce(w.tz, pr.timezone, 'UTC'), p_as_of)
                  and private.can_receive_push(x.user_id, p_as_of)
                  and private.story_viewable(x.user_id, x.story_id, p_as_of)))
    -- receipts and unfinished claims are settled even while the switch is off (a dead token must still be removed)
    or exists (select 1 from public.push_deliveries d where d.receipt_checked_at is null and d.created_at <= p_as_of - interval '15 minutes' and d.created_at >= p_as_of - interval '24 hours'
                  and (d.receipt_claimed_until is null or d.receipt_claimed_until <= p_as_of))
    or exists (select 1 from public.notification_claims n where n.state = 'claimed' and n.created_at <= p_as_of - interval '1 minute')) $$;

create function private.invoke_notifications(p_as_of timestamptz default pg_catalog.clock_timestamp()) returns text
language plpgsql security definer set search_path = '' set statement_timeout = '10s'
as $$
declare v_url text; v_nonce text;
begin
  if not private.notify_work_due(p_as_of) then return null; end if;                              -- no work: no nonce, no request
  begin
    select s.decrypted_secret into v_url from vault.decrypted_secrets s where s.name = 'notify_function_url';
  exception when others then return 'notify_vault_unreadable';
  end;
  if v_url is null or v_url !~ '^https://' then return 'notify_url_missing'; end if;
  v_nonce := private.notify_issue_nonce(p_as_of);
  if v_nonce is null then return 'notify_nonce_outstanding'; end if;
  begin
    perform net.http_post(url := v_url, body := '{}'::jsonb,
                          headers := pg_catalog.jsonb_build_object('Content-Type', 'application/json', 'x-notify-nonce', v_nonce),
                          timeout_milliseconds := 5000);
  exception when others then return 'notify_http_failed';
  end;
  return 'notify_invoked';
end $$;

create or replace function private.scheduler_tick(p_as_of timestamptz default pg_catalog.clock_timestamp()) returns jsonb
language plpgsql security definer set search_path = '' set statement_timeout = '50s'
as $$
declare v_frozen integer := 0; v_expired integer := 0; v_jobs integer := 0; v_orphans integer := 0; v_ok boolean := true;
        v_note text; v_started timestamptz := pg_catalog.clock_timestamp();
        v_fin jsonb := '{}'::jsonb; v_regen jsonb := '{}'::jsonb; v_nnote text; v_lost integer := 0;
begin
  if not pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtext('ourviyo_scheduler_tick')) then
    return pg_catalog.jsonb_build_object('skipped', true);
  end if;
  begin v_frozen := private.freeze_due_circles(p_as_of); exception when others then v_ok := false; end;
  begin v_expired := private.sweep_expired_pending(p_as_of); exception when others then v_ok := false; end;
  begin v_fin := private.finalize_due_stories(p_as_of, 100); exception when others then v_ok := false; end;
  begin v_jobs := private.process_deletion_jobs(5, p_as_of); exception when others then v_ok := false; end;
  begin v_regen := private.regenerate_stale_stories(p_as_of, 100); exception when others then v_ok := false; end;
  if pg_catalog.floor(pg_catalog.date_part('minute', p_as_of))::integer % 10 = 0 then
    begin v_orphans := private.sweep_orphan_objects(p_as_of); exception when others then v_ok := false; end;
  end if;
  begin v_note := private.invoke_cleanup(p_as_of); exception when others then v_note := 'cleanup:invoke_failed'; end;
  begin perform private.drop_unsendable_reminders(p_as_of); exception when others then v_ok := false; end;
  begin v_lost := private.sweep_notification_claims(p_as_of); exception when others then v_ok := false; end;
  begin v_nnote := private.invoke_notifications(p_as_of); exception when others then v_nnote := 'notify_invoke_failed'; end;
  if exists (select 1 from public.deletion_jobs d where d.status = 'failed' and d.attempts >= 5) then v_ok := false; end if;   -- needs an operator
  if exists (select 1 from public.storage_cleanup_queue q where q.dead_at is not null) then v_ok := false; end if;            -- dead cleanup row
  if exists (select 1 from public.storage_cleanup_queue q
              where q.dead_at is null and q.next_attempt_at <= p_as_of - interval '30 minutes'
                and (q.claimed_until is null or q.claimed_until <= p_as_of)) then v_ok := false; end if;   -- cleanup is stuck
  if exists (select 1 from public.daily_stories s join public.circles c on c.id = s.circle_id and c.deleted_at is null
              where s.status = 'open' and s.finalize_after <= p_as_of - interval '15 minutes') then v_ok := false; end if;   -- finalization overdue
  if exists (select 1 from public.daily_stories s join public.circles c on c.id = s.circle_id and c.deleted_at is null
              where s.status = 'finalized' and s.manifest_stale_at <= p_as_of - interval '15 minutes') then v_ok := false; end if;   -- regeneration overdue
  if exists (select 1 from public.daily_stories s join public.circles c on c.id = s.circle_id and c.deleted_at is null
              where s.status in ('open', 'finalized') and s.attempts >= 3) then v_ok := false; end if;   -- repeated failures
  if coalesce((v_fin ->> 'failed')::integer, 0) > 0 or coalesce((v_regen ->> 'failed')::integer, 0) > 0 then
    v_note := pg_catalog.left(coalesce(v_note || ':', '') || 'story_retry', 60);
  end if;
  if v_nnote = 'notify_invoked' then v_nnote := null; end if;                                   -- a plain invocation is not a note unless an alarm follows
  -- notifications: the dispatcher is overdue when work has been due for 5 minutes without any dispatch, a claim was lost, or receipts are late
  if (select c.notifications_enabled from public.app_config c) and private.notify_work_due(p_as_of)
     and coalesce((select s.last_dispatch_at from public.notification_state s), '-infinity'::timestamptz) <= p_as_of - interval '5 minutes'
     and exists (select 1 from public.capture_reminders r where r.status = 'pending' and r.send_at <= p_as_of - interval '5 minutes' and r.send_at > p_as_of - interval '35 minutes'
                    and private.can_receive_push(r.user_id, p_as_of)
                 union all
                 select 1 from public.story_member_reveals x where x.notify_status = 'pending' and x.reveal_at <= p_as_of - interval '5 minutes' and private.can_receive_push(x.user_id, p_as_of)) then
    v_ok := false; v_nnote := pg_catalog.left(coalesce(v_nnote || ':', '') || 'notify_overdue', 60);   -- classes are appended: one alarm never hides another
  end if;
  if exists (select 1 from public.notification_state ns where ns.credential_error_at > p_as_of - interval '30 minutes') then
    v_ok := false; v_nnote := pg_catalog.left(coalesce(v_nnote || ':', '') || 'notify_credentials', 60);   -- classes are appended: one alarm never hides another
  end if;
  if v_lost > 0 or exists (select 1 from public.push_deliveries d where d.receipt_checked_at is null and d.created_at <= p_as_of - interval '45 minutes') then
    v_ok := false; v_nnote := pg_catalog.left(coalesce(v_nnote || ':', '') || 'notify_lost_or_late', 60);   -- classes are appended: one alarm never hides another
  end if;
  if v_nnote is not null then v_note := pg_catalog.left(coalesce(v_note || ':', '') || v_nnote, 60); end if;
  insert into public.job_runs (job, started_at, finished_at, ok, note) values ('tick', v_started, pg_catalog.clock_timestamp(), v_ok, v_note);
  return pg_catalog.jsonb_build_object('frozen', v_frozen, 'expired', v_expired, 'jobs', v_jobs, 'orphans', v_orphans, 'cleanup', v_note,
                                       'finalize', v_fin, 'regenerate', v_regen, 'notify', v_nnote, 'lost', v_lost, 'ok', v_ok);
end $$;

-- ===== grants: service_role executes only the public wrappers (and, through them, the definer cores) =======================================
revoke all on function
  private.notification_budget_take(uuid, timestamptz, text), private.notification_budget_refund(uuid, date),
  private.notify_claim_work(timestamptz, integer), private.notify_issue_nonce(timestamptz), private.notify_consume_nonce(timestamptz, text),
  private.api_notify_claim(text), public.notify_claim(text),
  private.notify_close_claim(uuid, text), private.notify_recheck_core(timestamptz, uuid[]), private.api_notify_recheck(uuid[]), public.notify_recheck(uuid[]),
  private.notify_complete_core(timestamptz, uuid, jsonb, boolean), private.api_notify_complete(uuid, jsonb, boolean), public.notify_complete(uuid, jsonb, boolean),
  private.notify_release_core(timestamptz, uuid), private.api_notify_release(uuid), public.notify_release(uuid),
  private.notify_receipts_due_core(timestamptz, integer), private.api_notify_receipts_due(integer), public.notify_receipts_due(integer),
  private.notify_settle_receipts_core(jsonb), private.api_notify_settle_receipts(jsonb), public.notify_settle_receipts(jsonb),
  private.notify_status_core(timestamptz), private.api_notify_status(), public.notify_status(),
  private.notify_note_credential_error(timestamptz), private.api_notify_note_credential_error(), public.notify_note_credential_error(),
  private.claim_section_reminders(timestamptz, integer), private.sweep_notification_claims(timestamptz), private.can_receive_push(uuid, timestamptz), private.drop_unsendable_reminders(timestamptz), private.notify_work_due(timestamptz), private.invoke_notifications(timestamptz), private.scheduler_tick(timestamptz)
  from public, anon, authenticated, service_role;
grant usage on schema private to service_role;
grant execute on function
  private.api_notify_claim(text), public.notify_claim(text),
  private.api_notify_recheck(uuid[]), public.notify_recheck(uuid[]),
  private.api_notify_complete(uuid, jsonb, boolean), public.notify_complete(uuid, jsonb, boolean),
  private.api_notify_release(uuid), public.notify_release(uuid),
  private.api_notify_receipts_due(integer), public.notify_receipts_due(integer),
  private.api_notify_settle_receipts(jsonb), public.notify_settle_receipts(jsonb),
  private.api_notify_status(), public.notify_status(),
  private.api_notify_note_credential_error(), public.notify_note_credential_error()
  to service_role;
