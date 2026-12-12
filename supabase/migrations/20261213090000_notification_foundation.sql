-- Migration 26 (Phase 6, stage 6.1): notification foundation. docs/PHASE6_PLAN.md sections 4, 6, 7, 8 and 12.
--   * push tokens: register_push_token / unregister_push_token (the actor is only auth.uid(); a token MOVES to the caller when a device
--     changes hands; at most 5 tokens per user; per-user rate limit; format check) and removal of every token at the moment an account
--     deletion is requested. `push_tokens` keeps NO client grant: clients can never read a token.
--   * preferences: set_quiet_hours (opt-in, both times or neither, 15-minute steps); the real private.in_quiet_hours (was a placeholder).
--   * account tag: get_notification_tag(): a short non-reversible tag of the caller's account (salted SHA-256) that the server puts in every
--     payload and the app compares with its own: it protects tap ROUTING and the foreground handler only (the operating system shows a notification before any app
--     code runs); keeping a previous account's notifications off a new account's device is done by moving/removing tokens (decision 12).
--   * config: notifications_enabled (kill switch), daily_notification_cap (10 logical notifications per user per local day).
--   * ledger tables, server-only: push_deliveries (tickets for receipts; no title, body, name or key), notification_daily_counts.
--   * highlight-ready bookkeeping: story_member_reveals.notify_status / notify_skip_reason.
--   * retention: the daily cleanup also purges rate rows, old deliveries and tokens idle for 90 days.
-- No client function sends anything; delivery is migration 27 plus the Edge Function. Default-deny, explicit grants, definer functions only
-- in `private`, owned by postgres, empty search_path.
set local role postgres;

-- ===== configuration =========================================================================================================
alter table public.app_config add column notifications_enabled boolean not null default false;   -- OFF until the dispatcher, credentials and checks are verified (owner enables it)
alter table public.app_config add column daily_notification_cap smallint not null default 10 check (daily_notification_cap between 1 and 50);
-- the account-tag salt is SERVER-ONLY (app_config is readable by clients): its own single-row table with no grant to any role
create table public.notification_secrets (
  singleton boolean primary key default true check (singleton),
  tag_salt text not null
);
insert into public.notification_secrets (tag_salt)
  values (pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(pg_catalog.gen_random_uuid()::text || pg_catalog.gen_random_uuid()::text, 'UTF8')), 'hex'));
alter table public.notification_secrets enable row level security;
revoke all on table public.notification_secrets from public, anon, authenticated, service_role;

-- ===== quiet hours ==================================================================================================================
-- Local wall-clock window in the given zone, wrapping midnight (22:00-07:00 is on at 23:30 and at 06:59, off at 07:00). Null start = off.
create or replace function private.in_quiet_hours(p_start time, p_end time, p_tz text, p_at timestamptz) returns boolean
language sql stable set search_path = ''
as $$
  select case
    when p_start is null or p_end is null or p_start = p_end then false
    else (select case when p_start < p_end then t >= p_start and t < p_end else t >= p_start or t < p_end end
            from (select (p_at at time zone coalesce(p_tz, 'UTC'))::time as t) x)
  end $$;

-- a request from a signed-out or revoked session (its access token can stay valid for up to an hour) must not change anything about notifications:
-- the session row named by the token must still exist and belong to the caller
create function private.session_is_live() returns boolean
language sql volatile security definer set search_path = ''
as $$ select (select auth.uid()) is not null
          and exists (select 1 from auth.sessions s where s.id::text = (select auth.jwt() ->> 'session_id') and s.user_id = (select auth.uid())
                         and (s.not_after is null or s.not_after > pg_catalog.clock_timestamp())) $$;

create function private.set_quiet_hours_core(p_uid uuid, p_start time, p_end time) returns void
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '8s'
as $$
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if (p_start is null) <> (p_end is null) then raise exception 'invalid_request' using errcode = '22023'; end if;
  if p_start is not null and (p_start = p_end or p_start >= time '24:00' or p_end >= time '24:00'
       or pg_catalog.date_part('second', p_start) <> 0 or pg_catalog.date_part('second', p_end) <> 0
       or pg_catalog.date_part('minute', p_start)::integer % 15 <> 0 or pg_catalog.date_part('minute', p_end)::integer % 15 <> 0) then
    raise exception 'invalid_quiet_hours' using errcode = '22023';                       -- 15-minute steps, a real window
  end if;
  perform private.lock_active_user(p_uid);
  update public.notification_prefs n set quiet_hours_start = p_start, quiet_hours_end = p_end where n.user_id = p_uid;
  if not found then raise exception 'not_found' using errcode = 'P0002'; end if;
end $$;
create function private.api_set_quiet_hours(p_start time, p_end time) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if not private.session_is_live() then raise exception 'not_authorized' using errcode = '42501'; end if;
  perform private.set_quiet_hours_core((select auth.uid()), p_start, p_end);
end $$;
create function public.set_quiet_hours(p_start time, p_end time) returns void
language sql volatile security invoker set search_path = ''
as $$ select private.api_set_quiet_hours(p_start, p_end) $$;

-- ===== account tag ====================================================================================================================
create function private.notification_tag(p_uid uuid) returns text
language sql stable security definer set search_path = ''
as $$ select pg_catalog.substr(pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(c.tag_salt || ':' || p_uid::text, 'UTF8')), 'hex'), 1, 16) from public.notification_secrets c $$;
create function private.api_get_notification_tag() returns text
language plpgsql stable security definer set search_path = ''
as $$
declare v_uid uuid := (select auth.uid());
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  return private.notification_tag(v_uid);
end $$;
create function public.get_notification_tag() returns text
language sql stable security invoker set search_path = ''
as $$ select private.api_get_notification_tag() $$;

alter table public.push_tokens add column session_id uuid;            -- the auth session that registered it; a token is used only while that session exists
-- a token is usable only while its registering session is alive and still belongs to the same account (sign-out, remote revocation, account switch),
-- and only while the device has re-registered within 14 days (an offline sign-out that leaves a server session cannot keep delivering for long)
create function private.has_live_push_token(p_uid uuid, p_as_of timestamptz) returns boolean
language sql stable security definer set search_path = ''
as $$ select exists (select 1 from public.push_tokens t join auth.sessions s on s.id = t.session_id and s.user_id = t.user_id
                      where t.user_id = p_uid and (s.not_after is null or s.not_after > p_as_of)
                        and t.updated_at > p_as_of - interval '14 days') $$;   -- the app re-registers on every foreground: a device not seen for 14 days stops being used

-- the contextual opt-in: nothing is ever delivered to an account that has not turned notifications on in the app (Home card or Settings). This
-- matters where the operating system grants permission by itself (Android 12 and older) or already granted it to a previous account on the device.
-- A token may still be registered without it (so a device that changes hands moves away from the previous account), but it is never delivered to.
alter table public.notification_prefs add column push_opt_in_at timestamptz;
-- Every notification preference is written ONLY through the session-checked RPCs below: no client holds an UPDATE privilege on this table any more
-- (the two toggle columns granted in migration 1 are revoked here), so a revoked or signed-out session can change nothing.
revoke update (capture_reminders_enabled, highlight_ready_enabled) on table public.notification_prefs from authenticated;
create function private.set_push_opt_in_core(p_uid uuid, p_on boolean, p_as_of timestamptz) returns void
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '8s'
as $$
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if p_on is null then raise exception 'invalid_request' using errcode = '22023'; end if;
  perform private.lock_active_user(p_uid);                                               -- refuses an account being deleted
  update public.notification_prefs n set push_opt_in_at = case when p_on then coalesce(n.push_opt_in_at, p_as_of, pg_catalog.clock_timestamp()) else null end where n.user_id = p_uid;
  if not found then raise exception 'not_found' using errcode = 'P0002'; end if;
end $$;
create function private.api_set_push_opt_in(p_on boolean) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if not private.session_is_live() then raise exception 'not_authorized' using errcode = '42501'; end if;
  perform private.set_push_opt_in_core((select auth.uid()), p_on, null);                  -- the consent time is the SERVER's
end $$;
create function public.set_push_opt_in(p_on boolean) returns void
language sql volatile security invoker set search_path = ''
as $$ select private.api_set_push_opt_in(p_on) $$;

-- null leaves a toggle unchanged
create function private.set_notification_toggles_core(p_uid uuid, p_capture boolean, p_highlight boolean) returns void
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '8s'
as $$
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  perform private.lock_active_user(p_uid);
  update public.notification_prefs n set capture_reminders_enabled = coalesce(p_capture, n.capture_reminders_enabled), highlight_ready_enabled = coalesce(p_highlight, n.highlight_ready_enabled)
   where n.user_id = p_uid;
  if not found then raise exception 'not_found' using errcode = 'P0002'; end if;
end $$;
create function private.api_set_notification_toggles(p_capture boolean, p_highlight boolean) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if not private.session_is_live() then raise exception 'not_authorized' using errcode = '42501'; end if;
  perform private.set_notification_toggles_core((select auth.uid()), p_capture, p_highlight);
end $$;
create function public.set_notification_toggles(p_capture boolean, p_highlight boolean) returns void
language sql volatile security invoker set search_path = ''
as $$ select private.api_set_notification_toggles(p_capture, p_highlight) $$;

-- ===== push tokens =====================================================================================================================
create table public.push_token_rate (
  user_id uuid not null references public.profiles (id) on delete cascade,
  window_start timestamptz not null,
  calls integer not null default 0,
  primary key (user_id, window_start)
);
alter table public.push_token_rate enable row level security;
revoke all on table public.push_token_rate from public, anon, authenticated, service_role;

create function private.register_push_token_core(p_uid uuid, p_as_of timestamptz, p_token text, p_platform text, p_session uuid default null) returns void
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '8s'
as $$
declare v_win timestamptz := pg_catalog.date_trunc('hour', coalesce(p_as_of, pg_catalog.clock_timestamp())); v_calls integer;
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  perform private.lock_active_user(p_uid);                                              -- refuses an account being deleted (onboarding is NOT required:
                                                                                        -- an account without a circle is never a candidate, and it must still be able to take a token over)
  if p_token is not null and exists (select 1 from public.push_tokens t where t.token = p_token and t.user_id = p_uid) then
    -- a routine refresh of the caller's own token: never counted against the rate limit. At most one write a minute; it renews updated_at and the
    -- session, so a delivery receipt for an EARLIER send can never invalidate a token that was registered again afterwards.
    if p_token !~ '^Expo(nent)?PushToken\[[A-Za-z0-9_-]{10,200}\]$' then raise exception 'invalid_token' using errcode = '22023'; end if;
    update public.push_tokens t set updated_at = coalesce(p_as_of, pg_catalog.clock_timestamp()), session_id = p_session
     where t.token = p_token and t.user_id = p_uid
       and (t.updated_at <= coalesce(p_as_of, pg_catalog.clock_timestamp()) - interval '1 minute' or t.session_id is distinct from p_session
            or exists (select 1 from public.push_deliveries d where d.user_id = p_uid and d.token_hash = pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_token, 'UTF8')), 'hex')
                          and d.created_at > t.updated_at));   -- a delivery was sent since the last write: always renew, so its receipt cannot invalidate this registration
    return;
  end if;
  insert into public.push_token_rate as r (user_id, window_start, calls) values (p_uid, v_win, 1)
    on conflict (user_id, window_start) do update set calls = r.calls + 1 returning r.calls into v_calls;
  if v_calls > 20 then raise exception 'rate_limited' using errcode = 'P0001'; end if;
  if p_token is null or p_token !~ '^Expo(nent)?PushToken\[[A-Za-z0-9_-]{10,200}\]$' then raise exception 'invalid_token' using errcode = '22023'; end if;
  if p_platform is null or p_platform not in ('ios', 'android') then raise exception 'invalid_platform' using errcode = '22023'; end if;
  -- a token that belonged to another account MOVES to the caller (the device changed hands): the previous owner stops receiving at once
  insert into public.push_tokens as t (token, user_id, platform, updated_at, session_id) values (p_token, p_uid, p_platform, coalesce(p_as_of, pg_catalog.clock_timestamp()), p_session)
    on conflict (token) do update set user_id = excluded.user_id, platform = excluded.platform, updated_at = excluded.updated_at, session_id = excluded.session_id;
  delete from public.push_tokens t                                                      -- at most 5 devices per user: the oldest are dropped
   where t.user_id = p_uid and t.token in (select x.token from public.push_tokens x where x.user_id = p_uid order by x.updated_at desc, x.token offset 5);
end $$;
create function private.api_register_push_token(p_token text, p_platform text) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  -- a signed-out session's still-valid access token must not be able to take a device token back: the session row must still exist
  if not private.session_is_live() then raise exception 'not_authorized' using errcode = '42501'; end if;
  perform private.register_push_token_core((select auth.uid()), null, p_token, p_platform, ((select auth.jwt() ->> 'session_id'))::uuid);
end $$;
create function public.register_push_token(p_token text, p_platform text) returns void
language sql volatile security invoker set search_path = ''
as $$ select private.api_register_push_token(p_token, p_platform) $$;

create function private.unregister_push_token_core(p_uid uuid, p_token text) returns void
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '8s'
as $$
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  delete from public.push_tokens t where t.token = p_token and t.user_id = p_uid;        -- only the caller's own token; idempotent
end $$;
create function private.api_unregister_push_token(p_token text) returns void
language sql security definer set search_path = ''
as $$ select private.unregister_push_token_core((select auth.uid()), p_token) $$;
create function public.unregister_push_token(p_token text) returns void
language sql volatile security invoker set search_path = ''
as $$ select private.api_unregister_push_token(p_token) $$;

-- an account deletion request removes every token at once (before the worker deletes the account): nothing more is ever sent to it
create function private.profiles_drop_push_tokens() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.deletion_requested_at is not null and old.deletion_requested_at is null then
    delete from public.push_tokens t where t.user_id = new.id;
  end if;
  return new;
end $$;
create trigger profiles_drop_push_tokens after update of deletion_requested_at on public.profiles
  for each row execute function private.profiles_drop_push_tokens();

-- ===== delivery ledger and daily counts (server-only) ===============================================================================
create table public.push_deliveries (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  token_hash text not null check (token_hash ~ '^[0-9a-f]{64}$'),                        -- sha-256 of the token: no token is stored here
  kind text not null check (kind in ('capture', 'highlight', 'test')),
  ticket_id text not null check (char_length(ticket_id) between 8 and 80),
  created_at timestamptz not null default now(),
  receipt_checked_at timestamptz,
  outcome text check (outcome is null or outcome ~ '^[a-z_]{1,40}$')                     -- an error class only
);
create index push_deliveries_receipt_due_idx on public.push_deliveries (created_at) where receipt_checked_at is null;
alter table public.push_deliveries enable row level security;
revoke all on table public.push_deliveries from public, anon, authenticated, service_role;

create table public.notification_daily_counts (
  user_id uuid not null references public.profiles (id) on delete cascade,
  local_date date not null,
  n smallint not null default 0 check (n >= 0),
  primary key (user_id, local_date)
);
alter table public.notification_daily_counts enable row level security;
revoke all on table public.notification_daily_counts from public, anon, authenticated, service_role;

-- ===== highlight-ready bookkeeping =====================================================================================================
alter table public.story_member_reveals add column notify_status text not null default 'pending' check (notify_status in ('pending', 'claimed', 'sent', 'skipped'));
alter table public.story_member_reveals add column notify_skip_reason text check (notify_skip_reason is null or notify_skip_reason ~ '^[a-z_]{1,40}$');
-- everything that was revealed before notifications existed (or is older than the 12 hour stale window) is never announced
update public.story_member_reveals set notify_status = 'skipped', notify_skip_reason = 'before_notifications' where reveal_at < pg_catalog.clock_timestamp() - pg_catalog.make_interval(hours => (select c.stale_notification_hours from public.app_config c));
create index story_member_reveals_notify_due_idx on public.story_member_reveals (reveal_at) where notify_status = 'pending';

-- ===== retention (the daily cleanup; body of migration 16 plus four deletes) =======================================================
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

-- ===== grants (re-applied after every create: the default-deny event trigger resets them) ==========================================
revoke all on function
  private.in_quiet_hours(time, time, text, timestamptz),
  private.session_is_live(), private.set_push_opt_in_core(uuid, boolean, timestamptz), private.api_set_push_opt_in(boolean), public.set_push_opt_in(boolean),
  private.set_notification_toggles_core(uuid, boolean, boolean), private.api_set_notification_toggles(boolean, boolean), public.set_notification_toggles(boolean, boolean),
  private.set_quiet_hours_core(uuid, time, time), private.api_set_quiet_hours(time, time), public.set_quiet_hours(time, time),
  private.notification_tag(uuid), private.api_get_notification_tag(), public.get_notification_tag(),
  private.register_push_token_core(uuid, timestamptz, text, text, uuid), private.api_register_push_token(text, text), public.register_push_token(text, text),
  private.unregister_push_token_core(uuid, text), private.api_unregister_push_token(text), public.unregister_push_token(text),
  private.profiles_drop_push_tokens(), private.cleanup_job_history(timestamptz), private.has_live_push_token(uuid, timestamptz)
  from public, anon, authenticated, service_role;
grant execute on function
  private.api_set_push_opt_in(boolean), public.set_push_opt_in(boolean),
  private.api_set_notification_toggles(boolean, boolean), public.set_notification_toggles(boolean, boolean),
  private.api_set_quiet_hours(time, time), public.set_quiet_hours(time, time),
  private.api_get_notification_tag(), public.get_notification_tag(),
  private.api_register_push_token(text, text), public.register_push_token(text, text),
  private.api_unregister_push_token(text), public.unregister_push_token(text)
  to authenticated;
