-- Migration 7: deletion_and_jobs. Cleanup queue, sweeper, circle and account deletion workflows, retries,
-- scheduler tick, retention and the scheduled cleanup job. Synthetic data, rolled back. (A real cron execution is
-- verified separately with a self-expiring probe job: supabase/verification/scheduler_cleanup_probe_*.sql.)
begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
-- The development database runs the real scheduler every minute. A tick takes this lock and skips if it is held, so wait
-- for any live run and keep the lock: this file's ticks are then never skipped, and no live heartbeat lands between them.
do $lock$ begin perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('ourviyo_scheduler_tick')); end $lock$;

select plan(40);
select pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('ourviyo_scheduler_tick'));   -- the live per-minute cron tick would otherwise race this file's tick calls (skipped result, extra job_runs row); a skipped real tick is harmless
update public.app_config set max_circle_members = 20, max_circles_per_user = 5, pending_upload_ttl_minutes = 30, reminder_lead_minutes = 30, active_day_start = '06:00';   -- pinned transaction-locally: shared committed state (e.g. a concurrency run) must not leak in

create function pg_temp.zd_u(n int) returns uuid language sql immutable
  as $$ select ('00000000-0000-4000-8000-00000010' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.zd_k() returns uuid language sql immutable as $$ select '00000000-0000-4000-8000-00000010a001'::uuid $$;
create function pg_temp.zd_as(n int, p_sql text) returns text language plpgsql as $f$
declare r text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', pg_temp.zd_u(n)::text, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    execute p_sql into r;
    perform set_config('role', 'postgres', true);
    return coalesce(r, 'null');
  exception when others then
    perform set_config('role', 'postgres', true);
    return 'ERR ' || sqlstate || ' ' || sqlerrm;
  end;
end $f$;
create function pg_temp.zd_try(p_sql text) returns text language plpgsql as $f$
declare r text;
begin execute p_sql into r; return coalesce(r, 'null'); exception when others then return 'ERR ' || sqlstate || ' ' || sqlerrm; end $f$;

insert into auth.users (id, email, raw_user_meta_data) values
  (pg_temp.zd_u(1), 'zd-1@example.invalid', '{"timezone":"UTC"}'),
  (pg_temp.zd_u(2), 'zd-2@example.invalid', '{"timezone":"UTC"}'),
  (pg_temp.zd_u(3), 'zd-3@example.invalid', '{"timezone":"UTC"}');
update public.profiles set onboarded_at = now(), age_confirmed_at = now() where onboarded_at is null;   -- Migration 10: circle entry requires onboarding
insert into public.circles (id, name, owner_id, current_photo_limit, frozen_through_date) values (pg_temp.zd_k(), 'Doomed', pg_temp.zd_u(1), 4, date '2026-06-14');
insert into public.circle_photo_limits (circle_id, effective_from_date, photo_limit, set_by) values (pg_temp.zd_k(), date '2026-06-14', 4, pg_temp.zd_u(1));
insert into public.circle_memberships (circle_id, user_id, role, first_eligible_date) values
  (pg_temp.zd_k(), pg_temp.zd_u(1), 'owner', date '2026-06-15'), (pg_temp.zd_k(), pg_temp.zd_u(2), 'member', date '2026-06-15');
select private.ensure_frozen_as_of(pg_temp.zd_k(), timestamptz '2026-06-15 00:00:00+00');
update public.daily_stories set status = 'finalized', current_revision = 1 where circle_id = pg_temp.zd_k();
create function pg_temp.zd_post(p_id text, p_user int, p_status text, p_slot int, p_expires timestamptz default null) returns void language plpgsql as $f$
declare v record;
begin
  select * into v from private.post_paths(pg_temp.zd_k(), date '2026-06-15', pg_temp.zd_u(p_user), p_id::uuid);
  insert into public.daily_posts (id, circle_id, user_id, story_id, local_date, slot, status, request_id, display_path, thumb_path,
                                  committed_at, width, height, captured_at, expires_at)
  values (p_id::uuid, pg_temp.zd_k(), pg_temp.zd_u(p_user), (select id from public.daily_stories where circle_id = pg_temp.zd_k()), date '2026-06-15',
          p_slot, p_status, gen_random_uuid(), v.display_path, v.thumb_path,
          case when p_status = 'ready' then timestamptz '2026-06-15 12:00:00+00' end, case when p_status = 'ready' then 1080 end,
          case when p_status = 'ready' then 1440 end, case when p_status = 'ready' then timestamptz '2026-06-15 12:00:00+00' end, p_expires);
end $f$;
-- u1: ready A1, pending (expiring at the boundary) A2, pending (future) A3; u2: ready B1, ready B2
select pg_temp.zd_post('00000000-0000-4000-8000-00000010b001', 1, 'ready', 1);
select pg_temp.zd_post('00000000-0000-4000-8000-00000010b002', 1, 'pending', 2, timestamptz '2026-06-15 13:00:00+00');
select pg_temp.zd_post('00000000-0000-4000-8000-00000010b003', 1, 'pending', 3, timestamptz '2026-06-15 14:00:00+00');
select pg_temp.zd_post('00000000-0000-4000-8000-00000010b004', 2, 'ready', 1);
select pg_temp.zd_post('00000000-0000-4000-8000-00000010b005', 2, 'ready', 2);
insert into public.daily_contributions values (pg_temp.zd_k(), pg_temp.zd_u(1), date '2026-06-15'), (pg_temp.zd_k(), pg_temp.zd_u(2), date '2026-06-15');

-- ===== cleanup queue =====================================================================================================
update public.daily_posts set status = 'deleted', deleted_at = now(), slot = null where id = '00000000-0000-4000-8000-00000010b001';
select is((select count(*) from public.storage_cleanup_queue where path like pg_temp.zd_k()::text || '/%'), 2::bigint, '1 deleting a post enqueues its display and thumb paths');
update public.daily_posts set deleted_at = now() where id = '00000000-0000-4000-8000-00000010b001';
select is((select count(*) from public.storage_cleanup_queue where path like pg_temp.zd_k()::text || '/%'), 2::bigint, '2 enqueueing is idempotent (unique bucket and path)');
select is(private.sweep_expired_pending('2026-06-15 12:59:59.999999+00'), 0, '3 the sweeper leaves a pending post one microsecond before expiry');
select is(private.sweep_expired_pending('2026-06-15 13:00:00+00'), 1, '4 and expires it exactly at expires_at');
select is((select status from public.daily_posts where id = '00000000-0000-4000-8000-00000010b003'), 'pending', '5 a later pending post is untouched');
select is((select count(*) from public.storage_cleanup_queue where path like pg_temp.zd_k()::text || '/%'), 4::bigint, '6 the expired post''s objects were enqueued too');

-- ===== account deletion ====================================================================================================
insert into auth.sessions (id, user_id) values (gen_random_uuid(), pg_temp.zd_u(2)), (gen_random_uuid(), pg_temp.zd_u(2));
select is(pg_temp.zd_try(format($$select private.request_account_deletion_core(%L, null, clock_timestamp())::text$$, pg_temp.zd_u(1))), 'ERR P0001 owns_circles', '7 an owner must transfer or delete their circles first');
select is(pg_temp.zd_try(format($$select private.request_account_deletion_core(%L, null, clock_timestamp())::text$$, pg_temp.zd_u(2))), '', '8 a member may request deletion');
select is((select (deletion_requested_at is not null, (select count(*) from auth.sessions where user_id = pg_temp.zd_u(2)),
                   (select count(*) from public.deletion_jobs where kind = 'account' and subject_id = pg_temp.zd_u(2) and status = 'pending'))::text
             from public.profiles where id = pg_temp.zd_u(2)), '(t,0,1)', '9 deletion flagged, sessions revoked, one pending job');
select is(pg_temp.zd_try(format($$select private.request_account_deletion_core(%L, null, clock_timestamp())::text$$, pg_temp.zd_u(2))), 'ERR 42501 not_authorized', '10 a second request is refused (access already ended)');
select is(pg_temp.zd_try(format($$select private.begin_submission_core(%L, '2026-06-15 12:00:00+00', %L, gen_random_uuid(), null)$$, pg_temp.zd_u(2), pg_temp.zd_k())), 'ERR 42501 not_authorized', '11 immediately: no more submissions for that account');
select is(pg_temp.zd_as(2, $$select count(*)::text from public.daily_posts where user_id = auth.uid()$$), '0', '12 immediately: their posts are unreachable even to them');
select is(private.process_deletion_jobs(5, '2027-01-01 00:00:00+00'), 1, '13 the worker completes the account job');
select is((select (select count(*) from auth.users where id = pg_temp.zd_u(2)) + (select count(*) from public.profiles where id = pg_temp.zd_u(2))
           + (select count(*) from public.daily_contributions where user_id = pg_temp.zd_u(2))
           + (select count(*) from public.daily_posts where user_id = pg_temp.zd_u(2))
           + (select count(*) from public.circle_memberships where user_id = pg_temp.zd_u(2))), 0::bigint, '14 the auth user, profile, contributions, posts and memberships are gone');
select is((select count(*) from public.storage_cleanup_queue where path like '%/00000000-0000-4000-8000-00000010b004/%' or path like '%/00000000-0000-4000-8000-00000010b005/%'), 4::bigint, '15 their objects were queued for removal first (matched by the two fixed post ids, never by a short substring that a random UUID in the same request could also contain)');
select is((select manifest_stale_at is not null from public.daily_stories where circle_id = pg_temp.zd_k()), true, '16 the story manifest is flagged stale (regeneration pending)');
select is((select count(*) from public.daily_posts where user_id = pg_temp.zd_u(1) and status in ('pending', 'deleted', 'expired')), 3::bigint, '17 other members'' posts are untouched');
select is(private.process_deletion_jobs(5, '2027-01-01 00:00:01+00'), 0, '18 re-running is idempotent');

-- ===== circle deletion ======================================================================================================
select is(pg_temp.zd_try(format($$select private.delete_circle_core(%L, null, %L, 'Doomed')::text$$, pg_temp.zd_u(3), pg_temp.zd_k())), 'ERR 42501 not_authorized', '19 a non-member cannot delete the circle');
select is(pg_temp.zd_try(format($$select private.delete_circle_core(%L, null, %L, 'doomed')::text$$, pg_temp.zd_u(1), pg_temp.zd_k())), 'ERR 22023 confirmation_mismatch', '20 the owner must type the exact name');
select is(pg_temp.zd_try(format($$select private.delete_circle_core(%L, null, %L, 'Doomed')::text$$, pg_temp.zd_u(1), pg_temp.zd_k())), '', '21 the owner deletes the circle');
select is((select (deleted_at is not null, (select count(*) from public.deletion_jobs where kind = 'circle' and subject_id = pg_temp.zd_k() and status = 'pending'))::text from public.circles where id = pg_temp.zd_k()), '(t,1)', '22 soft-deleted at once with one pending job');
select is(pg_temp.zd_as(1, $$select count(*)::text from public.circles$$) || ',' || pg_temp.zd_as(1, $$select count(*)::text from public.daily_posts$$) || ',' || pg_temp.zd_as(1, $$select count(*)::text from storage.objects where bucket_id = 'photos'$$), '0,0,0', '23 immediately, even the author sees nothing');
select is(pg_temp.zd_try(format($$select private.delete_circle_core(%L, null, %L, 'Doomed')::text$$, pg_temp.zd_u(1), pg_temp.zd_k())), 'ERR 42501 not_authorized', '24 deleting twice is refused');
select is(private.process_deletion_jobs(5, '2027-01-02 00:00:00+00'), 1, '25 the worker removes the circle');
select is((select (select count(*) from public.circles where id = pg_temp.zd_k()) + (select count(*) from public.daily_stories where circle_id = pg_temp.zd_k())
           + (select count(*) from public.daily_posts where circle_id = pg_temp.zd_k()) + (select count(*) from public.circle_memberships where circle_id = pg_temp.zd_k())), 0::bigint, '26 circle, stories, posts and memberships are gone');
select is((select count(*) from public.storage_cleanup_queue where path like '%/00000000-0000-4000-8000-00000010b003/%'), 2::bigint, '27 every object of the circle was queued, including a still-pending upload');

-- ===== retries, backoff ==========================================================================================================
insert into public.circles (id, name, owner_id, current_photo_limit, frozen_through_date) values ('00000000-0000-4000-8000-00000010a002', 'Own', pg_temp.zd_u(3), 4, date '2026-06-14');
insert into public.circle_memberships (circle_id, user_id, role, first_eligible_date) values ('00000000-0000-4000-8000-00000010a002', pg_temp.zd_u(3), 'owner', date '2026-06-15');
insert into public.deletion_jobs (kind, subject_id) values ('account', pg_temp.zd_u(3));
select is(private.process_deletion_jobs(5, '2027-01-03 00:00:00+00'), 0, '28 a failing job completes nothing');
select is((select (status, attempts, last_error_code, next_attempt_at = timestamptz '2027-01-03 00:05:00+00')::text from public.deletion_jobs where subject_id = pg_temp.zd_u(3)), '(failed,1,P0001,t)', '29 it fails with the SQLSTATE only and backs off 5 minutes');
select is(private.process_deletion_jobs(5, '2027-01-03 00:04:59+00') || ',' || (select attempts from public.deletion_jobs where subject_id = pg_temp.zd_u(3)), '0,1', '30 not retried before its time');
update public.deletion_jobs set attempts = 5 where subject_id = pg_temp.zd_u(3);
select is(private.process_deletion_jobs(5, '2027-03-30 00:00:00+00'), 0, '31 after five attempts it is left for an operator');

-- ===== scheduler tick, retention, cron =============================================================================================
create temp table zd_hb as select count(*) as c from public.job_runs where job = 'tick' and ok;   -- the scheduled tick writes real heartbeats: compare against the baseline
delete from public.deletion_jobs where status = 'failed' and attempts >= 5;   -- the job stuck in test 31 would (correctly) make the heartbeat not ok; see 210 test 38
select is((private.scheduler_tick('2026-06-14 10:00:00+00') ->> 'ok')::boolean, true, '32 a tick runs every step and reports ok');
select is((select count(*) from public.job_runs where job = 'tick' and ok), (select c + 1 from zd_hb), '33 and writes exactly one new heartbeat row');
select is(private.cleanup_job_history('2026-07-01 00:00:00+00') >= 0, true, '34 retention runs');
insert into cron.job_run_details (jobid, runid, status, start_time, end_time) values (-1, -1, 'succeeded', '2026-06-20 00:00:00+00', '2026-06-20 00:00:01+00'), (-1, -2, 'succeeded', '2026-06-27 00:00:00+00', '2026-06-27 00:00:01+00');
insert into public.invite_attempts (user_id, attempted_at, succeeded) values (pg_temp.zd_u(3), '2026-06-20 00:00:00+00', false), (pg_temp.zd_u(3), '2026-06-29 00:00:00+00', false);
select private.cleanup_job_history('2026-07-01 00:00:00+00');
select is(((select count(*) from cron.job_run_details where jobid = -1), (select count(*) from public.invite_attempts where user_id = pg_temp.zd_u(3)))::text, '(1,1)', '35 cron history and invite attempts older than 7 days are deleted, newer ones kept');
select is((select (schedule, command, active, username)::text from cron.job where jobname = 'ourviyo_cleanup_daily'),
          '("17 3 * * *","select private.cleanup_job_history()",t,postgres)', '36 the daily cleanup job is scheduled exactly as specified');
select is((select string_agg(c.relname || ':' || a.privilege_type, ',' order by c.relname, a.privilege_type)
             from pg_class c join pg_namespace n on n.oid = c.relnamespace, lateral aclexplode(c.relacl) a join pg_roles r on r.oid = a.grantee
            where n.nspname = 'public' and c.relname in ('storage_cleanup_queue', 'deletion_jobs', 'job_runs') and r.rolname = 'service_role'),
          'deletion_jobs:SELECT,deletion_jobs:UPDATE,job_runs:INSERT,job_runs:SELECT,job_runs:UPDATE,storage_cleanup_queue:DELETE,storage_cleanup_queue:SELECT,storage_cleanup_queue:UPDATE',
          '37 service_role holds exactly the worker privileges on the job tables');
select is((select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace, lateral aclexplode(c.relacl) a left join pg_roles r on r.oid = a.grantee
            where n.nspname = 'public' and c.relname in ('storage_cleanup_queue', 'deletion_jobs', 'job_runs') and coalesce(r.rolname, 'PUBLIC') in ('anon', 'authenticated', 'PUBLIC')),
          0::bigint, '38 clients hold nothing on the job tables');

-- ===== public RPCs with the real clock ===========================================================================================
insert into auth.users (id, email, raw_user_meta_data) values (pg_temp.zd_u(4), 'zd-4@example.invalid', '{"timezone":"UTC"}');
update public.profiles set onboarded_at = now(), age_confirmed_at = now() where onboarded_at is null;   -- Migration 10: circle entry requires onboarding
create temp table zd_c as select pg_temp.zd_as(4, $$select public.create_circle('Mine')::text$$) as id;
select is(pg_temp.zd_as(4, format($$select public.delete_circle(%L::uuid, 'wrong')::text$$, (select id from zd_c))) || ' / '
          || pg_temp.zd_as(4, format($$select public.delete_circle(%L::uuid, 'Mine')::text$$, (select id from zd_c))), 'ERR 22023 confirmation_mismatch / null', '39 delete_circle through the public RPC needs the exact name');
select is(pg_temp.zd_as(4, $$select public.request_account_deletion()::text$$) || ' / ' || pg_temp.zd_as(4, $$select public.request_account_deletion()::text$$), 'ERR P0001 reauth_required / ERR P0001 reauth_required', '40 request_account_deletion through the public RPC fails closed without a recent session (the positive path is tested in 210)');

select * from finish();
rollback;
