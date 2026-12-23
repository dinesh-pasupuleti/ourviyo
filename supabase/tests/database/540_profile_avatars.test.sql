-- Profile pictures: set/remove/replace avatar, who may see it, pending-upload cleanup, display name, deletion cleanup. Synthetic data, rolled back.
begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;

select plan(28);

update public.app_config set max_circle_members = 20, max_circles_per_user = 5, active_day_start = '06:00';

create function pg_temp.zb_u(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000540' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.zb_k(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000541' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.zb_try(p_sql text) returns text language plpgsql as $f$
declare r text;
begin execute p_sql into r; return coalesce(r, 'null'); exception when others then if sqlstate in ('57014', '40P01', '40001') then raise; end if; return 'ERR ' || sqlstate || ' ' || sqlerrm; end $f$;
create function pg_temp.zb_as(n int, p_sql text) returns text language plpgsql as $f$
declare r text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', pg_temp.zb_u(n)::text, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    execute p_sql into r;
    perform set_config('role', 'postgres', true);
    return coalesce(r, 'null');
  exception when others then
    perform set_config('role', 'postgres', true);
    if sqlstate in ('57014', '40P01', '40001') then raise; end if;
    return 'ERR ' || sqlstate || ' ' || sqlerrm;
  end;
end $f$;

-- users: 1, 2, 4..9 UTC; 3 Kolkata; 10 UTC (second circle)
insert into auth.users (id, email, raw_user_meta_data)
  select pg_temp.zb_u(g), 'zb-' || g || '@example.invalid', json_build_object('timezone', case when g = 3 then 'Asia/Kolkata' else 'UTC' end)::jsonb
    from generate_series(1, 12) g;
update public.profiles set onboarded_at = now(), age_confirmed_at = now(), display_name = 'Zr ' || substr(id::text, 33, 4) where id::text like '00000000-0000-4000-8000-00000540%';

create function pg_temp.zb_circle(p_n int, p_date date, p_at timestamptz, p_users int[]) returns void language plpgsql as $f$
declare u int;
begin
  insert into public.circles (id, name, owner_id, current_photo_limit, frozen_through_date) values (pg_temp.zb_k(p_n), 'Circle ' || p_n, pg_temp.zb_u(p_users[1]), 4, p_date - 1);
  insert into public.circle_photo_limits (circle_id, effective_from_date, photo_limit, set_by) values (pg_temp.zb_k(p_n), p_date - 1, 4, pg_temp.zb_u(p_users[1]));
  foreach u in array p_users loop
    insert into public.circle_memberships (circle_id, user_id, role, first_eligible_date)
      values (pg_temp.zb_k(p_n), pg_temp.zb_u(u), case when u = p_users[1] then 'owner' else 'member' end, p_date);
  end loop;
  perform private.ensure_frozen_as_of(pg_temp.zb_k(p_n), p_at);
end $f$;

select pg_temp.zb_circle(1, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[1, 2, 3, 6]);
create function pg_temp.q(p_path text) returns bigint language sql as $$ select count(*) from public.storage_cleanup_queue where bucket = 'avatars' and path = p_path $$;
create function pg_temp.obj(p_path text) returns void language sql as $$ insert into storage.objects (bucket_id, name) values ('avatars', p_path) $$;
create temp table zb_v (k text primary key, v text);

select is(pg_temp.zb_as(1, $$select public.set_avatar('builtin', '5')$$), 'builtin:5', '1 a built-in avatar is set');
select is(pg_temp.zb_as(1, $$select public.set_avatar('builtin', '21')$$) like 'ERR 22023%', true, '2 an unknown built-in is refused');
select is(pg_temp.zb_as(2, format($$select string_agg(avatar_path, ',') from public.get_avatars(array[%L::uuid])$$, pg_temp.zb_u(1))), 'builtin:5', '3 a circle mate sees it');
select is(pg_temp.zb_as(5, format($$select count(*)::text from public.get_avatars(array[%L::uuid])$$, pg_temp.zb_u(1))), '0', '4 a stranger sees nothing');
select is(pg_temp.zb_as(1, $$select count(*)::text from public.get_avatars((select array_agg(gen_random_uuid()) from generate_series(1, 51)))$$) like 'ERR 22023%', true, '5 more than 50 ids is refused');

insert into zb_v select 'p1', pg_temp.zb_as(1, 'select public.begin_avatar_upload()');
select is((select v like pg_temp.zb_u(1)::text || '/%.webp' from zb_v where k = 'p1'), true, '6 the upload path is inside the user''s own folder');
select is(pg_temp.zb_as(1, format($$select public.set_avatar('upload', %L)$$, (select v from zb_v where k = 'p1'))), 'ERR P0002 not_available', '7 confirming before the file exists is refused');
select is(pg_temp.zb_as(2, format($$insert into storage.objects (bucket_id, name) values ('avatars', %L)$$, pg_temp.zb_u(2)::text || '/x.webp')) like 'ERR 42501%', true, '8 nobody may write a path that was not registered for them');
select is(pg_temp.zb_as(1, format($$with i as (insert into storage.objects (bucket_id, name) values ('avatars', %L) returning 1) select 'written'$$, (select v from zb_v where k = 'p1'))) like 'ERR%' , false, '9 the registered path can be written');
select is(pg_temp.zb_as(1, format($$select public.set_avatar('upload', %L)$$, (select v from zb_v where k = 'p1'))), (select v from zb_v where k = 'p1'), '10 the upload is confirmed and becomes the avatar');
select is(pg_temp.zb_as(2, format($$select string_agg(path, ',') from public.authorize_avatar_access(array[%L::uuid, %L::uuid])$$, pg_temp.zb_u(1), pg_temp.zb_u(6))), (select v from zb_v where k = 'p1'), '11 signing is authorised for the picture of a circle mate, not for built-ins');
select is(pg_temp.zb_as(5, format($$select count(*)::text from public.authorize_avatar_access(array[%L::uuid])$$, pg_temp.zb_u(1))), '0', '12 and never for a stranger');

insert into zb_v select 'p2', pg_temp.zb_as(1, 'select public.begin_avatar_upload()');
select pg_temp.obj((select v from zb_v where k = 'p2'));
select pg_temp.zb_as(1, format($$select public.set_avatar('upload', %L)$$, (select v from zb_v where k = 'p2')));
select is(pg_temp.q((select v from zb_v where k = 'p1')), 1::bigint, '13 replacing queues the old file for removal');
select is(pg_temp.q((select v from zb_v where k = 'p2')), 0::bigint, '14 and keeps the new one');
select is(pg_temp.zb_as(1, $$select coalesce(public.set_avatar('none', null), 'initials')$$), 'initials', '15 removing returns to initials');
select is(pg_temp.q((select v from zb_v where k = 'p2')), 1::bigint, '16 and queues that file too');
insert into zb_v select 'p3', pg_temp.zb_as(1, 'select public.begin_avatar_upload()');
select pg_temp.obj((select v from zb_v where k = 'p3'));
select pg_temp.zb_as(1, $$select public.set_avatar('builtin', '3')$$);
select is(pg_temp.q((select v from zb_v where k = 'p3')), 1::bigint, '17 an abandoned pending upload is queued for removal');
select is((select count(*) from public.avatar_uploads where user_id = pg_temp.zb_u(1)), 0::bigint, '18 and no pending row stays');

select is(pg_temp.zb_as(3, format($$select public.block_member(%L)$$, pg_temp.zb_u(2))), 'null', '19 user 3 blocks user 2');
select is(pg_temp.zb_as(3, format($$select count(*)::text from public.get_avatars(array[%L::uuid])$$, pg_temp.zb_u(2))), '0', '20 the blocker no longer sees that avatar');
select is(pg_temp.zb_as(2, format($$select count(*)::text from public.get_avatars(array[%L::uuid])$$, pg_temp.zb_u(3))), '0', '21 nor the blocked person the blocker''s');

select is(pg_temp.zb_as(6, $$select public.set_display_name('  New Name ')$$), 'New Name', '22 the display name is trimmed and saved');
select is(pg_temp.zb_as(6, $$select public.set_display_name('   ')$$) like 'ERR 22023%' and pg_temp.zb_as(6, format($$select public.set_display_name(%L)$$, repeat('a', 51))) like 'ERR 22023%' and pg_temp.zb_as(6, format($$select public.set_display_name(%L)$$, 'a' || chr(8238) || 'b')) like 'ERR 22023%', true, '23 empty, too long or direction-override names are refused');

update public.profiles set avatar_path = pg_temp.zb_u(7)::text || '/' || gen_random_uuid()::text || '.webp' where id = pg_temp.zb_u(7);
delete from public.profiles where id = pg_temp.zb_u(7);
select is((select count(*) from public.profiles where id = pg_temp.zb_u(7)), 0::bigint, '24 an account row can be deleted');
select is((select count(*) from public.storage_cleanup_queue where bucket = 'avatars' and path like pg_temp.zb_u(7)::text || '/%'), 1::bigint, '25 and its picture is queued for removal');
select ok(not has_function_privilege('anon', 'public.get_avatars(uuid[])', 'execute') and has_function_privilege('authenticated', 'public.set_avatar(text,text)', 'execute')
          and not has_function_privilege('authenticated', 'private.set_avatar_core(uuid,text,text)', 'execute') and not has_function_privilege('authenticated', 'private.visible_avatars(uuid,uuid[])', 'execute'), '26 signed-in users only; cores unreachable');

update public.profiles set onboarded_at = null where id = pg_temp.zb_u(5);
select ok(pg_temp.zb_as(5, 'select public.begin_avatar_upload()') like 'ERR 42501%' and pg_temp.zb_as(5, $$select public.set_avatar('builtin', '2')$$) like 'ERR 42501%',
          '27 before onboarding a user can neither start an upload nor set a picture');
create function pg_temp.zb_loop(n int) returns text language plpgsql as $f$
declare r text; i int;
begin for i in 1..n loop r := pg_temp.zb_as(3, 'select public.begin_avatar_upload()'); end loop; return r; end $f$;
select ok(pg_temp.zb_loop(19) not like 'ERR%' and pg_temp.zb_as(3, 'select public.begin_avatar_upload()') not like 'ERR%' and pg_temp.zb_as(3, 'select public.begin_avatar_upload()') like 'ERR P0001%',
          '28 picture changes are rate limited per user and hour (20)');

select * from finish();
rollback;
