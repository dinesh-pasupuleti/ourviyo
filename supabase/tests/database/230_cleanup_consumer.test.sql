-- Migration 17: the Storage cleanup consumer (claim, lease, claim_id fencing, backoff, dead letters, path validation,
-- single-use nonce, scheduler heartbeat, orphan sweep, grants). Synthetic data, rolled back. The tick and the
-- invoke_cleanup request are exercised inside the rolled-back transaction, so no HTTP request can ever leave the database.
-- True two-session SKIP LOCKED contention cannot be expressed in one pgTAP transaction; the leased-row exclusion (the same
-- predicate) is proven sequentially below.
begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
-- The development database runs the real scheduler every minute. A tick takes this lock and skips if it is held, so wait
-- for any live run and keep the lock: this file's ticks are then never skipped, and no live heartbeat lands between them.
do $lock$ begin perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('ourviyo_scheduler_tick')); end $lock$;

select plan(56);
select pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('ourviyo_scheduler_tick'));   -- the live per-minute cron tick would otherwise race this file's tick calls (skipped result, extra job_runs row); a skipped real tick is harmless

create function pg_temp.zc_t0() returns timestamptz language sql immutable as $$ select timestamptz '2026-06-14 10:00:00+00' $$;
create function pg_temp.zc_pfx(n int) returns text language sql immutable as $$ select '00000230-0000-4000-8000-' || lpad(to_hex(n), 12, '0') $$;
create function pg_temp.zc_path(n int, v text default 'display') returns text language sql immutable
  as $$ select pg_temp.zc_pfx(1) || '/2026-06-15/' || pg_temp.zc_pfx(2) || '/' || pg_temp.zc_pfx(n) || '/' || v || '.webp' $$;
-- a queue row: due at T0 + offset minutes
create function pg_temp.zc_row(n int, off_min int default 0, p_attempts int default 0, p_bucket text default 'photos') returns void language sql as $$
  insert into public.storage_cleanup_queue (bucket, path, attempts, next_attempt_at) values (p_bucket, pg_temp.zc_path(n), p_attempts, pg_temp.zc_t0() + make_interval(mins => off_min)) $$;
create function pg_temp.zc_id(n int) returns bigint language sql as $$ select id from public.storage_cleanup_queue where path = pg_temp.zc_path(n) $$;
create function pg_temp.zc_reset() returns void language sql as $$
  delete from public.storage_cleanup_queue where path like '00000230-%'; delete from public.cleanup_nonces; $$;
create function pg_temp.zc_try(p_sql text) returns text language plpgsql as $f$
declare r text;
begin execute p_sql into r; return coalesce(r, 'null'); exception when others then return 'ERR ' || sqlstate || ' ' || sqlerrm; end $f$;
create function pg_temp.zc_as(p_role text, p_sql text) returns text language plpgsql as $f$
declare r text;
begin
  perform set_config('request.jwt.claims', json_build_object('role', p_role)::text, true);
  perform set_config('role', p_role, true);
  begin
    execute p_sql into r;
    perform set_config('role', 'postgres', true);
    return coalesce(r, 'null');
  exception when others then
    perform set_config('role', 'postgres', true);
    return 'ERR ' || sqlstate || ' ' || sqlerrm;
  end;
end $f$;

delete from vault.secrets where name = 'cleanup_function_url';
select pg_temp.zc_reset();

-- ===== schema =============================================================================================================
select is((select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'storage_cleanup_queue'
             and column_name in ('claim_id', 'claimed_until', 'last_error_class', 'dead_at')), 4::bigint, '1 the queue has the claim, lease, error class and dead columns');
select is((select count(*) from pg_constraint where contype = 'f' and conrelid in ('public.storage_cleanup_queue'::regclass, 'public.cleanup_nonces'::regclass)), 0::bigint,
          '2 the queue and the nonce table have no foreign keys (rows outlive Auth users, circles and posts)');

-- ===== claim and lease ======================================================================================================
select pg_temp.zc_row(n, -n) from generate_series(1, 5) n;
select pg_temp.zc_row(6, 60);
select pg_temp.zc_row(7, -10);
update public.storage_cleanup_queue set dead_at = pg_temp.zc_t0(), last_error_class = 'timeout' where id = pg_temp.zc_id(7);
create temp table zc_c1 as select * from private.claim_cleanup_core(pg_temp.zc_t0(), 50);
select is((select count(*)::text || ',' || count(distinct claim_id)::text from zc_c1), '5,1', '3 a claim returns the five due rows under one claim_id (not the future row, not the dead row)');
select is((select count(*) from public.storage_cleanup_queue q where q.claim_id = (select distinct claim_id from zc_c1) and q.claimed_until = pg_temp.zc_t0() + interval '5 minutes' and q.attempts = 1), 5::bigint,
          '4 each claimed row has a 5-minute lease and one counted attempt');
create temp table zc_c2 as select * from private.claim_cleanup_core(pg_temp.zc_t0() + interval '1 minute', 50);
select is((select count(*) from zc_c2), 0::bigint, '5 a second claim during the lease gets nothing (leased rows are excluded)');
select is((select (q6.attempts = 0 and q6.claim_id is null and q7.dead_at is not null and q7.claim_id is null)::text
             from public.storage_cleanup_queue q6, public.storage_cleanup_queue q7 where q6.id = pg_temp.zc_id(6) and q7.id = pg_temp.zc_id(7)), 'true', '6 future and dead rows are untouched');

select pg_temp.zc_reset();
select pg_temp.zc_row(n, -1) from generate_series(100, 159) n;
select is((select count(*)::text from private.claim_cleanup_core(pg_temp.zc_t0(), 1000)) || ',' || (select count(*)::text from private.claim_cleanup_core(pg_temp.zc_t0(), 0)),
          '50,1', '7 a claim is bounded to 50 rows (and at least 1)');

select pg_temp.zc_reset();
select pg_temp.zc_row(n, -5) from generate_series(1, 3) n;
create temp table zc_a1 as select * from private.claim_cleanup_core(pg_temp.zc_t0(), 50);
select is((select count(*) from private.claim_cleanup_core(pg_temp.zc_t0() + interval '4 minutes 59 seconds', 50)), 0::bigint, '8 one second before the lease ends nothing is reclaimable');
create temp table zc_a2 as select * from private.claim_cleanup_core(pg_temp.zc_t0() + interval '5 minutes', 50);
select is((select count(*)::text || ',' || (count(distinct claim_id) filter (where claim_id not in (select claim_id from zc_a1)))::text || ',' || (select min(attempts)::text from public.storage_cleanup_queue where claim_id in (select claim_id from zc_a2))
             from zc_a2), '3,1,2', '9 at lease expiry the rows are reclaimed under a NEW claim_id with a second counted attempt');

-- ===== fencing by claim_id ===================================================================================================
select is(pg_temp.zc_try(format($$select private.api_complete_cleanup(%L, %L)::text$$, (select distinct claim_id from zc_a1), (select array_agg(id) from zc_a2))) || ',' || (select count(*) from public.storage_cleanup_queue where path like '00000230-%'),
          '0,3', '10 a stale claim_id cannot complete a newer claim (nothing deleted)');
select is(pg_temp.zc_try(format($$select private.fail_cleanup_core(%L, %L, %L, 'timeout')$$, pg_temp.zc_t0() + interval '5 minutes', (select distinct claim_id from zc_a1), (select min(id) from zc_a2)))
          || ',' || (select count(*) from public.storage_cleanup_queue where claim_id is not null and last_error_class is null), 'stale,3', '11 a stale claim_id cannot fail a newer claim (nothing changes)');
select is(pg_temp.zc_try(format($$select private.fail_cleanup_core(%L, %L, %L, 'timeout')$$, pg_temp.zc_t0() + interval '5 minutes', (select distinct claim_id from zc_a2), (select min(id) from zc_a2))), 'retry', '12 the current claim_id can fail its row');
select is((select (extract(epoch from q.next_attempt_at - (pg_temp.zc_t0() + interval '5 minutes')) / 60)::integer::text || ',' || coalesce(q.claim_id::text, 'nullclaim') || ',' || q.last_error_class
             from public.storage_cleanup_queue q where q.id = (select min(id) from zc_a2)), '4,nullclaim,timeout', '13 the retry is scheduled after 2^attempts minutes (second attempt: 4) with the error class kept and the claim released');
create temp table zc_done as select private.api_complete_cleanup((select distinct claim_id from zc_a2), (select array_agg(id) from zc_a2)) as n;
select is((select n from zc_done)::text || ',' || (select count(*) from public.storage_cleanup_queue where path like '00000230-%'),
          '2,1', '14 the current claim_id completes its remaining rows (the failed row is no longer part of the claim and stays queued)');

-- ===== backoff and dead letters =============================================================================================
select pg_temp.zc_reset();
select pg_temp.zc_row(1, -1);
create function pg_temp.zc_backoff() returns text language plpgsql as $f$
declare a int; c uuid; out text := ''; v_id bigint := pg_temp.zc_id(1);
begin
  for a in 1..9 loop
    c := gen_random_uuid();
    update public.storage_cleanup_queue set attempts = a, claim_id = c, claimed_until = pg_temp.zc_t0() + interval '1 hour', next_attempt_at = pg_temp.zc_t0(), dead_at = null where id = v_id;
    perform private.fail_cleanup_core(pg_temp.zc_t0(), c, v_id, 'storage_error');
    out := out || (select (extract(epoch from next_attempt_at - pg_temp.zc_t0()) / 60)::integer::text from public.storage_cleanup_queue where id = v_id) || case when a < 9 then ',' else '' end;
  end loop;
  return out;
end $f$;
select is(pg_temp.zc_backoff(), '2,4,8,16,32,60,60,60,60', '15 backoff is min(2^attempts minutes, 60 minutes)');
update public.storage_cleanup_queue set attempts = 10, claim_id = '00000230-0000-4000-8000-0000000000aa', claimed_until = pg_temp.zc_t0() + interval '1 hour', dead_at = null, next_attempt_at = pg_temp.zc_t0() where id = pg_temp.zc_id(1);
create temp table zc_f as select private.fail_cleanup_core(pg_temp.zc_t0(), '00000230-0000-4000-8000-0000000000aa', pg_temp.zc_id(1), 'storage_error') as r;
select is((select r from zc_f) || ',' || (select (dead_at = pg_temp.zc_t0() and claim_id is null)::text from public.storage_cleanup_queue where id = pg_temp.zc_id(1)), 'dead,true', '16 the tenth failed attempt dead-letters the row (dead_at set, row kept)');
select is((select count(*) from private.claim_cleanup_core(pg_temp.zc_t0() + interval '1 day', 50)), 0::bigint, '17 a dead row is never claimed again');
update public.storage_cleanup_queue set dead_at = null, attempts = 1, claim_id = '00000230-0000-4000-8000-0000000000ab', claimed_until = pg_temp.zc_t0() + interval '1 hour' where id = pg_temp.zc_id(1);
select pg_temp.zc_try(format($$select private.fail_cleanup_core(%L, '00000230-0000-4000-8000-0000000000ab', %L, 'Bad Class/with spaces')$$, pg_temp.zc_t0(), pg_temp.zc_id(1)));
select is((select last_error_class from public.storage_cleanup_queue where id = pg_temp.zc_id(1)), 'unknown', '18 an error class that is not a plain token is stored as unknown (no free text)');

-- ===== path validation inside the claim ==========================================================================================
select pg_temp.zc_reset();
select pg_temp.zc_row(1, -1, 0, 'avatars');                                                                  -- foreign bucket, valid-looking path
insert into public.storage_cleanup_queue (bucket, path, next_attempt_at) values
  ('photos', '00000230-malformed', pg_temp.zc_t0() - interval '1 minute'),
  ('photos', '00000230-0000-4000-8000-000000000001/../2026-06-15/x/y/display.webp', pg_temp.zc_t0() - interval '1 minute'),
  ('photos', replace(pg_temp.zc_path(4), '.webp', '.png'), pg_temp.zc_t0() - interval '1 minute');
select pg_temp.zc_row(5, -1);
insert into public.storage_cleanup_queue (bucket, path, next_attempt_at) values ('photos', replace(pg_temp.zc_path(6), '.webp', '.jpg'), pg_temp.zc_t0() - interval '1 minute');
create temp table zc_v as select * from private.claim_cleanup_core(pg_temp.zc_t0(), 50);
select is((select count(*) from zc_v), 2::bigint, '19 only the two legitimate photos paths (.webp and .jpg) are handed out');
select is((select count(*)::text from public.storage_cleanup_queue where path like '00000230-%' and dead_at is not null and last_error_class = 'invalid_path'), '4', '20 a foreign bucket and malformed, traversal or wrong-extension paths are dead-lettered as invalid_path and kept');
select pg_temp.zc_reset();
select pg_temp.zc_row(1, -1, 10);
create temp table zc_x as select count(*) as n from private.claim_cleanup_core(pg_temp.zc_t0(), 50);
select is((select n from zc_x) || ',' || (select last_error_class from public.storage_cleanup_queue where path = pg_temp.zc_path(1)), '0,attempts_exhausted',
          '21 a row whose attempts are exhausted (a worker that keeps crashing) is dead-lettered at claim time');

-- ===== operator recovery ====================================================================================================
select pg_temp.zc_row(2, -1);
create temp table zc_rq as select private.api_requeue_dead_cleanup(array[pg_temp.zc_id(1), pg_temp.zc_id(2)]) as n;
select is((select n from zc_rq)::text || ',' ||
          (select (dead_at is null and attempts = 0 and last_error_class is null)::text from public.storage_cleanup_queue where id = pg_temp.zc_id(1)), '1,true', '22 requeue revives dead rows only (attempts reset) and leaves live rows alone');
select is(pg_temp.zc_try($$select private.api_requeue_dead_cleanup(null)::text$$) || '|' || pg_temp.zc_try($$select private.api_requeue_dead_cleanup((select array_agg(g::bigint) from generate_series(1, 501) g))::text$$),
          'ERR 22023 invalid_request|ERR 22023 invalid_request', '23 requeue rejects a null or oversized list');

-- ===== single-use nonce ======================================================================================================
select pg_temp.zc_reset();
select pg_temp.zc_row(1, -1);
create temp table zc_n as select private.issue_cleanup_nonce(pg_temp.zc_t0()) as nonce;
select is((select (nonce ~ '^[0-9a-f]{64}$')::text || ',' || (select count(*) from public.cleanup_nonces) || ',' || (select (length(nonce_hash) = 32 and nonce_hash <> convert_to(zc_n.nonce, 'UTF8'))::text from public.cleanup_nonces) from zc_n), 'true,1,true',
          '24 an issued nonce is 64 hex characters and only its SHA-256 hash is stored');
select is((select private.issue_cleanup_nonce(pg_temp.zc_t0() + interval '30 seconds') is null)::text || ',' || (select count(*) from public.cleanup_nonces), 'true,1', '25 while one nonce is outstanding no second one is issued (at most one)');
create temp table zc_cl as select count(*) as n from private.claim_cleanup_with_nonce_core(pg_temp.zc_t0() + interval '1 minute 59 seconds', (select nonce from zc_n));
select is((select n from zc_cl)::text || ',' || (select count(*) from public.cleanup_nonces),
          '1,0', '26 presenting the nonce just before expiry consumes it and claims the batch in one call');
select is(pg_temp.zc_try(format($$select count(*)::text from private.claim_cleanup_with_nonce_core(%L, %L)$$, pg_temp.zc_t0() + interval '1 minute 59 seconds', (select nonce from zc_n))), 'ERR 28000 invalid_nonce', '27 a nonce can be used only once');
select pg_temp.zc_reset();
select pg_temp.zc_row(1, -1);
create temp table zc_n2 as select private.issue_cleanup_nonce(pg_temp.zc_t0()) as nonce;
select is(pg_temp.zc_try(format($$select count(*)::text from private.claim_cleanup_with_nonce_core(%L, %L)$$, pg_temp.zc_t0() + interval '2 minutes', (select nonce from zc_n2))) || ',' || (select count(*) from storage_cleanup_queue where claim_id is not null and path like '00000230-%'),
          'ERR 28000 invalid_nonce,0', '28 an expired nonce is refused and claims nothing');
select is((select private.issue_cleanup_nonce(pg_temp.zc_t0() + interval '3 minutes') ~ '^[0-9a-f]{64}$')::text, 'true', '29 after expiry a new nonce can be issued');
select is(pg_temp.zc_try($$select count(*)::text from private.claim_cleanup_with_nonce_core(null, 'XYZ')$$) || '|' || pg_temp.zc_try($$select count(*)::text from private.claim_cleanup_with_nonce_core(null, null)$$),
          'ERR 28000 invalid_nonce|ERR 28000 invalid_nonce', '30 a malformed or null nonce is refused');

-- ===== grants and the service-role wrappers ============================================================================================
select is(pg_temp.zc_as('service_role', $$select count(*)::text from public.claim_cleanup('nope')$$), 'ERR 28000 invalid_nonce', '31 service_role reaches the claim RPC (and a bad nonce is refused)');
select is(pg_temp.zc_as('authenticated', $$select count(*)::text from public.claim_cleanup('nope')$$) || '|' || pg_temp.zc_as('anon', $$select count(*)::text from public.claim_cleanup('nope')$$),
          'ERR 42501 permission denied for function claim_cleanup|ERR 42501 permission denied for function claim_cleanup', '32 authenticated and anon cannot call it');
select is(pg_temp.zc_as('service_role', $$select public.complete_cleanup(gen_random_uuid(), array[1]::bigint[])::text$$) || '|' || pg_temp.zc_as('service_role', $$select public.fail_cleanup(gen_random_uuid(), 1, 'x')$$)
          || '|' || pg_temp.zc_as('service_role', $$select public.requeue_dead_cleanup(array[]::bigint[])::text$$), '0|stale|0', '33 the complete, fail and requeue wrappers work for service_role (a random claim_id changes nothing)');
select is((select string_agg(r || ':' || (select count(*) from unnest(array[
              'public.claim_cleanup(text)', 'public.complete_cleanup(uuid,bigint[])', 'public.fail_cleanup(uuid,bigint,text)', 'public.requeue_dead_cleanup(bigint[])', 'public.get_cleanup_status()',
              'private.api_claim_cleanup(text)', 'private.api_complete_cleanup(uuid,bigint[])', 'private.api_fail_cleanup(uuid,bigint,text)', 'private.api_requeue_dead_cleanup(bigint[])', 'private.api_get_cleanup_status()',
              'private.claim_cleanup_core(timestamptz,integer)', 'private.claim_cleanup_with_nonce_core(timestamptz,text)', 'private.fail_cleanup_core(timestamptz,uuid,bigint,text)',
              'private.issue_cleanup_nonce(timestamptz)', 'private.invoke_cleanup(timestamptz)', 'private.sweep_orphan_objects(timestamptz)', 'private.is_cleanup_path(text,text)'
            ]) f where has_function_privilege(r, f::regprocedure, 'execute'))::text, ',' order by r)
             from unnest(array['anon', 'authenticated', 'service_role']) r),
          'anon:0,authenticated:0,service_role:10', '34 of the 17 new functions anon and authenticated can execute none and service_role exactly the ten public wrappers and api functions');
select is((select count(*) from pg_proc p where p.pronamespace in ('public'::regnamespace, 'private'::regnamespace) and p.oid::regprocedure::text ~ 'cleanup|orphan|nonce'
             and exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0)), 0::bigint, '35 none of them is executable by PUBLIC');
select is((select relrowsecurity::text || ',' || has_table_privilege('anon', 'public.cleanup_nonces', 'select,insert,update,delete')::text || ',' || has_table_privilege('authenticated', 'public.cleanup_nonces', 'select,insert,update,delete')::text
                  || ',' || has_table_privilege('service_role', 'public.cleanup_nonces', 'select,insert,update,delete')::text from pg_class where oid = 'public.cleanup_nonces'::regclass),
          'true,false,false,false', '36 the nonce table has RLS and no client or service-role grant');
select pg_temp.zc_reset();
insert into public.storage_cleanup_queue (bucket, path, next_attempt_at, claim_id, claimed_until) values
  ('photos', pg_temp.zc_path(1), now() - interval '10 minutes', null, null),
  ('photos', pg_temp.zc_path(2), now() - interval '5 minutes', null, null),
  ('photos', pg_temp.zc_path(3), now() - interval '1 hour', gen_random_uuid(), now() + interval '1 hour'),
  ('photos', pg_temp.zc_path(4), now() + interval '1 hour', null, null);
insert into public.storage_cleanup_queue (bucket, path, dead_at) values ('photos', pg_temp.zc_path(5), now());
select is((select due::text || ',' || leased || ',' || dead from private.api_get_cleanup_status()) , (select (count(*) filter (where dead_at is null and next_attempt_at <= now() and (claimed_until is null or claimed_until <= now())))::text || ',' ||
             (count(*) filter (where dead_at is null and claimed_until > now()))::text || ',' || (count(*) filter (where dead_at is not null))::text from public.storage_cleanup_queue), '37 the status RPC agrees with the queue');
select is(pg_temp.zc_as('service_role', $$select (due >= 2 and leased >= 1 and dead >= 1 and oldest_due_seconds >= 300)::text from public.get_cleanup_status()$$), 'true', '38 service_role reads the status through the wrapper');

-- ===== heartbeat ============================================================================================================
delete from public.deletion_jobs where status = 'failed';   -- other files' stuck-job fixtures would also turn the tick red
select pg_temp.zc_reset();
select is((private.scheduler_tick(pg_temp.zc_t0()) ->> 'ok')::boolean, true, '39 baseline: an empty queue leaves the tick ok');
select pg_temp.zc_row(1, -1);
update public.storage_cleanup_queue set dead_at = pg_temp.zc_t0() where id = pg_temp.zc_id(1);
select is((private.scheduler_tick(pg_temp.zc_t0()) ->> 'ok')::boolean, false, '40 a dead cleanup row makes the heartbeat not ok');
select pg_temp.zc_reset();
select pg_temp.zc_row(1, -31);
select is((private.scheduler_tick(pg_temp.zc_t0()) ->> 'ok')::boolean, false, '41 a due row older than 30 minutes makes the heartbeat not ok');
select pg_temp.zc_reset();
select pg_temp.zc_row(1, -29);
select is((private.scheduler_tick(pg_temp.zc_t0()) ->> 'ok')::boolean, true, '42 a due row younger than 30 minutes does not');
select is((select note from public.job_runs where job = 'tick' order by id desc limit 1), 'cleanup:url_missing', '43 with due rows and no Vault URL the tick records a heartbeat note and does not fail');
select pg_temp.zc_reset();
select pg_temp.zc_row(1, -60);
update public.storage_cleanup_queue set claim_id = gen_random_uuid(), claimed_until = pg_temp.zc_t0() + interval '3 minutes' where id = pg_temp.zc_id(1);
select is((private.scheduler_tick(pg_temp.zc_t0()) ->> 'ok')::boolean, true, '44 an old row that is currently leased to a live worker is not counted as stuck');

-- ===== invoke_cleanup (the pg_net call stays inside this rolled-back transaction) ===============================================
select pg_temp.zc_reset();
select is(private.invoke_cleanup(pg_temp.zc_t0()) is null and not exists (select 1 from public.cleanup_nonces), true, '45 with no due rows there is no request and no nonce');
select pg_temp.zc_row(1, -1);
select vault.create_secret('https://example.invalid/zc-cleanup', 'cleanup_function_url');
select is(private.invoke_cleanup(pg_temp.zc_t0()), 'cleanup:invoked', '46 with due rows and a Vault URL one request is queued');
select is((select string_agg(k, ',' order by k) from net.http_request_queue r, jsonb_object_keys(r.headers) k where r.url = 'https://example.invalid/zc-cleanup'), 'Content-Type,x-cleanup-nonce',
          '47 the request carries only a content type and the nonce header (no authorization, no key)');
select is((select count(*) from net.http_request_queue r join public.cleanup_nonces n on n.nonce_hash = sha256(convert_to(r.headers ->> 'x-cleanup-nonce', 'UTF8')) where r.url = 'https://example.invalid/zc-cleanup'), 1::bigint,
          '48 the header value is exactly the issued nonce, of which only the hash is stored');
select is(private.invoke_cleanup(pg_temp.zc_t0() + interval '10 seconds') || ',' || (select count(*) from net.http_request_queue where url = 'https://example.invalid/zc-cleanup'), 'cleanup:nonce_outstanding,1',
          '49 while a nonce is outstanding no second request is sent');
delete from vault.secrets where name = 'cleanup_function_url';
select vault.create_secret('http://example.invalid/insecure', 'cleanup_function_url');
select pg_temp.zc_reset();
select pg_temp.zc_row(1, -1);
select is(private.invoke_cleanup(pg_temp.zc_t0()) || ',' || (select count(*) from net.http_request_queue where url = 'http://example.invalid/insecure'), 'cleanup:url_missing,0', '50 a non-https URL is refused (nothing is sent)');
delete from vault.secrets where name = 'cleanup_function_url';

-- ===== orphan sweep and survival of queue rows ==================================================================================
insert into auth.users (id, email, raw_user_meta_data) values ('00000231-0000-4000-8000-000000000001', 'zc-1@example.invalid', '{"timezone":"UTC"}');
update public.profiles set onboarded_at = now(), age_confirmed_at = now() where onboarded_at is null;
insert into public.circles (id, name, owner_id, current_photo_limit, frozen_through_date) values ('00000231-0000-4000-8000-0000000000c1', 'zc', '00000231-0000-4000-8000-000000000001', 4, date '2026-06-14');
insert into public.circle_photo_limits (circle_id, effective_from_date, photo_limit, set_by) values ('00000231-0000-4000-8000-0000000000c1', date '2026-06-14', 4, '00000231-0000-4000-8000-000000000001');
insert into public.circle_memberships (circle_id, user_id, role, first_eligible_date) values ('00000231-0000-4000-8000-0000000000c1', '00000231-0000-4000-8000-000000000001', 'owner', date '2026-06-15');
select private.ensure_frozen_as_of('00000231-0000-4000-8000-0000000000c1', timestamptz '2026-06-15 00:00:00+00');
create function pg_temp.zc_post(p_n int, p_status text, p_slot int) returns void language plpgsql as $f$
declare v_paths record;
begin
  select * into v_paths from private.post_paths('00000231-0000-4000-8000-0000000000c1', date '2026-06-15', '00000231-0000-4000-8000-000000000001', ('00000231-0000-4000-8000-00000000a0' || lpad(p_n::text, 2, '0'))::uuid);
  insert into public.daily_posts (id, circle_id, user_id, story_id, local_date, slot, status, request_id, display_path, thumb_path, committed_at, width, height, captured_at, expires_at)
  values (('00000231-0000-4000-8000-00000000a0' || lpad(p_n::text, 2, '0'))::uuid, '00000231-0000-4000-8000-0000000000c1', '00000231-0000-4000-8000-000000000001',
          (select id from public.daily_stories where circle_id = '00000231-0000-4000-8000-0000000000c1'), date '2026-06-15', p_slot,
          case when p_status = 'deleted' then 'ready' else p_status end, gen_random_uuid(), v_paths.display_path, v_paths.thumb_path,
          case when p_status <> 'pending' then timestamptz '2026-06-15 12:00:00+00' end, case when p_status <> 'pending' then 1080 end,
          case when p_status <> 'pending' then 1440 end, case when p_status <> 'pending' then timestamptz '2026-06-15 12:00:00+00' end,
          case when p_status = 'pending' then now() + interval '1 day' end);
  insert into storage.objects (bucket_id, name, created_at) values ('photos', v_paths.display_path, pg_temp.zc_t0() - interval '5 hours'), ('photos', v_paths.thumb_path, pg_temp.zc_t0() - interval '5 hours');
end $f$;
select pg_temp.zc_post(1, 'pending', 1);
select pg_temp.zc_post(2, 'ready', 2);
select pg_temp.zc_post(3, 'deleted', 3);
update public.daily_posts set status = 'deleted', deleted_at = now(), slot = null where id = '00000231-0000-4000-8000-00000000a003';   -- the trigger queues its two paths
-- orphans: old (queued), new (not yet), foreign shape (never)
insert into storage.objects (bucket_id, name, created_at) values
  ('photos', pg_temp.zc_path(70), pg_temp.zc_t0() - interval '4 hours'),
  ('photos', pg_temp.zc_path(71), pg_temp.zc_t0() - interval '2 hours'),
  ('photos', 'not/a/valid/object.webp', pg_temp.zc_t0() - interval '9 hours');
select pg_temp.zc_reset();
delete from public.storage_cleanup_queue where reason = 'orphan';
select is(private.sweep_orphan_objects(pg_temp.zc_t0()), 1, '51 the sweep queues exactly the old orphan: not pending or ready posts'' objects, not the already-queued deleted post, not a young object, not an odd name');
select is((select path from public.storage_cleanup_queue where reason = 'orphan'), pg_temp.zc_path(70), '52 and it is the right object, recorded as an orphan');
delete from public.storage_cleanup_queue where reason = 'orphan';
insert into storage.objects (bucket_id, name, created_at) select 'photos', pg_temp.zc_path(1000 + g), pg_temp.zc_t0() - interval '6 hours' from generate_series(1, 150) g;
select is(private.sweep_orphan_objects(pg_temp.zc_t0()), 100, '53 a single run queues at most 100 orphans');

insert into public.storage_cleanup_queue (bucket, path, reason) select 'photos', pg_temp.zc_path(2000 + g), 'orphan' from generate_series(1, 400) g;
select is(private.sweep_orphan_objects(pg_temp.zc_t0()), 0, '54 the hourly cap (500 orphan rows per hour) stops further orphan queuing');

update public.circles set deleted_at = now() where id = '00000231-0000-4000-8000-0000000000c1';
select private.run_circle_deletion('00000231-0000-4000-8000-0000000000c1');
select is((select count(*) from public.circles where id = '00000231-0000-4000-8000-0000000000c1')::text || ',' || (select count(*) from public.storage_cleanup_queue where path like '00000231-0000-4000-8000-0000000000c1/%'), '0,6',
          '55 after the circle is deleted all six of its queued paths remain');
update public.profiles set deletion_requested_at = now() where id = '00000231-0000-4000-8000-000000000001';
select private.run_account_deletion('00000231-0000-4000-8000-000000000001');
select is((select count(*) from auth.users where id = '00000231-0000-4000-8000-000000000001')::text || ',' || (select count(*) from public.storage_cleanup_queue where path like '00000231-0000-4000-8000-0000000000c1/%'), '0,6',
          '56 and after the Auth user is deleted too');

select * from finish();
rollback;
