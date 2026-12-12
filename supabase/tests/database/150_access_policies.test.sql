-- Migration 6: access predicates and policies. SQL-LEVEL policy tests: roles are impersonated with
-- request.jwt.claims and queries run against public tables and storage.objects. These do NOT replace the real
-- Storage REST API tests (list, download, createSignedUrl by another member, late joiner, former member, ...),
-- which are a mandatory Phase 4 acceptance gate. Synthetic data, rolled back.
-- Migration 16 (image access lockdown) removed every client Storage SELECT and UPDATE policy: assertions 32-39, 44, 48
-- and 49 now prove the lockdown (no client sees any object row; reads go through authorize_image_access, file 220).
begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;

select plan(52);
update public.app_config set max_circle_members = 20, max_circles_per_user = 5, pending_upload_ttl_minutes = 30, reminder_lead_minutes = 30, active_day_start = '06:00';   -- pinned transaction-locally: shared committed state (e.g. a concurrency run) must not leak in

create function pg_temp.zq_u(n int) returns uuid language sql immutable
  as $$ select ('00000000-0000-4000-8000-0000000f' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.zq_as(n int, p_sql text) returns text language plpgsql as $f$
declare r text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', pg_temp.zq_u(n)::text, 'role', 'authenticated')::text, true);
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
create function pg_temp.zq_k() returns uuid language sql immutable as $$ select '00000000-0000-4000-8000-0000000fa001'::uuid $$;

-- u1 (UTC, owner), u2 (London), u3 (late joiner, UTC), u4 (stranger)
insert into auth.users (id, email, raw_user_meta_data) values
  (pg_temp.zq_u(1), 'zq-1@example.invalid', '{"timezone":"UTC"}'),
  (pg_temp.zq_u(2), 'zq-2@example.invalid', '{"timezone":"Europe/London"}'),
  (pg_temp.zq_u(3), 'zq-3@example.invalid', '{"timezone":"UTC"}'),
  (pg_temp.zq_u(4), 'zq-4@example.invalid', '{"timezone":"UTC"}');
update public.profiles set onboarded_at = now(), age_confirmed_at = now() where onboarded_at is null;   -- Migration 10: circle entry requires onboarding
insert into public.circles (id, name, owner_id, current_photo_limit, frozen_through_date) values (pg_temp.zq_k(), 'zq', pg_temp.zq_u(1), 4, date '2026-06-14');
insert into public.circle_photo_limits (circle_id, effective_from_date, photo_limit, set_by) values (pg_temp.zq_k(), date '2026-06-14', 4, pg_temp.zq_u(1));
insert into public.circle_memberships (circle_id, user_id, role, first_eligible_date) values
  (pg_temp.zq_k(), pg_temp.zq_u(1), 'owner', date '2026-06-15'), (pg_temp.zq_k(), pg_temp.zq_u(2), 'member', date '2026-06-15');
select private.ensure_frozen_as_of(pg_temp.zq_k(), timestamptz '2026-06-15 00:00:00+00');
update public.member_day_windows set active_opens_at = null where story_id in (select id from public.daily_stories where circle_id = pg_temp.zq_k());   -- migration 19: this file proves the legacy whole-day rules
-- story S (06-15): reveals u1 06-16 08:00Z, u2 06-16 07:00Z. Posts: u1 ready P1, u1 pending P3, u2 ready P2.
create temp table zq_s as select id from public.daily_stories where circle_id = pg_temp.zq_k();
create function pg_temp.zq_post(p_id text, p_user int, p_status text) returns void language plpgsql as $f$
declare v_paths record;
begin
  select * into v_paths from private.post_paths(pg_temp.zq_k(), date '2026-06-15', pg_temp.zq_u(p_user), p_id::uuid);
  insert into public.daily_posts (id, circle_id, user_id, story_id, local_date, slot, status, request_id, display_path, thumb_path,
                                  committed_at, width, height, captured_at, expires_at)
  values (p_id::uuid, pg_temp.zq_k(), pg_temp.zq_u(p_user), (select id from zq_s), date '2026-06-15',
          case p_user when 1 then (case p_status when 'ready' then 1 else 2 end) else 1 end, p_status, gen_random_uuid(),
          v_paths.display_path, v_paths.thumb_path,
          case when p_status = 'ready' then timestamptz '2026-06-15 12:00:00+00' end, case when p_status = 'ready' then 1080 end,
          case when p_status = 'ready' then 1440 end, case when p_status = 'ready' then timestamptz '2026-06-15 12:00:00+00' end,
          case when p_status = 'pending' then now() + interval '1 day' end);
  insert into storage.objects (bucket_id, name) values ('photos', v_paths.display_path), ('photos', v_paths.thumb_path);
end $f$;
select pg_temp.zq_post('00000000-0000-4000-8000-0000000fb001', 1, 'ready');
select pg_temp.zq_post('00000000-0000-4000-8000-0000000fb003', 1, 'pending');
select pg_temp.zq_post('00000000-0000-4000-8000-0000000fb002', 2, 'ready');
insert into public.daily_contributions values (pg_temp.zq_k(), pg_temp.zq_u(1), date '2026-06-15'), (pg_temp.zq_k(), pg_temp.zq_u(2), date '2026-06-15');
update public.daily_stories set status = 'finalized', current_revision = 1, finalized_at = now() where id = (select id from zq_s);
insert into public.story_manifests (story_id, revision, manifest_version, generator_version, manifest) values ((select id from zq_s), 1, 1, 'test', '{}');

-- ===== the viewing predicate (explicit viewer and instant) =================================================
select is(private.story_viewable(pg_temp.zq_u(2), (select id from zq_s), '2026-06-16 07:00:00+00'), true, '1 London member: viewable exactly at their reveal instant');
select is(private.story_viewable(pg_temp.zq_u(2), (select id from zq_s), '2026-06-16 06:59:59.999999+00'), false, '2 and not one microsecond earlier');
select is(private.story_viewable(pg_temp.zq_u(1), (select id from zq_s), '2026-06-16 08:00:00+00') and not private.story_viewable(pg_temp.zq_u(1), (select id from zq_s), '2026-06-16 07:59:59+00'), true, '3 each member has their own reveal instant (UTC member: 08:00Z)');
update public.daily_stories set status = 'open' where id = (select id from zq_s);
select is(private.story_viewable(pg_temp.zq_u(1), (select id from zq_s), '2026-07-01 00:00:00+00'), false, '4 an open (unfinalized) story is never viewable');
update public.daily_stories set status = 'empty' where id = (select id from zq_s);
select is(private.story_viewable(pg_temp.zq_u(1), (select id from zq_s), '2026-07-01 00:00:00+00'), false, '5 an empty story is never viewable');
update public.daily_stories set status = 'finalized', current_revision = 0 where id = (select id from zq_s);
select is(private.story_viewable(pg_temp.zq_u(1), (select id from zq_s), '2026-07-01 00:00:00+00'), false, '6 a story without a manifest revision is not viewable');
update public.daily_stories set current_revision = 1 where id = (select id from zq_s);
select is(private.story_viewable(pg_temp.zq_u(4), (select id from zq_s), '2026-07-01 00:00:00+00'), false, '7 a non-member never sees it');
update public.circle_memberships set left_at = now(), left_reason = 'removed' where circle_id = pg_temp.zq_k() and user_id = pg_temp.zq_u(2);
select is(private.story_viewable(pg_temp.zq_u(2), (select id from zq_s), '2026-07-01 00:00:00+00'), false, '8 a removed member loses access immediately');
-- rejoin with a new period: earlier dates stay hidden
insert into public.circle_memberships (circle_id, user_id, role, first_eligible_date) values (pg_temp.zq_k(), pg_temp.zq_u(2), 'member', date '2026-06-17');
select is(private.story_viewable(pg_temp.zq_u(2), (select id from zq_s), '2026-07-01 00:00:00+00'), false, '9 a rejoiner does not see dates before their new period (the gap)');
-- late joiner, even with a reveal row (defence in depth)
insert into public.circle_memberships (circle_id, user_id, role, first_eligible_date) values (pg_temp.zq_k(), pg_temp.zq_u(3), 'member', date '2026-06-16');
insert into public.story_member_reveals (story_id, user_id, reveal_at) values ((select id from zq_s), pg_temp.zq_u(3), '2026-06-16 08:00:00+00');
select is(private.story_viewable(pg_temp.zq_u(3), (select id from zq_s), '2026-07-01 00:00:00+00'), false, '10 a late joiner (eligible from 06-16) never sees 06-15');
delete from public.circle_memberships where circle_id = pg_temp.zq_k() and user_id = pg_temp.zq_u(2) and left_at is null;
update public.circle_memberships set left_at = null, left_reason = null where circle_id = pg_temp.zq_k() and user_id = pg_temp.zq_u(2) and left_at is not null;   -- restore u2 as an original member
update public.circles set deleted_at = now() where id = pg_temp.zq_k();
select is(private.story_viewable(pg_temp.zq_u(1), (select id from zq_s), '2026-07-01 00:00:00+00'), false, '11 a deleted circle is not viewable by anyone');
update public.circles set deleted_at = null where id = pg_temp.zq_k();

-- ===== author access ====================================================================================================
select is(pg_temp.zq_as(1, $$select private.is_author_accessible('00000000-0000-4000-8000-0000000fb001')::text$$), 'true', '12 the author is accessible');
select is(pg_temp.zq_as(2, $$select private.is_author_accessible('00000000-0000-4000-8000-0000000fb001')::text$$), 'false', '13 another user is not the author');
update public.circles set deleted_at = now() where id = pg_temp.zq_k();
select is(pg_temp.zq_as(1, $$select private.is_author_accessible('00000000-0000-4000-8000-0000000fb001')::text$$), 'false', '14 author access ends with circle deletion');
update public.circles set deleted_at = null where id = pg_temp.zq_k();
update public.profiles set deletion_requested_at = now() where id = pg_temp.zq_u(1);
select is(pg_temp.zq_as(1, $$select private.is_author_accessible('00000000-0000-4000-8000-0000000fb001')::text$$), 'false', '15 and with a deletion request');
update public.profiles set deletion_requested_at = null where id = pg_temp.zq_u(1);
-- since migration 23 the request also marks the author's finalized stories stale (fail closed); a real request is never undone,
-- so the fixture clears the flag together with the request
update public.daily_stories set manifest_stale_at = null where id = (select id from zq_s);

-- ===== table policies (real clock: the June story is long revealed) =======================================================
select is(pg_temp.zq_as(4, $$select count(*)::text from public.daily_posts$$) || ',' || pg_temp.zq_as(4, $$select count(*)::text from public.daily_stories$$), '0,0', '16 a stranger sees no posts and no stories');
select is(pg_temp.zq_as(2, format($$select count(*)::text from public.daily_posts where user_id = %L$$, pg_temp.zq_u(1))), '1', '17 a member sees another member''s READY post only (the pending one is hidden)');
select is(pg_temp.zq_as(1, $$select count(*)::text from public.daily_posts where user_id = auth.uid()$$), '2', '18 the author sees their own pending and ready posts');
update public.story_member_reveals set reveal_at = now() + interval '1 day' where story_id = (select id from zq_s) and user_id = pg_temp.zq_u(2);
select is(pg_temp.zq_as(2, format($$select count(*)::text from public.daily_posts where user_id = %L$$, pg_temp.zq_u(1))), '0', '19 before their reveal the member sees none of the others'' posts');
select is(pg_temp.zq_as(2, $$select count(*)::text from public.daily_posts where user_id = auth.uid()$$), '1', '20 but always their own');
select is(pg_temp.zq_as(2, $$select count(*)::text from public.daily_stories$$) || ',' || pg_temp.zq_as(1, $$select count(*)::text from public.daily_stories$$), '0,1', '21 story rows only through the viewing predicate');
select is(pg_temp.zq_as(2, $$select count(*)::text from public.story_manifests$$) || ',' || pg_temp.zq_as(1, $$select count(*)::text from public.story_manifests$$), '0,1', '22 manifests likewise');
update public.story_member_reveals set reveal_at = '2026-06-16 07:00:00+00' where story_id = (select id from zq_s) and user_id = pg_temp.zq_u(2);
update public.daily_stories set manifest_stale_at = now() where id = (select id from zq_s);
select is(pg_temp.zq_as(1, $$select count(*)::text from public.story_manifests$$), '0', '23 a stale-flagged manifest is not served (fail closed)');
update public.daily_stories set manifest_stale_at = null, current_revision = 2 where id = (select id from zq_s);
select is(pg_temp.zq_as(1, $$select count(*)::text from public.story_manifests$$), '0', '24 only the current revision is served');
update public.daily_stories set current_revision = 1 where id = (select id from zq_s);
select is(pg_temp.zq_as(1, $$select count(*)::text from public.story_manifests$$), '1', '25 the current, fresh manifest is served');
select is(pg_temp.zq_as(2, $$select count(*)::text from public.daily_contributions$$) || ',' || pg_temp.zq_as(3, $$select count(*)::text from public.daily_contributions$$) || ',' || pg_temp.zq_as(4, $$select count(*)::text from public.daily_contributions$$),
          '2,0,0', '26 contributions: current members for their period''s dates; a late joiner and a stranger see none of 06-15');
select is(pg_temp.zq_as(2, format($$select count(*)::text from public.profiles where id = %L$$, pg_temp.zq_u(1))), '0', '27 another user''s profile row is not readable through the table');
select is(pg_temp.zq_as(2, $$select count(*)::text from public.get_contributor_profiles()$$) || ',' || pg_temp.zq_as(3, $$select count(*)::text from public.get_contributor_profiles()$$), '2,1', '28 contributor profiles: self plus contributors to viewable stories; a late joiner sees only themselves');
select is(has_function_privilege('anon', 'public.get_contributor_profiles()', 'execute')::text || ',' || has_function_privilege('authenticated', 'public.get_contributor_profiles()', 'execute')::text, 'false,true', '29 contributor profiles are callable by authenticated only');
select is(pg_temp.zq_as(2, $$select request_id::text from public.daily_posts limit 1$$) || '|' || pg_temp.zq_as(2, $$select deleted_at::text from public.daily_posts limit 1$$), 'ERR 42501 permission denied for table daily_posts|ERR 42501 permission denied for table daily_posts', '30 request_id and deleted_at are not readable by clients');
select is((select string_agg(x, ',' order by x collate "C") from (
            select pg_temp.zq_as(1, 'delete from public.daily_posts') x
            union all select pg_temp.zq_as(1, 'update public.daily_stories set status = ''open''')
            union all select pg_temp.zq_as(1, 'insert into public.story_manifests (story_id, revision, manifest_version, generator_version, manifest) select id, 9, 1, ''x'', ''{}'' from public.daily_stories limit 1')) s),
          'ERR 42501 permission denied for table daily_posts,ERR 42501 permission denied for table daily_stories,ERR 42501 permission denied for table story_manifests', '31 no client DML on posts, stories or manifests');

-- ===== Storage SELECT policy (SQL level) ==========================================================================================
select is(pg_temp.zq_as(2, format($$select count(*)::text from storage.objects where bucket_id = 'photos' and name like %L$$, pg_temp.zq_k() || '/2026-06-15/' || pg_temp.zq_u(1) || '/%')), '0', '32 even a revealed member sees none of the other member''s objects (no client Storage SELECT policy)');
update public.story_member_reveals set reveal_at = now() + interval '1 day' where story_id = (select id from zq_s) and user_id = pg_temp.zq_u(2);
select is(pg_temp.zq_as(2, $$select count(*)::text from storage.objects where bucket_id = 'photos'$$), '0', '33 before their reveal a member sees no objects either, not even their own');
update public.story_member_reveals set reveal_at = '2026-06-16 07:00:00+00' where story_id = (select id from zq_s) and user_id = pg_temp.zq_u(2);
select is(pg_temp.zq_as(1, $$select count(*)::text from storage.objects where bucket_id = 'photos'$$), '0', '34 the author cannot list or read their own pending and ready objects directly');
select is(pg_temp.zq_as(4, $$select count(*)::text from storage.objects where bucket_id = 'photos'$$) || ',' || pg_temp.zq_as(3, $$select count(*)::text from storage.objects where bucket_id = 'photos'$$), '0,0', '35 a stranger and a late joiner read nothing (as does everyone)');
update public.daily_posts set status = 'deleted', deleted_at = now(), slot = null where id = '00000000-0000-4000-8000-0000000fb001';
select is(pg_temp.zq_as(1, $$select count(*)::text from storage.objects where bucket_id = 'photos' and name like '%/00000000-0000-4000-8000-0000000fb001/%'$$) || ',' || pg_temp.zq_as(2, $$select count(*)::text from storage.objects where bucket_id = 'photos' and name like '%fb001%'$$), '0,0', '36 a deleted post''s objects are unreachable for everyone, the author included (unchanged outcome)');
update public.circle_memberships set left_at = now(), left_reason = 'left' where circle_id = pg_temp.zq_k() and user_id = pg_temp.zq_u(2) and left_at is null;
select is(pg_temp.zq_as(2, $$select count(*)::text from storage.objects where bucket_id = 'photos'$$), '0', '37 a former member has no direct Storage read either (own retained photos are served by authorize_image_access)');
update public.circles set deleted_at = now() where id = pg_temp.zq_k();
select is(pg_temp.zq_as(1, $$select count(*)::text from storage.objects where bucket_id = 'photos'$$) || ',' || pg_temp.zq_as(2, $$select count(*)::text from storage.objects where bucket_id = 'photos'$$), '0,0', '38 after circle deletion nobody reads anything (unchanged outcome)');
update public.circles set deleted_at = null where id = pg_temp.zq_k();
update public.profiles set deletion_requested_at = now() where id = pg_temp.zq_u(1);
select is(pg_temp.zq_as(1, $$select count(*)::text from storage.objects where bucket_id = 'photos'$$), '0', '39 and after an account deletion request (unchanged outcome)');
update public.profiles set deletion_requested_at = null where id = pg_temp.zq_u(1);

-- ===== Storage INSERT / UPDATE / DELETE policies (real clock: a circle created now) =================================================
create temp table zq_r as select pg_temp.zq_as(1, $$select public.create_circle('R')::text$$) as circle;
update public.member_day_windows set active_opens_at = null where story_id in (select id from public.daily_stories where circle_id = (select circle::uuid from zq_r));   -- legacy rules: real clock
create temp table zq_p as select split_part(pg_temp.zq_as(1, format($$select (select post_id || '|' || status from public.begin_submission(%L::uuid, gen_random_uuid()))$$, (select circle from zq_r))), '|', 1) as post;
select is((select count(*) from zq_p where post ~ '^[0-9a-f-]{36}$'), 1::bigint, '40 setup: a pending submission exists in a freshly created circle');
select is(pg_temp.zq_as(1, format($$insert into storage.objects (bucket_id, name) select 'photos', display_path from public.daily_posts where id = %L::uuid returning 'inserted'$$, (select post from zq_p))), 'inserted', '41 the author may insert the object of their matching pending post');
select is(pg_temp.zq_as(1, format($$insert into storage.objects (bucket_id, name) values ('photos', %L) returning 'inserted'$$, (select circle from zq_r) || '/2026-12-01/' || pg_temp.zq_u(1) || '/' || gen_random_uuid() || '/display.webp')) like 'ERR 42501%', true, '42 an object without a matching pending post is refused');
select is(pg_temp.zq_as(2, format($$insert into storage.objects (bucket_id, name) values ('photos', %L) returning 'inserted'$$,
                         (select thumb_path from public.daily_posts where id = (select post from zq_p)::uuid))) like 'ERR 42501%', true, '43 another user cannot write the author''s path');
select is(pg_temp.zq_as(1, format($$update storage.objects set metadata = '{}'::jsonb where name in (select display_path from public.daily_posts where id = %L::uuid) returning 'updated'$$, (select post from zq_p))), 'null', '44 no client UPDATE policy: overwrite is refused even while the post is pending (uploads never use upsert)');

update public.daily_posts set expires_at = now() - interval '1 minute' where id = (select post from zq_p)::uuid;
select is(pg_temp.zq_as(1, format($$insert into storage.objects (bucket_id, name) select 'photos', thumb_path from public.daily_posts where id = %L::uuid returning 'inserted'$$, (select post from zq_p))) like 'ERR 42501%', true, '45 an expired pending post cannot be uploaded to');
update public.daily_posts set expires_at = now() + interval '10 minutes' where id = (select post from zq_p)::uuid;
update public.member_day_windows set opens_at = now() - interval '2 hours', closes_at = now() - interval '1 second' where story_id = (select story_id from public.daily_posts where id = (select post from zq_p)::uuid) and user_id = pg_temp.zq_u(1);
select is(pg_temp.zq_as(1, format($$insert into storage.objects (bucket_id, name) select 'photos', thumb_path from public.daily_posts where id = %L::uuid returning 'inserted'$$, (select post from zq_p))) like 'ERR 42501%', true, '46 a closed window refuses uploads (server clock)');
update public.member_day_windows set opens_at = now() - interval '2 hours', closes_at = now() + interval '1 hour' where story_id = (select story_id from public.daily_posts where id = (select post from zq_p)::uuid) and user_id = pg_temp.zq_u(1);
select is((pg_temp.zq_as(1, format($$delete from storage.objects where name in (select display_path from public.daily_posts where id = %L::uuid) returning 'deleted'$$, (select post from zq_p))) like 'ERR%'
           or pg_temp.zq_as(1, format($$delete from storage.objects where name in (select display_path from public.daily_posts where id = %L::uuid) returning 'deleted'$$, (select post from zq_p))) = 'null')
          and exists (select 1 from storage.objects o join public.daily_posts d on d.display_path = o.name where d.id = (select post from zq_p)::uuid), true, '47 clients cannot delete objects (no DELETE policy); the object remains');
update public.daily_posts set status = 'ready', slot = 1, committed_at = now(), width = 1, height = 1, captured_at = now() where id = (select post from zq_p)::uuid;
select is(pg_temp.zq_as(1, format($$update storage.objects set metadata = '{}'::jsonb where name in (select display_path from public.daily_posts where id = %L::uuid) returning 'updated'$$, (select post from zq_p))), 'null', '48 a committed (ready) photo can no longer be overwritten');
select is((select string_agg(policyname || ':' || cmd, ',' order by policyname) from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname like 'photos\_%'),
          'photos_insert:INSERT', '49 exactly one photo policy (INSERT); none for SELECT, UPDATE or DELETE');
-- rejoin-gap writes (security review): a rejoiner's OLD window for an earlier date must not accept new content
update public.circle_memberships set left_at = now(), left_reason = 'left' where circle_id = pg_temp.zq_k() and user_id = pg_temp.zq_u(1) and left_at is null;
insert into public.circle_memberships (circle_id, user_id, role, first_eligible_date) values (pg_temp.zq_k(), pg_temp.zq_u(1), 'owner', date '2026-06-16');
update public.daily_stories set status = 'open' where id = (select id from zq_s);
create function pg_temp.zq_try(p_sql text) returns text language plpgsql as $f$
declare r text;
begin execute p_sql into r; return coalesce(r, 'null'); exception when others then return 'ERR ' || sqlstate || ' ' || sqlerrm; end $f$;
select is(pg_temp.zq_try(format($$select (select post_id::text from private.begin_submission_core(%L, '2026-06-15 12:00:00+00', %L, gen_random_uuid(), null))$$, pg_temp.zq_u(1), pg_temp.zq_k())),
          'ERR P0001 no_open_window', '50 a rejoiner cannot begin a submission in their old (gap-date) window');
select is(pg_temp.zq_try(format($$select private.commit_submission_core(%L, '2026-06-15 12:05:00+00', '00000000-0000-4000-8000-0000000fb003', 1080, 1440, null)$$, pg_temp.zq_u(1))),
          'ERR 42501 not_authorized', '51 nor commit a pending post that was started before they left');
select is(pg_temp.zq_try(format($$select count(*)::text from private.get_submission_options_core(%L, '2026-06-15 12:05:00+00')$$, pg_temp.zq_u(1))), '0', '52 and get_submission_options offers no gap-date window');
select * from finish();
rollback;
