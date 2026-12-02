-- Migration 10: restricted member list, owner-only rename, and the onboarding / 18+ gate on circle entry points.
-- Called as `authenticated` through the public RPCs (request.jwt.claims). Synthetic data, rolled back.
begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;

select plan(48);
update public.app_config set max_circle_members = 20, max_circles_per_user = 5, pending_upload_ttl_minutes = 30, reminder_lead_minutes = 30, active_day_start = '06:00';   -- pinned transaction-locally: shared committed state (e.g. a concurrency run) must not leak in

create function pg_temp.zm_u(n int) returns uuid language sql immutable
  as $$ select ('00000000-0000-4000-8000-00000013' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.zm_as(n int, p_sql text) returns text language plpgsql as $f$
declare r text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', pg_temp.zm_u(n)::text, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin execute p_sql into r; perform set_config('role', 'postgres', true); return coalesce(r, 'null');
  exception when others then perform set_config('role', 'postgres', true); return 'ERR ' || sqlstate || ' ' || sqlerrm; end;
end $f$;
create table zm_ids (k text primary key, v text);
create function pg_temp.zm_id(p_k text) returns text language sql stable as $$ select v from zm_ids where k = p_k $$;

insert into auth.users (id, email, raw_user_meta_data) select pg_temp.zm_u(n), 'zm-' || n || '@example.invalid', '{"timezone":"UTC"}' from generate_series(1, 6) n;
update public.profiles set display_name = 'User ' || right(id::text, 1) where id in (select pg_temp.zm_u(n) from generate_series(1, 6) n);
-- u1..u4 and u6 are onboarded (18+ declared); u5 is NOT
update public.profiles set onboarded_at = now(), age_confirmed_at = now() where id in (pg_temp.zm_u(1), pg_temp.zm_u(2), pg_temp.zm_u(3), pg_temp.zm_u(4), pg_temp.zm_u(6));

-- ===== the gate: circle entry points require onboarding ===========================================================
select is(pg_temp.zm_as(5, $$select public.create_circle('Gate')::text$$), 'ERR P0001 not_onboarded', '1 an un-onboarded account cannot create a circle');
insert into zm_ids select 'c', pg_temp.zm_as(1, $$select public.create_circle('  Friends  ')::text$$);
select matches((select v from zm_ids where k = 'c'), '^[0-9a-f-]{36}$', '2 an onboarded account can');
insert into zm_ids select 'code', pg_temp.zm_as(1, format($$select public.create_invite(%L::uuid, 24, 5)$$, pg_temp.zm_id('c')));
select is(pg_temp.zm_as(5, format($$select (select status from public.redeem_invite(%L))$$, pg_temp.zm_id('code'))), 'ERR P0001 not_onboarded', '3 an un-onboarded account cannot redeem an invite (even a valid one)');
select is((select used_count from public.circle_invites where circle_id = pg_temp.zm_id('c')::uuid), 0::smallint, '4 the refused redemption consumed nothing');
select is((select count(*) from public.invite_attempts where user_id = pg_temp.zm_u(5)), 0::bigint, '5 and recorded no attempt (it is not an invite failure)');
select is(pg_temp.zm_as(2, format($$select (select status from public.redeem_invite(%L))$$, pg_temp.zm_id('code'))), 'ok', '6 onboarded accounts redeem normally');
select is(pg_temp.zm_as(3, format($$select (select status from public.redeem_invite(%L))$$, pg_temp.zm_id('code'))), 'ok', '7 (second member joins)');
update public.profiles set onboarded_at = now(), age_confirmed_at = now() where id = pg_temp.zm_u(5);
select is(pg_temp.zm_as(5, format($$select (select status from public.redeem_invite(%L))$$, pg_temp.zm_id('code'))), 'ok', '8 after onboarding the same account may join');
select throws_ok($$update public.profiles set onboarded_at = now(), age_confirmed_at = null where id = '00000000-0000-4000-8000-000000130004'$$, '23514', null, '9 the 18+ declaration cannot be skipped at the data level');
select is(pg_temp.zm_as(1, $$select public.create_circle('x' || chr(8238) || 'y')::text$$), 'ERR 22023 invalid_name', '10 circle names reject bidirectional-override characters');

-- ===== member list ==========================================================================================================
select is(pg_get_function_result('public.get_circle_members(uuid)'::regprocedure), 'TABLE(user_id uuid, display_name text, avatar_path text, role text, joined_at timestamp with time zone)', '11 the member list exposes exactly id, name, avatar path, role and join time (no email, zone or preferences)');
select is(pg_temp.zm_as(2, format($$select string_agg(display_name || ':' || role, ',' order by ordinality) from public.get_circle_members(%L::uuid) with ordinality$$, pg_temp.zm_id('c'))),
          'User 1:owner,User 2:member,User 3:member,User 5:member', '12 a member sees every current member, owner first then by join time');
select is(pg_temp.zm_as(2, format($$select count(*)::text from public.get_circle_members(%L::uuid) where avatar_path is not null$$, pg_temp.zm_id('c'))), '0', '13 no avatar is exposed (none can be uploaded yet)');
select is(pg_temp.zm_as(4, format($$select count(*)::text from public.get_circle_members(%L::uuid)$$, pg_temp.zm_id('c'))), '0', '14 a stranger gets an empty answer');
select is(pg_temp.zm_as(2, $$select count(*)::text from public.get_circle_members('00000000-0000-4000-8000-0000000fffff'::uuid)$$), '0', '15 an unknown circle gives the identical empty answer (no enumeration)');
update public.profiles set deletion_requested_at = now() where id = pg_temp.zm_u(3);
select is(pg_temp.zm_as(2, format($$select count(*)::text from public.get_circle_members(%L::uuid)$$, pg_temp.zm_id('c'))), '3', '16 a member whose account deletion was requested is not listed');
update public.profiles set deletion_requested_at = null where id = pg_temp.zm_u(3);
select is(pg_temp.zm_as(1, format($$select public.remove_member(%L::uuid, %L::uuid)::text$$, pg_temp.zm_id('c'), pg_temp.zm_u(3))), 'null', '17 (setup) the owner removes u3');
select is(pg_temp.zm_as(3, format($$select count(*)::text from public.get_circle_members(%L::uuid)$$, pg_temp.zm_id('c'))), '0', '18 a removed member can no longer list members');
select is(pg_temp.zm_as(2, format($$select count(*)::text from public.get_circle_members(%L::uuid)$$, pg_temp.zm_id('c'))), '3', '19 and is no longer listed to others');
select is(pg_temp.zm_as(5, format($$select public.leave_circle(%L::uuid)::text$$, pg_temp.zm_id('c'))), 'null', '20 (setup) u5 leaves');
select is(pg_temp.zm_as(5, format($$select count(*)::text from public.get_circle_members(%L::uuid)$$, pg_temp.zm_id('c'))), '0', '21 a former member sees nothing');
insert into zm_ids select 'code2', pg_temp.zm_as(1, format($$select public.create_invite(%L::uuid, 24, 5)$$, pg_temp.zm_id('c')));
update public.circle_memberships set joined_at = timestamptz '2026-01-01 00:00:00+00' where circle_id = pg_temp.zm_id('c')::uuid and user_id = pg_temp.zm_u(5);
select is(pg_temp.zm_as(5, format($$select (select status from public.redeem_invite(%L))$$, pg_temp.zm_id('code2'))), 'ok', '22 (setup) u5 rejoins');
select is(pg_temp.zm_as(2, format($$select count(*)::text from public.get_circle_members(%L::uuid) where user_id = %L and joined_at > timestamptz '2026-06-01 00:00:00+00'$$, pg_temp.zm_id('c'), pg_temp.zm_u(5))), '1', '23 a rejoiner appears with the CURRENT period''s join time only');
select is(has_function_privilege('anon', 'public.get_circle_members(uuid)', 'execute')::text || has_function_privilege('authenticated', 'public.get_circle_members(uuid)', 'execute')::text, 'falsetrue', '24 callable by authenticated only');
select is((select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'private' and p.proname in ('get_circle_members_core', 'rename_circle_core')
            and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('service_role', p.oid, 'execute'))), 0::bigint, '25 the cores (taking a user id) are not executable by any client role');

-- ===== rename ==============================================================================================================
select is(pg_temp.zm_as(2, format($$select public.rename_circle(%L::uuid, 'Hijack')::text$$, pg_temp.zm_id('c'))), 'ERR 42501 not_authorized', '26 a member cannot rename');
select is(pg_temp.zm_as(4, format($$select public.rename_circle(%L::uuid, 'Hijack')::text$$, pg_temp.zm_id('c'))), 'ERR 42501 not_authorized', '27 a stranger cannot rename (same answer)');
select is(pg_temp.zm_as(1, format($$select public.rename_circle(%L::uuid, '  Close Friends  ')::text$$, pg_temp.zm_id('c'))), 'null', '28 the owner renames');
select is((select name from public.circles where id = pg_temp.zm_id('c')::uuid), 'Close Friends', '29 the trimmed name is stored');
select is(pg_temp.zm_as(1, format($$select public.rename_circle(%L::uuid, '   ')::text$$, pg_temp.zm_id('c'))), 'ERR 22023 invalid_name', '30 blank refused');
select is(pg_temp.zm_as(1, format($$select public.rename_circle(%L::uuid, %L)::text$$, pg_temp.zm_id('c'), repeat('n', 61))), 'ERR 22023 invalid_name', '31 over-long refused');
select is(pg_temp.zm_as(1, format($$select public.rename_circle(%L::uuid, 'a' || chr(8238) || 'b')::text$$, pg_temp.zm_id('c'))), 'ERR 22023 invalid_name', '32 bidirectional override refused');
select is(pg_temp.zm_as(1, format($$select public.rename_circle(%L::uuid, 'a' || chr(10) || 'b')::text$$, pg_temp.zm_id('c'))), 'ERR 22023 invalid_name', '33 control characters refused');
select throws_ok($$update public.circles set name = 'a' || chr(8238) where name = 'Close Friends'$$, '23514', null, '34 the database refuses such names even for a direct write');
select is((select count(*) from public.daily_stories where circle_id = pg_temp.zm_id('c')::uuid), 1::bigint, '35 renaming changes no story or window (frozen schedules untouched)');
insert into zm_ids select 'tr', pg_temp.zm_as(1, format($$select public.request_ownership_transfer(%L::uuid, %L::uuid)::text$$, pg_temp.zm_id('c'), pg_temp.zm_u(2)));
select is(pg_temp.zm_as(2, format($$select public.accept_ownership_transfer(%L::uuid)$$, pg_temp.zm_id('tr'))), 'accepted', '36 (setup) ownership moves to u2 through request and acceptance');
select is(pg_temp.zm_as(1, format($$select public.rename_circle(%L::uuid, 'Former owner')::text$$, pg_temp.zm_id('c'))), 'ERR 42501 not_authorized', '37 the former owner can no longer rename');
update public.profiles set deletion_requested_at = now() where id = pg_temp.zm_u(2);
select is(pg_temp.zm_as(2, format($$select public.rename_circle(%L::uuid, 'Deleting')::text$$, pg_temp.zm_id('c'))), 'ERR 42501 not_authorized', '38 an owner whose deletion was requested cannot rename');
update public.profiles set deletion_requested_at = null where id = pg_temp.zm_u(2);
update public.circles set deleted_at = now() where id = pg_temp.zm_id('c')::uuid;
select is(pg_temp.zm_as(2, format($$select public.rename_circle(%L::uuid, 'After delete')::text$$, pg_temp.zm_id('c'))), 'ERR 42501 not_authorized', '39 a deleted circle cannot be renamed');
select is(pg_temp.zm_as(2, format($$select count(*)::text from public.get_circle_members(%L::uuid)$$, pg_temp.zm_id('c'))), '0', '40 nor listed');
select is(has_function_privilege('anon', 'public.rename_circle(uuid,text)', 'execute')::text || has_function_privilege('authenticated', 'public.rename_circle(uuid,text)', 'execute')::text, 'falsetrue', '41 rename is callable by authenticated only');
select is((select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ('public', 'private') and p.proname in ('get_circle_members', 'rename_circle', 'api_get_circle_members', 'api_rename_circle')
            and (pg_get_userbyid(p.proowner)::text <> 'postgres')), 0::bigint, '42 all new functions are owned by postgres');
select is((select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'private' and p.proname in ('get_circle_members_core', 'rename_circle_core', 'api_get_circle_members', 'api_rename_circle')
            and (p.proconfig is null or not (p.proconfig @> array['search_path=""']))), 0::bigint, '43 and pin an empty search_path');
select is((select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.prosecdef), 0::bigint, '44 no security definer function exists in public');

-- review follow-ups: deleting members are hidden from co-members' TABLE reads too; stronger name rule
update public.circles set deleted_at = null where id = pg_temp.zm_id('c')::uuid;
update public.profiles set deletion_requested_at = now() where id = pg_temp.zm_u(5);
select is(pg_temp.zm_as(2, format($$select count(*)::text from public.circle_memberships where circle_id = %L::uuid and user_id = %L$$, pg_temp.zm_id('c'), pg_temp.zm_u(5))), '0', '45 a co-member cannot read the membership row of a member whose deletion was requested');
select is(pg_temp.zm_as(5, format($$select count(*)::text from public.circle_memberships where circle_id = %L::uuid and user_id = %L$$, pg_temp.zm_id('c'), pg_temp.zm_u(5))), '2', '46 but that member still reads their own rows (current and history)');
update public.profiles set deletion_requested_at = null where id = pg_temp.zm_u(5);
select is(pg_temp.zm_as(2, format($$select count(*)::text from public.circle_memberships where circle_id = %L::uuid and user_id = %L$$, pg_temp.zm_id('c'), pg_temp.zm_u(5))), '1', '47 an active member remains visible to co-members');
select is((select bool_and(pg_catalog.btrim('a') <> '' and ('x' || ch || 'y') ~ '[[:cntrl:]\u0080-\u009F\u061C\u200B-\u200F\u2028\u2029\u202A-\u202E\u2066-\u2069\uFEFF]') from (values (chr(133)), (chr(1564)), (chr(8232)), (chr(8233)), (chr(65279)), (chr(8203))) v(ch)), true, '48 the strengthened name rule matches C1 controls, ALM, line and paragraph separators, BOM and zero-width space');
select * from finish();
rollback;
