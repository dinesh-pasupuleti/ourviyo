-- Migration 12: account deletion end to end. Recent-authentication boundaries through the core with explicit instants;
-- the public RPC with real JWT claims (session_id) and auth.sessions fixtures; the worker through process_deletion_jobs.
-- Synthetic data, rolled back.
begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
-- The development database runs the real scheduler every minute. A tick takes this lock and skips if it is held, so wait
-- for any live run and keep the lock: this file's ticks are then never skipped, and no live heartbeat lands between them.
do $lock$ begin perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('ourviyo_scheduler_tick')); end $lock$;

select plan(38);
select pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('ourviyo_scheduler_tick'));   -- the live per-minute cron tick would otherwise race this file's tick calls (skipped result, extra job_runs row); a skipped real tick is harmless
update public.app_config set max_circle_members = 20, max_circles_per_user = 5, pending_upload_ttl_minutes = 30, reminder_lead_minutes = 30, active_day_start = '06:00';   -- pinned transaction-locally: shared committed state (e.g. a concurrency run) must not leak in

create function pg_temp.zx_u(n int) returns uuid language sql immutable
  as $$ select ('00000000-0000-4000-8000-00000015' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.zx_try(p_sql text) returns text language plpgsql as $f$
declare r text;
begin execute p_sql into r; return coalesce(r, 'null'); exception when others then return 'ERR ' || sqlstate || ' ' || sqlerrm; end $f$;
create function pg_temp.zx_as(n int, p_session uuid, p_sql text) returns text language plpgsql as $f$
declare r text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', pg_temp.zx_u(n)::text, 'role', 'authenticated', 'session_id', coalesce(p_session::text, ''))::text, true);
  perform set_config('role', 'authenticated', true);
  begin execute p_sql into r; perform set_config('role', 'postgres', true); return coalesce(r, 'null');
  exception when others then perform set_config('role', 'postgres', true); return 'ERR ' || sqlstate || ' ' || sqlerrm; end;
end $f$;
create table zx_ids (k text primary key, v text);
create function pg_temp.zx_id(p_k text) returns text language sql stable as $$ select v from zx_ids where k = p_k $$;

insert into auth.users (id, email, raw_user_meta_data) select pg_temp.zx_u(n), 'zx-' || n || '@example.invalid', '{"timezone":"UTC"}' from generate_series(1, 6) n;
update public.profiles set display_name = 'User ' || (('x' || right(id::text, 4))::bit(16)::int), onboarded_at = now(), age_confirmed_at = now() where id in (select pg_temp.zx_u(n) from generate_series(1, 6) n);
-- circle K owned by u1 with members u2 and u3 (created through the real RPCs)
insert into zx_ids select 'k', pg_temp.zx_as(1, null, $$select public.create_circle('K')::text$$);
insert into zx_ids select 'code', pg_temp.zx_as(1, null, format($$select public.create_invite(%L::uuid, 24, 5)$$, pg_temp.zx_id('k')));
select pg_temp.zx_as(2, null, format($$select (select status from public.redeem_invite(%L))$$, pg_temp.zx_id('code')));
select pg_temp.zx_as(3, null, format($$select (select status from public.redeem_invite(%L))$$, pg_temp.zx_id('code')));
-- u3 has a ready post in K; u2 has one too (to prove other members' data survives)
create function pg_temp.zx_post(p_id text, p_user int) returns void language plpgsql as $f$
declare v record; v_story uuid;
begin
  select id into v_story from public.daily_stories where circle_id = pg_temp.zx_id('k')::uuid order by local_date desc limit 1;
  select * into v from private.post_paths(pg_temp.zx_id('k')::uuid, (select local_date from public.daily_stories where id = v_story), pg_temp.zx_u(p_user), p_id::uuid);
  insert into public.daily_posts (id, circle_id, user_id, story_id, local_date, slot, status, request_id, display_path, thumb_path, committed_at, width, height, captured_at)
  values (p_id::uuid, pg_temp.zx_id('k')::uuid, pg_temp.zx_u(p_user), v_story, (select local_date from public.daily_stories where id = v_story), 1, 'ready', gen_random_uuid(), v.display_path, v.thumb_path, now(), 1, 1, now());
  insert into public.daily_contributions (circle_id, user_id, local_date) select pg_temp.zx_id('k')::uuid, pg_temp.zx_u(p_user), local_date from public.daily_stories where id = v_story on conflict do nothing;
end $f$;
select pg_temp.zx_post('00000000-0000-4000-8000-00000015b003', 3);
select pg_temp.zx_post('00000000-0000-4000-8000-00000015b002', 2);

-- ===== recent authentication (fails closed) ============================================================================
select is(pg_temp.zx_try(format($$select private.request_account_deletion_core(%L, '2026-07-01 12:00:00+00', null)::text$$, pg_temp.zx_u(4))), 'ERR P0001 reauth_required', '1 no session information means not recent (fails closed)');
select is(pg_temp.zx_try(format($$select private.request_account_deletion_core(%L, '2026-07-01 12:15:00.000001+00', '2026-07-01 12:00:00+00')::text$$, pg_temp.zx_u(4))), 'ERR P0001 reauth_required', '2 a session older than 15 minutes (by one microsecond) is refused');
select is((select count(*) from public.deletion_jobs where subject_id = pg_temp.zx_u(4)) + (select count(*) from public.profiles where id = pg_temp.zx_u(4) and deletion_requested_at is not null), 0::bigint, '3 a refused request changes nothing');

-- ===== owner prerequisite ================================================================================================
select is(pg_temp.zx_try(format($$select private.request_account_deletion_core(%L, '2026-07-01 12:05:00+00', '2026-07-01 12:00:00+00')::text$$, pg_temp.zx_u(1))), 'ERR P0001 owns_circles', '4 an owner must transfer or delete their circles first');
insert into zx_ids select 'tr', pg_temp.zx_as(1, null, format($$select public.request_ownership_transfer(%L::uuid, %L::uuid)::text$$, pg_temp.zx_id('k'), pg_temp.zx_u(2)));
select is(pg_temp.zx_try(format($$select private.request_account_deletion_core(%L, '2026-07-01 12:05:00+00', '2026-07-01 12:00:00+00')::text$$, pg_temp.zx_u(1))), 'ERR P0001 owns_circles', '5 a PENDING ownership transfer does not satisfy the prerequisite');
select is(pg_temp.zx_as(1, null, format($$select public.delete_circle(%L::uuid, 'K')::text$$, pg_temp.zx_id('k'))), 'null', '6 the owner can instead delete the circle (the path when nobody accepts ownership)');

-- ===== request effects and the public RPC with real claims =========================================================
insert into auth.sessions (id, user_id, created_at) values ('00000000-0000-4000-8000-0000000a0001', pg_temp.zx_u(1), now() - interval '2 minutes'),
                                                           ('00000000-0000-4000-8000-0000000a0002', pg_temp.zx_u(1), now() - interval '1 hour'),
                                                           ('00000000-0000-4000-8000-0000000a0003', pg_temp.zx_u(5), now() - interval '1 minute');
select is(pg_temp.zx_as(1, '00000000-0000-4000-8000-0000000a0002', $$select public.request_account_deletion()::text$$), 'ERR P0001 reauth_required', '7 an hour-old session is refused through the public RPC');
select is(pg_temp.zx_as(1, '00000000-0000-4000-8000-0000000a00ff', $$select public.request_account_deletion()::text$$), 'ERR P0001 reauth_required', '8 an unknown session id is refused');
select is(pg_temp.zx_as(1, null, $$select public.request_account_deletion()::text$$), 'ERR P0001 reauth_required', '9 a token without a session id is refused');
select is(pg_temp.zx_as(5, '00000000-0000-4000-8000-0000000a0001', $$select public.request_account_deletion()::text$$), 'ERR P0001 reauth_required', '10 another user''s session cannot be borrowed');
select is(pg_temp.zx_as(1, '00000000-0000-4000-8000-0000000a0001', $$select public.request_account_deletion()::text$$), 'null', '11 a recent session of the owner of an already-deleted circle succeeds');
select is((select (deletion_requested_at is not null)::text || ',' || (select count(*) from auth.sessions where user_id = pg_temp.zx_u(1))::text || ',' || (select count(*) from public.deletion_jobs where kind = 'account' and subject_id = pg_temp.zx_u(1) and status = 'pending')::text
             from public.profiles where id = pg_temp.zx_u(1)), 'true,0,1', '12 flagged, every session revoked, one pending job');
select is(pg_temp.zx_as(1, null, $$select (select job_status from public.get_deletion_status())$$), 'pending', '13 the status RPC reports the pending job (a token still valid for a moment can read it)');
select is(pg_temp.zx_as(2, null, $$select count(*)::text from public.get_deletion_status()$$), '0', '14 users who did not request deletion get no status row');
select is(pg_temp.zx_as(1, null, $$select public.rename_circle(gen_random_uuid(), 'x')::text$$), 'ERR 42501 not_authorized', '15 access is closed at once (the account can do nothing else)');

-- ===== the worker ====================================================================================================================
select is(private.process_deletion_jobs(50, now() + interval '1 day') >= 2, true, '16 the worker runs the circle job and then the account job (and any other due job)');
select is((select count(*) from auth.users where id = pg_temp.zx_u(1)) + (select count(*) from public.profiles where id = pg_temp.zx_u(1)) + (select count(*) from public.circles where id = pg_temp.zx_id('k')::uuid), 0::bigint, '17 the Auth user, profile and the owned (soft-deleted) circle are gone');
select is((select count(*) from public.deletion_jobs where status = 'done' and subject_id in (pg_temp.zx_u(1), pg_temp.zx_id('k')::uuid)), 2::bigint, '18 both jobs are recorded done');
select is((select count(*) from auth.users where id in (pg_temp.zx_u(2), pg_temp.zx_u(3))), 2::bigint, '19 other members'' accounts are untouched');
select is(private.process_deletion_jobs(50, now() + interval '2 days'), 0, '20 re-running is idempotent');
select is(pg_temp.zx_try(format($$select private.run_account_deletion(%L)::text$$, pg_temp.zx_u(1))), '', '21 and so is running the account worker for a user that no longer exists');

-- a member (non-owner) account deletion: their data goes, other members' data stays, Storage cleanup is QUEUED not discarded
insert into auth.sessions (id, user_id, created_at) values ('00000000-0000-4000-8000-0000000a0004', pg_temp.zx_u(3), now());
select pg_temp.zx_try(format($$select private.request_account_deletion_core(%L, now(), now())::text$$, pg_temp.zx_u(3)));
select is(pg_temp.zx_as(3, null, $$select (select job_status || ':' || attempts::text from public.get_deletion_status())$$), 'pending:0', '22 a member requests deletion; status pending');
insert into public.circles (id, name, owner_id, current_photo_limit, frozen_through_date) values ('00000000-0000-4000-8000-00000015c001', 'Keep', pg_temp.zx_u(4), 4, date '2026-06-14');
select is(private.process_deletion_jobs(50, now() + interval '3 days') >= 1, true, '23 the worker deletes the member account');
select is((select count(*) from auth.users where id = pg_temp.zx_u(3)), 0::bigint, '24 their Auth user is removed');
select is((select count(*) from public.daily_posts where id = '00000000-0000-4000-8000-00000015b003') + (select count(*) from public.daily_contributions where user_id = pg_temp.zx_u(3)), 0::bigint, '25 their contributions and posts are removed');
select is((select count(*) from public.storage_cleanup_queue where path like '%00000015b003%'), 2::bigint, '26 their object paths were queued for Storage cleanup (never silently discarded; the Phase 4 consumer must drain them)');

-- ===== scheduler, retention, privileges ===============================================================================================
select is((select (schedule, command, active, username)::text from cron.job where jobname = 'ourviyo_tick'), '("* * * * *","select private.scheduler_tick()",t,postgres)', '27 the tick is scheduled every minute');
insert into public.circles (id, name, owner_id, current_photo_limit, frozen_through_date) values ('00000000-0000-4000-8000-00000015c002', 'Old', pg_temp.zx_u(5), 4, date '2026-06-14');
insert into public.ownership_transfer_requests (circle_id, from_user_id, to_user_id, status, created_at, expires_at, resolved_at)
  values ('00000000-0000-4000-8000-00000015c002', pg_temp.zx_u(5), pg_temp.zx_u(6), 'declined', now() - interval '40 days', now() - interval '33 days', now() - interval '39 days'),
         ('00000000-0000-4000-8000-00000015c002', pg_temp.zx_u(5), pg_temp.zx_u(6), 'cancelled', now() - interval '3 days', now() + interval '4 days', now() - interval '2 days');
select pg_temp.zx_try('select private.cleanup_job_history()::text');
select is((select count(*) from public.ownership_transfer_requests where circle_id = '00000000-0000-4000-8000-00000015c002'), 1::bigint, '28 the daily cleanup prunes resolved transfer requests older than 30 days and keeps recent ones');
select is(to_regprocedure('private.request_account_deletion_core(uuid,timestamptz)') is null, true, '29 the old 2-argument core (no recent-authentication check) no longer exists');
select is(has_function_privilege('anon', 'public.get_deletion_status()', 'execute')::text || has_function_privilege('authenticated', 'public.get_deletion_status()', 'execute')::text, 'falsetrue', '30 the status RPC is callable by authenticated only');
select is((select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'private' and p.proname in ('request_account_deletion_core', 'get_deletion_status_core', 'run_account_deletion')
            and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('service_role', p.oid, 'execute'))), 0::bigint, '31 the cores and the worker are not executable by any client role');
select is((select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'private' and p.proname in ('request_account_deletion_core', 'get_deletion_status_core', 'run_account_deletion', 'api_request_account_deletion', 'api_get_deletion_status')
            and (p.proconfig is null or not (p.proconfig @> array['search_path=""']))), 0::bigint, '32 all pin an empty search_path');
select is((select count(*) from public.deletion_jobs where status = 'failed' and subject_id in (select pg_temp.zx_u(n) from generate_series(1, 6) n union all select pg_temp.zx_id('k')::uuid)), 0::bigint, '33 none of this file''s jobs is left failed');
select is((select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.prosecdef), 0::bigint, '34 still no security definer function in public');

-- review fixes
insert into auth.users (id, email, raw_user_meta_data) values (pg_temp.zx_u(7), 'zx-7@example.invalid', '{"timezone":"UTC"}');
update public.profiles set display_name = 'U7', onboarded_at = now(), age_confirmed_at = now() where id = pg_temp.zx_u(7);
insert into zx_ids select 'k7', pg_temp.zx_as(7, null, $$select public.create_circle('Seven')::text$$);
select is(pg_temp.zx_as(7, null, $$select count(*)::text from public.circles$$) || ',' || pg_temp.zx_as(7, null, format($$select count(*)::text from public.circle_memberships where circle_id = %L::uuid$$, pg_temp.zx_id('k7'))), '1,1', '35 (setup) an active owner reads their circle and rows');
update public.circles set deleted_at = now() where id = pg_temp.zx_id('k7')::uuid;
update public.profiles set deletion_requested_at = now() where id = pg_temp.zx_u(7);
update public.circles set deleted_at = null where id = pg_temp.zx_id('k7')::uuid;
select is(pg_temp.zx_as(7, null, $$select count(*)::text from public.circles$$) || ',' || pg_temp.zx_as(7, null, format($$select count(*)::text from public.circle_memberships where circle_id = %L::uuid and user_id <> auth.uid()$$, pg_temp.zx_id('k7'))) || ',' || pg_temp.zx_as(7, null, format($$select count(*)::text from public.circle_photo_limits where circle_id = %L::uuid$$, pg_temp.zx_id('k7'))), '0,0,0', '36 a still-valid token of an account with deletion requested reads no circle, member or limit rows');
update public.profiles set deletion_requested_at = null where id = pg_temp.zx_u(7);
-- owner_id (the RESTRICT foreign key) is checked, not just the membership role
update public.circle_memberships set role = 'member' where circle_id = pg_temp.zx_id('k7')::uuid and user_id = pg_temp.zx_u(7);
select is(pg_temp.zx_try(format($$select private.request_account_deletion_core(%L, now(), now())::text$$, pg_temp.zx_u(7))), 'ERR P0001 owns_circles', '37 a circle whose owner_id points at the user blocks deletion even if the membership role disagrees');
-- a dead job turns the heartbeat red
insert into public.deletion_jobs (kind, subject_id, status, attempts, next_attempt_at) values ('account', pg_temp.zx_u(6), 'failed', 5, now() + interval '1 year');
select is((private.scheduler_tick(now()) ->> 'ok')::boolean, false, '38 a job stuck at 5 failed attempts makes the tick heartbeat report not ok');
select * from finish();
rollback;
