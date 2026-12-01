-- Migration 8: onboarding. complete_onboarding, set_timezone (24 h cooldown), audit, recovery, frozen-window
-- preservation, access isolation. Cores take (user, as_of) for exact boundaries; one block uses the public RPCs as
-- `authenticated`. SQL-level tests (real PostgREST access is the Phase 2 owner-run integration test). Synthetic, rolled back.
begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;

select plan(45);

create function pg_temp.zo_u(n int) returns uuid language sql immutable
  as $$ select ('00000000-0000-4000-8000-00000011' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.zo_try(p_sql text) returns text language plpgsql as $f$
declare r text; d text;
begin execute p_sql into r; return coalesce(r, 'null');
exception when others then get stacked diagnostics d = pg_exception_detail; return 'ERR ' || sqlstate || ' ' || sqlerrm || coalesce(' [' || nullif(d, '') || ']', ''); end $f$;
create function pg_temp.zo_as(n int, p_sql text) returns text language plpgsql as $f$
declare r text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', pg_temp.zo_u(n)::text, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin execute p_sql into r; perform set_config('role', 'postgres', true); return coalesce(r, 'null');
  exception when others then perform set_config('role', 'postgres', true); return 'ERR ' || sqlstate || ' ' || sqlerrm; end;
end $f$;
create function pg_temp.zo_onb(p_n int, p_asof timestamptz, p_name text, p_tz text, p_age boolean) returns text language sql as
$$ select pg_temp.zo_try(format($q$select private.complete_onboarding_core(%L, %L, %L, %L, %L)::text$q$, pg_temp.zo_u(p_n), p_asof, p_name, p_tz, p_age)) $$;
create function pg_temp.zo_tz(p_n int, p_asof timestamptz, p_tz text) returns text language sql as
$$ select pg_temp.zo_try(format($q$select private.set_timezone_core(%L, %L, %L)::text$q$, pg_temp.zo_u(p_n), p_asof, p_tz)) $$;

insert into auth.users (id, email) select pg_temp.zo_u(n), 'zo-' || n || '@example.invalid' from generate_series(1, 4) n;

-- ===== schema ===================================================================================================
select is((select (column_name || ':' || is_nullable) from information_schema.columns where table_schema = 'public' and table_name = 'profiles' and column_name = 'onboarded_at'), 'onboarded_at:YES', '1 profiles.onboarded_at exists (null until onboarding)');
select is((select (onboarded_at is null and age_confirmed_at is null)::text from public.profiles where id = pg_temp.zo_u(1)), 'true', '2 a new profile is not onboarded and has no age declaration');
select is((select timezone_change_cooldown_hours from public.app_config), 24::smallint, '3 the cooldown is 24 hours (approved)');
select throws_ok($$update public.profiles set onboarded_at = now() where id = '00000000-0000-4000-8000-000000110001'$$, '23514', null, '4 onboarded without an age declaration is impossible (constraint)');

-- ===== complete_onboarding ===========================================================================================
select is(pg_temp.zo_onb(1, '2026-07-01 10:00:00+00', 'Asha', 'Asia/Kolkata', false), 'ERR 22023 age_confirmation_required', '5 the 18+ declaration is required');
select is(pg_temp.zo_onb(1, '2026-07-01 10:00:00+00', 'Asha', 'Asia/Kolkata', null), 'ERR 22023 age_confirmation_required', '6 null is not a declaration');
select is(pg_temp.zo_onb(1, '2026-07-01 10:00:00+00', '   ', 'Asia/Kolkata', true), 'ERR 22023 invalid_name', '7 blank name refused');
select is(pg_temp.zo_onb(1, '2026-07-01 10:00:00+00', repeat('x', 51), 'Asia/Kolkata', true), 'ERR 22023 invalid_name', '8 over-long name refused');
select is(pg_temp.zo_onb(1, '2026-07-01 10:00:00+00', 'Asha', 'GMT+1', true), 'ERR 22023 invalid_timezone', '9 a non-IANA device identifier is refused by the server');
select is(pg_temp.zo_onb(1, '2026-07-01 10:00:00+00', 'Asha', 'Mars/Base', true), 'ERR 22023 invalid_timezone', '10 unknown zone refused');
select is((select (onboarded_at is null)::text from public.profiles where id = pg_temp.zo_u(1)), 'true', '11 a refused attempt leaves the profile untouched');
select is(pg_temp.zo_onb(1, '2026-07-01 10:00:00+00', '  Asha  ', 'Asia/Kolkata', true), '', '12 onboarding succeeds');
select is((select (display_name, timezone, onboarded_at = timestamptz '2026-07-01 10:00:00+00', age_confirmed_at = onboarded_at, timezone_changed_at is null)::text from public.profiles where id = pg_temp.zo_u(1)),
          '(Asha,Asia/Kolkata,t,t,t)', '13 trimmed name, zone saved, declaration timestamp stored, cooldown clock NOT started');
select is((select (old_tz, new_tz, reason)::text from public.timezone_changes where user_id = pg_temp.zo_u(1)), '(UTC,Asia/Kolkata,onboarding)', '14 the initial choice is audited as onboarding');
select is(pg_temp.zo_onb(1, '2026-07-02 10:00:00+00', 'Other', 'Europe/London', true), '', '15 repeating the call is an idempotent no-op ...');
select is((select (display_name, timezone, onboarded_at = timestamptz '2026-07-01 10:00:00+00')::text from public.profiles where id = pg_temp.zo_u(1)), '(Asha,Asia/Kolkata,t)', '16 ... that changes nothing');
select is((select count(*) from public.timezone_changes where user_id = pg_temp.zo_u(1)), 1::bigint, '17 and adds no audit row');
-- recovery: the sign-up trigger skipped this user
alter table public.profiles disable trigger user;
delete from public.profiles where id = pg_temp.zo_u(4);
select is(pg_temp.zo_onb(4, '2026-07-01 10:00:00+00', 'Recovered', 'Europe/London', true), '', '18 onboarding recreates a missing profile idempotently');
select is((select (display_name, timezone)::text from public.profiles where id = pg_temp.zo_u(4)) || ',' || (select count(*) from public.notification_prefs where user_id = pg_temp.zo_u(4)), '(Recovered,Europe/London),1', '19 with its notification prefs');
select is(pg_temp.zo_onb(99, '2026-07-01 10:00:00+00', 'Ghost', 'Europe/London', true), 'ERR 42501 not_authorized', '20 an id with no auth user cannot create a profile');
alter table public.profiles enable trigger user;   -- restore: later assertions and later files in a combined run need the profile triggers

-- ===== set_timezone and the 24-hour cooldown ===========================================================================
insert into auth.users (id, email) values (pg_temp.zo_u(5), 'zo-5@example.invalid');
select is(pg_temp.zo_tz(5, '2026-07-01 10:00:00+00', 'Europe/London'), 'ERR P0001 not_onboarded', '21 not onboarded: no zone change');
select is(pg_temp.zo_tz(1, '2026-07-01 10:05:00+00', 'Asia/Kolkata'), 'null', '22 the same zone is a no-op');
select is(pg_temp.zo_tz(1, '2026-07-01 10:05:00+00', 'Nowhere/Land'), 'ERR 22023 invalid_timezone', '23 an invalid zone is refused');
select is(pg_temp.zo_tz(1, '2026-07-01 10:10:00+00', 'Europe/London'), '2026-07-02 10:10:00+00', '24 the first change right after onboarding is allowed (initial choice never started the cooldown) and returns the next allowed instant');
select is(pg_temp.zo_tz(1, '2026-07-02 10:09:59+00', 'America/New_York'), 'ERR P0001 timezone_cooldown [1]', '25 one second before 24 hours: refused, with the seconds remaining');
select is(pg_temp.zo_tz(1, '2026-07-01 22:10:00+00', 'America/New_York'), 'ERR P0001 timezone_cooldown [43200]', '26 12 hours in: 43200 seconds remaining');
select is(pg_temp.zo_tz(1, '2026-07-02 10:10:00+00', 'America/New_York'), '2026-07-03 10:10:00+00', '27 exactly at 24 hours: allowed');
select is((select (timezone, timezone_changed_at = timestamptz '2026-07-02 10:10:00+00')::text from public.profiles where id = pg_temp.zo_u(1)), '(America/New_York,t)', '28 profile updated, clock restarted');
select is((select string_agg(reason || ':' || old_tz || '>' || new_tz, ',' order by id) from public.timezone_changes where user_id = pg_temp.zo_u(1)),
          'onboarding:UTC>Asia/Kolkata,change:Asia/Kolkata>Europe/London,change:Europe/London>America/New_York', '29 every change is in the audit trail');

-- ===== frozen windows are preserved ==================================================================================
insert into public.circles (id, name, owner_id, current_photo_limit, frozen_through_date) values ('00000000-0000-4000-8000-00000011a001', 'zo', pg_temp.zo_u(2), 4, date '2026-06-14');
insert into public.circle_photo_limits (circle_id, effective_from_date, photo_limit, set_by) values ('00000000-0000-4000-8000-00000011a001', date '2026-06-14', 4, pg_temp.zo_u(2));
insert into public.circle_memberships (circle_id, user_id, role, first_eligible_date) values ('00000000-0000-4000-8000-00000011a001', pg_temp.zo_u(2), 'owner', date '2026-06-15');
select pg_temp.zo_onb(2, '2026-06-01 00:00:00+00', 'Two', 'Europe/London', true);
select private.ensure_frozen_as_of('00000000-0000-4000-8000-00000011a001', '2026-06-15 00:00:00+00');
create temp table zo_before as select w.tz, w.opens_at, w.closes_at, r.reveal_at, s.finalize_after
  from public.member_day_windows w join public.daily_stories s on s.id = w.story_id join public.story_member_reveals r on r.story_id = s.id and r.user_id = w.user_id
 where s.circle_id = '00000000-0000-4000-8000-00000011a001';
select is(pg_temp.zo_tz(2, '2026-06-20 00:00:00+00', 'Pacific/Kiritimati'), '2026-06-21 00:00:00+00', '30 the owner changes zone after a date froze');
select is((select count(*) from zo_before b join public.member_day_windows w on (b.tz, b.opens_at, b.closes_at) = (w.tz, w.opens_at, w.closes_at)
            join public.daily_stories s on s.id = w.story_id and s.finalize_after = b.finalize_after and s.circle_id = '00000000-0000-4000-8000-00000011a001'
            join public.story_member_reveals r on r.story_id = s.id and r.user_id = w.user_id and r.reveal_at = b.reveal_at), 1::bigint, '31 the frozen window, deadline and reveal schedule are unchanged (zone snapshot kept)');
select is((select tz from public.member_day_windows w join public.daily_stories s on s.id = w.story_id where s.circle_id = '00000000-0000-4000-8000-00000011a001'), 'Europe/London', '32 the old date still carries the old zone');
select is(private.ensure_frozen_as_of('00000000-0000-4000-8000-00000011a001', '2026-06-20 00:00:00+00'), date '2026-06-20', '33 later freezes use the new zone (UTC+14 is already on 06-20 at 00:00Z)');
select is((select tz from public.member_day_windows w join public.daily_stories s on s.id = w.story_id where s.circle_id = '00000000-0000-4000-8000-00000011a001' and s.local_date = '2026-06-20'), 'Pacific/Kiritimati', '34 and snapshot it');

-- ===== access, grants, public RPCs =====================================================================================
select is(pg_temp.zo_as(3, format($$select count(*)::text from public.profiles where id = %L$$, pg_temp.zo_u(1))), '0', '35 another user cannot read the profile, declaration or onboarding state');
select is((select string_agg(x, ',' order by x collate "C") from (
            select pg_temp.zo_as(3, 'update public.profiles set onboarded_at = now()') x
            union all select pg_temp.zo_as(3, 'update public.profiles set age_confirmed_at = now()')
            union all select pg_temp.zo_as(3, 'update public.profiles set timezone_changed_at = null')
            union all select pg_temp.zo_as(3, 'update public.profiles set timezone = ''UTC''')) s),
          'ERR 42501 permission denied for table profiles,ERR 42501 permission denied for table profiles,ERR 42501 permission denied for table profiles,ERR 42501 permission denied for table profiles',
          '36 clients cannot write the onboarding flag, declaration, cooldown clock or zone directly');
update public.profiles set deletion_requested_at = now() where id = pg_temp.zo_u(3);
select is(pg_temp.zo_onb(3, '2026-07-01 10:00:00+00', 'Three', 'Europe/London', true), 'ERR 42501 not_authorized', '37 an account with deletion requested cannot onboard');
update public.profiles set deletion_requested_at = null where id = pg_temp.zo_u(3);
select is(has_function_privilege('anon', 'public.complete_onboarding(text,text,boolean)', 'execute')::text || has_function_privilege('anon', 'public.set_timezone(text)', 'execute')::text
          || has_function_privilege('authenticated', 'public.set_timezone(text)', 'execute')::text, 'falsefalsetrue', '38 anon cannot call either RPC; authenticated can');
select is((select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'private' and p.proname in ('complete_onboarding_core', 'set_timezone_core')
            and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('service_role', p.oid, 'execute'))), 0::bigint, '39 the cores (which take a user and a time) are not executable by any client role');
select is(pg_temp.zo_as(3, $$select public.complete_onboarding('Three', 'Europe/London', true)::text$$), 'null', '40 the public RPC onboards the authenticated caller (real clock)');
select is(pg_temp.zo_as(3, $$select (select (display_name, timezone, onboarded_at is not null)::text from public.profiles where id = auth.uid())$$), '(Three,Europe/London,t)', '41 and the caller reads their own state');
select is(pg_temp.zo_as(3, $$select public.set_timezone('Asia/Tokyo') is not null$$) || ',' || pg_temp.zo_as(3, $$select public.set_timezone('Europe/Paris')$$), 'true,ERR P0001 timezone_cooldown', '42 the public RPC enforces the cooldown on the real clock');

select is(pg_temp.zo_onb(5, '2026-06-01 00:00:00+00', 'Evil' || chr(8238) || 'name', 'Europe/London', true), 'ERR 22023 invalid_name', '43 a name with a bidirectional override character is refused');
select throws_ok($$update public.profiles set display_name = 'a' || chr(8238) || 'b' where id = '00000000-0000-4000-8000-000000110002'$$, '23514', null, '44 the direct display_name grant cannot set one either (constraint)');
select throws_ok($$update public.profiles set display_name = '   ' where id = '00000000-0000-4000-8000-000000110002'$$, '23514', null, '45 or a blank name');
select * from finish();
rollback;
