-- Migration 7 of 7 (Phase 1C): deletion_and_jobs.
-- storage_cleanup_queue, deletion_jobs, job_runs; delete_circle and request_account_deletion (client RPCs);
-- the deletion workers; the expired-pending sweeper; a non-overlapping scheduler tick; the MANDATORY daily
-- job-history cleanup (cron.job_run_details, 7-day retention, plus invite_attempts) scheduled here.
-- docs/ARCHITECTURE.md sections 10 and 11.
--
-- Storage objects are never deleted from SQL (Storage blocks direct deletes): every deleted or expired post enqueues
-- its two paths in storage_cleanup_queue (idempotent) and the service-role worker (Phase 5) removes them through the
-- Storage API. Access ends immediately and independently of cleanup: policies check post status, circle.deleted_at
-- and profiles.deletion_requested_at.
-- The per-minute scheduler tick is implemented and tested but NOT scheduled yet (finalization and notifications are
-- Phase 5/6); only the daily cleanup job is scheduled by this migration. A temporary probe job must self-expire.
-- Lock order everywhere: user -> circle -> story -> member-day window.
set local role postgres;

create table public.storage_cleanup_queue (
  id bigint generated always as identity primary key,
  bucket text not null default 'photos',
  path text not null,
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (bucket, path)
);
create index storage_cleanup_queue_due_idx on public.storage_cleanup_queue (next_attempt_at);

create table public.deletion_jobs (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('post', 'account', 'circle')),
  subject_id uuid not null,
  status text not null default 'pending' check (status in ('pending', 'running', 'done', 'failed')),
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  last_error_code text,                       -- SQLSTATE only: no messages, no PII
  created_at timestamptz not null default now(),
  finished_at timestamptz
);
-- at most one active job per subject: enqueueing is idempotent
create unique index deletion_jobs_active_idx on public.deletion_jobs (kind, subject_id) where status in ('pending', 'running', 'failed');
create index deletion_jobs_due_idx on public.deletion_jobs (next_attempt_at) where status in ('pending', 'failed');

create table public.job_runs (
  id bigint generated always as identity primary key,
  job text not null,
  started_at timestamptz not null,
  finished_at timestamptz,
  ok boolean
);
create index job_runs_job_idx on public.job_runs (job, started_at desc);

alter table public.storage_cleanup_queue enable row level security;
alter table public.deletion_jobs enable row level security;
alter table public.job_runs enable row level security;
revoke all on table public.storage_cleanup_queue, public.deletion_jobs, public.job_runs from public, anon, authenticated, service_role;
revoke all on sequence public.storage_cleanup_queue_id_seq, public.job_runs_id_seq from public, anon, authenticated, service_role;
-- service-role workers: exactly what they need (no client policies: clients have nothing here)
grant select, update, delete on table public.storage_cleanup_queue to service_role;
grant select, update on table public.deletion_jobs to service_role;
grant select, insert, update on table public.job_runs to service_role;
grant usage on sequence public.job_runs_id_seq to service_role;

-- ===== every deleted or expired post enqueues its objects ===============================================================
create function private.daily_posts_enqueue_cleanup() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.status in ('deleted', 'expired') and old.status not in ('deleted', 'expired') then
    insert into public.storage_cleanup_queue (bucket, path) values ('photos', new.display_path), ('photos', new.thumb_path)
      on conflict (bucket, path) do nothing;
  end if;
  return new;
end $$;
create trigger daily_posts_enqueue_cleanup after update of status on public.daily_posts
  for each row execute function private.daily_posts_enqueue_cleanup();

-- A row removed by CASCADE (account or circle deletion) must also flag the manifest stale (fail closed).
create function private.daily_posts_mark_stale_on_delete() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  update public.daily_stories s set manifest_stale_at = coalesce(s.manifest_stale_at, pg_catalog.clock_timestamp())
   where s.id = old.story_id and s.status in ('finalizing', 'finalized') and old.status = 'ready';
  return old;
end $$;
create trigger daily_posts_mark_stale_on_delete after delete on public.daily_posts
  for each row execute function private.daily_posts_mark_stale_on_delete();

-- Per-circle failure isolation for the scheduler freeze (replaces the migration-4 body; locks are still held to the
-- end of the transaction, so a tick is short and SKIP LOCKED never waits on a busy circle).
create or replace function private.freeze_due_circles(p_as_of timestamptz default pg_catalog.clock_timestamp()) returns integer
language plpgsql security definer set search_path = '' set lock_timeout = '2s'
as $$
declare r record; v_before date; v_after date; v_n integer := 0;
begin
  for r in select c.id from public.circles c where c.deleted_at is null order by c.id loop
    begin
      perform 1 from public.circles c where c.id = r.id and c.deleted_at is null for update skip locked;
      if found then
        select c.frozen_through_date into v_before from public.circles c where c.id = r.id;
        v_after := private.ensure_frozen_as_of(r.id, p_as_of);
        if v_after is distinct from v_before then v_n := v_n + 1; end if;
      end if;
    exception when others then
      null;                                   -- one failing circle never blocks the others; the heartbeat still records the tick
    end;
  end loop;
  return v_n;
end $$;
revoke all on function private.freeze_due_circles(timestamptz), private.daily_posts_mark_stale_on_delete() from public, anon, authenticated, service_role;

-- ===== delete_circle (owner, explicit confirmation): access ends at once, removal is a retryable job ==================
create function private.delete_circle_core(p_uid uuid, p_as_of timestamptz, p_circle uuid, p_confirm text) returns void
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '15s'
as $$
declare v_c public.circles%rowtype;
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  perform private.lock_active_user(p_uid);                                              -- 1. user
  select * into v_c from public.circles c where c.id = p_circle and c.deleted_at is null for update;   -- 2. circle, exclusive
  if not found or not exists (select 1 from public.circle_memberships m where m.circle_id = p_circle and m.user_id = p_uid
                                  and m.role = 'owner' and m.left_at is null) then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  if p_confirm is distinct from v_c.name then raise exception 'confirmation_mismatch' using errcode = '22023'; end if;
  update public.circles c set deleted_at = coalesce(p_as_of, pg_catalog.clock_timestamp()) where c.id = p_circle;
  insert into public.deletion_jobs (kind, subject_id) values ('circle', p_circle) on conflict do nothing;
end $$;

-- ===== request_account_deletion: refused while the user owns a circle; revokes sessions ==============================
create function private.request_account_deletion_core(p_uid uuid, p_as_of timestamptz) returns void
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '15s'
as $$
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  perform private.lock_active_user(p_uid);                                              -- 1. user
  if exists (select 1 from public.circle_memberships m join public.circles c on c.id = m.circle_id
              where m.user_id = p_uid and m.role = 'owner' and m.left_at is null and c.deleted_at is null) then
    raise exception 'owns_circles' using errcode = 'P0001';                              -- transfer or delete them first
  end if;
  update public.profiles p set deletion_requested_at = coalesce(p_as_of, pg_catalog.clock_timestamp()) where p.id = p_uid;
  delete from auth.sessions s where s.user_id = p_uid;                                   -- revoke sessions (refresh tokens cascade)
  insert into public.deletion_jobs (kind, subject_id) values ('account', p_uid) on conflict do nothing;
end $$;

-- ===== workers ==============================================================================================================
create function private.run_circle_deletion(p_circle uuid) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform 1 from public.circles c where c.id = p_circle for update;
  if not found then return; end if;                                                      -- already gone: idempotent
  insert into public.storage_cleanup_queue (bucket, path)
    select 'photos', x.path from public.daily_posts d cross join lateral (values (d.display_path), (d.thumb_path)) x(path)
     where d.circle_id = p_circle on conflict (bucket, path) do nothing;
  delete from public.circles c where c.id = p_circle and c.deleted_at is not null;      -- cascades stories, windows, posts, manifests, invites ...
end $$;

create function private.run_account_deletion(p_user uuid) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform 1 from public.profiles p where p.id = p_user for update;                       -- 1. user
  if not found then return; end if;                                                      -- already gone: idempotent
  if exists (select 1 from public.circle_memberships m join public.circles c on c.id = m.circle_id
              where m.user_id = p_user and m.role = 'owner' and m.left_at is null and c.deleted_at is null) then
    raise exception 'owns_circles' using errcode = 'P0001';
  end if;
  update public.daily_posts d set status = 'deleted', deleted_at = pg_catalog.clock_timestamp(), slot = null
   where d.user_id = p_user and d.status in ('pending', 'ready');                        -- triggers: stale manifests, cleanup queue
  delete from public.daily_contributions c where c.user_id = p_user;
  update public.circle_memberships m set left_at = pg_catalog.clock_timestamp(), left_reason = 'left' where m.user_id = p_user and m.left_at is null;
  delete from auth.sessions s where s.user_id = p_user;
  delete from auth.users u where u.id = p_user;                                          -- cascades the profile and everything keyed to it
end $$;

-- Claims due jobs with SKIP LOCKED; failures back off and stop retrying after 5 attempts (left 'failed' for an operator).
create function private.process_deletion_jobs(p_limit integer default 5, p_as_of timestamptz default pg_catalog.clock_timestamp())
returns integer
language plpgsql security definer set search_path = ''
as $$
declare j public.deletion_jobs%rowtype; v_n integer := 0;
begin
  for j in select * from public.deletion_jobs d where d.status in ('pending', 'failed') and d.next_attempt_at <= p_as_of and d.attempts < 5
            order by d.created_at limit p_limit for update skip locked loop
    begin
      if j.kind = 'circle' then perform private.run_circle_deletion(j.subject_id);
      elsif j.kind = 'account' then perform private.run_account_deletion(j.subject_id);
      end if;
      update public.deletion_jobs d set status = 'done', finished_at = p_as_of, last_error_code = null where d.id = j.id;
      v_n := v_n + 1;
    exception when others then
      update public.deletion_jobs d set attempts = d.attempts + 1, status = 'failed', last_error_code = sqlstate,
             next_attempt_at = p_as_of + pg_catalog.make_interval(mins => 5 * (d.attempts + 1)) where d.id = j.id;
    end;
  end loop;
  return v_n;
end $$;

-- Request-time expiry is the guarantee; this sweeper only makes the objects collectable (the trigger enqueues them).
create function private.sweep_expired_pending(p_as_of timestamptz default pg_catalog.clock_timestamp()) returns integer
language plpgsql security definer set search_path = ''
as $$
declare v_n integer;
begin
  update public.daily_posts d set status = 'expired' where d.status = 'pending' and d.expires_at <= p_as_of;
  get diagnostics v_n = row_count;
  return v_n;
end $$;

-- Retention: cron history 7 days (mandatory: it is never pruned automatically), invite attempts 7 days,
-- finished deletion jobs and heartbeats 30 days.
create function private.cleanup_job_history(p_as_of timestamptz default pg_catalog.clock_timestamp()) returns integer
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
  return v_n;
end $$;

-- One tick: never overlaps itself (advisory lock), each step isolated, a heartbeat row per completed tick.
create function private.scheduler_tick(p_as_of timestamptz default pg_catalog.clock_timestamp()) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare v_frozen integer := 0; v_expired integer := 0; v_jobs integer := 0; v_ok boolean := true; v_started timestamptz := pg_catalog.clock_timestamp();
begin
  if not pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtext('ourviyo_scheduler_tick')) then
    return pg_catalog.jsonb_build_object('skipped', true);
  end if;
  begin v_frozen := private.freeze_due_circles(p_as_of); exception when others then v_ok := false; end;
  begin v_expired := private.sweep_expired_pending(p_as_of); exception when others then v_ok := false; end;
  begin v_jobs := private.process_deletion_jobs(5, p_as_of); exception when others then v_ok := false; end;
  insert into public.job_runs (job, started_at, finished_at, ok) values ('tick', v_started, pg_catalog.clock_timestamp(), v_ok);
  return pg_catalog.jsonb_build_object('frozen', v_frozen, 'expired', v_expired, 'jobs', v_jobs, 'ok', v_ok);
end $$;

-- ===== client API (auth.uid() only) ===========================================================================================
create function private.api_delete_circle(p_circle uuid, p_confirm_name text) returns void
language sql security definer set search_path = ''
as $$ select private.delete_circle_core((select auth.uid()), null, p_circle, p_confirm_name) $$;
create function private.api_request_account_deletion() returns void
language sql security definer set search_path = ''
as $$ select private.request_account_deletion_core((select auth.uid()), null) $$;
create function public.delete_circle(p_circle uuid, p_confirm_name text) returns void
language sql security invoker set search_path = ''
as $$ select private.api_delete_circle(p_circle, p_confirm_name) $$;
create function public.request_account_deletion() returns void
language sql security invoker set search_path = ''
as $$ select private.api_request_account_deletion() $$;

-- ===== grants ==================================================================================================================
revoke all on function
  private.daily_posts_enqueue_cleanup(), private.delete_circle_core(uuid, timestamptz, uuid, text),
  private.request_account_deletion_core(uuid, timestamptz), private.run_circle_deletion(uuid), private.run_account_deletion(uuid),
  private.process_deletion_jobs(integer, timestamptz), private.sweep_expired_pending(timestamptz),
  private.cleanup_job_history(timestamptz), private.scheduler_tick(timestamptz),
  private.api_delete_circle(uuid, text), private.api_request_account_deletion(),
  public.delete_circle(uuid, text), public.request_account_deletion()
  from public, anon, authenticated, service_role;
grant execute on function
  private.api_delete_circle(uuid, text), private.api_request_account_deletion(),
  public.delete_circle(uuid, text), public.request_account_deletion()
  to authenticated;

-- ===== the mandatory daily job-history cleanup (03:17 UTC) =====================================================================
select cron.schedule('ourviyo_cleanup_daily', '17 3 * * *', 'select private.cleanup_job_history()');
