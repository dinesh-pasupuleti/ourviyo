-- Migration 3: circles_and_membership. SQL-level tests: RPCs are called as `authenticated` with request.jwt.claims
-- (a real client path is a Phase 2 integration test). Concurrency is tested by scripts/concurrency/. All data is
-- synthetic and rolled back.
begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;

select plan(85);
update public.app_config set max_circle_members = 20, max_circles_per_user = 5, pending_upload_ttl_minutes = 30, reminder_lead_minutes = 30, active_day_start = '06:00';   -- pinned transaction-locally: shared committed state (e.g. a concurrency run) must not leak in

-- ----- helpers (temp; never reach a migration) ---------------------------------------------------------------
create function pg_temp.zz_u(n int) returns uuid language sql immutable
  as $$ select ('00000000-0000-4000-8000-' || lpad(to_hex(n), 12, '0'))::uuid $$;
create table zz_ids (k text primary key, v text);
create function pg_temp.zz_id(p_k text) returns text language sql stable as $$ select v from zz_ids where k = p_k $$;
-- run one statement as authenticated user n; returns the single text result, or 'ERR <sqlstate> <message>'
create function pg_temp.zz_as(n int, p_sql text) returns text language plpgsql as $f$
declare r text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', pg_temp.zz_u(n)::text, 'role', 'authenticated')::text, true);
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
-- same, but with no subject at all (auth.uid() is null)
create function pg_temp.zz_anon_claims(p_sql text) returns text language plpgsql as $f$
declare r text;
begin
  perform set_config('request.jwt.claims', '{"role":"authenticated"}', true);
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

-- 25 synthetic users (u1 lives at UTC+14 to make the creator's date differ from UTC)
insert into auth.users (id, email, raw_user_meta_data)
select pg_temp.zz_u(n), 'zz-' || n || '@example.invalid',
       case when n = 1 then '{"timezone":"Pacific/Kiritimati"}'::jsonb else null end
  from generate_series(1, 25) n;
update public.profiles set onboarded_at = now(), age_confirmed_at = now() where onboarded_at is null;   -- Migration 10: circle entry requires onboarding

-- ===== create_circle ========================================================================================
insert into zz_ids select 'cA', pg_temp.zz_as(1, $$select public.create_circle('  Family  ')::text$$);
select matches((select v from zz_ids where k = 'cA'), '^[0-9a-f-]{36}$', '1 create_circle returns the new circle id');
select is((select (name, owner_id = pg_temp.zz_u(1), current_photo_limit)::text from public.circles where id = pg_temp.zz_id('cA')::uuid),
          '(Family,t,4)', '2 name trimmed, creator owns it, default photo limit 4');
select is((select frozen_through_date = private.local_date_for('Pacific/Kiritimati', clock_timestamp()) from public.circles where id = pg_temp.zz_id('cA')::uuid),
          true, '3 a new circle freezes the creator''s current LOCAL date (UTC+14), not the UTC date');
select is((select (role, first_eligible_date = c.frozen_through_date, left_at is null)::text
             from public.circle_memberships m join public.circles c on c.id = m.circle_id where m.circle_id = pg_temp.zz_id('cA')::uuid),
          '(owner,t,t)', '4 creator has an open owner period eligible from the frozen date');
select is((select (effective_from_date = c.frozen_through_date, photo_limit)::text from public.circle_photo_limits l join public.circles c on c.id = l.circle_id where l.circle_id = pg_temp.zz_id('cA')::uuid),
          '(t,4)', '5 initial photo-limit row');
select is(pg_temp.zz_as(1, $$select public.create_circle('x', 3::smallint)::text$$), 'ERR 22023 invalid_photo_limit', '6 photo limit 3 rejected');
select is(pg_temp.zz_as(1, $$select public.create_circle('   ')::text$$), 'ERR 22023 invalid_name', '7 blank name rejected');
select is(pg_temp.zz_as(1, format($$select public.create_circle(%L)::text$$, repeat('n', 61))), 'ERR 22023 invalid_name', '8 over-long name rejected');
insert into zz_ids select 'cB', pg_temp.zz_as(1, $$select public.create_circle('B', 6::smallint)::text$$);
insert into zz_ids select 'cC', pg_temp.zz_as(1, $$select public.create_circle('C', 1::smallint)::text$$);
insert into zz_ids select 'cD', pg_temp.zz_as(1, $$select public.create_circle('D')::text$$);
insert into zz_ids select 'cE', pg_temp.zz_as(1, $$select public.create_circle('E')::text$$);
select is((select count(*) from public.circle_memberships where user_id = pg_temp.zz_u(1) and left_at is null), 5::bigint, '9 five circles created');
select is(pg_temp.zz_as(1, $$select public.create_circle('six')::text$$), 'ERR P0001 circle_limit_reached', '10 the sixth circle is refused (cap 5)');
select is(pg_temp.zz_anon_claims($$select public.create_circle('x')::text$$), 'ERR 28000 not_authenticated', '11 no subject: not authenticated');
update public.profiles set deletion_requested_at = now() where id = pg_temp.zz_u(25);
select is(pg_temp.zz_as(25, $$select public.create_circle('x')::text$$), 'ERR 42501 not_authorized', '12 an account with deletion requested cannot create circles');
update public.profiles set deletion_requested_at = null where id = pg_temp.zz_u(25);

-- ===== invites and redemption ==================================================================================
select is(pg_temp.zz_as(2, format($$select public.create_invite(%L::uuid)$$, pg_temp.zz_id('cA'))), 'ERR 42501 not_authorized', '13 a non-owner cannot create invites');
insert into zz_ids select 'codeA', pg_temp.zz_as(1, format($$select public.create_invite(%L::uuid, 24, 1)$$, pg_temp.zz_id('cA')));
select matches((select v from zz_ids where k = 'codeA'), '^[0-9A-F]{20}$', '14 the code is 20 uppercase hex characters');
select is((select count(*) from public.circle_invites i where i.circle_id = pg_temp.zz_id('cA')::uuid
            and i.secret_hash = sha256(convert_to(pg_temp.zz_id('codeA'), 'UTF8'))), 1::bigint, '15 only the sha256 of the code is stored');
select is((select count(*) from public.circle_invites i where to_jsonb(i)::text ilike '%' || pg_temp.zz_id('codeA') || '%'), 0::bigint, '16 the plaintext code is stored nowhere in the row');
select is(pg_temp.zz_as(1, format($$select public.create_invite(%L::uuid, 0, 1)$$, pg_temp.zz_id('cA'))), 'ERR 22023 invalid_ttl', '17 ttl 0 rejected');
select is(pg_temp.zz_as(1, format($$select public.create_invite(%L::uuid, 24, 21)$$, pg_temp.zz_id('cA'))), 'ERR 22023 invalid_max_uses', '18 more uses than the member cap rejected');
select is(pg_temp.zz_as(2, format($$select (select status || ':' || coalesce(circle_id::text, '-') from public.redeem_invite(%L))$$, lower(substr(pg_temp.zz_id('codeA'), 1, 5) || '-' || substr(pg_temp.zz_id('codeA'), 6)))),
          'ok:' || pg_temp.zz_id('cA'), '19 redemption normalizes case and separators and joins');
select is((select (role, first_eligible_date <= c.frozen_through_date + 1)::text from public.circle_memberships m join public.circles c on c.id = m.circle_id
            where m.circle_id = pg_temp.zz_id('cA')::uuid and m.user_id = pg_temp.zz_u(2)), '(member,t)', '20 a joiner is eligible no later than the next unfrozen date (and from today when a valid section is open: see test 430)');
select is(pg_temp.zz_as(3, format($$select (select status from public.redeem_invite(%L))$$, pg_temp.zz_id('codeA'))), 'invalid', '21 a one-use invite is spent after one redemption');
select is(pg_temp.zz_as(2, format($$select (select status from public.redeem_invite(%L))$$, pg_temp.zz_id('codeA'))), 'invalid', '22 a spent code is invalid even for a member (dead codes all answer invalid)');
select is((select used_count from public.circle_invites where circle_id = pg_temp.zz_id('cA')::uuid), 1::smallint, '23 a refused redemption consumes nothing');
-- rate limit: five failures, then even a valid code is refused
select is((select string_agg(pg_temp.zz_as(4, $$select (select status from public.redeem_invite('ZZZZZZZZZZZZZZZZZZZZ'))$$), ',') from generate_series(1, 6)),
          'invalid,invalid,invalid,invalid,invalid,rate_limited', '24 five failed attempts, then rate_limited');
select is((select count(*) from public.invite_attempts where user_id = pg_temp.zz_u(4) and not succeeded), 5::bigint, '25 failed attempts are committed (not rolled back with the call)');
insert into zz_ids select 'codeA2', pg_temp.zz_as(1, format($$select public.create_invite(%L::uuid, 24, 5)$$, pg_temp.zz_id('cA')));
select is(pg_temp.zz_as(4, format($$select (select status from public.redeem_invite(%L))$$, pg_temp.zz_id('codeA2'))), 'rate_limited', '26 rate limit holds even for a valid code');
-- revoke and expiry
insert into zz_ids select 'codeR', pg_temp.zz_as(1, format($$select public.create_invite(%L::uuid, 24, 5)$$, pg_temp.zz_id('cB')));
insert into zz_ids select 'invR', id::text from public.circle_invites where circle_id = pg_temp.zz_id('cB')::uuid;
select is(pg_temp.zz_as(2, format($$select public.revoke_invite(%L::uuid)::text$$, pg_temp.zz_id('invR'))), 'ERR 42501 not_authorized', '27 a non-owner cannot revoke');
select is(pg_temp.zz_as(1, format($$select public.revoke_invite(%L::uuid)::text$$, pg_temp.zz_id('invR'))), 'null', '28 (void result) the owner revokes');
select is(pg_temp.zz_as(5, format($$select (select status from public.redeem_invite(%L))$$, pg_temp.zz_id('codeR'))), 'invalid', '29 a revoked invite is invalid');
insert into zz_ids select 'codeX', pg_temp.zz_as(1, format($$select public.create_invite(%L::uuid, 1, 5)$$, pg_temp.zz_id('cC')));
update public.circle_invites set expires_at = now() - interval '1 second' where circle_id = pg_temp.zz_id('cC')::uuid;
select is(pg_temp.zz_as(5, format($$select (select status from public.redeem_invite(%L))$$, pg_temp.zz_id('codeX'))), 'invalid', '30 an expired invite is invalid');

-- ===== leave, remove, rejoin ================================================================================
select is(pg_temp.zz_as(1, format($$select public.leave_circle(%L::uuid)::text$$, pg_temp.zz_id('cA'))), 'ERR P0001 owner_must_transfer_or_delete', '31 the owner cannot leave');
select is(pg_temp.zz_as(9, format($$select public.leave_circle(%L::uuid)::text$$, pg_temp.zz_id('cA'))), 'ERR 42501 not_authorized', '32 a non-member cannot leave');
select is(pg_temp.zz_as(2, format($$select public.leave_circle(%L::uuid)::text$$, pg_temp.zz_id('cA'))), 'null', '33 (void result) a member leaves');
select is((select (left_reason, left_at is not null)::text from public.circle_memberships where circle_id = pg_temp.zz_id('cA')::uuid and user_id = pg_temp.zz_u(2)), '(left,t)', '34 the period is closed with reason left');
select is(pg_temp.zz_as(2, format($$select count(*)::text from public.circles where id = %L::uuid$$, pg_temp.zz_id('cA'))), '0', '35 a former member no longer sees the circle');
select is(pg_temp.zz_as(2, format($$select (select status from public.redeem_invite(%L))$$, pg_temp.zz_id('codeA2'))), 'ok', '36 a former member can rejoin with a fresh invite');
select is((select (count(*), count(*) filter (where left_at is null))::text from public.circle_memberships where circle_id = pg_temp.zz_id('cA')::uuid and user_id = pg_temp.zz_u(2)), '(2,1)', '37 rejoining adds a new period (two rows, one open)');
select is(pg_temp.zz_as(2, format($$select public.remove_member(%L::uuid, %L::uuid)::text$$, pg_temp.zz_id('cA'), pg_temp.zz_u(1))), 'ERR 42501 not_authorized', '38 a member cannot remove anyone');
select is(pg_temp.zz_as(1, format($$select public.remove_member(%L::uuid, %L::uuid)::text$$, pg_temp.zz_id('cA'), pg_temp.zz_u(1))), 'ERR P0002 not_found', '39 the owner cannot remove themselves (use transfer or delete)');
select is(pg_temp.zz_as(1, format($$select public.remove_member(%L::uuid, %L::uuid)::text$$, pg_temp.zz_id('cA'), pg_temp.zz_u(20))), 'ERR P0002 not_found', '40 removing a non-member is not_found');
select is(pg_temp.zz_as(1, format($$select public.remove_member(%L::uuid, %L::uuid)::text$$, pg_temp.zz_id('cA'), pg_temp.zz_u(2))), 'null', '41 (void result) the owner removes a member');
select is((select left_reason from public.circle_memberships where circle_id = pg_temp.zz_id('cA')::uuid and user_id = pg_temp.zz_u(2) and left_at is not null order by id desc limit 1), 'removed', '42 the period is closed with reason removed');
select is(pg_temp.zz_as(2, format($$select (select status from public.redeem_invite(%L))$$, pg_temp.zz_id('codeA2'))), 'invalid', '81 a member removed from a circle cannot rejoin with an invite issued before the removal');

-- ===== transfer =============================================================================================
select is(pg_temp.zz_as(1, format($$select (select status from public.redeem_invite(%L))$$, pg_temp.zz_id('codeA2'))), 'already_member', '43 setup: owner already a member');
insert into zz_ids select 'codeA3', pg_temp.zz_as(1, format($$select public.create_invite(%L::uuid, 24, 5)$$, pg_temp.zz_id('cA')));
select is(pg_temp.zz_as(3, format($$select (select status from public.redeem_invite(%L))$$, pg_temp.zz_id('codeA3'))), 'ok', '44 setup: u3 joins');
select is(pg_temp.zz_as(3, format($$select public.request_ownership_transfer(%L::uuid, %L::uuid)::text$$, pg_temp.zz_id('cA'), pg_temp.zz_u(3))), 'ERR 22023 invalid_target', '45 a transfer request to yourself is rejected');
select is(pg_temp.zz_as(3, format($$select public.request_ownership_transfer(%L::uuid, %L::uuid)::text$$, pg_temp.zz_id('cA'), pg_temp.zz_u(1))), 'ERR 42501 not_authorized', '46 a non-owner cannot request a transfer');
select is(pg_temp.zz_as(1, format($$select public.request_ownership_transfer(%L::uuid, %L::uuid)::text$$, pg_temp.zz_id('cA'), pg_temp.zz_u(9))), 'ERR P0002 not_found', '47 a transfer request to a non-member is rejected');
insert into zz_ids select 'trA', pg_temp.zz_as(1, format($$select public.request_ownership_transfer(%L::uuid, %L::uuid)::text$$, pg_temp.zz_id('cA'), pg_temp.zz_u(3)));
select is(pg_temp.zz_as(3, format($$select public.accept_ownership_transfer(%L::uuid)$$, pg_temp.zz_id('trA'))), 'accepted', '48 the owner requests a transfer to a current member and the recipient accepts');
select is((select string_agg((user_id = pg_temp.zz_u(3))::text || ':' || role, ',' order by role) from public.circle_memberships where circle_id = pg_temp.zz_id('cA')::uuid and left_at is null and user_id in (pg_temp.zz_u(1), pg_temp.zz_u(3))), 'false:member,true:owner', '49 roles swapped; exactly one open owner');
select is((select owner_id from public.circles where id = pg_temp.zz_id('cA')::uuid), pg_temp.zz_u(3), '50 circles.owner_id follows the transfer');
select is(pg_temp.zz_as(1, format($$select public.leave_circle(%L::uuid)::text$$, pg_temp.zz_id('cA'))), 'null', '51 (void result) the former owner can now leave');
select is(pg_temp.zz_as(1, format($$select public.create_invite(%L::uuid)$$, pg_temp.zz_id('cA'))), 'ERR 42501 not_authorized', '52 and has no owner powers any more');

-- ===== photo limits ============================================================================================
select is(pg_temp.zz_as(1, format($$select public.set_photo_limit(%L::uuid, 5::smallint)::text$$, pg_temp.zz_id('cB'))), 'ERR 22023 invalid_photo_limit', '53 limit 5 rejected');
select is(pg_temp.zz_as(2, format($$select public.set_photo_limit(%L::uuid, 6::smallint)::text$$, pg_temp.zz_id('cB'))), 'ERR 42501 not_authorized', '54 a non-owner cannot set the limit');
select is(pg_temp.zz_as(1, format($$select public.set_photo_limit(%L::uuid, 1::smallint)::text$$, pg_temp.zz_id('cB'))), (select (frozen_through_date + 1)::text from public.circles where id = pg_temp.zz_id('cB')::uuid), '55 a change takes effect from the next unfrozen date');
select is(pg_temp.zz_as(1, format($$select public.set_photo_limit(%L::uuid, 4::smallint)::text$$, pg_temp.zz_id('cB'))), (select (frozen_through_date + 1)::text from public.circles where id = pg_temp.zz_id('cB')::uuid), '56 a second change replaces the pending row');
select is((select string_agg(photo_limit::text, ',' order by effective_from_date) from public.circle_photo_limits where circle_id = pg_temp.zz_id('cB')::uuid), '6,4', '57 schedule is the original 6 then the pending 4');
select is(private.photo_limit_for(pg_temp.zz_id('cB')::uuid, (select frozen_through_date from public.circles where id = pg_temp.zz_id('cB')::uuid)), 6::smallint, '58 the frozen date keeps the old limit');
select is(private.photo_limit_for(pg_temp.zz_id('cB')::uuid, (select frozen_through_date + 1 from public.circles where id = pg_temp.zz_id('cB')::uuid)), 4::smallint, '59 the next date uses the pending limit');
select is(private.photo_limit_for(pg_temp.zz_id('cB')::uuid, (select frozen_through_date - 5 from public.circles where id = pg_temp.zz_id('cB')::uuid)), null::smallint, '60 before the first row there is no limit');
select is(pg_temp.zz_as(1, format($$select public.cancel_pending_limit(%L::uuid)::text$$, pg_temp.zz_id('cB'))), '1', '61 cancel removes the pending row');
select is(pg_temp.zz_as(1, format($$select public.cancel_pending_limit(%L::uuid)::text$$, pg_temp.zz_id('cB'))), '0', '62 a second cancel is a no-op and never touches the frozen row');
select is((select count(*) from public.circle_photo_limits where circle_id = pg_temp.zz_id('cB')::uuid), 1::bigint, '63 the original row remains');

-- ===== caps under real counts ================================================================================
-- circle cap: owner u25 plus 19 joiners = 20 members; the 20th joiner's successor is refused and consumes nothing
insert into zz_ids select 'cF', pg_temp.zz_as(25, $$select public.create_circle('Full')::text$$);
insert into zz_ids select 'codeF', pg_temp.zz_as(25, format($$select public.create_invite(%L::uuid, 24, 20)$$, pg_temp.zz_id('cF')));
select is((select string_agg(distinct pg_temp.zz_as(n, format($$select (select status from public.redeem_invite(%L))$$, pg_temp.zz_id('codeF'))), ',')
             from unnest(array[2, 3, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21]) n), 'ok', '64 nineteen users join (the circle then has 20 members)');
select is(pg_temp.zz_as(23, format($$select (select status from public.redeem_invite(%L))$$, pg_temp.zz_id('codeF'))), 'circle_full', '65 the 21st member is refused');
select is((select (i.used_count, (select count(*) from public.circle_memberships m where m.circle_id = i.circle_id and m.left_at is null))::text
             from public.circle_invites i where i.circle_id = pg_temp.zz_id('cF')::uuid), '(19,20)', '66 the refusal consumed nothing');
-- user cap: u24 joins five circles, the sixth is refused (the user cap is checked before the circle cap)
insert into zz_ids select 'cG', pg_temp.zz_as(22, $$select public.create_circle('G')::text$$);
insert into zz_ids select 'codeG', pg_temp.zz_as(22, format($$select public.create_invite(%L::uuid, 24, 20)$$, pg_temp.zz_id('cG')));
insert into zz_ids select 'codeB', pg_temp.zz_as(1, format($$select public.create_invite(%L::uuid, 24, 20)$$, pg_temp.zz_id('cB')));
insert into zz_ids select 'codeD', pg_temp.zz_as(1, format($$select public.create_invite(%L::uuid, 24, 20)$$, pg_temp.zz_id('cD')));
insert into zz_ids select 'codeE', pg_temp.zz_as(1, format($$select public.create_invite(%L::uuid, 24, 20)$$, pg_temp.zz_id('cE')));
insert into zz_ids select 'codeC', pg_temp.zz_as(1, format($$select public.create_invite(%L::uuid, 24, 20)$$, pg_temp.zz_id('cC')));
select is(pg_temp.zz_as(24, format($$select (select status from public.redeem_invite(%L))$$, pg_temp.zz_id('codeG'))), 'ok', '67 u24 joins circle 1 of 5');
select is((select string_agg(pg_temp.zz_as(24, format($$select (select status from public.redeem_invite(%L))$$, pg_temp.zz_id(k))), ',' order by k) from (values ('codeB'), ('codeC'), ('codeD'), ('codeE')) v(k)), 'ok,ok,ok,ok', '68 u24 joins four more circles (five in total)');
select is(pg_temp.zz_as(24, format($$select (select status from public.redeem_invite(%L))$$, pg_temp.zz_id('codeF'))), 'circle_limit', '69 the sixth circle is refused for a joiner too');

-- ===== RLS and grants ========================================================================================
select is(pg_temp.zz_as(3, $$select count(*)::text from public.circles$$), '2', '70 a member sees only their circles (u3: cA and cF)');
select is(pg_temp.zz_as(23, $$select count(*)::text from public.circles$$), '0', '71 a stranger sees no circles');
select is(pg_temp.zz_as(3, format($$select count(*)::text from public.circle_memberships where circle_id = %L::uuid$$, pg_temp.zz_id('cA'))), '1', '72 a member sees current members only (the removed and left periods are hidden)');
select is(pg_temp.zz_as(2, format($$select count(*)::text from public.circle_memberships where circle_id = %L::uuid$$, pg_temp.zz_id('cA'))), '2', '73 a former member sees only their own history rows');
select is(pg_temp.zz_as(2, $$select count(*)::text from public.circle_invites$$), '0', '74 a non-owner sees no invites');
select is(pg_temp.zz_as(1, $$select count(*)::text from public.circle_invites$$) <> '0', true, '75 an owner sees their invites');
select alike(pg_temp.zz_as(1, $$select secret_hash::text from public.circle_invites limit 1$$), 'ERR 42501%', '76 the invite hash column is not readable by clients');
select is((select string_agg(x, ',' order by x collate "C") from (
            select pg_temp.zz_as(3, 'insert into public.circles (name, owner_id, current_photo_limit) values (''x'', ''' || pg_temp.zz_u(3) || ''', 4)') as x
            union all select pg_temp.zz_as(3, 'update public.circles set name = ''x''')
            union all select pg_temp.zz_as(3, 'delete from public.circle_memberships')
            union all select pg_temp.zz_as(3, 'update public.circle_photo_limits set photo_limit = 6')
            union all select pg_temp.zz_as(3, 'select count(*)::text from public.invite_attempts')) s),
          'ERR 42501 permission denied for table circle_memberships,ERR 42501 permission denied for table circle_photo_limits,ERR 42501 permission denied for table circles,ERR 42501 permission denied for table circles,ERR 42501 permission denied for table invite_attempts',
          '77 no client DML on core tables and no access to invite_attempts');
update public.circles set deleted_at = now() where id = pg_temp.zz_id('cA')::uuid;
select is(pg_temp.zz_as(3, format($$select count(*)::text from public.circles where id = %L::uuid$$, pg_temp.zz_id('cA'))) || ':' || pg_temp.zz_as(3, format($$select public.leave_circle(%L::uuid)::text$$, pg_temp.zz_id('cA'))), '0:ERR 42501 not_authorized', '78 a soft-deleted circle is invisible and its RPCs refuse');
select is((select count(*) from public.circles c where c.owner_id is distinct from (select m.user_id from public.circle_memberships m where m.circle_id = c.id and m.role = 'owner' and m.left_at is null)), 0::bigint, '79 every circle''s owner_id matches its single open owner period');
select is((select (has_schema_privilege('authenticated', 'private', 'usage'), has_schema_privilege('authenticated', 'private', 'create'),
                   has_schema_privilege('anon', 'private', 'usage'))::text), '(t,f,t)', '80 authenticated may USE private but not CREATE in it; anon may use it only for the registration status (migration 34)');

-- review follow-ups (security-reviewer, migration 3)
update public.profiles set deletion_requested_at = now() where id = pg_temp.zz_u(25);
select is((select string_agg(pg_temp.zz_as(25, x), ',' order by x collate "C") from (values
             (format($$select public.create_invite(%L::uuid)$$, pg_temp.zz_id('cF'))),
             (format($$select public.set_photo_limit(%L::uuid, 6::smallint)::text$$, pg_temp.zz_id('cF'))),
             (format($$select public.cancel_pending_limit(%L::uuid)::text$$, pg_temp.zz_id('cF'))),
             (format($$select public.remove_member(%L::uuid, %L::uuid)::text$$, pg_temp.zz_id('cF'), pg_temp.zz_u(2)))) v(x)),
          'ERR 42501 not_authorized,ERR 42501 not_authorized,ERR 42501 not_authorized,ERR 42501 not_authorized',
          '82 an owner whose account deletion was requested cannot use owner RPCs (a still-valid JWT)');
select is(pg_temp.zz_as(2, format($$select public.request_ownership_transfer(%L::uuid, %L::uuid)::text$$, pg_temp.zz_id('cF'), pg_temp.zz_u(25))), 'ERR 42501 not_authorized', '83 (setup sanity) a non-owner still cannot request a transfer');
update public.profiles set deletion_requested_at = null where id = pg_temp.zz_u(25);
update public.profiles set deletion_requested_at = now() where id = pg_temp.zz_u(2);
select is(pg_temp.zz_as(25, format($$select public.request_ownership_transfer(%L::uuid, %L::uuid)::text$$, pg_temp.zz_id('cF'), pg_temp.zz_u(2))), 'ERR P0002 not_found', '84 a transfer request cannot target an account being deleted (reported as not found)');
select is((select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'private' and c.relkind in ('r', 'p', 'v', 'm', 'S', 'f')
              and (has_any_column_privilege('anon', c.oid, 'select, insert, update, references') or has_any_column_privilege('authenticated', c.oid, 'select, insert, update, references')
                   or has_table_privilege('anon', c.oid, 'select, insert, update, delete, truncate, references, trigger')
                   or has_table_privilege('authenticated', c.oid, 'select, insert, update, delete, truncate, references, trigger'))
              and c.relkind <> 'S'), 0::bigint, '85 no relation in private is accessible to clients (tables, views, matviews)');
select * from finish();
rollback;
