-- Migration 4: story_cycle. Freeze, windows, F, reveals and reminders with explicit instants (as_of), so DST,
-- UTC+14 / UTC-12, travel and catch-up are tested without waiting. Synthetic data, rolled back.
begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;

select plan(40);
update public.app_config set max_circle_members = 20, max_circles_per_user = 5, pending_upload_ttl_minutes = 30, reminder_lead_minutes = 30, active_day_start = '06:00';   -- pinned transaction-locally: shared committed state (e.g. a concurrency run) must not leak in

create function pg_temp.zs_u(n int) returns uuid language sql immutable
  as $$ select ('00000000-0000-4000-8000-0000000d' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.zs_as(n int, p_sql text) returns text language plpgsql as $f$
declare r text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', pg_temp.zs_u(n)::text, 'role', 'authenticated')::text, true);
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
create function pg_temp.zs_utc(t timestamptz) returns text language sql immutable
  as $$ select to_char(t at time zone 'UTC', 'YYYY-MM-DD HH24:MI') $$;

-- u1 UTC+14, u2 UTC-12, u3 New York, u4 London
insert into auth.users (id, email, raw_user_meta_data) values
  (pg_temp.zs_u(1), 'zs-1@example.invalid', '{"timezone":"Pacific/Kiritimati"}'),
  (pg_temp.zs_u(2), 'zs-2@example.invalid', '{"timezone":"Etc/GMT+12"}'),
  (pg_temp.zs_u(3), 'zs-3@example.invalid', '{"timezone":"America/New_York"}'),
  (pg_temp.zs_u(4), 'zs-4@example.invalid', '{"timezone":"Europe/London"}');
update public.profiles set onboarded_at = now(), age_confirmed_at = now() where onboarded_at is null;   -- Migration 10: circle entry requires onboarding

-- circle builder: owner u1 plus members given as (user, first_eligible_date); frozen through 'fz'
create function pg_temp.zs_circle(p_id uuid, p_fz date, p_members text) returns void language plpgsql as $f$
declare m text; parts text[];
begin
  insert into public.circles (id, name, owner_id, current_photo_limit, frozen_through_date) values (p_id, 'zs', pg_temp.zs_u(1), 4, p_fz);
  insert into public.circle_photo_limits (circle_id, effective_from_date, photo_limit, set_by) values (p_id, p_fz, 4, pg_temp.zs_u(1));
  insert into public.circle_memberships (circle_id, user_id, role, first_eligible_date) values (p_id, pg_temp.zs_u(1), 'owner', p_fz);
  foreach m in array string_to_array(p_members, ',') loop
    if m <> '' then
      parts := string_to_array(m, ':');
      insert into public.circle_memberships (circle_id, user_id, role, first_eligible_date) values (p_id, pg_temp.zs_u(parts[1]::int), 'member', parts[2]::date);
    end if;
  end loop;
end $f$;

-- ===== scheduler entry point first (nothing else exists yet) =====================================================
select pg_temp.zs_circle('00000000-0000-4000-8000-00000000f001', date '2026-06-14', '');
select pg_temp.zs_circle('00000000-0000-4000-8000-00000000f002', date '2026-06-14', '');
select is(private.freeze_due_circles('2026-06-14 09:59:59+00'), 0, '1 freeze_due_circles: nothing due one second before UTC+14 midnight');
select is(private.freeze_due_circles('2026-06-14 10:00:00+00'), 2, '2 freeze_due_circles freezes both due circles');
select is(private.freeze_due_circles('2026-06-14 10:00:00+00'), 0, '3 and is idempotent');
select is((select count(*) from public.daily_stories where circle_id in ('00000000-0000-4000-8000-00000000f001', '00000000-0000-4000-8000-00000000f002')), 2::bigint, '4 one story per circle');

-- ===== circle X: u1 (+14), u2 (-12), u4 (London) eligible 06-15; u3 (New York) eligible 06-16 =================
select pg_temp.zs_circle('00000000-0000-4000-8000-00000000a001', date '2026-06-14', '2:2026-06-15,4:2026-06-15,3:2026-06-16');
update public.circle_memberships set first_eligible_date = date '2026-06-15' where circle_id = '00000000-0000-4000-8000-00000000a001' and user_id = pg_temp.zs_u(1);
select is(private.ensure_frozen_as_of('00000000-0000-4000-8000-00000000a001', '2026-06-14 09:59:59+00'), date '2026-06-14', '5 not due: the first member (UTC+14) has not reached the next date');
select is(private.ensure_frozen_as_of('00000000-0000-4000-8000-00000000a001', '2026-06-14 10:00:00+00'), date '2026-06-15', '6 due the instant the first member''s local date reaches it');
select is((select (status, photo_limit, pg_temp.zs_utc(freeze_at), pg_temp.zs_utc(finalize_after))::text from public.daily_stories
            where circle_id = '00000000-0000-4000-8000-00000000a001' and local_date = '2026-06-15'),
          '(open,4,"2026-06-14 10:00","2026-06-16 12:00")', '7 story is open, limit snapshot 4, F = the latest REAL close (UTC-12 member)');
select is((select string_agg(pg_temp.zs_utc(opens_at) || ' -> ' || pg_temp.zs_utc(closes_at), ' ; ' order by user_id) from public.member_day_windows w
            join public.daily_stories s on s.id = w.story_id where s.circle_id = '00000000-0000-4000-8000-00000000a001' and s.local_date = '2026-06-15'),
          '2026-06-14 10:00 -> 2026-06-15 10:00 ; 2026-06-15 12:00 -> 2026-06-16 12:00 ; 2026-06-14 23:00 -> 2026-06-15 23:00',
          '8 windows: UTC+14, UTC-12 and London (BST) frozen as instants');
select is((select count(*) from public.member_day_windows w join public.daily_stories s on s.id = w.story_id
            where s.circle_id = '00000000-0000-4000-8000-00000000a001' and s.local_date = '2026-06-15' and w.user_id = pg_temp.zs_u(3)), 0::bigint,
          '9 a member eligible only from the next date has no window (and no reveal) for this one');
select is((select string_agg(pg_temp.zs_utc(reveal_at), ' ; ' order by user_id) from public.story_member_reveals r join public.daily_stories s on s.id = r.story_id
            where s.circle_id = '00000000-0000-4000-8000-00000000a001' and s.local_date = '2026-06-15'),
          '2026-06-16 18:00 ; 2026-06-16 18:00 ; 2026-06-16 18:00', '10 reveal_at = ONE shared instant: first local 06:00 at or after F in the zone that closes last');
select is((select string_agg(pg_temp.zs_utc(send_at), ' ' order by k) from public.capture_reminders c join public.daily_stories s on s.id = c.story_id
            where s.circle_id = '00000000-0000-4000-8000-00000000a001' and s.local_date = '2026-06-15' and c.user_id = pg_temp.zs_u(4)),
          '2026-06-15 09:00 2026-06-15 13:30 2026-06-15 18:00 2026-06-15 22:30', '11 four reminders (limit 4) for London, 30 minutes before each section end');
select is((select string_agg(pg_temp.zs_utc(send_at), ' ' order by k) from public.capture_reminders c join public.daily_stories s on s.id = c.story_id
            where s.circle_id = '00000000-0000-4000-8000-00000000a001' and s.local_date = '2026-06-15' and c.user_id = pg_temp.zs_u(1)),
          '2026-06-14 20:00 2026-06-15 00:30 2026-06-15 05:00 2026-06-15 09:30', '12 and for the UTC+14 member');
select is(private.ensure_frozen_as_of('00000000-0000-4000-8000-00000000a001', '2026-06-14 10:00:00+00'), date '2026-06-15', '13 repeating the same instant changes nothing');
select is((select count(*) from public.daily_stories where circle_id = '00000000-0000-4000-8000-00000000a001'), 1::bigint, '14 still one story');
-- catch-up through several dates, strictly in order
select is(private.ensure_frozen_as_of('00000000-0000-4000-8000-00000000a001', '2026-06-17 20:00:00+00'), date '2026-06-18', '15 catch-up freezes every due date in order (06-16, 06-17, 06-18)');
select is((select string_agg(local_date::text, ',' order by local_date) from public.daily_stories where circle_id = '00000000-0000-4000-8000-00000000a001'),
          '2026-06-15,2026-06-16,2026-06-17,2026-06-18', '16 four consecutive story dates');
select is((select min(s.local_date) from public.member_day_windows w join public.daily_stories s on s.id = w.story_id
            where s.circle_id = '00000000-0000-4000-8000-00000000a001' and w.user_id = pg_temp.zs_u(3)), date '2026-06-16', '17 the later joiner starts at their first eligible date');
select is((select count(*) from (select w.user_id, w.opens_at, lag(w.closes_at) over (partition by w.user_id order by s.local_date) as prev_close
                                   from public.member_day_windows w join public.daily_stories s on s.id = w.story_id
                                  where s.circle_id = '00000000-0000-4000-8000-00000000a001') x
            where x.prev_close is not null and x.opens_at <> x.prev_close), 0::bigint, '18 consecutive windows of a member touch exactly: no gap, no overlap');
select is((select current_photo_limit from public.circles where id = '00000000-0000-4000-8000-00000000a001'), 4::smallint, '19 current_photo_limit follows the frozen date');

-- ===== limit change applies from the next unfrozen date; past reminders are dropped ===========================
select pg_temp.zs_circle('00000000-0000-4000-8000-00000000a002', date '2026-06-14', '');
insert into public.circle_photo_limits (circle_id, effective_from_date, photo_limit, set_by) values ('00000000-0000-4000-8000-00000000a002', '2026-06-16', 1, pg_temp.zs_u(1));
select is(private.ensure_frozen_as_of('00000000-0000-4000-8000-00000000a002', '2026-06-16 11:00:00+00'), date '2026-06-17', '20 three dates frozen at once');
select is((select string_agg(photo_limit::text, ',' order by local_date) from public.daily_stories where circle_id = '00000000-0000-4000-8000-00000000a002'), '4,1,1', '21 each date snapshots the limit in force; a frozen date never changes');
select is((select current_photo_limit from public.circles where id = '00000000-0000-4000-8000-00000000a002'), 1::smallint, '22 current_photo_limit follows');
select is((select string_agg(s.local_date || '/k' || c.k || '@' || pg_temp.zs_utc(c.send_at), ' ' order by s.local_date, c.k)
             from public.capture_reminders c join public.daily_stories s on s.id = c.story_id where s.circle_id = '00000000-0000-4000-8000-00000000a002'),
          '2026-06-17/k1@2026-06-17 09:30', '23 reminders already in the past at freeze time are not created');

-- ===== travel: a window that would open after it closes is stored empty ======================================
select pg_temp.zs_circle('00000000-0000-4000-8000-00000000a003', date '2026-06-14', '3:2026-06-15,4:2026-06-15');
update public.circle_memberships set left_at = now(), left_reason = 'left' where circle_id = '00000000-0000-4000-8000-00000000a003' and user_id = pg_temp.zs_u(1);
insert into public.daily_stories (id, circle_id, local_date, photo_limit, freeze_at, finalize_after)
  values ('00000000-0000-4000-8000-00000000e001', '00000000-0000-4000-8000-00000000a003', '2026-06-14', 4, '2026-06-14 00:00+00', '2026-06-16 12:00+00');
insert into public.member_day_windows (story_id, user_id, tz, has_window, opens_at, closes_at)
  values ('00000000-0000-4000-8000-00000000e001', pg_temp.zs_u(3), 'Pacific/Auckland', true, '2026-06-14 04:00+00', '2026-06-16 12:00+00');
select is(private.ensure_frozen_as_of('00000000-0000-4000-8000-00000000a003', '2026-06-15 12:00:00+00'), date '2026-06-15', '24 freeze with a traveller whose previous window closed late');
select is((select w.has_window from public.member_day_windows w join public.daily_stories s on s.id = w.story_id where s.circle_id = '00000000-0000-4000-8000-00000000a003' and s.local_date = '2026-06-15' and w.user_id = pg_temp.zs_u(3)), false, '25 the traveller''s window is stored empty (has_window = false)');
select is((select pg_temp.zs_utc(finalize_after) from public.daily_stories where circle_id = '00000000-0000-4000-8000-00000000a003' and local_date = '2026-06-15'), '2026-06-15 23:00', '26 F ignores the empty window (London''s real close)');
select is((select count(*) from public.story_member_reveals r join public.daily_stories s on s.id = r.story_id where s.circle_id = '00000000-0000-4000-8000-00000000a003' and s.local_date = '2026-06-15'), 2::bigint, '27 the traveller still gets a reveal row');
select is((select count(*) from public.capture_reminders c join public.daily_stories s on s.id = c.story_id where s.circle_id = '00000000-0000-4000-8000-00000000a003' and s.local_date = '2026-06-15' and c.user_id = pg_temp.zs_u(3)), 0::bigint, '28 and no reminders');
select is((select count(*) from public.member_day_windows w join public.daily_stories s on s.id = w.story_id where s.circle_id = '00000000-0000-4000-8000-00000000a003' and s.local_date = '2026-06-15' and w.user_id = pg_temp.zs_u(1)), 0::bigint, '29 a member who left before the freeze gets no window');

-- ===== DST: New York spring-forward day ==========================================================================
select pg_temp.zs_circle('00000000-0000-4000-8000-00000000a004', date '2026-03-07', '3:2026-03-08');
update public.circle_memberships set left_at = now(), left_reason = 'left' where circle_id = '00000000-0000-4000-8000-00000000a004' and user_id = pg_temp.zs_u(1);
select is(private.ensure_frozen_as_of('00000000-0000-4000-8000-00000000a004', '2026-03-08 06:00:00+00'), date '2026-03-08', '30 New York freezes 03-08 at its local date');
select is((select pg_temp.zs_utc(opens_at) || ' -> ' || pg_temp.zs_utc(closes_at) from public.member_day_windows w join public.daily_stories s on s.id = w.story_id where s.circle_id = '00000000-0000-4000-8000-00000000a004'), '2026-03-08 05:00 -> 2026-03-09 04:00', '31 the 23-hour day');
select is((select string_agg(pg_temp.zs_utc(send_at), ' ' order by k) from public.capture_reminders c join public.daily_stories s on s.id = c.story_id where s.circle_id = '00000000-0000-4000-8000-00000000a004'),
          '2026-03-08 14:00 2026-03-08 18:30 2026-03-08 23:00 2026-03-09 03:30', '32 reminder sections use real elapsed time across the DST change; the last one is 30 minutes before the close');

-- ===== access, grants, deletion, RPC =====================================================================================
select is((select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'public' and c.relname in ('daily_stories', 'member_day_windows', 'story_member_reveals', 'capture_reminders')
              and (not c.relrowsecurity
                   or has_table_privilege('anon', c.oid, 'select, insert, update, delete')
                   or has_table_privilege('service_role', c.oid, 'select, insert, update, delete'))), 0::bigint,
          '33 the story tables have RLS and grant nothing to anon or service_role');
update public.circles set deleted_at = now() where id = '00000000-0000-4000-8000-00000000a002';
select is(private.ensure_frozen_as_of('00000000-0000-4000-8000-00000000a002', '2026-07-30 00:00:00+00'), null::date, '34 a deleted circle freezes nothing');
select is((select count(*) from public.daily_stories where circle_id = '00000000-0000-4000-8000-00000000a002'), 3::bigint, '35 and its stories are untouched');
select is(pg_temp.zs_as(4, $$select count(*)::text from public.member_day_windows$$), (select count(*)::text from public.member_day_windows where user_id = pg_temp.zs_u(4)), '36 a user reads only their own windows');
select is(pg_temp.zs_as(4, $$select count(*)::text from public.story_member_reveals where user_id <> auth.uid()$$), '0', '37 and only their own reveal rows');
select is((select string_agg(x, ',' order by x collate "C") from (
            select pg_temp.zs_as(4, 'select count(*)::text from public.daily_stories') x
            union all select pg_temp.zs_as(4, 'select count(*)::text from public.capture_reminders')
            union all select pg_temp.zs_as(4, 'delete from public.member_day_windows')) s),
          '0,ERR 42501 permission denied for table capture_reminders,ERR 42501 permission denied for table member_day_windows',
          '38 stories are policy-filtered (0 visible; viewing predicate from migration 6), no client access to reminders, no client DML on windows');
select is((select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'private' and p.proname in ('freeze_date', 'ensure_frozen', 'ensure_frozen_as_of', 'freeze_due_circles')
              and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('service_role', p.oid, 'execute'))),
          0::bigint, '39 freeze functions are not executable by any client or service role');
-- the RPC freezes the creation date with the real clock
create temp table zs_real as select pg_temp.zs_as(1, $$select public.create_circle('Real')::text$$) as id;
select is((select s.status || ',' || s.photo_limit || ',' || (s.local_date = private.local_date_now('Pacific/Kiritimati'))::text
                  || ',' || (select count(*) from public.member_day_windows w where w.story_id = s.id)
                  || ',' || (select count(*) from public.story_member_reveals r where r.story_id = s.id)
             from public.daily_stories s where s.circle_id::text = (select id from zs_real)), 'open,4,true,1,1',
          '40 create_circle freezes the creator''s current local date: story, window and reveal exist at once');

select * from finish();
rollback;
