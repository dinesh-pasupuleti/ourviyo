-- Simultaneous circle-wide reveal at 06:00: one reveal instant for every member of a circle, taken from the zone whose window closes last
-- (frozen zones, DST-aware); a same-day joiner moves it before release; revealed rows are never touched. Synthetic data, rolled back.
begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
do $lock$ begin perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('ourviyo_scheduler_tick')); end $lock$;
select plan(40);

update public.app_config set active_day_start = '06:00', max_circle_members = 20, max_circles_per_user = 5;
create function pg_temp.su(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000450' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.sk(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000451' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.suser(n int, tz text) returns void language plpgsql as $f$
begin
  insert into auth.users (id, email, raw_user_meta_data) values (pg_temp.su(n), 'sr-' || n || '@example.invalid', json_build_object('timezone', tz)::jsonb);
  update public.profiles set onboarded_at = now(), age_confirmed_at = now(), timezone = tz where id = pg_temp.su(n);
end $f$;
-- circle k, owner = the first listed user; every listed user is a member from the story date; frozen at p_at
create function pg_temp.scircle(k int, p_at timestamptz, members int[], p_limit int default 4) returns void language plpgsql as $f$
declare d date := private.local_date_for((select timezone from public.profiles where id = pg_temp.su(members[1])), p_at); u int;
begin
  insert into public.circles (id, name, owner_id, current_photo_limit, frozen_through_date) values (pg_temp.sk(k), 'sr' || k, pg_temp.su(members[1]), p_limit, d - 1);
  insert into public.circle_photo_limits (circle_id, effective_from_date, photo_limit, set_by) values (pg_temp.sk(k), d - 1, p_limit, pg_temp.su(members[1]));
  foreach u in array members loop
    insert into public.circle_memberships (circle_id, user_id, role, first_eligible_date) values (pg_temp.sk(k), pg_temp.su(u), case when u = members[1] then 'owner' else 'member' end, d);
  end loop;
  perform private.ensure_frozen_as_of(pg_temp.sk(k), p_at);
end $f$;
create function pg_temp.rev(k int, u int) returns timestamptz language sql as $$
  select r.reveal_at from public.story_member_reveals r join public.daily_stories s on s.id = r.story_id where s.circle_id = pg_temp.sk(k) and r.user_id = pg_temp.su(u) order by s.local_date limit 1 $$;
create function pg_temp.distinct_reveals(k int) returns bigint language sql as $$
  select count(distinct r.reveal_at) from public.story_member_reveals r join public.daily_stories s on s.id = r.story_id where s.circle_id = pg_temp.sk(k) $$;

select pg_temp.suser(1, 'Asia/Kolkata'); select pg_temp.suser(2, 'America/New_York'); select pg_temp.suser(3, 'America/Chicago'); select pg_temp.suser(4, 'America/Los_Angeles');
select pg_temp.suser(5, 'Asia/Kolkata'); select pg_temp.suser(6, 'America/New_York'); select pg_temp.suser(7, 'America/Chicago');

select is((select reveal_local_time from public.app_config), time '06:00', '1 the reveal time is 06:00 for every circle');

-- circle 1: India, New York, Chicago, California on 21 December. The last window to close is California (00:00 PST = 08:00 UTC).
select pg_temp.scircle(1, timestamptz '2026-12-21 14:00:00+00', array[1, 2, 3, 4]);
select is((select finalize_after from public.daily_stories where circle_id = pg_temp.sk(1)), timestamptz '2026-12-22 08:00:00+00', '2 the story closes when California''s window closes');
select is(pg_temp.distinct_reveals(1), 1::bigint, '3 ONE reveal instant for the whole circle');
select is(pg_temp.rev(1, 4), timestamptz '2026-12-22 14:00:00+00', '4 it is 06:00 in California (the zone that closes last), after the close');
select is(pg_temp.rev(1, 1), pg_temp.rev(1, 4), '5 India gets exactly the same instant ...');
select is(to_char(pg_temp.rev(1, 1) at time zone 'Asia/Kolkata', 'DD HH24:MI'), '22 19:30', '6 ... which is 19:30 on the Kolkata clock (shown to that viewer in their own zone)');
select is(to_char(pg_temp.rev(1, 2) at time zone 'America/New_York', 'DD HH24:MI') || ' ' || to_char(pg_temp.rev(1, 3) at time zone 'America/Chicago', 'DD HH24:MI'), '22 09:00 22 08:00', '7 New York 09:00 and Chicago 08:00, the same instant');
select ok((select min(reveal_at) > max(finalize_after) - interval '1 second' from public.story_member_reveals r join public.daily_stories s on s.id = r.story_id where s.circle_id = pg_temp.sk(1)), '8 never before the story closes');
select is((select count(*) from public.story_member_reveals r join public.daily_stories s on s.id = r.story_id where s.circle_id = pg_temp.sk(1)), 4::bigint, '9 one row per member (the notification schedule has one entry each)');
select is((select count(*) from public.story_member_reveals r join public.daily_stories s on s.id = r.story_id where s.circle_id = pg_temp.sk(1) and r.notify_status = 'pending' and r.notified_at is null), 4::bigint, '10 every member is scheduled, nobody has been notified');

-- circle 2: single time zone (India only): 06:00 IST after the midnight close
select pg_temp.scircle(2, timestamptz '2026-12-21 14:00:00+00', array[5]);
select is(pg_temp.rev(2, 5), timestamptz '2026-12-22 00:30:00+00', '11 a single-zone circle: 06:00 IST the next morning');
-- circle 3: New York and Chicago only: Chicago closes last
select pg_temp.scircle(3, timestamptz '2026-12-21 17:00:00+00', array[2, 3]);
select is(pg_temp.rev(3, 2) || '', (timestamptz '2026-12-22 12:00:00+00') || '', '12 Eastern + Central: 06:00 Chicago = 07:00 New York, for both');
select is(pg_temp.distinct_reveals(3), 1::bigint, '13 one instant');

-- DST: the story of Saturday 13 March 2027 ends at California midnight (still PST); the clocks jump at 02:00, so 06:00 is PDT = 13:00 UTC, not 14:00
select pg_temp.scircle(4, timestamptz '2027-03-13 14:00:00+00', array[1, 2, 4]);
select is((select finalize_after from public.daily_stories where circle_id = pg_temp.sk(4)), timestamptz '2027-03-14 08:00:00+00', '14 spring-forward story closes at 00:00 PST');
select is(pg_temp.rev(4, 1), timestamptz '2027-03-14 13:00:00+00', '15 the reveal is 06:00 PDT (13:00 UTC): the zone''s own clock after the change');
select is(pg_temp.distinct_reveals(4), 1::bigint, '16 still one instant for everyone');
-- fall-back: Saturday 6 November 2027, California midnight is still PDT (07:00 UTC) and 06:00 on the next morning is PST = 14:00 UTC
select pg_temp.scircle(5, timestamptz '2027-11-06 14:00:00+00', array[1, 4]);
select is(pg_temp.rev(5, 1), timestamptz '2027-11-07 14:00:00+00', '17 fall-back story: 06:00 PST = 14:00 UTC');

-- same-day joiner: circle 6 starts with India only (close 18:30 UTC, reveal 00:30 UTC next day); a California member joins and extends the close
select pg_temp.scircle(6, timestamptz '2026-12-21 14:00:00+00', array[1]);
select is(pg_temp.rev(6, 1), timestamptz '2026-12-22 00:30:00+00', '18 before the join: 06:00 IST');
insert into public.circle_memberships (circle_id, user_id, role, first_eligible_date) values (pg_temp.sk(6), pg_temp.su(4), 'member', private.next_unfrozen_date(pg_temp.sk(6)));
select is(private.admit_member_to_open_days(pg_temp.sk(6), pg_temp.su(4), timestamptz '2026-12-21 14:38:14+00'), date '2026-12-21', '19 the California joiner is admitted to the open day');
select is(pg_temp.rev(6, 1), timestamptz '2026-12-22 14:00:00+00', '20 the extended close moves the OWNER''s reveal too, before anything is released');
select is(pg_temp.rev(6, 4), timestamptz '2026-12-22 14:00:00+00', '21 and the joiner gets the same instant');
select is(pg_temp.distinct_reveals(6), 1::bigint, '22 one instant after the join');
-- a joiner whose window closes BEFORE the existing close changes nothing
insert into public.circle_memberships (circle_id, user_id, role, first_eligible_date) values (pg_temp.sk(6), pg_temp.su(6), 'member', private.next_unfrozen_date(pg_temp.sk(6)));
select private.admit_member_to_open_days(pg_temp.sk(6), pg_temp.su(6), timestamptz '2026-12-21 14:40:00+00');
select is((select count(*) from public.story_member_reveals r join public.daily_stories s on s.id = r.story_id where s.circle_id = pg_temp.sk(6) and r.reveal_at = timestamptz '2026-12-22 14:00:00+00'), 3::bigint, '23 an earlier-closing joiner joins the same instant; nothing moves');
select is(private.admit_member_to_open_days(pg_temp.sk(6), pg_temp.su(6), timestamptz '2026-12-21 14:41:00+00'), null::date, '24 admitting the same member again does nothing (no duplicate rows)');
select is((select count(*) from public.story_member_reveals r join public.daily_stories s on s.id = r.story_id where s.circle_id = pg_temp.sk(6)), 3::bigint, '25 still one row per member');

-- never hide what has been revealed: a row that is already notified is not moved when the close later moves out
select pg_temp.scircle(7, timestamptz '2026-12-21 14:00:00+00', array[1]);
update public.story_member_reveals r set reveal_at = timestamptz '2026-12-21 12:00:00+00', notify_status = 'sent', notified_at = timestamptz '2026-12-21 12:00:05+00' from public.daily_stories s where s.id = r.story_id and s.circle_id = pg_temp.sk(7);
insert into public.circle_memberships (circle_id, user_id, role, first_eligible_date) values (pg_temp.sk(7), pg_temp.su(4), 'member', private.next_unfrozen_date(pg_temp.sk(7)));
select private.admit_member_to_open_days(pg_temp.sk(7), pg_temp.su(4), timestamptz '2026-12-21 14:38:14+00');
select is(pg_temp.rev(7, 1), timestamptz '2026-12-21 12:00:00+00', '26 a row that has already been notified keeps its time (nothing already shown is hidden again)');

-- privileges: the helper is not callable by any client role
select ok(not has_function_privilege('authenticated', 'private.shared_reveal_at(uuid)', 'execute') and not has_function_privilege('anon', 'private.shared_reveal_at(uuid)', 'execute')
          and not has_function_privilege('service_role', 'private.shared_reveal_at(uuid)', 'execute'), '27 shared_reveal_at is not executable by client or service roles');
select is((select pg_get_userbyid(p.proowner) from pg_proc p where p.oid = 'private.shared_reveal_at(uuid)'::regprocedure), 'postgres', '28 owned by postgres');
select is((select (p.proconfig)[1] from pg_proc p where p.oid = 'private.shared_reveal_at(uuid)'::regprocedure), 'search_path=""', '29 fixed empty search_path');

-- the two orders of a same-day join and finalization (the real two-session race is scripts/concurrency s_join_vs_finalize_reveal; the locks make
-- every outcome one of these two orders). JOIN FIRST: finalization with the OLD close is not due, and the extended close finalizes later with one instant.
select pg_temp.scircle(8, timestamptz '2026-12-21 14:00:00+00', array[1]);
insert into public.circle_memberships (circle_id, user_id, role, first_eligible_date) values (pg_temp.sk(8), pg_temp.su(4), 'member', private.next_unfrozen_date(pg_temp.sk(8)));
select private.admit_member_to_open_days(pg_temp.sk(8), pg_temp.su(4), timestamptz '2026-12-21 14:38:14+00');
select is(private.finalize_story_core((select id from public.daily_stories where circle_id = pg_temp.sk(8)), timestamptz '2026-12-21 18:31:00+00'), 'not_due', '30 join first: finalizing at the OLD close is not due (the joiner''s window is still open)');
select is(private.finalize_story_core((select id from public.daily_stories where circle_id = pg_temp.sk(8)), timestamptz '2026-12-22 08:01:00+00'), 'empty', '31 join first: it finalizes after the extended close');
select is(pg_temp.distinct_reveals(8), 1::bigint, '32 join first: ONE reveal instant for the circle');
select is((select count(*) from public.story_member_reveals r join public.daily_stories s on s.id = r.story_id where s.circle_id = pg_temp.sk(8)), 2::bigint, '33 join first: one row per member, no duplicates');
select is(pg_temp.rev(8, 1), timestamptz '2026-12-22 14:00:00+00', '34 join first: the owner''s reveal is the extended one');
-- FINALIZE FIRST: the story is finalized before the join; the joiner is not admitted to it and nobody''s reveal moves.
select pg_temp.scircle(9, timestamptz '2026-12-21 14:00:00+00', array[1]);
insert into public.circle_memberships (circle_id, user_id, role, first_eligible_date) values (pg_temp.sk(9), pg_temp.su(4), 'member', private.next_unfrozen_date(pg_temp.sk(9)));
select is(private.finalize_story_core((select id from public.daily_stories where circle_id = pg_temp.sk(9)), timestamptz '2026-12-21 18:31:00+00'), 'empty', '35 finalize first: finalized at the original close');
select is(private.admit_member_to_open_days(pg_temp.sk(9), pg_temp.su(4), timestamptz '2026-12-21 18:32:00+00'), null::date, '36 finalize first: the late joiner is not admitted to the finalized day');
select is(pg_temp.rev(9, 1), timestamptz '2026-12-22 00:30:00+00', '37 finalize first: the owner''s reveal did not move');
select is((select count(*) from public.story_member_reveals r join public.daily_stories s on s.id = r.story_id where s.circle_id = pg_temp.sk(9)), 1::bigint, '38 finalize first: the joiner has no row in the finalized story');
select is((select count(*) from public.member_day_windows w join public.daily_stories s on s.id = w.story_id where s.circle_id = pg_temp.sk(9) and w.user_id = pg_temp.su(4)), 0::bigint, '39 finalize first: and no window');
select is((select finalize_after from public.daily_stories where circle_id = pg_temp.sk(9)), timestamptz '2026-12-21 18:30:00+00', '40 finalize first: the closed story''s close was not moved');

select * from finish();
rollback;
