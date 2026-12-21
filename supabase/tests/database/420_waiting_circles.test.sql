-- A member who joined after the day was frozen can see when they may start: first eligible date and the opening instant in their own zone.
-- Own memberships only, current ones only, no change to any data. Synthetic data, rolled back.
begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select plan(14);

update public.app_config set active_day_start = '06:00';
create function pg_temp.wu(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000420' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.wk(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000421' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.wuser(n int, tz text) returns void language plpgsql as $f$
begin
  insert into auth.users (id, email, raw_user_meta_data) values (pg_temp.wu(n), 'wc-' || n || '@example.invalid', json_build_object('timezone', tz)::jsonb);
  update public.profiles set onboarded_at = now(), age_confirmed_at = now(), timezone = tz where id = pg_temp.wu(n);
end $f$;
-- circle k owned by user 1 (frozen through d - 1), user 2 joins with the given first eligible date
create function pg_temp.wcircle(k int, d date, fed date, lim int default 4) returns void language plpgsql as $f$
begin
  insert into public.circles (id, name, owner_id, current_photo_limit, frozen_through_date) values (pg_temp.wk(k), 'wc' || k, pg_temp.wu(1), lim, d);
  insert into public.circle_photo_limits (circle_id, effective_from_date, photo_limit, set_by) values (pg_temp.wk(k), d - 30, lim, pg_temp.wu(1));
  insert into public.circle_memberships (circle_id, user_id, role, first_eligible_date) values (pg_temp.wk(k), pg_temp.wu(1), 'owner', d - 30);
  insert into public.circle_memberships (circle_id, user_id, role, first_eligible_date) values (pg_temp.wk(k), pg_temp.wu(2), 'member', fed);
end $f$;

select pg_temp.wuser(1, 'Asia/Kolkata'); select pg_temp.wuser(2, 'Asia/Kolkata'); select pg_temp.wuser(3, 'America/New_York');
-- user 2 joined on the evening of 21 December (IST); the day was frozen, so the first eligible date is the 22nd
select pg_temp.wcircle(1, date '2026-12-21', date '2026-12-22');

select is((select count(*) from private.get_waiting_circles_core(pg_temp.wu(2), timestamptz '2026-12-21 14:34:34+00')), 1::bigint, '1 the late joiner has one waiting circle');
select is((select first_eligible_date from private.get_waiting_circles_core(pg_temp.wu(2), timestamptz '2026-12-21 14:34:34+00')), date '2026-12-22', '2 with the first eligible date');
select is((select opens_at from private.get_waiting_circles_core(pg_temp.wu(2), timestamptz '2026-12-21 14:34:34+00')), timestamptz '2026-12-22 06:00:00+05:30', '3 and the first section opens at 06:00 that day in their zone');
select is((select server_now from private.get_waiting_circles_core(pg_temp.wu(2), timestamptz '2026-12-21 14:34:34+00')), timestamptz '2026-12-21 14:34:34+00', '4 with the server clock, so a wrong phone clock cannot mislead');
select is((select count(*) from private.get_waiting_circles_core(pg_temp.wu(2), timestamptz '2026-12-22 00:29:59+00')), 1::bigint, '5 still waiting one second before the opening instant (06:00 IST is 00:30 UTC)');
select is((select count(*) from private.get_waiting_circles_core(pg_temp.wu(2), timestamptz '2026-12-22 00:30:00+00')), 0::bigint, '6 not waiting from the opening instant on');
select is((select count(*) from private.get_waiting_circles_core(pg_temp.wu(1), timestamptz '2026-12-21 14:34:34+00')), 0::bigint, '7 the owner, eligible long ago, has nothing waiting');
select is((select count(*) from private.get_waiting_circles_core(null, timestamptz '2026-12-21 14:34:34+00')), 0::bigint, '8 no caller, no rows');

-- another zone, on a day its clocks change: 06:00 on 14 March 2027 in New York is after the change (EDT, UTC-4)
select pg_temp.wcircle(2, date '2027-03-13', date '2027-03-14');
update public.circle_memberships set user_id = pg_temp.wu(3) where circle_id = pg_temp.wk(2) and user_id = pg_temp.wu(2);
select is((select opens_at from private.get_waiting_circles_core(pg_temp.wu(3), timestamptz '2027-03-13 20:00:00+00')), timestamptz '2027-03-14 06:00:00-04:00', '9 daylight saving: 06:00 local on the day clocks change');

-- someone who left, and a deleted circle, are not reported
select pg_temp.wcircle(3, date '2026-12-21', date '2026-12-22');
update public.circle_memberships set left_at = now(), left_reason = 'left' where circle_id = pg_temp.wk(3) and user_id = pg_temp.wu(2);
select is((select count(*) from private.get_waiting_circles_core(pg_temp.wu(2), timestamptz '2026-12-21 14:34:34+00') where circle_id = pg_temp.wk(3)), 0::bigint, '10 a former member sees nothing');
select pg_temp.wcircle(4, date '2026-12-21', date '2026-12-22');
update public.circles set deleted_at = now() where id = pg_temp.wk(4);
select is((select count(*) from private.get_waiting_circles_core(pg_temp.wu(2), timestamptz '2026-12-21 14:34:34+00') where circle_id = pg_temp.wk(4)), 0::bigint, '11 a deleted circle is not reported');

-- the client entry point: own rows only, closed to anon, read-only
select ok(has_function_privilege('authenticated', 'public.get_waiting_circles()', 'execute') and not has_function_privilege('anon', 'public.get_waiting_circles()', 'execute')
          and not has_function_privilege('anon', 'private.api_get_waiting_circles()', 'execute') and not has_function_privilege('authenticated', 'private.get_waiting_circles_core(uuid,timestamptz)', 'execute')
          and not has_function_privilege('service_role', 'private.get_waiting_circles_core(uuid,timestamptz)', 'execute'), '12 callable only through the authenticated wrapper; the core takes a user id and is closed to every API role');
select ok((select bool_and(p.prosecdef is false or (p.proowner = 'postgres'::regrole and p.proconfig @> array['search_path=""'])) from pg_proc p where p.oid in ('public.get_waiting_circles()'::regprocedure, 'private.api_get_waiting_circles()'::regprocedure, 'private.get_waiting_circles_core(uuid,timestamptz)'::regprocedure)), '13 definer functions are owned by postgres with an empty search_path');
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', pg_temp.wu(2), 'role', 'authenticated')::text, true);
select ok((select count(*) from public.get_waiting_circles()) >= 0, '14 the wrapper runs as the signed-in member');

select * from finish();
rollback;
