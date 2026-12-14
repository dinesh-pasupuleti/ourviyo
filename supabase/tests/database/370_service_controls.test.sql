-- Migration 33: owner controls. Pause, maintenance, thresholds, retention with notice, confirmed purge and the audit log.
begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;

select plan(36);

update public.app_config set uploads_paused = false, maintenance_mode = false, retention_days = null, retention_notice_days = 30,
  storage_total_limit_mb = 900, storage_user_limit_mb = 100, storage_warn_percent = 75;

create function pg_temp.zs_u(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000370' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.zs_try(p_sql text) returns text language plpgsql as $f$
begin execute p_sql; return 'ok'; exception when others then if sqlstate in ('57014', '40P01', '40001') then raise; end if; return sqlerrm; end $f$;
create function pg_temp.zs_status(p_key text) returns text language sql as $$ select private.app_status_core(pg_temp.zs_u(1), now()) ->> p_key $$;

insert into auth.users (id, email, raw_user_meta_data) values (pg_temp.zs_u(1), 'zs-1@example.invalid', '{"timezone":"UTC"}'::jsonb);
insert into public.circles (id, name, owner_id, current_photo_limit) values (pg_temp.zs_u(101), 'Zs', pg_temp.zs_u(1), 4);
insert into public.circle_memberships (circle_id, user_id, role, first_eligible_date) values (pg_temp.zs_u(101), pg_temp.zs_u(1), 'owner', current_date - 400);
insert into public.daily_stories (id, circle_id, local_date, status, photo_limit, freeze_at, finalize_after, current_revision) values
  (pg_temp.zs_u(201), pg_temp.zs_u(101), current_date - 100, 'finalized', 4, now() - interval '101 days', now() - interval '99 days', 1),
  (pg_temp.zs_u(202), pg_temp.zs_u(101), current_date - 2, 'finalized', 4, now() - interval '3 days', now() - interval '1 day', 1);
create function pg_temp.zs_post(p int, p_story int, p_status text, p_age int) returns text language sql as $$
  select pg_temp.zs_try(format(
    'insert into public.daily_posts (id, circle_id, user_id, story_id, local_date, slot, status, request_id, captured_at, captured_at_source, width, height, display_path, thumb_path, committed_at, expires_at)
     select %L, s.circle_id, %L, s.id, s.local_date, %s, %L, gen_random_uuid(), now(), ''client'', 10, 10, %L, %L, %s, %s from public.daily_stories s where s.id = %L',
    pg_temp.zs_u(p), pg_temp.zs_u(1), p % 6 + 1, p_status, 'zs/' || p || '/display.webp', 'zs/' || p || '/thumb.webp',
    case when p_status = 'ready' then format('now() - interval ''%s days''', p_age) else 'null' end,
    case when p_status = 'pending' then 'now() + interval ''10 minutes''' else 'null' end, pg_temp.zs_u(p_story))) $$;

select pg_temp.zs_post(301, 201, 'ready', 100), pg_temp.zs_post(302, 202, 'ready', 2);

-- retention: permanent by default, a change starts a notice period
select is((select retention_days is null and retention_effective_at is null from public.app_config), true, '1 photos are kept permanently by default');
select is((select count(*) from private.retention_due(now() + interval '50 years')), 0::bigint, '2 so nothing is ever due');
update public.app_config set retention_days = 90;
select ok((select retention_effective_at > now() + interval '29 days' from public.app_config), '3 setting a period starts a notice period');
select is((select count(*) from private.retention_due(now())), 0::bigint, '4 even a photo already older than the period is not due yet');
select is(pg_temp.zs_status('retention_days') || ',' || pg_temp.zs_status('expiring_soon'), '90,1', '5 the member is warned');
update public.app_config set retention_effective_at = now() - interval '1 day';
select ok((select retention_effective_at > now() from public.app_config), '6 the notice period cannot be shortened by hand');
select is((select count(*) from private.retention_due(now() + interval '31 days')), 1::bigint, '7 after the notice only the old photo is due');
select is(pg_temp.zs_try('select private.purge_expired_photos(5, now() + interval ''31 days'')'), 'count_changed', '8 a purge needs the exact count');
select is(private.purge_expired_photos(1, now() + interval '31 days'), 1, '9 the confirmed purge deletes it');
select is((select status from public.daily_posts where id = pg_temp.zs_u(301)) || ',' || (select status from public.daily_posts where id = pg_temp.zs_u(302)), 'deleted,ready', '10 and only it');
select is((select count(*) from public.storage_cleanup_queue where path in ('zs/301/display.webp', 'zs/301/thumb.webp')), 2::bigint, '11 image and thumbnail are queued for removal');
select ok((select manifest_stale_at is not null from public.daily_stories where id = pg_temp.zs_u(201)), '12 the story that listed it is marked stale');
select ok(exists (select 1 from private.admin_audit where action = 'purge' and detail ->> 'photos' = '1'), '13 the purge is in the audit log');
update public.app_config set retention_days = null;
select ok((select retention_effective_at is null from public.app_config) and exists (select 1 from private.admin_audit where action = 'config' and detail ? 'retention_days'), '14 permanent again, and changes are audited');

-- thresholds
select is(pg_temp.zs_status('storage'), 'ok', '15 room to spare');
update public.app_config set storage_total_limit_mb = 0;
select is(pg_temp.zs_status('storage') || ',' || pg_temp.zs_post(303, 202, 'pending', 0), 'full,storage_full', '16 a full service refuses new uploads');
update public.app_config set storage_total_limit_mb = 900;

-- pause and maintenance
update public.app_config set uploads_paused = true;
select is(pg_temp.zs_post(303, 202, 'pending', 0), 'uploads_paused', '17 uploads can be paused');
select ok(pg_temp.zs_status('uploads_paused') = 'true' and (select status from public.daily_posts where id = pg_temp.zs_u(302)) = 'ready', '18 existing photos are untouched');
update public.app_config set uploads_paused = false, maintenance_mode = true;
select set_config('request.path', '/rpc/list_memories', true);
select is(pg_temp.zs_try('select private.refuse_in_maintenance()'), 'maintenance', '19 maintenance refuses member requests');
select set_config('request.path', '/rpc/request_account_deletion', true);
select is(pg_temp.zs_try('select private.refuse_in_maintenance()'), 'ok', '20 but never account deletion');
update public.app_config set maintenance_mode = false;
select set_config('request.path', '/rpc/list_memories', true);
select is(pg_temp.zs_try('select private.refuse_in_maintenance()'), 'ok', '21 normal operation resumes');

-- clients can read the settings and change nothing
select is(has_table_privilege('authenticated', 'public.app_config', 'update'), false, '22 a client cannot change a control');
select is(has_function_privilege('authenticated', 'private.purge_expired_photos(integer,timestamptz)', 'execute'), false, '23 or delete by retention');
select is(has_table_privilege('authenticated', 'private.admin_audit', 'select'), false, '24 or read the audit log');

-- the gate as a signed-in member meets it, and the upload policy's permission survives the replacement
select ok(has_function_privilege('authenticated', 'private.can_write_photo(text)', 'execute'), '25 members can still upload');
update public.app_config set maintenance_mode = true;
set local role authenticated;
select set_config('request.path', '/rpc/get_story', true);
do $g$ begin begin perform public.api_gate(); exception when others then perform set_config('zs.answer', sqlerrm, true); end; end $g$;
set local role postgres;
select is(current_setting('zs.answer', true), 'maintenance', '26 the request gate refuses a signed-in member in maintenance');

-- limits: deleted-but-not-removed files still count, and started uploads hold their largest size
update public.app_config set maintenance_mode = false;
insert into storage.objects (bucket_id, name, metadata) values
  ('photos', 'zs/301/display.webp', '{"size": 600000}'), ('photos', 'zs/301/thumb.webp', '{"size": 400000}');
select is((select status from public.daily_posts where id = pg_temp.zs_u(301)) || ',' || (private.photo_bytes() >= 1000000)::text || ',' || (private.photo_bytes(pg_temp.zs_u(1)) >= 1000000)::text,
  'deleted,true,true', '27 a purged photo counts until its files are physically removed');
select pg_temp.zs_post(304, 202, 'pending', 0);
select is(private.reserved_bytes(pg_temp.zs_u(1)), 2097152::bigint, '28 a started upload holds 2 MiB');
insert into storage.objects (bucket_id, name, metadata) values ('photos', 'zs/304/display.webp', '{"size": 97152}');
select is(private.reserved_bytes(pg_temp.zs_u(1)), 2000000::bigint, '29 minus what has arrived');
update public.app_config set storage_total_limit_mb = ceil((private.photo_bytes() + private.reserved_bytes()) / 1048576.0)::int + 1;
select is(pg_temp.zs_post(305, 202, 'pending', 0), 'storage_full', '30 a request that could not fit is refused before it can exceed the limit');

-- the request gate keeps working for every API role (PostgREST runs it before every request)
update public.app_config set storage_total_limit_mb = 900, maintenance_mode = true;
select ok(has_function_privilege('anon', 'public.api_gate()', 'execute') and has_function_privilege('authenticated', 'public.api_gate()', 'execute')
          and has_function_privilege('service_role', 'public.api_gate()', 'execute'), '31 every API role may run the gate');
select ok(exists (select 1 from pg_db_role_setting s join pg_roles r on r.oid = s.setrole, unnest(s.setconfig) c
                   where r.rolname = 'authenticator' and c = 'pgrst.db_pre_request=public.api_gate'), '32 PostgREST is told to run it');
set local role anon;
do $g$ begin perform public.api_gate(); perform set_config('zs.anon', 'ok', true); exception when others then perform set_config('zs.anon', sqlerrm, true); end $g$;
set local role service_role;
do $g$ begin perform public.api_gate(); perform set_config('zs.service', 'ok', true); exception when others then perform set_config('zs.service', sqlerrm, true); end $g$;
set local role postgres;
select is(current_setting('zs.anon', true) || ',' || current_setting('zs.service', true), 'ok,ok', '33 signed-out and server requests pass in maintenance');
update public.app_config set maintenance_mode = false;

-- an announced date never moves earlier
update public.app_config set retention_days = null, retention_notice_days = 60;
update public.app_config set retention_days = 90;
create temp table zs_told as select retention_effective_at as at from public.app_config;
update public.app_config set retention_notice_days = 14;
update public.app_config set retention_days = 30;
select ok((select c.retention_effective_at >= t.at from public.app_config c, zs_told t), '34 shortening the period never brings the announced date forward');
update public.app_config set retention_days = null, retention_notice_days = 30, storage_total_limit_mb = ceil((private.photo_bytes() + private.reserved_bytes()) / 1048576.0)::int + 1;
select is(pg_temp.zs_status('storage'), 'full', '35 the app is told full when a new upload would be refused');
select is((select file_size_limit * 2 from storage.buckets where id = 'photos'), 2097152::bigint, '36 the reservation matches the largest possible upload');

select * from finish();
rollback;
