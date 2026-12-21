-- Late joiners take part immediately: same-day joining, other time zones, expired sections, finalized stories, rejoining, privileges and the
-- real redeem path. Every instant is explicit except the redeem test. Synthetic data, rolled back.
begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
do $lock$ begin perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('ourviyo_scheduler_tick')); end $lock$;
select plan(32);

update public.app_config set active_day_start = '06:00', max_circle_members = 20, max_circles_per_user = 5;
create function pg_temp.lu(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000430' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.lk(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000431' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.lr(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000432' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.luser(n int, tz text) returns void language plpgsql as $f$
begin
  insert into auth.users (id, email, raw_user_meta_data) values (pg_temp.lu(n), 'lj-' || n || '@example.invalid', json_build_object('timezone', tz)::jsonb);
  update public.profiles set onboarded_at = now(), age_confirmed_at = now(), timezone = tz where id = pg_temp.lu(n);
end $f$;
-- circle k: owner = user 1, frozen at p_at (so the owner's local date is the story date), photo limit 4
create function pg_temp.lcircle(k int, p_at timestamptz, p_limit int default 4) returns void language plpgsql as $f$
declare d date := private.local_date_for((select timezone from public.profiles where id = pg_temp.lu(1)), p_at);
begin
  insert into public.circles (id, name, owner_id, current_photo_limit, frozen_through_date) values (pg_temp.lk(k), 'lj' || k, pg_temp.lu(1), p_limit, d - 1);
  insert into public.circle_photo_limits (circle_id, effective_from_date, photo_limit, set_by) values (pg_temp.lk(k), d - 1, p_limit, pg_temp.lu(1));
  insert into public.circle_memberships (circle_id, user_id, role, first_eligible_date) values (pg_temp.lk(k), pg_temp.lu(1), 'owner', d);
  perform private.ensure_frozen_as_of(pg_temp.lk(k), p_at);
end $f$;
create function pg_temp.ljoin(k int, u int) returns void language plpgsql as $f$
begin
  insert into public.circle_memberships (circle_id, user_id, role, first_eligible_date) values (pg_temp.lk(k), pg_temp.lu(u), 'member', private.next_unfrozen_date(pg_temp.lk(k)));
end $f$;

select pg_temp.luser(1, 'Asia/Kolkata'); select pg_temp.luser(2, 'America/New_York'); select pg_temp.luser(3, 'America/Los_Angeles');
select pg_temp.luser(4, 'Pacific/Auckland'); select pg_temp.luser(5, 'Asia/Kolkata'); select pg_temp.luser(6, 'UTC'); select pg_temp.luser(7, 'America/New_York');

-- circle 1 is frozen on the evening of 21 December in Kolkata (19:30 IST); the story closes at 00:00 IST = 18:30 UTC
select pg_temp.lcircle(1, timestamptz '2026-12-21 14:00:00+00');
select is((select finalize_after from public.daily_stories where circle_id = pg_temp.lk(1)), timestamptz '2026-12-21 18:30:00+00', '1 the existing story closes at 18:30 UTC');
select pg_temp.ljoin(1, 2);
select is((select first_eligible_date from public.circle_memberships where circle_id = pg_temp.lk(1) and user_id = pg_temp.lu(2)), date '2026-12-22', '2 before the change a joiner starts on the next unfrozen date');
select is(private.admit_member_to_open_days(pg_temp.lk(1), pg_temp.lu(2), timestamptz '2026-12-21 14:38:14+00'), date '2026-12-21', '3 a New York joiner is admitted to the open day');
select is((select first_eligible_date from public.circle_memberships where circle_id = pg_temp.lk(1) and user_id = pg_temp.lu(2)), date '2026-12-21', '4 first eligible date is that day');
select is((select opens_at || ' ' || closes_at from public.member_day_windows w join public.daily_stories s on s.id = w.story_id where s.circle_id = pg_temp.lk(1) and w.user_id = pg_temp.lu(2)),
          '2026-12-21 05:00:00+00 2026-12-21 18:30:00+00', '5 own window: New York midnight, capped at the existing close');
select is((select active_opens_at from public.member_day_windows w join public.daily_stories s on s.id = w.story_id where s.circle_id = pg_temp.lk(1) and w.user_id = pg_temp.lu(2)),
          timestamptz '2026-12-21 11:00:00+00', '6 the active period starts at 06:00 New York');
select is((select finalize_after from public.daily_stories where circle_id = pg_temp.lk(1)), timestamptz '2026-12-21 18:30:00+00', '7 the deadline did not move');
select is((select closes_at from public.member_day_windows w join public.daily_stories s on s.id = w.story_id where s.circle_id = pg_temp.lk(1) and w.user_id = pg_temp.lu(1)),
          timestamptz '2026-12-21 18:30:00+00', '8 the owner window is untouched');
select is((select reveal_at from public.story_member_reveals r join public.daily_stories s on s.id = r.story_id where s.circle_id = pg_temp.lk(1) and r.user_id = pg_temp.lu(2)),
          timestamptz '2026-12-22 13:00:00+00', '9 reveal: the first 08:00 New York after the close, never earlier');
select ok((select min(r.send_at) > timestamptz '2026-12-21 14:38:14+00' and count(*) >= 1 from public.capture_reminders r join public.daily_stories s on s.id = r.story_id
            where s.circle_id = pg_temp.lk(1) and r.user_id = pg_temp.lu(2)), '10 reminders exist only for sections that are still ahead');
select is((select count(*) from public.capture_reminders r join public.daily_stories s on s.id = r.story_id where s.circle_id = pg_temp.lk(1) and r.user_id = pg_temp.lu(2)),
          (select count(*) from private.section_effective(timestamptz '2026-12-21 11:00:00+00', timestamptz '2026-12-21 05:00:00+00', timestamptz '2026-12-21 18:30:00+00', 4) e
            where e.ends_at - interval '30 minutes' > timestamptz '2026-12-21 14:38:14+00' and e.ends_at - interval '30 minutes' >= e.starts_at)
          , '11 the number of reminders equals the sections still ahead');

-- sections are equal slices of [11:00, 18:30): 11:00-12:52:30, 12:52:30-14:45, 14:45-16:37:30, 16:37:30-18:30
select is((select count(*) from private.begin_submission_core(pg_temp.lu(2), timestamptz '2026-12-21 14:38:14+00', pg_temp.lk(1), pg_temp.lr(1), null, 'camera', '2026-12-21 09:38:14', -300)), 1::bigint, '12 the joiner can start a photo now');
select is((select section from public.daily_posts p join public.daily_stories s on s.id = p.story_id where s.circle_id = pg_temp.lk(1) and p.user_id = pg_temp.lu(2)), 2::smallint, '13 it lands in the CURRENT section (2); earlier sections stay expired');
select throws_ok($$select * from private.begin_submission_core(pg_temp.lu(2), timestamptz '2026-12-21 18:30:00+00', pg_temp.lk(1), pg_temp.lr(2), null, 'camera', '2026-12-21 13:30:00', -300)$$,
                 'P0001', 'no_open_window', '14 nothing is accepted from the story close on');

-- Los Angeles: behind everyone; window 08:00-18:30 UTC, active from 14:00 UTC
select pg_temp.ljoin(1, 3);
select is(private.admit_member_to_open_days(pg_temp.lk(1), pg_temp.lu(3), timestamptz '2026-12-21 14:38:14+00'), date '2026-12-21', '15 a Los Angeles joiner is admitted too');
select is((select count(*) from private.begin_submission_core(pg_temp.lu(3), timestamptz '2026-12-21 14:38:14+00', pg_temp.lk(1), pg_temp.lr(3), null, 'camera', '2026-12-21 06:38:14', -480)), 1::bigint, '16 and can take a photo in their first section');

-- Auckland: already on 22 December, no story for it yet: nothing to admit; the normal freeze takes them in on their own date
select pg_temp.ljoin(1, 4);
select is(private.admit_member_to_open_days(pg_temp.lk(1), pg_temp.lu(4), timestamptz '2026-12-21 14:38:14+00'), null::date, '17 a member whose own date has no frozen story yet is not admitted early');
select is((select first_eligible_date from public.circle_memberships where circle_id = pg_temp.lk(1) and user_id = pg_temp.lu(4)), date '2026-12-22', '18 and keeps the next unfrozen date');
select private.ensure_frozen_as_of(pg_temp.lk(1), timestamptz '2026-12-21 14:38:14+00');
select is((select count(*) from public.member_day_windows w join public.daily_stories s on s.id = w.story_id where s.circle_id = pg_temp.lk(1) and s.local_date = date '2026-12-22' and w.user_id = pg_temp.lu(4)), 1::bigint, '19 the regular freeze gives them their own window for 22 December');

-- a finalized (or past-close) story is never reopened
select pg_temp.lcircle(2, timestamptz '2026-12-21 14:00:00+00');
select pg_temp.ljoin(2, 2);
select is(private.admit_member_to_open_days(pg_temp.lk(2), pg_temp.lu(2), timestamptz '2026-12-21 18:30:00+00'), null::date, '20 at the close instant nothing is admitted');
select is(private.admit_member_to_open_days(pg_temp.lk(2), pg_temp.lu(2), timestamptz '2026-12-21 20:00:00+00'), null::date, '21 after the close nothing is admitted');
update public.daily_stories set status = 'finalized', finalized_at = now(), finalize_after = timestamptz '2026-12-21 23:00:00+00' where circle_id = pg_temp.lk(2);
select is(private.admit_member_to_open_days(pg_temp.lk(2), pg_temp.lu(2), timestamptz '2026-12-21 14:38:14+00'), null::date, '22 a finalized story is never reopened, even before its time');
select is((select count(*) from public.member_day_windows w join public.daily_stories s on s.id = w.story_id where s.circle_id = pg_temp.lk(2) and w.user_id = pg_temp.lu(2)), 0::bigint, '23 no window was created');
select is((select first_eligible_date from public.circle_memberships where circle_id = pg_temp.lk(2) and user_id = pg_temp.lu(2)), date '2026-12-22', '24 the member waits for the next day, as before');

-- someone who already has a window row for the day (left and came back) is not restored
select pg_temp.lcircle(3, timestamptz '2026-12-21 14:00:00+00');
select pg_temp.ljoin(3, 5);
insert into public.member_day_windows (story_id, user_id, tz, has_window, opens_at, closes_at, active_opens_at)
  select id, pg_temp.lu(5), 'Asia/Kolkata', true, timestamptz '2026-12-20 18:30:00+00', timestamptz '2026-12-21 18:30:00+00', timestamptz '2026-12-21 00:30:00+00' from public.daily_stories where circle_id = pg_temp.lk(3);
select is(private.admit_member_to_open_days(pg_temp.lk(3), pg_temp.lu(5), timestamptz '2026-12-21 14:38:14+00'), null::date, '25 an earlier period is not restored');

-- existing memberships and a former member are not touched
select is(private.admit_member_to_open_days(pg_temp.lk(3), pg_temp.lu(1), timestamptz '2026-12-21 14:38:14+00'), null::date, '26 an existing member with a window is left alone');
update public.circle_memberships set left_at = now(), left_reason = 'left' where circle_id = pg_temp.lk(3) and user_id = pg_temp.lu(5);
select is(private.admit_member_to_open_days(pg_temp.lk(3), pg_temp.lu(5), timestamptz '2026-12-21 14:38:14+00'), null::date, '27 a former member is not admitted');

-- privileges: no client role can call it, and it is a definer owned by postgres with an empty search_path
select ok(not has_function_privilege('anon', 'private.admit_member_to_open_days(uuid,uuid,timestamptz)', 'execute')
          and not has_function_privilege('authenticated', 'private.admit_member_to_open_days(uuid,uuid,timestamptz)', 'execute')
          and not has_function_privilege('service_role', 'private.admit_member_to_open_days(uuid,uuid,timestamptz)', 'execute'), '28 no client role can call the admission function');
select ok((select p.prosecdef and p.proowner = 'postgres'::regrole and p.proconfig @> array['search_path=""'] from pg_proc p where p.oid = 'private.admit_member_to_open_days(uuid,uuid,timestamptz)'::regprocedure), '29 definer, owned by postgres, empty search_path');

-- the real join path (server clock): redeeming an invite admits the joiner at once
select pg_temp.lcircle(4, pg_catalog.clock_timestamp());
update public.profiles set timezone = 'UTC' where id = pg_temp.lu(1);
delete from public.member_day_windows where story_id in (select id from public.daily_stories where circle_id = pg_temp.lk(4));
delete from public.story_member_reveals where story_id in (select id from public.daily_stories where circle_id = pg_temp.lk(4));
delete from public.capture_reminders where story_id in (select id from public.daily_stories where circle_id = pg_temp.lk(4));
delete from public.daily_stories where circle_id = pg_temp.lk(4);
update public.circles set frozen_through_date = private.local_date_for('UTC', pg_catalog.clock_timestamp()) - 1 where id = pg_temp.lk(4);
update public.circle_memberships set first_eligible_date = private.local_date_for('UTC', pg_catalog.clock_timestamp()) where circle_id = pg_temp.lk(4) and user_id = pg_temp.lu(1);
select private.ensure_frozen(pg_temp.lk(4));
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', pg_temp.lu(1), 'role', 'authenticated')::text, true);
create temp table lj_code as select public.create_invite(pg_temp.lk(4)) as code;
grant all on lj_code to public;
select set_config('request.jwt.claims', json_build_object('sub', pg_temp.lu(7), 'role', 'authenticated')::text, true);
select is((select status from public.redeem_invite((select code from lj_code))), 'ok', '30 a friend redeems the invite');
reset role;
set local role postgres;
select is((select count(*) from public.member_day_windows w join public.daily_stories s on s.id = w.story_id where s.circle_id = pg_temp.lk(4) and w.user_id = pg_temp.lu(7)), 1::bigint, '31 and already has a window in the open day (no waiting)');
select ok((select m.first_eligible_date <= private.local_date_for('UTC', pg_catalog.clock_timestamp()) from public.circle_memberships m where m.circle_id = pg_temp.lk(4) and m.user_id = pg_temp.lu(7)), '32 first eligible date is not later than today');

select * from finish();
rollback;
