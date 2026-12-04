-- Migration 20: begin_submission section expectation (reject only) and server_now on the section read RPCs. Instants are explicit
-- (p_as_of) except in the public-RPC block, which uses the real clock on a window shifted around it. Synthetic data, rolled back.
-- Not expressible in one transaction: that server_now is read after a lock WAIT (scripts/concurrency territory).
begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;

select plan(77);

-- shared committed state must not leak in (a concurrency run changes app_config temporarily): pin what these tests depend on, transaction-locally
update public.app_config set max_circle_members = 20, max_circles_per_user = 5, pending_upload_ttl_minutes = 30, reminder_lead_minutes = 30, active_day_start = '06:00';
select is((select (max_circle_members, max_circles_per_user, pending_upload_ttl_minutes, reminder_lead_minutes, active_day_start)::text from public.app_config), '(20,5,30,30,06:00:00)',
          'P1 precondition: app_config is pinned for this file');

create function pg_temp.zl_u(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000260' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.zl_k(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000261' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.zl_r(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-9260-' || lpad(to_hex(n), 12, '0'))::uuid $$;
create function pg_temp.zl_as(n int, p_sql text) returns text language plpgsql as $f$
declare r text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', pg_temp.zl_u(n)::text, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    execute p_sql into r;
    perform set_config('role', 'postgres', true);
    return coalesce(r, 'null');
  exception when others then
    perform set_config('role', 'postgres', true);
    if sqlstate in ('55P03', '57014', '40P01', '40001') then raise; end if;     -- lock timeouts, cancels, deadlocks and serialization failures are never swallowed
    return 'ERR ' || sqlstate || ' ' || sqlerrm;
  end;
end $f$;
-- migration 21: a strict camera begin needs a capture time. Unless a test passes one, a camera call declares a capture at p_asof
-- (UTC, offset 0); an idempotent RETRY of a camera request must pass the ORIGINAL instant explicitly.
create function pg_temp.zl_at(t timestamptz) returns text language sql stable as $$ select to_char(t at time zone 'UTC', 'YYYY-MM-DD HH24:MI:SS.US') $$;
-- begin with an expectation: 'post|status|section' or the error. A raised error rolls back everything the call did (as a real request does).
create function pg_temp.zl_b(p_u int, p_req int, p_asof timestamptz, p_circle int, p_sec int default null, p_date date default null,
                             p_src text default 'camera', p_local text default null, p_off int default null, p_rep uuid default null) returns text language plpgsql as $f$
declare v_id uuid; v_status text;
begin
  if p_src = 'camera' and p_local is null then p_local := pg_temp.zl_at(p_asof); p_off := 0; end if;
  select r.post_id, r.status into v_id, v_status
    from private.begin_submission_core(pg_temp.zl_u(p_u), p_asof, pg_temp.zl_k(p_circle), pg_temp.zl_r(p_req), p_rep, p_src, p_local, p_off, p_sec::smallint, p_date) r;
  return v_id::text || '|' || v_status || '|' || coalesce((select d.section::text from public.daily_posts d where d.id = v_id), '-');
exception when others then
  if sqlstate in ('55P03', '57014', '40P01', '40001') then raise; end if;
  return 'ERR ' || sqlstate || ' ' || sqlerrm;
end $f$;
-- the call shape without expectation arguments (since migration 21 a strict camera begin still passes its capture time)
create function pg_temp.zl_old(p_u int, p_req int, p_asof timestamptz, p_circle int) returns text language plpgsql as $f$
declare v_id uuid; v_status text;
begin
  select r.post_id, r.status into v_id, v_status
    from private.begin_submission_core(pg_temp.zl_u(p_u), p_asof, pg_temp.zl_k(p_circle), pg_temp.zl_r(p_req), null, 'camera', pg_temp.zl_at(p_asof), 0) r;
  return v_id::text || '|' || v_status || '|' || coalesce((select d.section::text from public.daily_posts d where d.id = v_id), '-');
exception when others then
  if sqlstate in ('55P03', '57014', '40P01', '40001') then raise; end if;
  return 'ERR ' || sqlstate || ' ' || sqlerrm;
end $f$;
create function pg_temp.zl_post(p_text text) returns uuid language sql immutable as $$ select split_part(p_text, '|', 1)::uuid $$;
create function pg_temp.zl_tail(p_text text) returns text language sql immutable as $$ select case when p_text like 'ERR%' then p_text else substr(p_text, strpos(p_text, '|') + 1) end $$;
-- every column of every post of a user: equal snapshots mean nothing was created or modified
create function pg_temp.zl_snap(p_u int) returns text language sql as $$
  select count(*)::text || ':' || coalesce(md5(string_agg(to_jsonb(d)::text, ',' order by d.id)), '-') from public.daily_posts d where d.user_id = pg_temp.zl_u(p_u) $$;
create function pg_temp.zl_clear(p_u int) returns void language sql as $$ delete from public.daily_posts where user_id = pg_temp.zl_u(p_u) $$;
create function pg_temp.zl_ready(p_u int, p_req int, p_begin timestamptz, p_commit timestamptz, p_circle int) returns uuid language plpgsql as $f$
declare v_id uuid;
begin
  v_id := pg_temp.zl_post(pg_temp.zl_b(p_u, p_req, p_begin, p_circle));
  insert into storage.objects (bucket_id, name) select 'photos', display_path from public.daily_posts where id = v_id
    union all select 'photos', thumb_path from public.daily_posts where id = v_id;
  perform private.commit_submission_core(pg_temp.zl_u(p_u), p_commit, v_id, 1080, 1440, null);
  return v_id;
end $f$;

-- users: 1..10 and 13, 15 UTC; 11 has no circle; 12 joins circle 1 from the NEXT day; 14 uses the real clock
insert into auth.users (id, email, raw_user_meta_data)
  select pg_temp.zl_u(g), 'zl-' || g || '@example.invalid', '{"timezone":"UTC"}'::jsonb from generate_series(1, 15) g;
update public.profiles set onboarded_at = now(), age_confirmed_at = now() where onboarded_at is null;
create function pg_temp.zl_circle(p_n int, p_date date, p_at timestamptz, p_users int[], p_limit int default 4) returns void language plpgsql as $f$
declare u int;
begin
  insert into public.circles (id, name, owner_id, current_photo_limit, frozen_through_date) values (pg_temp.zl_k(p_n), 'zl' || p_n, pg_temp.zl_u(p_users[1]), p_limit, p_date - 1);
  insert into public.circle_photo_limits (circle_id, effective_from_date, photo_limit, set_by) values (pg_temp.zl_k(p_n), p_date - 1, p_limit, pg_temp.zl_u(p_users[1]));
  foreach u in array p_users loop
    insert into public.circle_memberships (circle_id, user_id, role, first_eligible_date)
      values (pg_temp.zl_k(p_n), pg_temp.zl_u(u), case when u = p_users[1] then 'owner' else 'member' end, p_date);
  end loop;
  perform private.ensure_frozen_as_of(pg_temp.zl_k(p_n), p_at);
end $f$;
select pg_temp.zl_circle(1, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[1, 2, 3, 4, 5, 6, 7, 8]);      -- N=4, strict
select pg_temp.zl_circle(2, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[9]);                           -- switched to legacy below
select pg_temp.zl_circle(4, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[13]);                          -- empty window below
select pg_temp.zl_circle(5, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[15]);                          -- due-freeze rollback
update public.member_day_windows set active_opens_at = null where story_id in (select id from public.daily_stories where circle_id = pg_temp.zl_k(2));
update public.member_day_windows set has_window = false, opens_at = closes_at, active_opens_at = null where story_id in (select id from public.daily_stories where circle_id = pg_temp.zl_k(4));
insert into public.circle_memberships (circle_id, user_id, role, first_eligible_date) values (pg_temp.zl_k(1), pg_temp.zl_u(12), 'member', date '2026-06-16');

-- ===== matching expectation ============================================================================================================
create temp table zl_a as select pg_temp.zl_b(1, 1, timestamptz '2026-06-15 12:00:00+00', 1, 2, date '2026-06-15') as v;
select is(pg_temp.zl_tail((select v from zl_a)), 'pending|2', '1 section and date matching the server clock: the post is created in section 2');
select pg_temp.zl_clear(1);
select is(pg_temp.zl_tail(pg_temp.zl_b(1, 2, timestamptz '2026-06-15 12:00:00+00', 1, 2, null)), 'pending|2', '2 a matching section alone is accepted');
select pg_temp.zl_clear(1);
select is(pg_temp.zl_tail(pg_temp.zl_b(1, 3, timestamptz '2026-06-15 12:00:00+00', 1, null, date '2026-06-15')), 'pending|2', '3 a matching date alone is accepted');
select pg_temp.zl_clear(1);

-- ===== null parameters behave exactly as before =========================================================================================
create temp table zl_n as select pg_temp.zl_old(1, 4, timestamptz '2026-06-15 12:00:00+00', 1) as v;
select is(pg_temp.zl_tail((select v from zl_n)), 'pending|2', '4 a call without expectation arguments still works (with a camera capture time since migration 21)');
select is(pg_temp.zl_b(1, 4, timestamptz '2026-06-15 12:01:00+00', 1, null, null, 'camera', '2026-06-15 12:00:00', 0), (select v from zl_n), '5 explicit nulls on a retry of it return the same post');
select is(pg_temp.zl_old(1, 5, timestamptz '2026-06-15 12:01:00+00', 1) || ' / ' || pg_temp.zl_b(1, 6, timestamptz '2026-06-15 12:01:00+00', 1),
          'ERR P0001 section_in_progress / ERR P0001 section_in_progress', '6 and the error of a second post is the same with and without the null arguments');

-- ===== mismatch: refused, nothing created ================================================================================================
select is(pg_temp.zl_b(2, 10, timestamptz '2026-06-15 12:00:00+00', 1, 1, null), 'ERR P0001 section_changed', '7 an earlier expected section is section_changed');
select is(pg_temp.zl_b(2, 11, timestamptz '2026-06-15 12:00:00+00', 1, 3, null), 'ERR P0001 section_changed', '8 a later expected section is section_changed (the client cannot move forward)');
select is(pg_temp.zl_b(2, 12, timestamptz '2026-06-15 12:00:00+00', 1, null, date '2026-06-14'), 'ERR P0001 section_changed', '9 yesterday as expected date is section_changed');
select is(pg_temp.zl_b(2, 13, timestamptz '2026-06-15 12:00:00+00', 1, null, date '2026-06-16'), 'ERR P0001 section_changed', '10 tomorrow as expected date is section_changed');
select is(pg_temp.zl_b(2, 14, timestamptz '2026-06-15 12:00:00+00', 1, 2, date '2026-06-14') || ' / ' || pg_temp.zl_b(2, 15, timestamptz '2026-06-15 12:00:00+00', 1, 1, date '2026-06-15'),
          'ERR P0001 section_changed / ERR P0001 section_changed', '11 both must match: right section with wrong date, and wrong section with right date');
select is(pg_temp.zl_snap(2), '0:-', '12 the refused calls left no row at all');
select is(pg_temp.zl_tail(pg_temp.zl_b(2, 10, timestamptz '2026-06-15 12:00:00+00', 1, 2, date '2026-06-15')), 'pending|2', '13 the refused request id is still unused and the section slot is free');
select is(pg_temp.zl_b(2, 16, timestamptz '2026-06-15 12:01:00+00', 1, 1, null) || ' / ' || pg_temp.zl_b(2, 17, timestamptz '2026-06-15 12:01:00+00', 1, 2, null),
          'ERR P0001 section_changed / ERR P0001 section_in_progress', '14 on an occupied section the wrong expectation reports section_changed, the right one the usual error');
-- a refused call does not even run request-time expiry
create temp table zl_st as select pg_temp.zl_b(3, 20, timestamptz '2026-06-15 06:00:00+00', 1) as v;
create temp table zl_st0 as select pg_temp.zl_snap(3) as s;
select is(pg_temp.zl_b(3, 21, timestamptz '2026-06-15 12:00:00+00', 1, 1, null), 'ERR P0001 section_changed', '15 refused while an expired pending post of section 1 is still unmarked');
select is(pg_temp.zl_snap(3) || ',' || (select status from public.daily_posts where id = pg_temp.zl_post((select v from zl_st))), (select s from zl_st0) || ',pending', '16 and that row is byte-for-byte unchanged');
-- a refused call does not even keep a due freeze
select is(pg_temp.zl_b(15, 22, timestamptz '2026-06-16 07:00:00+00', 5, 1, date '2026-06-15'), 'ERR P0001 section_changed', '17 a send that crossed into the next day is section_changed although section 1 matches');
select is((select count(*) from public.daily_stories where circle_id = pg_temp.zl_k(5))::text || ',' || pg_temp.zl_snap(15), '1,0:-', '18 nothing persisted: not even the story the call froze');
select is(pg_temp.zl_tail(pg_temp.zl_b(15, 22, timestamptz '2026-06-16 07:00:00+00', 5, 1, date '2026-06-16')), 'pending|1', '19 the matching date creates the post');

-- ===== churn bound: refusals do not count ================================================================================================
create function pg_temp.zl_burn(p_u int, p_req int) returns void language plpgsql as $f$
declare v_id uuid;
begin
  v_id := pg_temp.zl_post(pg_temp.zl_b(p_u, p_req, timestamptz '2026-06-15 12:00:00+00', 1, 2, date '2026-06-15'));
  perform private.delete_post_core(pg_temp.zl_u(p_u), timestamptz '2026-06-15 12:00:00+00', v_id, true);
end $f$;
select pg_temp.zl_burn(4, g) from generate_series(30, 33) g;
select is((select count(*)::text from generate_series(40, 47) g where pg_temp.zl_b(4, g, timestamptz '2026-06-15 12:00:00+00', 1, 1, null) = 'ERR P0001 section_changed'), '8', '20 eight refused calls with four of five attempts used');
select is((select count(*) from public.daily_posts where user_id = pg_temp.zl_u(4)), 4::bigint, '21 add no row');
select lives_ok($$select pg_temp.zl_burn(4, 34)$$, '22 the fifth attempt is still available');
select is(pg_temp.zl_b(4, 35, timestamptz '2026-06-15 12:00:00+00', 1, 2, null), 'ERR P0001 section_attempts_exhausted', '23 the sixth is refused by the churn bound as before');
select is(pg_temp.zl_b(4, 36, timestamptz '2026-06-15 12:00:00+00', 1, 1, null), 'ERR P0001 section_changed', '24 and a stale expectation at the bound still reports section_changed');

-- ===== gallery photos ====================================================================================================================
select is(pg_temp.zl_b(6, 50, timestamptz '2026-06-15 12:00:00+00', 1, 1, date '2026-06-15', 'library', '2026-06-15 09:00:00', 0), 'ERR P0001 section_changed',
          '25 a slow gallery send (captured and picked in section 1, arriving in section 2) reports section_changed, not capture_outside_section');
select is(pg_temp.zl_b(6, 51, timestamptz '2026-06-15 12:00:00+00', 1, 2, date '2026-06-15', 'library', '2026-06-15 09:00:00', 0), 'ERR P0001 capture_outside_section', '26 with a current expectation the capture rule applies unchanged (an expectation never widens eligibility)');
select is(pg_temp.zl_tail(pg_temp.zl_b(6, 52, timestamptz '2026-06-15 12:00:00+00', 1, 2, date '2026-06-15', 'library', '2026-06-15 11:00:00', 0)), 'pending|2', '27 and an eligible gallery photo with a matching expectation is accepted');

-- ===== range =============================================================================================================================
select is(pg_temp.zl_b(1, 60, timestamptz '2026-06-15 12:00:00+00', 1, 0, null) || ' / ' || pg_temp.zl_b(1, 61, timestamptz '2026-06-15 12:00:00+00', 1, 7, null) || ' / ' || pg_temp.zl_b(1, 62, timestamptz '2026-06-15 12:00:00+00', 1, -1, null),
          'ERR 22023 invalid_request / ERR 22023 invalid_request / ERR 22023 invalid_request', '28 an expected section outside 1..6 is invalid_request');
select is(pg_temp.zl_b(1, 4, timestamptz '2026-06-15 12:02:00+00', 1, 7, null) || ' / ' || pg_temp.zl_b(9, 63, timestamptz '2026-06-15 12:00:00+00', 2, 0, null),
          'ERR 22023 invalid_request / ERR 22023 invalid_request', '29 argument validation comes first: also on a retry and on a legacy window');
select is(pg_temp.zl_b(5, 64, timestamptz '2026-06-15 12:00:00+00', 1, 6, null), 'ERR P0001 section_changed', '30 a valid value that is not a section of this 4-section day is simply a mismatch');

-- ===== idempotent retry ==================================================================================================================
create temp table zl_i as select pg_temp.zl_b(5, 70, timestamptz '2026-06-15 12:00:00+00', 1, 2, date '2026-06-15') as v;
create temp table zl_i0 as select pg_temp.zl_snap(5) as s;
select is(pg_temp.zl_b(5, 70, timestamptz '2026-06-15 12:01:00+00', 1, null, null, 'camera', '2026-06-15 12:00:00', 0), (select v from zl_i), '31 a retry without expectation returns the same post');
select is(pg_temp.zl_b(5, 70, timestamptz '2026-06-15 12:01:00+00', 1, 2, date '2026-06-15', 'camera', '2026-06-15 12:00:00', 0), (select v from zl_i), '32 a retry with the matching expectation returns the same post');
select is(pg_temp.zl_b(5, 70, timestamptz '2026-06-15 12:01:00+00', 1, 3, null, 'camera', '2026-06-15 12:00:00', 0) || ' / ' || pg_temp.zl_b(5, 70, timestamptz '2026-06-15 12:01:00+00', 1, null, date '2026-06-16', 'camera', '2026-06-15 12:00:00', 0),
          'ERR P0001 section_changed / ERR P0001 section_changed', '33 a retry whose expectation contradicts the existing row (section, or date) is section_changed');
select is(pg_temp.zl_b(5, 70, timestamptz '2026-06-15 15:05:00+00', 1, 3, date '2026-06-15', 'camera', '2026-06-15 12:00:00', 0), 'ERR P0001 section_changed', '34 also after the boundary, even when the expectation equals the NOW active section');
select is(pg_temp.zl_snap(5), (select s from zl_i0), '35 and none of these touched the row (not even request-time expiry)');
select is(pg_temp.zl_b(5, 70, timestamptz '2026-06-15 15:05:00+00', 1, 2, date '2026-06-15', 'camera', '2026-06-15 12:00:00', 0), split_part((select v from zl_i), '|', 1) || '|expired|2',
          '36 after the boundary the original expectation gets the original post with its current status expired: the existing row is judged by its own section');
select is(pg_temp.zl_b(5, 70, timestamptz '2026-06-16 07:00:00+00', 1, 2, date '2026-06-15', 'camera', '2026-06-15 12:00:00', 0), split_part((select v from zl_i), '|', 1) || '|expired|2', '37 the same across midnight');
select is(pg_temp.zl_b(5, 70, timestamptz '2026-06-16 07:00:00+00', 1, 2, date '2026-06-16', 'camera', '2026-06-15 12:00:00', 0), 'ERR P0001 section_changed', '38 and a retry expecting the new day is refused');
select is(pg_temp.zl_b(5, 70, timestamptz '2026-06-15 12:01:00+00', 1, 3, null, 'library', '2026-06-15 11:00:00', 0), 'ERR P0001 idempotency_conflict', '39 different capture inputs stay an idempotency_conflict');
create temp table zl_rd as select pg_temp.zl_ready(8, 71, timestamptz '2026-06-15 12:00:00+00', timestamptz '2026-06-15 12:01:00+00', 1) as id;
create temp table zl_rd0 as select pg_temp.zl_snap(8) as s;
select is(pg_temp.zl_b(8, 71, timestamptz '2026-06-15 15:05:00+00', 1, 3, null, 'camera', '2026-06-15 12:00:00', 0), 'ERR P0001 section_changed', '40 a ready post retried with a contradicting expectation is not reported as success');
select is(pg_temp.zl_b(8, 71, timestamptz '2026-06-15 15:05:00+00', 1, 2, null, 'camera', '2026-06-15 12:00:00', 0) || ',' || (pg_temp.zl_snap(8) = (select s from zl_rd0))::text, (select id::text from zl_rd) || '|ready|2,true', '41 with the matching one it is returned as ready, unchanged');

-- ===== replacements ======================================================================================================================
create temp table zl_t as select pg_temp.zl_ready(7, 80, timestamptz '2026-06-15 12:00:00+00', timestamptz '2026-06-15 12:01:00+00', 1) as id;
create temp table zl_t0 as select pg_temp.zl_snap(7) as s;
select is(pg_temp.zl_b(7, 81, timestamptz '2026-06-15 12:02:00+00', 1, 1, null, 'camera', null, null, (select id from zl_t)) || ' / '
          || pg_temp.zl_b(7, 82, timestamptz '2026-06-15 12:02:00+00', 1, 2, date '2026-06-14', 'camera', null, null, (select id from zl_t)),
          'ERR P0001 section_changed / ERR P0001 section_changed', '42 a replacement with a wrong section or date is section_changed');
select is(pg_temp.zl_snap(7), (select s from zl_t0), '43 nothing was created and the target is untouched');
create temp table zl_rp as select pg_temp.zl_b(7, 83, timestamptz '2026-06-15 12:02:00+00', 1, 2, date '2026-06-15', 'camera', null, null, (select id from zl_t)) as v;
select is(pg_temp.zl_tail((select v from zl_rp)), 'pending|2', '44 a replacement with the matching expectation is accepted');
select is(pg_temp.zl_b(7, 83, timestamptz '2026-06-15 12:03:00+00', 1, 3, null, 'camera', '2026-06-15 12:02:00', 0, (select id from zl_t)) || ' / '
          || (pg_temp.zl_b(7, 83, timestamptz '2026-06-15 12:03:00+00', 1, 2, null, 'camera', '2026-06-15 12:02:00', 0, (select id from zl_t)) = (select v from zl_rp))::text,
          'ERR P0001 section_changed / true', '45 retrying the replacement request follows the existing-row rule');
select is(pg_temp.zl_b(7, 84, timestamptz '2026-06-15 15:00:00+00', 1, 2, null, 'camera', null, null, (select id from zl_t)), 'ERR P0001 section_changed', '46 a replacement arriving after its section reports section_changed when the expectation is given');
select is(pg_temp.zl_b(7, 85, timestamptz '2026-06-15 15:00:00+00', 1, null, null, 'camera', null, null, (select id from zl_t)), 'ERR P0001 section_closed', '47 and section_closed without one, as before');
select is(pg_temp.zl_b(7, 86, timestamptz '2026-06-15 15:00:00+00', 1, 3, null, 'camera', null, null, (select id from zl_t)), 'ERR P0001 section_closed', '48 expecting the active section does not open an older target: section_closed');

-- ===== legacy windows ignore both ========================================================================================================
create temp table zl_lg as select pg_temp.zl_b(9, 90, timestamptz '2026-06-15 03:00:00+00', 2, 6, date '1999-01-01') as v;
select is(pg_temp.zl_tail((select v from zl_lg)), 'pending|-', '49 a legacy window ignores a contradicting expectation (no section, accepted at 03:00)');
select is(pg_temp.zl_b(9, 90, timestamptz '2026-06-15 03:01:00+00', 2, 5, date '2030-01-01'), (select v from zl_lg), '50 and so does a retry of the legacy row');
create temp table zl_lgr as select pg_temp.zl_ready(9, 91, timestamptz '2026-06-15 04:00:00+00', timestamptz '2026-06-15 04:01:00+00', 2) as id;
select is(pg_temp.zl_tail(pg_temp.zl_b(9, 92, timestamptz '2026-06-15 04:02:00+00', 2, 1, date '1999-01-01', 'camera', null, null, (select id from zl_lgr))), 'pending|-', '51 and a legacy replacement');

-- ===== server_now at an explicit instant ==================================================================================================
create temp table zl_ts as select * from private.get_today_sections_core(pg_temp.zl_u(1), timestamptz '2026-06-15 12:00:00+00') where circle_id = pg_temp.zl_k(1);
select is((select count(*)::text || ',' || count(distinct server_now)::text || ',' || (min(server_now) = timestamptz '2026-06-15 12:00:00+00')::text from zl_ts), '4,1,true', '52 get_today_sections returns the computation clock on every row');
select is((select string_agg(section::text || ':' || state, ',' order by section) from zl_ts), '1:missed,2:open,3:upcoming,4:upcoming', '53 and the states are the ones of that instant');
select is((select (server_now = timestamptz '2026-06-15 12:00:00+00')::text || ',' || current_section::text || ',' || (section_starts_at <= server_now and server_now < section_ends_at)::text
             from private.get_submission_options_core(pg_temp.zl_u(1), timestamptz '2026-06-15 12:00:00+00') where circle_id = pg_temp.zl_k(1)), 'true,2,true', '54 get_submission_options returns it too, consistent with the current section');
select is((select count(*)::text || ',' || string_agg(state, ',' order by section) || ',' || bool_and(server_now = timestamptz '2026-06-15 03:00:00+00' and server_now < starts_at)::text
             from private.get_today_sections_core(pg_temp.zl_u(1), timestamptz '2026-06-15 03:00:00+00') where circle_id = pg_temp.zl_k(1)),
          '4,upcoming,upcoming,upcoming,upcoming,true', '55 between 00:00 and 06:00 get_today_sections still returns every section (upcoming) with server_now');
select is((select (current_section is null)::text || ',' || (server_now = timestamptz '2026-06-15 03:00:00+00')::text from private.get_submission_options_core(pg_temp.zl_u(1), timestamptz '2026-06-15 03:00:00+00') where circle_id = pg_temp.zl_k(1)),
          'true,true', '56 and so does get_submission_options');
select is((select count(*)::text || ',' || bool_and(server_now = timestamptz '2026-06-15 12:00:00+00')::text from private.get_submission_options_core(pg_temp.zl_u(9), timestamptz '2026-06-15 12:00:00+00'))
          || '|' || (select count(*)::text from private.get_today_sections_core(pg_temp.zl_u(9), timestamptz '2026-06-15 12:00:00+00')), '1,true|0', '57 a legacy window: options carries server_now, get_today_sections has no row');
select is((select count(*) from private.get_today_sections_core(pg_temp.zl_u(11), timestamptz '2026-06-15 12:00:00+00'))::text || ','
          || (select count(*) from private.get_submission_options_core(pg_temp.zl_u(11), timestamptz '2026-06-15 12:00:00+00'))::text, '0,0', '58 NO ROW and therefore no server_now: a user without a circle');
select is((select count(*) from private.get_today_sections_core(pg_temp.zl_u(12), timestamptz '2026-06-15 12:00:00+00'))::text || ','
          || (select count(*) from private.get_submission_options_core(pg_temp.zl_u(12), timestamptz '2026-06-15 12:00:00+00'))::text, '0,0', '59 NO ROW: a member whose first eligible day is tomorrow');
select is((select count(*) from private.get_today_sections_core(pg_temp.zl_u(13), timestamptz '2026-06-15 12:00:00+00'))::text || ','
          || (select count(*) from private.get_submission_options_core(pg_temp.zl_u(13), timestamptz '2026-06-15 12:00:00+00'))::text, '0,0', '60 NO ROW: an empty (travel) window');

-- ===== boundaries (last: these freeze the next day of circle 1) ============================================================================
select pg_temp.zl_clear(1);
select is(pg_temp.zl_tail(pg_temp.zl_b(1, 100, timestamptz '2026-06-15 10:29:59.999999+00', 1, 1, date '2026-06-15')), 'pending|1', '61 expecting section 1 one microsecond before its end succeeds');
select pg_temp.zl_clear(1);
select is(pg_temp.zl_b(1, 101, timestamptz '2026-06-15 10:30:00+00', 1, 1, date '2026-06-15') || ',' || pg_temp.zl_snap(1), 'ERR P0001 section_changed,0:-', '62 expecting section 1 exactly at its end is section_changed and creates nothing');
select is(pg_temp.zl_b(1, 102, timestamptz '2026-06-15 10:29:59.999999+00', 1, 2, null), 'ERR P0001 section_changed', '63 expecting section 2 one microsecond early is section_changed');
select is(pg_temp.zl_tail(pg_temp.zl_b(1, 103, timestamptz '2026-06-15 10:30:00+00', 1, 2, null)), 'pending|2', '64 and exactly at the start it succeeds');
select pg_temp.zl_clear(1);
select is(pg_temp.zl_tail(pg_temp.zl_b(1, 104, timestamptz '2026-06-15 23:59:59.999999+00', 1, 4, date '2026-06-15')), 'pending|4', '65 last section: one microsecond before midnight succeeds');
select pg_temp.zl_clear(1);
select is(pg_temp.zl_b(1, 105, timestamptz '2026-06-16 00:00:00+00', 1, 4, date '2026-06-15') || ',' || pg_temp.zl_snap(1), 'ERR P0001 no_open_section,0:-',
          '66 last section at midnight: the code is no_open_section (the next day is in its quiet period, so there is no active section to compare); nothing is created');
select is(pg_temp.zl_b(1, 106, timestamptz '2026-06-16 06:00:00+00', 1, 4, date '2026-06-15') || ' / ' || pg_temp.zl_b(1, 107, timestamptz '2026-06-16 06:00:00+00', 1, 1, date '2026-06-15'),
          'ERR P0001 section_changed / ERR P0001 section_changed', '67 once the next day''s first section opens, yesterday''s expectation is section_changed');

-- ===== public RPCs with the real clock (role authenticated, named parameters as the Data API sends them) ===================================
create temp table zl_c as select pg_temp.zl_as(14, $$select public.create_circle('ZL')::text$$)::uuid as circle;
-- section 1 is active and ends in 10 minutes, whatever the time of day
update public.member_day_windows w set opens_at = clock_timestamp() - interval '2 hours', active_opens_at = clock_timestamp() - interval '110 minutes', closes_at = clock_timestamp() - interval '110 minutes' + interval '8 hours'
 where w.story_id in (select id from public.daily_stories where circle_id = (select circle from zl_c));
create temp table zl_d as select s.local_date as d from public.daily_stories s join public.member_day_windows w on w.story_id = s.id
  where s.circle_id = (select circle from zl_c) and w.opens_at <= clock_timestamp() and clock_timestamp() < w.closes_at order by s.local_date desc limit 1;
create temp table zl_cap as select pg_temp.zl_at(clock_timestamp()) as t;      -- one capture instant, repeated by every retry
create function pg_temp.zl_pub(p_req int, p_extra text) returns text language sql as $$
  select pg_temp.zl_as(14, format('select (select post_id::text || ''|'' || status from public.begin_submission(p_circle => %L::uuid, p_request => %L::uuid, p_captured_local => %L, p_captured_offset_minutes => 0%s))', (select circle from zl_c), pg_temp.zl_r(p_req), (select t from zl_cap), p_extra)) $$;
select is(pg_temp.zl_pub(120, ', p_expected_section => 2::smallint') || ' / ' || pg_temp.zl_pub(120, format(', p_expected_date => %L::date', (select d - 1 from zl_d))),
          'ERR P0001 section_changed / ERR P0001 section_changed', '68 the public RPC refuses a wrong section or date');
select is(pg_temp.zl_snap(14), '0:-', '69 and leaves no row');
create temp table zl_pb as select pg_temp.zl_pub(120, format(', p_expected_section => 1::smallint, p_expected_date => %L::date', (select d from zl_d))) as v;
select is((select split_part(v, '|', 2) from zl_pb), 'pending', '70 it accepts the matching expectation');
select is(pg_temp.zl_pub(120, ''), (select v from zl_pb), '71 and an existing caller (no expectation) gets the same post on retry');
create temp table zl_clk (t0 timestamptz, t1 timestamptz, j jsonb, o jsonb);
insert into zl_clk (t0) values (clock_timestamp());
update zl_clk set j = pg_temp.zl_as(14, $$select jsonb_agg(to_jsonb(r))::text from public.get_today_sections() r$$)::jsonb;
update zl_clk set o = pg_temp.zl_as(14, $$select jsonb_agg(to_jsonb(r))::text from public.get_submission_options() r$$)::jsonb;
update zl_clk set t1 = clock_timestamp();
select is((select count(*)::text || ',' || bool_and(r.server_now >= c.t0 and r.server_now <= c.t1 and r.server_now > transaction_timestamp())::text
             || ',' || bool_and(case r.section when 1 then r.state = 'open' and r.starts_at <= r.server_now and r.server_now < r.ends_at else r.state = 'upcoming' and r.server_now < r.starts_at end)::text
             from zl_clk c cross join lateral jsonb_to_recordset(c.j) r(section int, state text, starts_at timestamptz, ends_at timestamptz, server_now timestamptz)),
          '4,true,true', '72 real clock: get_today_sections server_now is the wall clock of the call (not the transaction start) and agrees with every state');
select is((select count(*)::text || ',' || bool_and(r.server_now >= c.t0 and r.server_now <= c.t1 and r.current_section = 1 and r.section_starts_at <= r.server_now and r.server_now < r.section_ends_at)::text
             from zl_clk c cross join lateral jsonb_to_recordset(c.o) r(current_section int, section_starts_at timestamptz, section_ends_at timestamptz, server_now timestamptz)),
          '1,true', '73 real clock: get_submission_options too');

-- ===== signatures and grants ================================================================================================================
select is((select count(*) from pg_proc p where p.pronamespace in ('public'::regnamespace, 'private'::regnamespace)
             and p.proname in ('begin_submission', 'api_begin_submission', 'begin_submission_core', 'get_submission_options', 'api_get_submission_options', 'get_submission_options_core',
                               'get_today_sections', 'api_get_today_sections', 'get_today_sections_core'))::text
          || ',' || (select count(*) from unnest(array['public.begin_submission(uuid,uuid,uuid,text,text,integer)', 'private.api_begin_submission(uuid,uuid,uuid,text,text,integer)',
                                                     'private.begin_submission_core(uuid,timestamptz,uuid,uuid,uuid,text,text,integer)']) f where to_regprocedure(f) is not null)::text,
          '9,0', '74 exactly one overload of each function; the old begin signatures are gone');
select is((select string_agg(r || ':' || (select count(*) from unnest(array[
              'public.begin_submission(uuid,uuid,uuid,text,text,integer,smallint,date)', 'private.api_begin_submission(uuid,uuid,uuid,text,text,integer,smallint,date)',
              'public.get_submission_options()', 'private.api_get_submission_options()', 'public.get_today_sections()', 'private.api_get_today_sections()',
              'private.begin_submission_core(uuid,timestamptz,uuid,uuid,uuid,text,text,integer,smallint,date)', 'private.get_submission_options_core(uuid,timestamptz)', 'private.get_today_sections_core(uuid,timestamptz)'
            ]) f where has_function_privilege(r, f::regprocedure, 'execute'))::text, ',' order by r) from unnest(array['anon', 'authenticated', 'service_role']) r),
          'anon:0,authenticated:6,service_role:0', '75 authenticated executes the six public and api functions; anon and service_role none; nobody the cores');
select is((select count(*)::text || ',' || count(*) filter (where p.pronamespace = 'public'::regnamespace and p.prosecdef)::text
             || ',' || count(*) filter (where exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0))::text
             || ',' || count(*) filter (where p.proname like '%get\_%' and pg_get_function_result(p.oid) like '%server_now timestamp with time zone)')::text
             from pg_proc p where p.pronamespace in ('public'::regnamespace, 'private'::regnamespace)
              and p.proname in ('begin_submission', 'api_begin_submission', 'begin_submission_core', 'get_submission_options', 'api_get_submission_options', 'get_submission_options_core',
                                'get_today_sections', 'api_get_today_sections', 'get_today_sections_core')),
          '9,0,0,6', '76 public wrappers are invoker, none is executable by PUBLIC, and the six read functions end with server_now');

select * from finish();
rollback;
