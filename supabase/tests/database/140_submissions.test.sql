-- Migration 5: submissions. The pending/commit pipeline is driven through the private cores with explicit
-- (user, as_of) so deadlines, expiry and DST-free window edges are exact; a final block calls the public RPCs as
-- `authenticated` with the real clock. Storage objects are faked as rows in storage.objects (rolled back); real
-- Storage API behaviour is a Phase 4 integration gate. Synthetic data only.
begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;

select plan(51);
update public.app_config set max_circle_members = 20, max_circles_per_user = 5, pending_upload_ttl_minutes = 30, reminder_lead_minutes = 30, active_day_start = '06:00';   -- pinned transaction-locally: shared committed state (e.g. a concurrency run) must not leak in

create function pg_temp.zp_u(n int) returns uuid language sql immutable
  as $$ select ('00000000-0000-4000-8000-0000000e' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.zp_req(n int) returns uuid language sql immutable
  as $$ select ('00000000-0000-4000-9000-' || lpad(to_hex(n), 12, '0'))::uuid $$;
create function pg_temp.zp_utc(t timestamptz) returns text language sql immutable
  as $$ select to_char(t at time zone 'UTC', 'MM-DD HH24:MI:SS') $$;
create function pg_temp.zp_as(n int, p_sql text) returns text language plpgsql as $f$
declare r text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', pg_temp.zp_u(n)::text, 'role', 'authenticated')::text, true);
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

-- core callers returning one text value or 'ERR <sqlstate> <message>'
create function pg_temp.zp_begin(p_u int, p_req int, p_asof timestamptz, p_circle uuid default '00000000-0000-4000-8000-0000000ea001',
                                 p_rep uuid default null) returns text language plpgsql as $f$
declare v text;
begin
  select r.post_id::text || '|' || r.status into v from private.begin_submission_core(pg_temp.zp_u(p_u), p_asof, p_circle, pg_temp.zp_req(p_req), p_rep) r;
  return v;
exception when others then return 'ERR ' || sqlstate || ' ' || sqlerrm;
end $f$;
create function pg_temp.zp_id(p_text text) returns uuid language sql immutable as $$ select split_part(p_text, '|', 1)::uuid $$;
create function pg_temp.zp_objs(p_post uuid) returns void language sql as $$
  insert into storage.objects (bucket_id, name) select 'photos', display_path from public.daily_posts where id = p_post
  union all select 'photos', thumb_path from public.daily_posts where id = p_post $$;
-- p_cap is kept so callers still compile, but since migration 18 commit takes no client time: it is ignored
create function pg_temp.zp_commit(p_u int, p_post uuid, p_asof timestamptz, p_w int default 1080, p_h int default 1440,
                                  p_cap timestamptz default null, p_caption text default null) returns text language plpgsql as $f$
begin
  return private.commit_submission_core(pg_temp.zp_u(p_u), p_asof, p_post, p_w, p_h, p_caption);
exception when others then return 'ERR ' || sqlstate || ' ' || sqlerrm;
end $f$;
create function pg_temp.zp_delete(p_u int, p_post uuid, p_asof timestamptz, p_enforce boolean) returns text language plpgsql as $f$
begin
  perform private.delete_post_core(pg_temp.zp_u(p_u), p_asof, p_post, p_enforce);
  return 'ok';
exception when others then return 'ERR ' || sqlstate || ' ' || sqlerrm;
end $f$;
-- begin + fake objects + commit; returns the post id (or the error text)
create function pg_temp.zp_full(p_u int, p_req int, p_asof timestamptz, p_circle uuid default '00000000-0000-4000-8000-0000000ea001') returns text language plpgsql as $f$
declare b text; c text;
begin
  b := pg_temp.zp_begin(p_u, p_req, p_asof, p_circle);
  if b like 'ERR%' then return b; end if;
  perform pg_temp.zp_objs(pg_temp.zp_id(b));
  c := pg_temp.zp_commit(p_u, pg_temp.zp_id(b), p_asof);
  if c <> 'ready' then return c; end if;
  return pg_temp.zp_id(b)::text;
end $f$;
create table zp_ids (k text primary key, v text);

-- users: u1 and u3 UTC / New York, u2 London
insert into auth.users (id, email, raw_user_meta_data) values
  (pg_temp.zp_u(1), 'zp-1@example.invalid', '{"timezone":"UTC"}'),
  (pg_temp.zp_u(2), 'zp-2@example.invalid', '{"timezone":"Europe/London"}'),
  (pg_temp.zp_u(3), 'zp-3@example.invalid', '{"timezone":"America/New_York"}');
update public.profiles set onboarded_at = now(), age_confirmed_at = now() where onboarded_at is null;   -- Migration 10: circle entry requires onboarding
create function pg_temp.zp_circle(p_id uuid) returns void language plpgsql as $f$
begin
  insert into public.circles (id, name, owner_id, current_photo_limit, frozen_through_date) values (p_id, 'zp', pg_temp.zp_u(1), 4, date '2026-06-14');
  insert into public.circle_photo_limits (circle_id, effective_from_date, photo_limit, set_by) values (p_id, date '2026-06-14', 4, pg_temp.zp_u(1));
  insert into public.circle_memberships (circle_id, user_id, role, first_eligible_date) values (p_id, pg_temp.zp_u(1), 'owner', date '2026-06-15');
  insert into public.circle_memberships (circle_id, user_id, role, first_eligible_date) values (p_id, pg_temp.zp_u(2), 'member', date '2026-06-15');
  perform private.ensure_frozen_as_of(p_id, timestamptz '2026-06-15 00:00:00+00');
  -- migration 19: new windows are strict sections; this file proves the LEGACY whole-day rules (windows without active_opens_at)
  update public.member_day_windows set active_opens_at = null where story_id in (select id from public.daily_stories where circle_id = p_id);
end $f$;
select pg_temp.zp_circle('00000000-0000-4000-8000-0000000ea001');   -- K
select pg_temp.zp_circle('00000000-0000-4000-8000-0000000ea002');   -- K2
-- windows: u1 (UTC) 06-15 00:00Z -> 06-16 00:00Z; u2 (London) 06-14 23:00Z -> 06-15 23:00Z; limit 4. NOW = 06-15 12:00Z

-- ===== begin: pending, idempotency, capacity, expiry, window =================================================
insert into zp_ids values ('p1', pg_temp.zp_begin(1, 1, '2026-06-15 12:00:00+00'));
select matches((select v from zp_ids where k = 'p1'), '^[0-9a-f-]{36}\|pending$', '1 begin creates a pending post');
select is((select (slot, pg_temp.zp_utc(expires_at), display_path = circle_id || '/2026-06-15/' || user_id || '/' || id || '/display.webp',
                   thumb_path = circle_id || '/2026-06-15/' || user_id || '/' || id || '/thumb.webp', local_date)::text
             from public.daily_posts where id = pg_temp.zp_id((select v from zp_ids where k = 'p1'))),
          '(1,"06-15 12:30:00",t,t,2026-06-15)', '2 slot 1, 30-minute expiry, immutable versioned paths {circle}/{date}/{user}/{post}/{display|thumb}.webp');
select is(pg_temp.zp_begin(1, 1, '2026-06-15 12:00:05+00'), (select v from zp_ids where k = 'p1'), '3 a retry with the same request id returns the same post');
select is((select count(*) from public.daily_posts where request_id = pg_temp.zp_req(1)), 1::bigint, '4 and creates no second row');
select is(pg_temp.zp_begin(1, 1, '2026-06-15 12:00:05+00', '00000000-0000-4000-8000-0000000ea002'), 'ERR P0001 idempotency_conflict', '5 the same request id for another circle is refused');
select is(pg_temp.zp_begin(1, 1, '2026-06-15 12:00:05+00', '00000000-0000-4000-8000-0000000ea001', pg_temp.zp_id((select v from zp_ids where k = 'p1'))), 'ERR P0001 idempotency_conflict', '6 the same request id with a different target is refused');
select is((select string_agg(pg_temp.zp_begin(1, n, '2026-06-15 12:00:10+00'), ',' order by n) ~ '^([0-9a-f-]{36}\|pending,?){3}$' from generate_series(2, 4) n), true, '7 fill to the limit: three more pending posts');
select is((select string_agg(slot::text, ',' order by slot) from public.daily_posts where user_id = pg_temp.zp_u(1) and circle_id = '00000000-0000-4000-8000-0000000ea001'), '1,2,3,4', '8 slots 1..4');
select is(pg_temp.zp_begin(1, 5, '2026-06-15 12:00:20+00'), 'ERR P0001 daily_limit_reached', '9 the fifth new photo is refused (frozen limit 4)');
select is(pg_temp.zp_begin(1, 6, '2026-06-15 12:31:00+00') ~ '\|pending$', true, '10 after the 30 minutes, expired pendings free the capacity at REQUEST time');
select is((select count(*) from public.daily_posts where user_id = pg_temp.zp_u(1) and circle_id = '00000000-0000-4000-8000-0000000ea001' and status = 'expired'), 4::bigint, '11 the four expired pendings are marked expired and release their slots');
select private.ensure_frozen_as_of('00000000-0000-4000-8000-0000000ea001', timestamptz '2026-06-16 00:00:00+00');
update public.member_day_windows set active_opens_at = null where story_id in (select id from public.daily_stories where circle_id = '00000000-0000-4000-8000-0000000ea001');   -- legacy rules (migration 19)
insert into zp_ids values ('p7', pg_temp.zp_begin(1, 7, '2026-06-16 00:00:00+00'));
select is((select split_part(v, '|', 2) from zp_ids where k = 'p7') || ',' || (select local_date::text from public.daily_posts where request_id = pg_temp.zp_req(7)),
          'pending,2026-06-16', '12 at the closing instant the next date''s window opens (windows tile): the request freezes 06-16 and lands there');
select is(pg_temp.zp_begin(2, 8, '2026-06-14 22:59:59+00'), 'ERR P0001 no_open_window', '13 and none before the window opens (London opens 23:00Z)');
select is(pg_temp.zp_begin(3, 9, '2026-06-15 12:00:00+00'), 'ERR 42501 not_authorized', '14 a non-member is refused');

-- ===== commit =====================================================================================================
insert into zp_ids values ('p2', pg_temp.zp_begin(2, 20, '2026-06-15 12:00:00+00'));
select is(pg_temp.zp_commit(2, pg_temp.zp_id((select v from zp_ids where k = 'p2')), '2026-06-15 12:01:00+00'), 'ERR P0001 objects_missing', '15 commit refuses while the objects are missing');
select pg_temp.zp_objs(pg_temp.zp_id((select v from zp_ids where k = 'p2')));
select is(pg_temp.zp_commit(2, pg_temp.zp_id((select v from zp_ids where k = 'p2')), '2026-06-15 12:01:00+00', 1080, 1440, '2026-06-15 11:00:00+00', '  hi  '), 'ready', '16 commit with both objects present marks it ready');
select is((select (status, width, height, caption, captured_at_source, pg_temp.zp_utc(captured_at), pg_temp.zp_utc(committed_at))::text
             from public.daily_posts where id = pg_temp.zp_id((select v from zp_ids where k = 'p2'))),
          '(ready,1080,1440,hi,camera_server,"06-15 12:00:00","06-15 12:01:00")', '17 trimmed caption; the capture time and source come from begin (migration 18: camera, server clock), not from commit');
select is((select count(*) from public.daily_contributions where circle_id = '00000000-0000-4000-8000-0000000ea001' and user_id = pg_temp.zp_u(2) and local_date = '2026-06-15'), 1::bigint, '18 the contribution row exists');
select is(pg_temp.zp_commit(2, pg_temp.zp_id((select v from zp_ids where k = 'p2')), '2026-06-15 12:02:00+00', 1080, 1440, null, 'hi'), 'ready', '19 a repeated identical commit is a no-op success');
select is(pg_temp.zp_commit(2, pg_temp.zp_id((select v from zp_ids where k = 'p2')), '2026-06-15 12:02:00+00', 1080, 1440, null, 'other'), 'ERR P0001 already_committed', '20 a repeated commit with other parameters is refused');
insert into zp_ids values ('p3', pg_temp.zp_begin(2, 21, '2026-06-15 12:05:00+00'));
select pg_temp.zp_objs(pg_temp.zp_id((select v from zp_ids where k = 'p3')));
select is(pg_temp.zp_commit(2, pg_temp.zp_id((select v from zp_ids where k = 'p3')), '2026-06-15 12:06:00+00', 1080, 1440, '2026-06-15 13:00:00+00'), 'ready', '21 a client time passed to commit is ignored (migration 18: commit takes no capture time)');
select is((select (captured_at_source, pg_temp.zp_utc(captured_at))::text from public.daily_posts where id = pg_temp.zp_id((select v from zp_ids where k = 'p3'))), '(camera_server,"06-15 12:05:00")', '22 the stored begin-time capture and source are kept');
insert into zp_ids values ('p4', pg_temp.zp_begin(2, 22, '2026-06-15 12:07:00+00'));
select pg_temp.zp_objs(pg_temp.zp_id((select v from zp_ids where k = 'p4')));
select is(pg_temp.zp_commit(2, pg_temp.zp_id((select v from zp_ids where k = 'p4')), '2026-06-15 12:08:00+00', 1080, 1440, '2026-06-01 00:00:00+00'), 'ready', '23 an old client timestamp passed to commit is ignored, not rejected');
select is(pg_temp.zp_commit(2, pg_temp.zp_id((select v from zp_ids where k = 'p4')), '2026-06-15 12:08:00+00', 0, 1440), 'ERR P0001 already_committed', '24 (a ready post cannot be re-committed with new dimensions)');
insert into zp_ids values ('p5', pg_temp.zp_begin(2, 23, '2026-06-15 12:09:00+00'));
select pg_temp.zp_objs(pg_temp.zp_id((select v from zp_ids where k = 'p5')));
select is(pg_temp.zp_commit(2, pg_temp.zp_id((select v from zp_ids where k = 'p5')), '2026-06-15 12:10:00+00', 0, 1440), 'ERR 22023 invalid_dimensions', '25 invalid dimensions are refused');
select is(pg_temp.zp_commit(2, pg_temp.zp_id((select v from zp_ids where k = 'p5')), '2026-06-15 12:10:00+00', 1080, 1440, null, repeat('c', 101)), 'ERR 22023 invalid_caption', '26 a caption over 100 characters is refused');
select is(pg_temp.zp_commit(2, pg_temp.zp_id((select v from zp_ids where k = 'p5')), '2026-06-15 12:40:00+00'), 'ERR P0001 pending_expired', '27 an expired pending cannot be committed');
-- the deadline, to the microsecond (u1 window closes 06-16 00:00:00Z)
insert into zp_ids values ('p6', pg_temp.zp_begin(1, 30, '2026-06-15 23:50:00+00'));
select pg_temp.zp_objs(pg_temp.zp_id((select v from zp_ids where k = 'p6')));
select is(pg_temp.zp_commit(1, pg_temp.zp_id((select v from zp_ids where k = 'p6')), '2026-06-16 00:00:00+00'), 'ERR P0001 window_closed', '28 commit exactly at the close is late (no grace)');
select is(pg_temp.zp_commit(1, pg_temp.zp_id((select v from zp_ids where k = 'p6')), '2026-06-15 23:59:59.999999+00'), 'ready', '29 commit one microsecond before the close succeeds');

-- ===== replacement at full capacity ====================================================================================
select is(pg_temp.zp_full(2, 40, '2026-06-15 13:00:00+00') ~ '^[0-9a-f-]{36}$', true, '30 setup: u2 reaches the limit of 4 ready posts');
select is((select count(*) from public.daily_posts where user_id = pg_temp.zp_u(2) and circle_id = '00000000-0000-4000-8000-0000000ea001' and status = 'ready'), 4::bigint, '31 four ready posts');
select is(pg_temp.zp_begin(2, 50, '2026-06-15 13:01:00+00'), 'ERR P0001 daily_limit_reached', '32 a new photo is refused at the limit');
insert into zp_ids values ('rep', pg_temp.zp_begin(2, 51, '2026-06-15 13:02:00+00', '00000000-0000-4000-8000-0000000ea001', pg_temp.zp_id((select v from zp_ids where k = 'p2'))));
select matches((select v from zp_ids where k = 'rep'), '\|pending$', '33 a replacement succeeds even at the limit (no free slot needed)');
select is((select slot from public.daily_posts where id = pg_temp.zp_id((select v from zp_ids where k = 'rep'))), null::smallint, '34 the replacement holds no slot while pending');
select is(pg_temp.zp_begin(2, 52, '2026-06-15 13:02:30+00', '00000000-0000-4000-8000-0000000ea001', pg_temp.zp_id((select v from zp_ids where k = 'p2'))), 'ERR P0001 replacement_in_progress', '35 a second pending replacement of one target is refused');
select is(pg_temp.zp_begin(2, 51, '2026-06-15 13:02:40+00', '00000000-0000-4000-8000-0000000ea001', pg_temp.zp_id((select v from zp_ids where k = 'p2'))), (select v from zp_ids where k = 'rep'), '36 repeating the same request returns the existing replacement');
select pg_temp.zp_objs(pg_temp.zp_id((select v from zp_ids where k = 'rep')));
select is(pg_temp.zp_commit(2, pg_temp.zp_id((select v from zp_ids where k = 'rep')), '2026-06-15 13:03:00+00'), 'ready', '37 commit swaps atomically');
select is((select string_agg(status || ':' || coalesce(slot::text, '-'), ',' order by status, slot)
             from public.daily_posts where id in (pg_temp.zp_id((select v from zp_ids where k = 'p2')), pg_temp.zp_id((select v from zp_ids where k = 'rep')))),
          'deleted:-,ready:1', '38 the old photo is deleted and the new one takes its slot');
select is((select count(*) from public.daily_posts where user_id = pg_temp.zp_u(2) and circle_id = '00000000-0000-4000-8000-0000000ea001' and status = 'ready'), 4::bigint, '39 the net count is unchanged');

-- ===== delete paths, stale flag, access ending =====================================================================
select is(pg_temp.zp_delete(2, pg_temp.zp_id((select v from zp_ids where k = 'rep')), '2026-06-15 23:00:00+00', true), 'ERR P0001 window_closed', '40 remove_submission at the London close is refused');
select is(pg_temp.zp_delete(2, pg_temp.zp_id((select v from zp_ids where k = 'rep')), '2026-06-15 23:00:00+00', false), 'ok', '41 delete_contribution still works after the deadline');
update public.daily_stories set status = 'finalized', current_revision = 1 where circle_id = '00000000-0000-4000-8000-0000000ea001' and local_date = '2026-06-15';
select is(pg_temp.zp_delete(2, pg_temp.zp_id((select v from zp_ids where k = 'p3')), '2026-06-15 23:30:00+00', false), 'ok', '42 deleting from a finalized story succeeds');
select is((select manifest_stale_at is not null from public.daily_stories where circle_id = '00000000-0000-4000-8000-0000000ea001' and local_date = '2026-06-15'), true, '43 the manifest is flagged stale in the same transaction (fail closed)');
update public.circle_memberships set left_at = now(), left_reason = 'left' where circle_id = '00000000-0000-4000-8000-0000000ea001' and user_id = pg_temp.zp_u(2);
select is(pg_temp.zp_begin(2, 60, '2026-06-15 14:00:00+00') || ' / ' || pg_temp.zp_delete(2, pg_temp.zp_id((select v from zp_ids where k = 'p4')), '2026-06-15 14:00:00+00', false),
          'ERR 42501 not_authorized / ok', '44 a former member cannot submit, but can still delete their own contribution');
update public.circles set deleted_at = now() where id = '00000000-0000-4000-8000-0000000ea002';
select is(pg_temp.zp_begin(1, 61, '2026-06-15 14:00:00+00', '00000000-0000-4000-8000-0000000ea002'), 'ERR 42501 not_authorized', '45 a deleted circle accepts nothing');
update public.profiles set deletion_requested_at = now() where id = pg_temp.zp_u(1);
select is(pg_temp.zp_begin(1, 62, '2026-06-15 14:00:00+00') || ' / ' || pg_temp.zp_commit(1, pg_temp.zp_id((select v from zp_ids where k = 'p6')), '2026-06-15 14:00:00+00') || ' / ' || pg_temp.zp_delete(1, pg_temp.zp_id((select v from zp_ids where k = 'p6')), '2026-06-15 14:00:00+00', false),
          'ERR 42501 not_authorized / ERR 42501 not_authorized / ERR 42501 not_authorized', '46 an account with deletion requested cannot begin, commit or delete');

-- ===== grants, bucket, and the public RPCs with the real clock =====================================================
select is((select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'private' and p.proname in ('begin_submission_core', 'commit_submission_core', 'delete_post_core', 'get_submission_options_core',
                                                         'freeze_is_due', 'lock_circle_for_submission', 'post_paths', 'daily_posts_mark_stale')
              and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('service_role', p.oid, 'execute'))),
          0::bigint, '47 the cores and helpers (which take a user and a time) are not executable by any client role');
select is((select (b.public, b.file_size_limit, b.allowed_mime_types)::text from storage.buckets b where b.id = 'photos'),
          '(f,1048576,{image/webp})', '48 the photos bucket is private with a size limit and WebP only');
insert into auth.users (id, email, raw_user_meta_data) values (pg_temp.zp_u(4), 'zp-4@example.invalid', '{"timezone":"UTC"}');
update public.profiles set onboarded_at = now(), age_confirmed_at = now() where onboarded_at is null;   -- Migration 10: circle entry requires onboarding
insert into zp_ids values ('real', pg_temp.zp_as(4, $$select public.create_circle('Real')::text$$));
update public.member_day_windows set active_opens_at = null where story_id in (select id from public.daily_stories where circle_id = (select v::uuid from zp_ids where k = 'real'));   -- legacy rules: this test uses the real clock
select matches(pg_temp.zp_as(4, format($$select (select post_id || '|' || status from public.begin_submission(%L::uuid, %L::uuid))$$, (select v from zp_ids where k = 'real'), pg_temp.zp_req(900))),
               '^[0-9a-f-]{36}\|pending$', '49 the public RPC begins a submission for the creator''s open window with the real clock');
select is(pg_temp.zp_as(4, $$select (select count(*) from public.get_submission_options() where used = 1 and remaining = 3 and has_window and photo_limit = 4)::text$$), '1', '50 get_submission_options reports the deadline window, used 1 and remaining 3');
select is(has_function_privilege('anon', 'public.begin_submission(uuid,uuid,uuid,text,text,integer,smallint,date)', 'execute')::text || ':'
          || (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
               where n.nspname = 'public' and c.relname in ('daily_posts', 'daily_contributions')
                 and (not c.relrowsecurity or has_table_privilege('anon', c.oid, 'select, insert, update, delete')
                      or has_table_privilege('authenticated', c.oid, 'insert, update, delete')
                      or has_table_privilege('service_role', c.oid, 'select, insert, update, delete')))::text,
          'false:0', '51 anon cannot call the RPCs; the post tables have RLS, no client writes, and nothing for anon or service_role');

select * from finish();
rollback;
