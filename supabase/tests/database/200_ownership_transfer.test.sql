-- Migration 11: ownership transfer with recipient acceptance. Access through the public RPCs as `authenticated`;
-- time boundaries through the private cores with explicit instants. Synthetic data, rolled back.
begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;

select plan(57);
update public.app_config set max_circle_members = 20, max_circles_per_user = 5, pending_upload_ttl_minutes = 30, reminder_lead_minutes = 30, active_day_start = '06:00';   -- pinned transaction-locally: shared committed state (e.g. a concurrency run) must not leak in

create function pg_temp.zt_u(n int) returns uuid language sql immutable
  as $$ select ('00000000-0000-4000-8000-00000014' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.zt_as(n int, p_sql text) returns text language plpgsql as $f$
declare r text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', pg_temp.zt_u(n)::text, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin execute p_sql into r; perform set_config('role', 'postgres', true); return coalesce(r, 'null');
  exception when others then perform set_config('role', 'postgres', true); return 'ERR ' || sqlstate || ' ' || sqlerrm; end;
end $f$;
create function pg_temp.zt_try(p_sql text) returns text language plpgsql as $f$
declare r text;
begin execute p_sql into r; return coalesce(r, 'null'); exception when others then return 'ERR ' || sqlstate || ' ' || sqlerrm; end $f$;
create table zt_ids (k text primary key, v text);
create function pg_temp.zt_id(p_k text) returns text language sql stable as $$ select v from zt_ids where k = p_k $$;
create function pg_temp.zt_circle(p_key text, p_owner int, p_members int[]) returns void language plpgsql as $f$
declare cid uuid; code text; m int;
begin
  insert into zt_ids select p_key, pg_temp.zt_as(p_owner, format($q$select public.create_circle(%L)::text$q$, 'Circle ' || p_key));
  cid := pg_temp.zt_id(p_key)::uuid;
  code := pg_temp.zt_as(p_owner, format($q$select public.create_invite(%L::uuid, 24, 10)$q$, cid));
  foreach m in array p_members loop
    perform pg_temp.zt_as(m, format($q$select (select status from public.redeem_invite(%L))$q$, code));
  end loop;
end $f$;

insert into auth.users (id, email, raw_user_meta_data) select pg_temp.zt_u(n), 'zt-' || n || '@example.invalid', '{"timezone":"UTC"}' from generate_series(1, 12) n;
update public.profiles set display_name = 'User ' || (('x' || right(id::text, 4))::bit(16)::int), onboarded_at = now(), age_confirmed_at = now() where id in (select pg_temp.zt_u(n) from generate_series(1, 12) n);
select pg_temp.zt_circle('A', 1, array[2, 3, 4]);   -- owner u1; members u2, u3, u4; u5 stranger

-- ===== consent cannot be bypassed ==================================================================================
select is((to_regprocedure('public.transfer_ownership(uuid,uuid)') is null and to_regprocedure('private.api_transfer_ownership(uuid,uuid)') is null)::text, 'true', '1 the immediate transfer RPC no longer exists (public wrapper and private api dropped)');
select is((select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where p.proname like '%transfer_ownership%' and n.nspname in ('public', 'private')), 0::bigint, '2 nothing named transfer_ownership remains');
select is(pg_temp.zt_as(2, format($$select public.request_ownership_transfer(%L::uuid, %L::uuid)::text$$, pg_temp.zt_id('A'), pg_temp.zt_u(1))), 'ERR 42501 not_authorized', '3 a member cannot request a transfer');
select is(pg_temp.zt_as(1, format($$select public.request_ownership_transfer(%L::uuid, %L::uuid)::text$$, pg_temp.zt_id('A'), pg_temp.zt_u(1))), 'ERR 22023 invalid_target', '4 not to yourself');
select is(pg_temp.zt_as(1, format($$select public.request_ownership_transfer(%L::uuid, %L::uuid)::text$$, pg_temp.zt_id('A'), pg_temp.zt_u(5))), 'ERR P0002 not_found', '5 not to a non-member');
update public.profiles set deletion_requested_at = now() where id = pg_temp.zt_u(4);
select is(pg_temp.zt_as(1, format($$select public.request_ownership_transfer(%L::uuid, %L::uuid)::text$$, pg_temp.zt_id('A'), pg_temp.zt_u(4))), 'ERR P0002 not_found', '6 not to an account whose deletion was requested');
update public.profiles set deletion_requested_at = null where id = pg_temp.zt_u(4);
update public.profiles set onboarded_at = null, age_confirmed_at = null where id = pg_temp.zt_u(4);
select is(pg_temp.zt_as(1, format($$select public.request_ownership_transfer(%L::uuid, %L::uuid)::text$$, pg_temp.zt_id('A'), pg_temp.zt_u(4))), 'ERR P0002 not_found', '6b a member who never declared 18+ cannot be offered ownership');
update public.profiles set onboarded_at = now(), age_confirmed_at = now() where id = pg_temp.zt_u(4);
insert into zt_ids select 'r1', pg_temp.zt_as(1, format($$select public.request_ownership_transfer(%L::uuid, %L::uuid)::text$$, pg_temp.zt_id('A'), pg_temp.zt_u(2)));
select matches((select v from zt_ids where k = 'r1'), '^[0-9a-f-]{36}$', '7 the owner requests a transfer to a current member');
select is((select (owner_id = pg_temp.zt_u(1))::text from public.circles where id = pg_temp.zt_id('A')::uuid) || ',' ||
          (select string_agg(role, ',' order by user_id) from public.circle_memberships where circle_id = pg_temp.zt_id('A')::uuid and user_id in (pg_temp.zt_u(1), pg_temp.zt_u(2)) and left_at is null),
          'true,owner,member', '8 nothing changes while the request is pending: the owner keeps ownership');
select is(pg_temp.zt_as(1, format($$select public.request_ownership_transfer(%L::uuid, %L::uuid)::text$$, pg_temp.zt_id('A'), pg_temp.zt_u(3))), 'ERR P0001 transfer_pending', '9 only one active request per circle');
select is(pg_temp.zt_as(1, format($$select public.rename_circle(%L::uuid, 'Still mine')::text$$, pg_temp.zt_id('A'))), 'null', '10 the owner keeps their powers while pending');
select throws_ok(format($$insert into public.ownership_transfer_requests (circle_id, from_user_id, to_user_id, expires_at) values (%L, %L, %L, now() + interval '1 day')$$, pg_temp.zt_id('A'), pg_temp.zt_u(1), pg_temp.zt_u(3)), '23505', null, '11 the database itself allows one pending request per circle');

-- ===== visibility ===============================================================================================================
select is(pg_temp.zt_as(1, format($$select (select (to_display_name || ':' || i_am_recipient::text) from public.get_circle_transfer_request(%L::uuid))$$, pg_temp.zt_id('A'))), 'User 2:false', '12 the owner sees the pending request');
select is(pg_temp.zt_as(2, format($$select (select (from_display_name || ':' || i_am_recipient::text) from public.get_circle_transfer_request(%L::uuid))$$, pg_temp.zt_id('A'))), 'User 1:true', '13 the recipient sees it, flagged as theirs');
select is(pg_temp.zt_as(3, format($$select count(*)::text from public.get_circle_transfer_request(%L::uuid)$$, pg_temp.zt_id('A'))) || ',' || pg_temp.zt_as(5, format($$select count(*)::text from public.get_circle_transfer_request(%L::uuid)$$, pg_temp.zt_id('A'))), '0,0', '14 other members and strangers see nothing');
select is(pg_temp.zt_as(2, $$select (select circle_name || ':' || from_display_name from public.get_incoming_transfer_requests())$$), 'Still mine:User 1', '15 the recipient finds it in their incoming list');
select is(pg_temp.zt_as(3, $$select count(*)::text from public.get_incoming_transfer_requests()$$) || ',' || pg_temp.zt_as(1, $$select count(*)::text from public.get_incoming_transfer_requests()$$), '0,0', '16 nobody else has it incoming');
select is((select count(*) from public.ownership_transfer_requests where circle_id = pg_temp.zt_id('A')::uuid), 1::bigint, '17 (internal) exactly one request row exists for the circle');
select is(pg_temp.zt_as(3, format($$select count(*)::text from public.ownership_transfer_requests$$, 1)), 'ERR 42501 permission denied for table ownership_transfer_requests', '18 clients have no direct access to the table');

-- ===== accept / decline / cancel authorization =====================================================================================
select is(pg_temp.zt_as(3, format($$select public.accept_ownership_transfer(%L::uuid)$$, pg_temp.zt_id('r1'))), 'ERR P0002 not_found', '19 someone else cannot accept it (same answer as an unknown id)');
select is(pg_temp.zt_as(1, format($$select public.accept_ownership_transfer(%L::uuid)$$, pg_temp.zt_id('r1'))), 'ERR P0002 not_found', '20 the requester cannot accept their own request');
select is(pg_temp.zt_as(3, format($$select public.decline_ownership_transfer(%L::uuid)::text$$, pg_temp.zt_id('r1'))), 'ERR P0002 not_found', '21 someone else cannot decline it');
select is(pg_temp.zt_as(2, format($$select public.cancel_ownership_transfer(%L::uuid)::text$$, pg_temp.zt_id('A'))), 'ERR 42501 not_authorized', '22 the recipient cannot cancel it');
select is(pg_temp.zt_as(2, format($$select public.decline_ownership_transfer(%L::uuid)::text$$, pg_temp.zt_id('r1'))), 'null', '23 the recipient declines');
select is((select status from public.ownership_transfer_requests where id = pg_temp.zt_id('r1')::uuid) || ',' || (select owner_id = pg_temp.zt_u(1) from public.circles where id = pg_temp.zt_id('A')::uuid)::text, 'declined,true', '24 declined: ownership unchanged');
select is(pg_temp.zt_as(2, format($$select public.accept_ownership_transfer(%L::uuid)$$, pg_temp.zt_id('r1'))), 'ERR P0001 transfer_not_pending', '25 a declined request cannot be accepted');
insert into zt_ids select 'r2', pg_temp.zt_as(1, format($$select public.request_ownership_transfer(%L::uuid, %L::uuid)::text$$, pg_temp.zt_id('A'), pg_temp.zt_u(2)));
select is(pg_temp.zt_as(1, format($$select public.cancel_ownership_transfer(%L::uuid)::text$$, pg_temp.zt_id('A'))), 'null', '26 a new request is possible after a decline, and the owner cancels it');
select is(pg_temp.zt_as(1, format($$select public.cancel_ownership_transfer(%L::uuid)::text$$, pg_temp.zt_id('A'))), 'ERR P0002 not_found', '27 cancelling when nothing is pending is not found');
select is(pg_temp.zt_as(2, format($$select public.accept_ownership_transfer(%L::uuid)$$, pg_temp.zt_id('r2'))), 'ERR P0001 transfer_not_pending', '28 a cancelled request cannot be accepted');

-- ===== acceptance ====================================================================================================================
create temp table zt_before as select count(*) as stories from public.daily_stories where circle_id = pg_temp.zt_id('A')::uuid;
insert into zt_ids select 'r3', pg_temp.zt_as(1, format($$select public.request_ownership_transfer(%L::uuid, %L::uuid)::text$$, pg_temp.zt_id('A'), pg_temp.zt_u(2)));
select is(pg_temp.zt_as(2, format($$select public.accept_ownership_transfer(%L::uuid)$$, pg_temp.zt_id('r3'))), 'accepted', '29 the recipient accepts');
select is((select (owner_id = pg_temp.zt_u(2))::text from public.circles where id = pg_temp.zt_id('A')::uuid), 'true', '30 circles.owner_id moved to the new owner');
select is((select string_agg(user_id::text || ':' || role, ',' order by user_id) from public.circle_memberships where circle_id = pg_temp.zt_id('A')::uuid and left_at is null and user_id in (pg_temp.zt_u(1), pg_temp.zt_u(2))),
          pg_temp.zt_u(1)::text || ':member,' || pg_temp.zt_u(2)::text || ':owner', '31 roles swapped');
select is((select count(*) from public.circle_memberships where circle_id = pg_temp.zt_id('A')::uuid and left_at is null and role = 'owner'), 1::bigint, '32 exactly one open owner');
select is((select status from public.ownership_transfer_requests where id = pg_temp.zt_id('r3')::uuid), 'accepted', '33 the request is recorded as accepted');
select is(pg_temp.zt_as(2, format($$select public.accept_ownership_transfer(%L::uuid)$$, pg_temp.zt_id('r3'))), 'ERR P0001 transfer_not_pending', '34 accepting twice is refused');
select is(pg_temp.zt_as(1, format($$select public.rename_circle(%L::uuid, 'Old owner')::text$$, pg_temp.zt_id('A'))) || ',' || pg_temp.zt_as(2, format($$select public.rename_circle(%L::uuid, 'New owner')::text$$, pg_temp.zt_id('A'))), 'ERR 42501 not_authorized,null', '35 powers moved with ownership');
select is((select count(*) from public.daily_stories where circle_id = pg_temp.zt_id('A')::uuid), (select stories from zt_before), '36 frozen days and schedules are untouched by a transfer');

-- ===== expiry boundaries (explicit instants through the cores) =======================================================================
select pg_temp.zt_circle('B', 1, array[2, 3]);
select is(pg_temp.zt_try(format($$select private.request_ownership_transfer_core(%L, '2026-07-01 10:00:00+00', %L, %L)::text$$, pg_temp.zt_u(1), pg_temp.zt_id('B'), pg_temp.zt_u(2))) ~ '^[0-9a-f-]{36}$', true, '37 request at a fixed instant');
select is((select (expires_at = timestamptz '2026-07-08 10:00:00+00')::text from public.ownership_transfer_requests where circle_id = pg_temp.zt_id('B')::uuid and status = 'pending'), 'true', '38 expires exactly 7 days later (the approved default)');
select is(pg_temp.zt_try(format($$select private.accept_ownership_transfer_core(%L, '2026-07-08 09:59:59.999999+00', (select id from public.ownership_transfer_requests where circle_id = %L and status = 'pending'))$$, pg_temp.zt_u(2), pg_temp.zt_id('B'))), 'accepted', '39 acceptance one microsecond before expiry succeeds');
select pg_temp.zt_circle('C', 1, array[2]);
select pg_temp.zt_try(format($$select private.request_ownership_transfer_core(%L, '2026-07-01 10:00:00+00', %L, %L)::text$$, pg_temp.zt_u(1), pg_temp.zt_id('C'), pg_temp.zt_u(2)));
select is(pg_temp.zt_try(format($$select private.accept_ownership_transfer_core(%L, '2026-07-08 10:00:00+00', (select id from public.ownership_transfer_requests where circle_id = %L and status = 'pending'))$$, pg_temp.zt_u(2), pg_temp.zt_id('C'))), 'expired', '40 acceptance exactly at expiry returns expired');
select is((select status from public.ownership_transfer_requests where circle_id = pg_temp.zt_id('C')::uuid), 'expired', '41 and the expiry persisted (returned as a value, not rolled back)');
select is((select owner_id = pg_temp.zt_u(1) from public.circles where id = pg_temp.zt_id('C')::uuid)::text, 'true', '42 an expired request never changes ownership');
select is(pg_temp.zt_try(format($$select private.request_ownership_transfer_core(%L, '2026-07-09 00:00:00+00', %L, %L)::text$$, pg_temp.zt_u(1), pg_temp.zt_id('C'), pg_temp.zt_u(2))) ~ '^[0-9a-f-]{36}$', true, '43 after expiry a new request is possible');
update public.app_config set transfer_request_ttl_days = 1;
select pg_temp.zt_circle('D', 1, array[2]);
select pg_temp.zt_try(format($$select private.request_ownership_transfer_core(%L, '2026-07-01 10:00:00+00', %L, %L)::text$$, pg_temp.zt_u(1), pg_temp.zt_id('D'), pg_temp.zt_u(2)));
select is((select (expires_at - created_at)::text from public.ownership_transfer_requests where circle_id = pg_temp.zt_id('D')::uuid), '1 day', '44 the lifetime follows app_config');
update public.app_config set transfer_request_ttl_days = 7;

-- ===== invalidation: every path that makes a request stale ==========================================================================
select pg_temp.zt_circle('E', 1, array[2, 3]);
insert into zt_ids select 'e1', pg_temp.zt_as(1, format($$select public.request_ownership_transfer(%L::uuid, %L::uuid)::text$$, pg_temp.zt_id('E'), pg_temp.zt_u(2)));
select pg_temp.zt_as(1, format($$select public.remove_member(%L::uuid, %L::uuid)::text$$, pg_temp.zt_id('E'), pg_temp.zt_u(2)));
select is((select status from public.ownership_transfer_requests where id = pg_temp.zt_id('e1')::uuid), 'invalidated', '45 removing the recipient invalidates the request');
insert into zt_ids select 'e2', pg_temp.zt_as(1, format($$select public.request_ownership_transfer(%L::uuid, %L::uuid)::text$$, pg_temp.zt_id('E'), pg_temp.zt_u(3)));
select pg_temp.zt_as(3, format($$select public.leave_circle(%L::uuid)::text$$, pg_temp.zt_id('E')));
select is((select status from public.ownership_transfer_requests where id = pg_temp.zt_id('e2')::uuid), 'invalidated', '46 the recipient leaving invalidates it');
select pg_temp.zt_circle('F', 8, array[9]);
insert into zt_ids select 'f1', pg_temp.zt_as(8, format($$select public.request_ownership_transfer(%L::uuid, %L::uuid)::text$$, pg_temp.zt_id('F'), pg_temp.zt_u(9)));
update public.profiles set deletion_requested_at = now() where id = pg_temp.zt_u(9);
select is((select status from public.ownership_transfer_requests where id = pg_temp.zt_id('f1')::uuid), 'invalidated', '47 the recipient''s account deletion request invalidates it');
update public.profiles set deletion_requested_at = null where id = pg_temp.zt_u(9);
select pg_temp.zt_circle('G', 8, array[9]);
insert into zt_ids select 'g1', pg_temp.zt_as(8, format($$select public.request_ownership_transfer(%L::uuid, %L::uuid)::text$$, pg_temp.zt_id('G'), pg_temp.zt_u(9)));
update public.profiles set deletion_requested_at = now() where id = pg_temp.zt_u(8);
select is((select status from public.ownership_transfer_requests where id = pg_temp.zt_id('g1')::uuid), 'invalidated', '48 the requester''s account deletion request invalidates it');
update public.profiles set deletion_requested_at = null where id = pg_temp.zt_u(8);
select pg_temp.zt_circle('H', 8, array[9]);
insert into zt_ids select 'h1', pg_temp.zt_as(8, format($$select public.request_ownership_transfer(%L::uuid, %L::uuid)::text$$, pg_temp.zt_id('H'), pg_temp.zt_u(9)));
select pg_temp.zt_as(8, format($$select public.delete_circle(%L::uuid, 'Circle H')::text$$, pg_temp.zt_id('H')));
select is((select status from public.ownership_transfer_requests where id = pg_temp.zt_id('h1')::uuid), 'invalidated', '49 deleting the circle invalidates it');
select is(pg_temp.zt_as(9, format($$select public.accept_ownership_transfer(%L::uuid)$$, pg_temp.zt_id('h1'))), 'ERR P0002 not_found', '50 and a deleted circle cannot be accepted into');
-- defence in depth: a request row that is pending but stale (as if a trigger had been bypassed) is rejected at acceptance
select pg_temp.zt_circle('I', 8, array[10, 11]);
insert into public.ownership_transfer_requests (circle_id, from_user_id, to_user_id, expires_at) values (pg_temp.zt_id('I')::uuid, pg_temp.zt_u(11), pg_temp.zt_u(10), now() + interval '1 day');
insert into zt_ids select 'i1', id::text from public.ownership_transfer_requests where circle_id = pg_temp.zt_id('I')::uuid and status = 'pending';
select is(pg_temp.zt_as(10, format($$select public.accept_ownership_transfer(%L::uuid)$$, pg_temp.zt_id('i1'))), 'stale', '51 a pending request whose requester is no longer the owner is stale and never changes ownership');
select is((select owner_id = pg_temp.zt_u(8) from public.circles where id = pg_temp.zt_id('I')::uuid)::text, 'true', '52 ownership unchanged');

-- ===== privileges ======================================================================================================================
select is((select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'private' and p.proname ~ '_core$' and p.proname like '%transfer%'
            and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('service_role', p.oid, 'execute'))), 0::bigint, '53 the transfer cores (taking a user and a time) are not executable by any client role');
select is((select string_agg(p.proname || ':' || has_function_privilege('anon', p.oid, 'execute')::text || has_function_privilege('authenticated', p.oid, 'execute')::text, ',' order by p.proname)
             from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname like '%transfer%'),
          'accept_ownership_transfer:falsetrue,cancel_ownership_transfer:falsetrue,decline_ownership_transfer:falsetrue,get_circle_transfer_request:falsetrue,get_incoming_transfer_requests:falsetrue,request_ownership_transfer:falsetrue', '54 the six public RPCs are callable by authenticated only');
select is((select (relrowsecurity)::text from pg_class where oid = 'public.ownership_transfer_requests'::regclass) || (select count(*)::text from pg_policies where tablename = 'ownership_transfer_requests'), 'true0', '55 RLS is enabled with no client policies (default deny; reads go through the RPCs)');
select is((select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'private' and (p.proname like '%transfer%') and p.prosecdef and (p.proconfig is null or not (p.proconfig @> array['search_path=""']))), 0::bigint, '56 every security definer transfer function pins an empty search_path');

select * from finish();
rollback;
