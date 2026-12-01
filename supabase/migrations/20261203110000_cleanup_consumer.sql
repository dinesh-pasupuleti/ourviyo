-- Migration 17 (Phase 4): the Storage cleanup consumer. docs/PHASE4_PLAN.md sections 0, 0.1 (item 5) and 7.
-- Storage objects are never deleted from SQL. Every deleted or expired post (and every deleted circle or account) queues
-- its paths in storage_cleanup_queue; the `cleanup-storage` Edge Function removes them through the Storage API, one path
-- per call, and acknowledges each row with the claim_id it was handed.
--   * Queue rows have NO foreign keys: they outlive the post, circle and Auth user they came from.
--   * Claim: FOR UPDATE SKIP LOCKED, at most 50 rows, one new claim_id per batch, 5-minute lease, dead rows skipped.
--     Attempts are counted at CLAIM time, so a worker that crashes every time still reaches the dead state after 10.
--     Only bucket 'photos' and the immutable path pattern are ever handed out; anything else is dead-lettered
--     ('invalid_path') and kept.
--   * complete/fail match the claim_id only: an expired worker can never acknowledge a newer claim.
--   * Backoff min(2^attempts minutes, 60 minutes); dead after 10 attempts (dead_at set, row kept, never dropped).
--   * Trigger: scheduler_tick calls private.invoke_cleanup() only when due rows exist. It reads the function URL from
--     the Vault secret 'cleanup_function_url' and sends ONLY a single-use nonce (2 minutes, hash stored, at most one
--     outstanding) in the x-cleanup-nonce header. The function presents the nonce to ONE service-role RPC that consumes
--     it and claims the batch atomically. A nonce read from pg_net's queue can start at most one cleanup pass; it grants
--     no read, delete-by-path or signing ability and is never a service key.
--   * Orphan sweep: objects in bucket photos with no pending/ready post, older than 3 hours, are queued (capped per hour).
--   * Heartbeat: any dead row, or a due row older than 30 minutes, makes the tick report not ok.
-- Service-only RPCs: private api functions (security definer) behind public invoker wrappers, granted to service_role only.
set local role postgres;

-- ===== queue columns ===================================================================================================
alter table public.storage_cleanup_queue
  add column claim_id uuid,
  add column claimed_until timestamptz,
  add column last_error_class text check (last_error_class is null or last_error_class ~ '^[a-z_]{1,40}$'),
  add column dead_at timestamptz,
  add column reason text not null default 'post' check (reason in ('post', 'orphan'));
create index storage_cleanup_queue_live_idx on public.storage_cleanup_queue (next_attempt_at) where dead_at is null;
create index storage_cleanup_queue_claim_idx on public.storage_cleanup_queue (claim_id) where claim_id is not null;
alter table public.job_runs add column note text check (note is null or note ~ '^[a-z_:]{1,60}$');   -- error classes only

-- ===== single-use nonce (hash only, no foreign keys, at most one row) ====================================================
create table public.cleanup_nonces (
  nonce_hash bytea primary key,
  issued_at timestamptz not null,
  expires_at timestamptz not null
);
create unique index cleanup_nonces_one_idx on public.cleanup_nonces ((true));          -- at most one outstanding nonce
alter table public.cleanup_nonces enable row level security;
revoke all on table public.cleanup_nonces from public, anon, authenticated, service_role;   -- definer functions only

-- ===== path validation (the immutable pattern of post_paths) =============================================================
create function private.is_cleanup_path(p_bucket text, p_path text) returns boolean
language sql immutable set search_path = ''
as $$ select p_bucket = 'photos'
          and p_path ~ '^[0-9a-f-]{36}/[0-9]{4}-[0-9]{2}-[0-9]{2}/[0-9a-f-]{36}/[0-9a-f-]{36}/(display|thumb)\.(webp|jpg)$' $$;

-- ===== claim (internal; no role can execute it directly) ==================================================================
create function private.claim_cleanup_core(p_as_of timestamptz, p_limit integer default 50)
returns table (claim_id uuid, id bigint, path text)
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '15s'
as $$
declare
  v_now timestamptz := coalesce(p_as_of, pg_catalog.clock_timestamp());
  v_claim uuid := gen_random_uuid();
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 50);
begin
  return query
  with cand as (
    select q.id, q.bucket, q.path, q.attempts
      from public.storage_cleanup_queue q
     where q.dead_at is null and q.next_attempt_at <= v_now and (q.claimed_until is null or q.claimed_until <= v_now)
     order by q.next_attempt_at, q.id
     limit v_limit
       for update skip locked),
  bad as (
    update public.storage_cleanup_queue q
       set dead_at = v_now, claim_id = null, claimed_until = null,
           last_error_class = case when private.is_cleanup_path(c.bucket, c.path) then 'attempts_exhausted' else 'invalid_path' end
      from cand c
     where q.id = c.id and (not private.is_cleanup_path(c.bucket, c.path) or c.attempts >= 10)
    returning q.id),
  good as (
    update public.storage_cleanup_queue q
       set claim_id = v_claim, claimed_until = v_now + interval '5 minutes', attempts = q.attempts + 1
      from cand c
     where q.id = c.id and private.is_cleanup_path(c.bucket, c.path) and c.attempts < 10
    returning q.id, q.path)
  select v_claim, g.id, g.path from good g order by g.id;
end $$;

-- consume a presented nonce and claim the batch in ONE transaction (the delete ... returning is the atomic consume)
create function private.claim_cleanup_with_nonce_core(p_as_of timestamptz, p_nonce text)
returns table (claim_id uuid, id bigint, path text)
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '15s'
as $$
declare v_now timestamptz := coalesce(p_as_of, pg_catalog.clock_timestamp()); v_hit boolean;
begin
  if p_nonce is null or p_nonce !~ '^[0-9a-f]{64}$' then raise exception 'invalid_nonce' using errcode = '28000'; end if;
  with gone as (
    delete from public.cleanup_nonces n
     where n.nonce_hash = pg_catalog.sha256(pg_catalog.convert_to(p_nonce, 'UTF8')) and n.expires_at > v_now
    returning 1)
  select exists (select 1 from gone) into v_hit;
  if not v_hit then raise exception 'invalid_nonce' using errcode = '28000'; end if;
  return query select * from private.claim_cleanup_core(v_now, 50);
end $$;

create function private.api_claim_cleanup(p_nonce text) returns table (claim_id uuid, id bigint, path text)
language sql security definer set search_path = ''
as $$ select * from private.claim_cleanup_with_nonce_core(null, p_nonce) $$;

-- ===== complete / fail, fenced by claim_id ==============================================================================
create function private.api_complete_cleanup(p_claim uuid, p_ids bigint[]) returns integer
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '15s'
as $$
declare v_n integer;
begin
  if p_claim is null or p_ids is null or pg_catalog.cardinality(p_ids) > 50 then raise exception 'invalid_request' using errcode = '22023'; end if;
  delete from public.storage_cleanup_queue q where q.claim_id = p_claim and q.id = any (p_ids);
  get diagnostics v_n = row_count;
  return v_n;
end $$;

create function private.fail_cleanup_core(p_as_of timestamptz, p_claim uuid, p_id bigint, p_error_class text) returns text
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '15s'
as $$
declare
  v_now timestamptz := coalesce(p_as_of, pg_catalog.clock_timestamp());
  v_class text := case when p_error_class ~ '^[a-z_]{1,40}$' then p_error_class else 'unknown' end;
  v_dead timestamptz;
begin
  if p_claim is null or p_id is null then raise exception 'invalid_request' using errcode = '22023'; end if;
  update public.storage_cleanup_queue q
     set last_error_class = v_class, claim_id = null, claimed_until = null,
         dead_at = case when q.attempts >= 10 then v_now end,
         next_attempt_at = case when q.attempts >= 10 then q.next_attempt_at
                                else v_now + pg_catalog.make_interval(mins => least((2 ^ q.attempts)::integer, 60)) end
   where q.id = p_id and q.claim_id = p_claim
  returning q.dead_at into v_dead;
  if not found then return 'stale'; end if;                                          -- an older or foreign claim: nothing changes
  return case when v_dead is not null then 'dead' else 'retry' end;
end $$;

create function private.api_fail_cleanup(p_claim uuid, p_id bigint, p_error_class text) returns text
language sql security definer set search_path = ''
as $$ select private.fail_cleanup_core(null, p_claim, p_id, p_error_class) $$;

-- ===== operator recovery and status =====================================================================================
create function private.api_requeue_dead_cleanup(p_ids bigint[]) returns integer
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '15s'
as $$
declare v_n integer;
begin
  if p_ids is null or pg_catalog.cardinality(p_ids) > 500 then raise exception 'invalid_request' using errcode = '22023'; end if;
  update public.storage_cleanup_queue q
     set dead_at = null, attempts = 0, next_attempt_at = pg_catalog.clock_timestamp(), claim_id = null, claimed_until = null, last_error_class = null
   where q.id = any (p_ids) and q.dead_at is not null;
  get diagnostics v_n = row_count;
  return v_n;
end $$;

create function private.api_get_cleanup_status() returns table (due bigint, leased bigint, dead bigint, oldest_due_seconds bigint)
language sql security definer set search_path = ''
as $$ select count(*) filter (where q.dead_at is null and q.next_attempt_at <= pg_catalog.clock_timestamp()
                                    and (q.claimed_until is null or q.claimed_until <= pg_catalog.clock_timestamp())),
              count(*) filter (where q.dead_at is null and q.claimed_until > pg_catalog.clock_timestamp()),
              count(*) filter (where q.dead_at is not null),
              (extract(epoch from pg_catalog.clock_timestamp() - min(q.next_attempt_at) filter (where q.dead_at is null
                 and q.next_attempt_at <= pg_catalog.clock_timestamp()
                 and (q.claimed_until is null or q.claimed_until <= pg_catalog.clock_timestamp()))))::bigint
         from public.storage_cleanup_queue q $$;

-- public invoker wrappers: service_role only (PostgREST exposes public; the definers stay in private)
create function public.claim_cleanup(p_nonce text) returns table (claim_id uuid, id bigint, path text)
language sql volatile security invoker set search_path = ''
as $$ select * from private.api_claim_cleanup(p_nonce) $$;
create function public.complete_cleanup(p_claim uuid, p_ids bigint[]) returns integer
language sql volatile security invoker set search_path = ''
as $$ select private.api_complete_cleanup(p_claim, p_ids) $$;
create function public.fail_cleanup(p_claim uuid, p_id bigint, p_error_class text) returns text
language sql volatile security invoker set search_path = ''
as $$ select private.api_fail_cleanup(p_claim, p_id, p_error_class) $$;
create function public.requeue_dead_cleanup(p_ids bigint[]) returns integer
language sql volatile security invoker set search_path = ''
as $$ select private.api_requeue_dead_cleanup(p_ids) $$;
create function public.get_cleanup_status() returns table (due bigint, leased bigint, dead bigint, oldest_due_seconds bigint)
language sql volatile security invoker set search_path = ''
as $$ select * from private.api_get_cleanup_status() $$;

-- ===== nonce issue and the HTTP trigger =================================================================================
create function private.issue_cleanup_nonce(p_as_of timestamptz default pg_catalog.clock_timestamp()) returns text
language plpgsql security definer set search_path = ''
as $$
declare v_nonce text := pg_catalog.replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');   -- 64 hex chars, 244 random bits
begin
  delete from public.cleanup_nonces n where n.expires_at <= p_as_of;
  begin
    insert into public.cleanup_nonces (nonce_hash, issued_at, expires_at)
      values (pg_catalog.sha256(pg_catalog.convert_to(v_nonce, 'UTF8')), p_as_of, p_as_of + interval '2 minutes');
  exception when unique_violation then
    return null;                                                                      -- one is still outstanding
  end;
  return v_nonce;
end $$;

-- returns a heartbeat note (an error class), never raises
create function private.invoke_cleanup(p_as_of timestamptz default pg_catalog.clock_timestamp()) returns text
language plpgsql security definer set search_path = '' set statement_timeout = '10s'
as $$
declare v_url text; v_nonce text;
begin
  if not exists (select 1 from public.storage_cleanup_queue q
                  where q.dead_at is null and q.next_attempt_at <= p_as_of and (q.claimed_until is null or q.claimed_until <= p_as_of)) then
    return null;                                                                      -- no work: no nonce, no request
  end if;
  begin
    select s.decrypted_secret into v_url from vault.decrypted_secrets s where s.name = 'cleanup_function_url';
  exception when others then
    return 'cleanup:vault_unreadable';
  end;
  if v_url is null or v_url !~ '^https://' then return 'cleanup:url_missing'; end if;
  v_nonce := private.issue_cleanup_nonce(p_as_of);
  if v_nonce is null then return 'cleanup:nonce_outstanding'; end if;
  begin
    perform net.http_post(url := v_url, body := '{}'::jsonb,
                          headers := pg_catalog.jsonb_build_object('Content-Type', 'application/json', 'x-cleanup-nonce', v_nonce),
                          timeout_milliseconds := 5000);
  exception when others then
    return 'cleanup:http_failed';
  end;
  return 'cleanup:invoked';
end $$;

-- ===== orphan reconciliation ===========================================================================================
-- Objects of bucket photos with no pending or ready post, older than 3 hours (pending TTL is 30 minutes by default plus
-- upload time), queued for deletion; at most 100 per run and 500 per hour; only paths of the immutable pattern.
create function private.sweep_orphan_objects(p_as_of timestamptz default pg_catalog.clock_timestamp()) returns integer
language plpgsql security definer set search_path = '' set statement_timeout = '30s'
as $$
declare v_room integer; v_n integer;
begin
  select 500 - count(*) into v_room from public.storage_cleanup_queue q where q.reason = 'orphan' and q.created_at > p_as_of - interval '1 hour';
  if v_room <= 0 then return 0; end if;
  insert into public.storage_cleanup_queue (bucket, path, reason)
    select 'photos', o.name, 'orphan'
      from storage.objects o
     where o.bucket_id = 'photos' and o.created_at < p_as_of - interval '3 hours'
       and private.is_cleanup_path('photos', o.name)
       and not exists (select 1 from public.daily_posts d
                        where d.status in ('pending', 'ready') and (d.display_path = o.name or d.thumb_path = o.name))
     order by o.created_at
     limit least(100, v_room)
    on conflict (bucket, path) do nothing;
  get diagnostics v_n = row_count;
  return v_n;
end $$;

-- ===== the scheduler tick (migration 12 body: statement timeout, needs_attention) plus cleanup =============================
create or replace function private.scheduler_tick(p_as_of timestamptz default pg_catalog.clock_timestamp()) returns jsonb
language plpgsql security definer set search_path = '' set statement_timeout = '50s'
as $$
declare v_frozen integer := 0; v_expired integer := 0; v_jobs integer := 0; v_orphans integer := 0; v_ok boolean := true;
        v_note text; v_started timestamptz := pg_catalog.clock_timestamp();
begin
  if not pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtext('ourviyo_scheduler_tick')) then
    return pg_catalog.jsonb_build_object('skipped', true);
  end if;
  begin v_frozen := private.freeze_due_circles(p_as_of); exception when others then v_ok := false; end;
  begin v_expired := private.sweep_expired_pending(p_as_of); exception when others then v_ok := false; end;
  begin v_jobs := private.process_deletion_jobs(5, p_as_of); exception when others then v_ok := false; end;
  if pg_catalog.floor(pg_catalog.date_part('minute', p_as_of))::integer % 10 = 0 then
    begin v_orphans := private.sweep_orphan_objects(p_as_of); exception when others then v_ok := false; end;
  end if;
  begin v_note := private.invoke_cleanup(p_as_of); exception when others then v_note := 'cleanup:invoke_failed'; end;
  if exists (select 1 from public.deletion_jobs d where d.status = 'failed' and d.attempts >= 5) then v_ok := false; end if;   -- needs an operator
  if exists (select 1 from public.storage_cleanup_queue q where q.dead_at is not null) then v_ok := false; end if;            -- dead cleanup row
  if exists (select 1 from public.storage_cleanup_queue q
              where q.dead_at is null and q.next_attempt_at <= p_as_of - interval '30 minutes'
                and (q.claimed_until is null or q.claimed_until <= p_as_of)) then v_ok := false; end if;   -- cleanup is stuck
  insert into public.job_runs (job, started_at, finished_at, ok, note) values ('tick', v_started, pg_catalog.clock_timestamp(), v_ok, v_note);
  return pg_catalog.jsonb_build_object('frozen', v_frozen, 'expired', v_expired, 'jobs', v_jobs, 'orphans', v_orphans, 'cleanup', v_note, 'ok', v_ok);
end $$;

-- ===== grants (re-applied after every create: the default-deny event trigger resets them) ================================
revoke all on function
  private.is_cleanup_path(text, text), private.claim_cleanup_core(timestamptz, integer), private.claim_cleanup_with_nonce_core(timestamptz, text),
  private.api_claim_cleanup(text), private.api_complete_cleanup(uuid, bigint[]), private.fail_cleanup_core(timestamptz, uuid, bigint, text),
  private.api_fail_cleanup(uuid, bigint, text), private.api_requeue_dead_cleanup(bigint[]), private.api_get_cleanup_status(),
  public.claim_cleanup(text), public.complete_cleanup(uuid, bigint[]), public.fail_cleanup(uuid, bigint, text),
  public.requeue_dead_cleanup(bigint[]), public.get_cleanup_status(),
  private.issue_cleanup_nonce(timestamptz), private.invoke_cleanup(timestamptz), private.sweep_orphan_objects(timestamptz),
  private.scheduler_tick(timestamptz)
  from public, anon, authenticated, service_role;
-- the invoker wrappers resolve private.* names, so service_role needs USAGE on the schema (EXECUTE stays allow-listed per function)
grant usage on schema private to service_role;
grant execute on function
  private.api_claim_cleanup(text), private.api_complete_cleanup(uuid, bigint[]), private.api_fail_cleanup(uuid, bigint, text),
  private.api_requeue_dead_cleanup(bigint[]), private.api_get_cleanup_status(),
  public.claim_cleanup(text), public.complete_cleanup(uuid, bigint[]), public.fail_cleanup(uuid, bigint, text),
  public.requeue_dead_cleanup(bigint[]), public.get_cleanup_status()
  to service_role;
