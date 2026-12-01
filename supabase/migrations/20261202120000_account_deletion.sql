-- Migration 12 (Phase 3, stage 3G): account deletion that actually completes. Approved 2026-12-02.
--   * Recent authentication, FAILING CLOSED: the request is refused unless the caller's session started within 15 minutes
--     (auth.sessions.created_at looked up from the JWT session_id; a missing or unknown session counts as not recent).
--     The app re-verifies with a fresh email code, which creates a new session, then retries.
--   * A pending ownership transfer does NOT satisfy the owner prerequisite; owned circles must be transferred (accepted) or
--     deleted. A soft-deleted owned circle is removed by the worker BEFORE the Auth user (circles.owner_id is RESTRICT).
--   * get_deletion_status: the caller's own state (requested, job status, queued Storage-cleanup rows).
--   * The scheduler tick is now SCHEDULED (every minute): it freezes due dates, expires pending uploads and processes
--     deletion jobs (retry with back-off, 5 attempts, then 'needs_attention'); the daily cleanup also prunes old
--     resolved ownership-transfer requests.
--   * Storage objects: the worker queues every deleted user's object paths in storage_cleanup_queue; NO consumer exists
--     yet (Phase 4 Edge Function). No photo objects can exist before Phase 4, so nothing is left behind today; the
--     consumer is a mandatory gate before photo submissions are enabled. Queue rows are never discarded here.
set local role postgres;

drop function private.request_account_deletion_core(uuid, timestamptz);
create function private.request_account_deletion_core(p_uid uuid, p_as_of timestamptz, p_session_started timestamptz) returns void
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '15s'
as $$
declare v_now timestamptz := coalesce(p_as_of, pg_catalog.clock_timestamp());
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  perform private.lock_active_user(p_uid);                                              -- 1. user
  if p_session_started is null or v_now - p_session_started > interval '15 minutes' then
    raise exception 'reauth_required' using errcode = 'P0001';                           -- fails closed
  end if;
  if exists (select 1 from public.circle_memberships m join public.circles c on c.id = m.circle_id
              where m.user_id = p_uid and m.role = 'owner' and m.left_at is null and c.deleted_at is null)
     or exists (select 1 from public.circles c where c.owner_id = p_uid and c.deleted_at is null) then   -- owner_id is the RESTRICT foreign key
    raise exception 'owns_circles' using errcode = 'P0001';                              -- a pending transfer does not count
  end if;
  update public.profiles p set deletion_requested_at = v_now where p.id = p_uid;
  delete from auth.sessions s where s.user_id = p_uid;                                   -- revoke every session (refresh tokens cascade)
  insert into public.deletion_jobs (kind, subject_id) values ('account', p_uid) on conflict do nothing;
end $$;

create or replace function private.api_request_account_deletion() returns void
language plpgsql security definer set search_path = ''
as $$
declare v_started timestamptz; v_sid text := nullif(auth.jwt() ->> 'session_id', '');
begin
  if v_sid is not null and v_sid ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    select s.created_at into v_started from auth.sessions s where s.id = v_sid::uuid and s.user_id = (select auth.uid());
  end if;
  perform private.request_account_deletion_core((select auth.uid()), null, v_started);
end $$;

-- ===== status (own state only) =========================================================================================
create function private.get_deletion_status_core(p_uid uuid)
returns table (requested_at timestamptz, job_status text, attempts integer, cleanup_rows integer)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  return query
    select p.deletion_requested_at,
           case when j.status is null then 'pending'
                when j.status = 'failed' and j.attempts >= 5 then 'needs_attention'
                else j.status end,
           coalesce(j.attempts, 0),
           (select count(*)::integer from public.storage_cleanup_queue q where pg_catalog.split_part(q.path, '/', 3) = p.id::text)
      from public.profiles p
      left join lateral (select d.status, d.attempts from public.deletion_jobs d where d.kind = 'account' and d.subject_id = p.id order by d.created_at desc limit 1) j on true
     where p.id = p_uid and p.deletion_requested_at is not null;
end $$;
create function private.api_get_deletion_status() returns table (requested_at timestamptz, job_status text, attempts integer, cleanup_rows integer)
language sql stable security definer set search_path = '' as $$ select * from private.get_deletion_status_core((select auth.uid())) $$;
create function public.get_deletion_status() returns table (requested_at timestamptz, job_status text, attempts integer, cleanup_rows integer)
language sql stable security invoker set search_path = '' as $$ select * from private.api_get_deletion_status() $$;

-- ===== worker: owned soft-deleted circles first, then the Auth user ======================================================
create or replace function private.run_account_deletion(p_user uuid) returns void
language plpgsql security definer set search_path = ''
as $$
declare r record;
begin
  perform 1 from public.profiles p where p.id = p_user for update;                       -- 1. user
  if not found then return; end if;                                                      -- already gone: idempotent
  if exists (select 1 from public.circle_memberships m join public.circles c on c.id = m.circle_id
              where m.user_id = p_user and m.role = 'owner' and m.left_at is null and c.deleted_at is null)
     or exists (select 1 from public.circles c where c.owner_id = p_user and c.deleted_at is null) then
    raise exception 'owns_circles' using errcode = 'P0001';
  end if;
  update public.daily_posts d set status = 'deleted', deleted_at = pg_catalog.clock_timestamp(), slot = null
   where d.user_id = p_user and d.status in ('pending', 'ready');                        -- triggers: stale manifests, cleanup queue
  delete from public.daily_contributions c where c.user_id = p_user;
  update public.circle_memberships m set left_at = pg_catalog.clock_timestamp(), left_reason = 'left' where m.user_id = p_user and m.left_at is null;
  for r in select c.id from public.circles c where c.owner_id = p_user and c.deleted_at is not null order by c.id loop
    perform private.run_circle_deletion(r.id);                                           -- owner_id is RESTRICT: remove these circles first
  end loop;
  delete from auth.sessions s where s.user_id = p_user;
  delete from auth.users u where u.id = p_user;                                          -- cascades the profile and everything keyed to it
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
  return v_n;
end $$;

-- ===== review fixes: a still-valid token of an account being deleted loses read access at once ========================
-- PostgREST only checks the JWT signature and expiry, and the request revokes sessions but not already-issued access
-- tokens (valid until expiry). The RLS helpers therefore also require the CALLER's own account to be active.
create or replace function private.is_circle_member(p_circle uuid) returns boolean
language sql stable security definer set search_path = ''
as $$ select exists (select 1 from public.circle_memberships m
                       join public.circles c on c.id = m.circle_id and c.deleted_at is null
                       join public.profiles p on p.id = m.user_id and p.deletion_requested_at is null
                      where m.circle_id = p_circle and m.user_id = (select auth.uid()) and m.left_at is null) $$;
create or replace function private.is_circle_owner(p_circle uuid) returns boolean
language sql stable security definer set search_path = ''
as $$ select exists (select 1 from public.circle_memberships m
                       join public.circles c on c.id = m.circle_id and c.deleted_at is null
                       join public.profiles p on p.id = m.user_id and p.deletion_requested_at is null
                      where m.circle_id = p_circle and m.user_id = (select auth.uid()) and m.left_at is null and m.role = 'owner') $$;
revoke all on function private.is_circle_member(uuid), private.is_circle_owner(uuid) from public, anon, authenticated, service_role;
grant execute on function private.is_circle_member(uuid), private.is_circle_owner(uuid) to authenticated;

-- ===== review fixes: the scheduler can never stall on a lock, and a dead job is visible in the heartbeat ===================
alter function private.run_account_deletion(uuid) set lock_timeout = '5s';
alter function private.run_circle_deletion(uuid) set lock_timeout = '5s';
create or replace function private.scheduler_tick(p_as_of timestamptz default pg_catalog.clock_timestamp()) returns jsonb
language plpgsql security definer set search_path = '' set statement_timeout = '50s'
as $$
declare v_frozen integer := 0; v_expired integer := 0; v_jobs integer := 0; v_ok boolean := true; v_started timestamptz := pg_catalog.clock_timestamp();
begin
  if not pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtext('ourviyo_scheduler_tick')) then
    return pg_catalog.jsonb_build_object('skipped', true);
  end if;
  begin v_frozen := private.freeze_due_circles(p_as_of); exception when others then v_ok := false; end;
  begin v_expired := private.sweep_expired_pending(p_as_of); exception when others then v_ok := false; end;
  begin v_jobs := private.process_deletion_jobs(5, p_as_of); exception when others then v_ok := false; end;
  if exists (select 1 from public.deletion_jobs d where d.status = 'failed' and d.attempts >= 5) then v_ok := false; end if;   -- needs an operator
  insert into public.job_runs (job, started_at, finished_at, ok) values ('tick', v_started, pg_catalog.clock_timestamp(), v_ok);
  return pg_catalog.jsonb_build_object('frozen', v_frozen, 'expired', v_expired, 'jobs', v_jobs, 'ok', v_ok);
end $$;
revoke all on function private.scheduler_tick(timestamptz) from public, anon, authenticated, service_role;

-- ===== grants ============================================================================================================
revoke all on function
  private.request_account_deletion_core(uuid, timestamptz, timestamptz), private.api_request_account_deletion(),
  private.get_deletion_status_core(uuid), private.api_get_deletion_status(), public.get_deletion_status(),
  private.run_account_deletion(uuid), private.cleanup_job_history(timestamptz)
  from public, anon, authenticated, service_role;
grant execute on function private.api_request_account_deletion(), private.api_get_deletion_status(), public.get_deletion_status() to authenticated;

-- ===== the scheduler tick: every minute (freeze, expire pending uploads, process deletion jobs, heartbeat) ================
select cron.schedule('ourviyo_tick', '* * * * *', 'select private.scheduler_tick()');
