-- Migration 16: image access lockdown. The photos bucket has only the INSERT policy; public.authorize_image_access
-- (called by the sign-images Edge Function with the caller's JWT) authorizes only the caller's own READY posts and
-- applies an atomic per-user rate limit. Roles are impersonated with request.jwt.claims. Synthetic data, rolled back.
begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;

select plan(45);

create function pg_temp.zi_u(n int) returns uuid language sql immutable
  as $$ select ('00000000-0000-4000-8000-00000220' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.zi_p(n int) returns uuid language sql immutable
  as $$ select ('00000000-0000-4000-8000-00000221' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.zi_k(n int) returns uuid language sql immutable
  as $$ select ('00000000-0000-4000-8000-00000222' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.zi_as(n int, p_sql text) returns text language plpgsql as $f$
declare r text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', pg_temp.zi_u(n)::text, 'role', 'authenticated')::text, true);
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
create function pg_temp.zi_anon(p_sql text) returns text language plpgsql as $f$
declare r text;
begin
  perform set_config('request.jwt.claims', '', true);
  perform set_config('role', 'anon', true);
  begin
    execute p_sql into r;
    perform set_config('role', 'postgres', true);
    return coalesce(r, 'null');
  exception when others then
    perform set_config('role', 'postgres', true);
    return 'ERR ' || sqlstate || ' ' || sqlerrm;
  end;
end $f$;
create function pg_temp.zi_try(p_sql text) returns text language plpgsql as $f$
declare r text;
begin execute p_sql into r; return coalesce(r, 'null'); exception when others then return 'ERR ' || sqlstate || ' ' || sqlerrm; end $f$;
-- caller n asks for the given post numbers; result is the returned post numbers (hex, comma separated) or the error
create function pg_temp.zi_ids(n int, p_posts int[], p_variant text) returns text language sql as $f$
  select pg_temp.zi_as(n, format($$select coalesce(string_agg(right(post_id::text, 4), ',' order by post_id), 'none') from public.authorize_image_access(%L::uuid[], %L)$$,
    (select coalesce(array_agg(pg_temp.zi_p(x)), '{}') from unnest(p_posts) x), p_variant)) $f$;

-- users: 1 author/owner, 2 member, 3 stranger, 4 former member (left), 5 removed member, 6 account deletion requested, 7 rate-limit subject, 8 other
insert into auth.users (id, email, raw_user_meta_data)
  select pg_temp.zi_u(g), 'zi-' || g || '@example.invalid', '{"timezone":"UTC"}' from generate_series(1, 8) g;
update public.profiles set onboarded_at = now(), age_confirmed_at = now() where onboarded_at is null;
-- circle 1 (live) and circle 2 (soft-deleted later)
insert into public.circles (id, name, owner_id, current_photo_limit, frozen_through_date)
  values (pg_temp.zi_k(1), 'zi1', pg_temp.zi_u(1), 4, date '2026-06-14'), (pg_temp.zi_k(2), 'zi2', pg_temp.zi_u(1), 4, date '2026-06-14');
insert into public.circle_photo_limits (circle_id, effective_from_date, photo_limit, set_by)
  values (pg_temp.zi_k(1), date '2026-06-14', 4, pg_temp.zi_u(1)), (pg_temp.zi_k(2), date '2026-06-14', 4, pg_temp.zi_u(1));
insert into public.circle_memberships (circle_id, user_id, role, first_eligible_date) values
  (pg_temp.zi_k(1), pg_temp.zi_u(1), 'owner', date '2026-06-15'), (pg_temp.zi_k(1), pg_temp.zi_u(2), 'member', date '2026-06-15'),
  (pg_temp.zi_k(1), pg_temp.zi_u(4), 'member', date '2026-06-15'), (pg_temp.zi_k(1), pg_temp.zi_u(5), 'member', date '2026-06-15'),
  (pg_temp.zi_k(1), pg_temp.zi_u(6), 'member', date '2026-06-15'), (pg_temp.zi_k(2), pg_temp.zi_u(1), 'owner', date '2026-06-15');
select private.ensure_frozen_as_of(pg_temp.zi_k(1), timestamptz '2026-06-15 00:00:00+00');
select private.ensure_frozen_as_of(pg_temp.zi_k(2), timestamptz '2026-06-15 00:00:00+00');
create function pg_temp.zi_post(p_n int, p_circle int, p_user int, p_status text, p_slot int) returns void language plpgsql as $f$
declare v_paths record;
begin
  select * into v_paths from private.post_paths(pg_temp.zi_k(p_circle), date '2026-06-15', pg_temp.zi_u(p_user), pg_temp.zi_p(p_n));
  insert into public.daily_posts (id, circle_id, user_id, story_id, local_date, slot, status, request_id, display_path, thumb_path,
                                  committed_at, width, height, captured_at, expires_at, deleted_at)
  values (pg_temp.zi_p(p_n), pg_temp.zi_k(p_circle), pg_temp.zi_u(p_user),
          (select id from public.daily_stories where circle_id = pg_temp.zi_k(p_circle)), date '2026-06-15',
          p_slot, p_status, gen_random_uuid(), v_paths.display_path, v_paths.thumb_path,
          case when p_status = 'ready' then timestamptz '2026-06-15 12:00:00+00' end, case when p_status = 'ready' then 1080 end,
          case when p_status = 'ready' then 1440 end, case when p_status = 'ready' then timestamptz '2026-06-15 12:00:00+00' end,
          case when p_status in ('pending', 'expired') then now() + interval '1 day' end,
          case when p_status = 'deleted' then now() end);
  insert into storage.objects (bucket_id, name) values ('photos', v_paths.display_path), ('photos', v_paths.thumb_path);
end $f$;
select pg_temp.zi_post(1, 1, 1, 'ready', 1);      -- 0001 author ready
select pg_temp.zi_post(2, 1, 1, 'ready', 2);      -- 0002 author ready
select pg_temp.zi_post(3, 1, 1, 'pending', 3);    -- 0003 pending
select pg_temp.zi_post(4, 1, 1, 'expired', null); -- 0004 expired
select pg_temp.zi_post(5, 1, 1, 'deleted', null); -- 0005 deleted (a replaced post looks the same)
select pg_temp.zi_post(6, 1, 2, 'ready', 1);      -- 0006 other member
select pg_temp.zi_post(7, 1, 4, 'ready', 1);      -- 0007 later a former member
select pg_temp.zi_post(8, 1, 5, 'ready', 1);      -- 0008 later a removed member
select pg_temp.zi_post(9, 1, 6, 'ready', 1);      -- 0009 later account deletion requested
select pg_temp.zi_post(10, 2, 1, 'ready', 1);     -- 000a in the circle that is soft-deleted later

-- ===== Storage policy audit ==============================================================================================
select is((select string_agg(policyname || ':' || cmd, ',' order by policyname) from pg_policies
            where schemaname = 'storage' and tablename = 'objects' and (policyname like 'photos\_%' or coalesce(qual, '') || coalesce(with_check, '') like '%photos%')),
          'photos_insert:INSERT', '1 the photos bucket has only the INSERT policy');
select is((select count(*) from pg_policies where schemaname = 'storage' and tablename = 'objects' and cmd <> 'INSERT'), 0::bigint,
          '2 no SELECT, UPDATE, DELETE or ALL policy exists on storage.objects');
select is(to_regprocedure('private.can_read_photo(text)')::text, null, '3 the can_read_photo helper is gone');
select is(pg_temp.zi_as(1, $$select count(*)::text from storage.objects where bucket_id = 'photos'$$) || ',' || pg_temp.zi_as(2, $$select count(*)::text from storage.objects where bucket_id = 'photos'$$),
          '0,0', '4 no client can list or read any object row, the author included');
select pg_temp.zi_as(1, $$delete from storage.objects where bucket_id = 'photos' returning 'd'$$);   -- refused by the Storage trigger or by RLS
select is(pg_temp.zi_as(1, $$update storage.objects set metadata = '{}'::jsonb where bucket_id = 'photos' returning 'u'$$) || ',' || (select count(*) from storage.objects where bucket_id = 'photos' and (name like pg_temp.zi_k(1) || '/%' or name like pg_temp.zi_k(2) || '/%')),
          'null,20', '5 and none can update or delete objects (all 20 fixture objects remain)');

-- ===== authorization ===================================================================================================
select is(pg_temp.zi_ids(1, array[1], 'display'), '0001', '6 the author gets their ready post (display)');
select is(pg_temp.zi_as(1, format($$select path from public.authorize_image_access(array[%L]::uuid[], 'thumb')$$, pg_temp.zi_p(1)))
          = (select thumb_path from public.daily_posts where id = pg_temp.zi_p(1)), true, '7 the thumb variant returns the server-derived thumb path');
select is(pg_temp.zi_as(1, format($$select path from public.authorize_image_access(array[%L]::uuid[], 'display')$$, pg_temp.zi_p(1)))
          = (select display_path from public.daily_posts where id = pg_temp.zi_p(1)), true, '8 the display variant returns the display path');
select is(pg_temp.zi_ids(1, array[3], 'display'), 'none', '9 a pending post is denied');
select is(pg_temp.zi_ids(1, array[4], 'display'), 'none', '10 an expired post is denied');
select is(pg_temp.zi_ids(1, array[5], 'display'), 'none', '11 a deleted or replaced post is denied');
select is(pg_temp.zi_ids(2, array[1, 2], 'display'), 'none', '12 another current member cannot get the author''s ready posts');
select is(pg_temp.zi_ids(3, array[1, 6], 'thumb'), 'none', '13 a stranger gets nothing');
select is(pg_temp.zi_ids(1, array[1, 2, 3, 4, 5, 6, 9], 'display'), '0001,0002', '14 unauthorized ids are skipped silently; only own ready posts return');
select is(pg_temp.zi_ids(1, array[1, 1, 1, 2, 2], 'display'), '0001,0002', '15 duplicate ids are de-duplicated');
select is(pg_temp.zi_as(1, format($$select count(*)::text from public.authorize_image_access(array[%L, null]::uuid[], 'display')$$, pg_temp.zi_p(1))), '1', '16 a null element is ignored');
select is(pg_temp.zi_ids(1, array[]::int[], 'display'), 'none', '17 an empty list returns nothing');
select is(pg_temp.zi_as(1, $$select count(*)::text from public.authorize_image_access(null, 'display')$$), 'ERR 22023 invalid_request', '18 a null list is rejected');

-- ===== variant and size validation =======================================================================================
select is(pg_temp.zi_ids(1, array[1], 'original'), 'ERR 22023 invalid_variant', '19 only display and thumb are accepted');
select is(pg_temp.zi_ids(1, array[1], 'Display') || '|' || pg_temp.zi_as(1, format($$select count(*)::text from public.authorize_image_access(array[%L]::uuid[], null)$$, pg_temp.zi_p(1))),
          'ERR 22023 invalid_variant|ERR 22023 invalid_variant', '20 variant matching is exact and a null variant is rejected');
select is(pg_temp.zi_as(1, $$select count(*)::text from public.authorize_image_access((select array_agg(gen_random_uuid()) from generate_series(1, 51)), 'display')$$),
          'ERR 22023 invalid_request', '21 more than 50 ids are rejected');
select is(pg_temp.zi_as(1, $$select count(*)::text from public.authorize_image_access((select array_agg(gen_random_uuid()) from generate_series(1, 50)), 'display')$$),
          '0', '22 exactly 50 ids are accepted');

-- ===== former, removed, deleted =============================================================================================
update public.circle_memberships set left_at = now(), left_reason = 'left' where circle_id = pg_temp.zi_k(1) and user_id = pg_temp.zi_u(4);
update public.circle_memberships set left_at = now(), left_reason = 'removed' where circle_id = pg_temp.zi_k(1) and user_id = pg_temp.zi_u(5);
select is(pg_temp.zi_ids(4, array[7], 'display'), '0007', '23 a former member may still view their own retained post');
select is(pg_temp.zi_ids(4, array[1, 2, 6, 8], 'display'), 'none', '24 but never anyone else''s');
select is(pg_temp.zi_ids(5, array[8], 'thumb'), '0008', '25 a removed member may still view their own retained post');
select is(pg_temp.zi_ids(5, array[1, 2, 6, 7], 'thumb'), 'none', '26 but never anyone else''s');
update public.circles set deleted_at = now() where id = pg_temp.zi_k(2);
select is(pg_temp.zi_ids(1, array[1, 10], 'display'), '0001', '27 a soft-deleted circle''s post is denied while other circles are unaffected');
update public.circles set deleted_at = now() where id = pg_temp.zi_k(1);
select is(pg_temp.zi_ids(1, array[1, 2], 'display'), 'none', '28 so is every post of the circle once it is soft-deleted');
update public.circles set deleted_at = null where id = pg_temp.zi_k(1);
update public.profiles set deletion_requested_at = now() where id = pg_temp.zi_u(6);
select is(pg_temp.zi_ids(6, array[9], 'display'), 'ERR 42501 not_authorized', '29 an account with a deletion request is denied');
select is(pg_temp.zi_ids(2, array[9], 'display'), 'none', '30 and its posts are denied to everyone else');

-- ===== privileges ===========================================================================================================
select is(pg_temp.zi_anon(format($$select count(*)::text from public.authorize_image_access(array[%L]::uuid[], 'display')$$, pg_temp.zi_p(1))), 'ERR 42501 permission denied for function authorize_image_access', '31 anon is denied');
select is((select string_agg(r || ':' || has_function_privilege(r, 'public.authorize_image_access(uuid[],text)', 'execute')::text || ':' || has_function_privilege(r, 'private.api_authorize_image_access(uuid[],text)', 'execute')::text
                             || ':' || has_function_privilege(r, 'private.authorize_image_access_core(uuid,timestamptz,uuid[],text)', 'execute')::text, ',' order by r)
             from unnest(array['anon', 'authenticated', 'service_role']) r),
          'anon:false:false:false,authenticated:true:true:false,service_role:false:false:false', '32 authenticated gets the wrapper and api only; anon and service_role nothing; nobody gets the core');
select is((select (not p.prosecdef)::text || ',' || p.provolatile::text || ',' || p.prosecdef::text || ',' || p2.prosecdef::text || ',' || pg_get_userbyid(p2.proowner)::text || ',' || pg_get_userbyid(p3.proowner)::text
                   || ',' || (p2.proconfig @> array['search_path=""'])::text || ',' || (p3.proconfig @> array['search_path=""'])::text
             from pg_proc p, pg_proc p2, pg_proc p3
            where p.oid = 'public.authorize_image_access(uuid[],text)'::regprocedure
              and p2.oid = 'private.api_authorize_image_access(uuid[],text)'::regprocedure
              and p3.oid = 'private.authorize_image_access_core(uuid,timestamptz,uuid[],text)'::regprocedure),
          'true,v,false,true,postgres,postgres,true,true', '33 the wrapper is a volatile invoker; the api and core are definers owned by postgres with an empty search_path');
select is(pg_temp.zi_try(format($$select count(*)::text from private.authorize_image_access_core(null, null, array[%L]::uuid[], 'display')$$, pg_temp.zi_p(1))), 'ERR 28000 not_authenticated', '34 the core never works without a user');
select is(pg_temp.zi_try('select count(*)::text from private.authorize_image_access_core(' || quote_literal(pg_temp.zi_u(3)) || ', null, array[]::uuid[], ''display'')'), '0', '35 the core with an explicit user is callable only by privileged internal roles (here postgres)');

-- ===== rate limit (core, fixed instant) ====================================================================================
select is((select count(*) from public.image_access_rate where user_id = pg_temp.zi_u(7)), 0::bigint, '36 setup: the rate-limit subject has no rate rows yet');
do $$
begin
  for i in 1..60 loop
    perform * from private.authorize_image_access_core(pg_temp.zi_u(7), timestamptz '2026-09-01 10:00:30+00', array[]::uuid[], 'display');
  end loop;
end $$;
select is((select calls from public.image_access_rate where user_id = pg_temp.zi_u(7)), 60, '37 sixty calls in a minute are counted and all allowed');
select is(pg_temp.zi_try(format($$select count(*)::text from private.authorize_image_access_core(%L, timestamptz '2026-09-01 10:00:59+00', array[]::uuid[], 'display')$$, pg_temp.zi_u(7))), 'ERR P0001 rate_limited', '38 the 61st call in the same minute is rate limited');
select is(pg_temp.zi_try(format($$select count(*)::text from private.authorize_image_access_core(%L, timestamptz '2026-09-01 10:00:59+00', array[]::uuid[], 'display')$$, pg_temp.zi_u(7))) || '|' || (select calls from public.image_access_rate where user_id = pg_temp.zi_u(7)),
          'ERR P0001 rate_limited|60', '39 it stays rejected on every further call (the raise rolls back its own increment, so the counter parks at the cap)');
select is(pg_temp.zi_try(format($$select count(*)::text from private.authorize_image_access_core(%L, timestamptz '2026-09-01 10:00:59+00', array[]::uuid[], 'bogus')$$, pg_temp.zi_u(7))), 'ERR P0001 rate_limited', '40 the limit is checked before the input is validated');
select is(pg_temp.zi_try(format($$select count(*)::text from private.authorize_image_access_core(%L, timestamptz '2026-09-01 10:00:59+00', array[]::uuid[], 'display')$$, pg_temp.zi_u(8))) || '|' ||
          pg_temp.zi_try(format($$select count(*)::text from private.authorize_image_access_core(%L, timestamptz '2026-09-01 10:01:00+00', array[]::uuid[], 'display')$$, pg_temp.zi_u(7))),
          '0|0', '41 the limit is per user and per minute (another user and the next minute are unaffected)');

-- ===== table hygiene and purge =============================================================================================
select is((select relrowsecurity::text || ',' || has_table_privilege('anon', 'public.image_access_rate', 'select,insert,update,delete')::text || ','
                  || has_table_privilege('authenticated', 'public.image_access_rate', 'select,insert,update,delete')::text || ','
                  || has_table_privilege('service_role', 'public.image_access_rate', 'select,insert,update,delete')::text
             from pg_class where oid = 'public.image_access_rate'::regclass),
          'true,false,false,false', '42 the rate table has RLS and no client or service-role grant');
select is((select confdeltype::text || ',' || confrelid::regclass::text from pg_constraint where conrelid = 'public.image_access_rate'::regclass and contype = 'f'),
          'c,profiles', '43 it references profiles with on delete cascade');
insert into public.image_access_rate (user_id, window_start, calls) values (pg_temp.zi_u(8), '2026-08-25 00:00:00+00', 5), (pg_temp.zi_u(8), '2026-08-31 23:00:00+00', 5);
select pg_temp.zi_try($$select private.cleanup_job_history('2026-09-01 12:00:00+00')::text$$);
select is((select string_agg(window_start::text, ',' order by window_start) from public.image_access_rate where user_id = pg_temp.zi_u(8)),
          '2026-08-31 23:00:00+00,2026-09-01 10:00:00+00', '44 the history cleanup purges rate rows older than a day and keeps recent ones');
select is(pg_temp.zi_as(1, $$select count(*)::text from public.image_access_rate$$), 'ERR 42501 permission denied for table image_access_rate', '45 clients cannot read the rate table');
select * from finish();
rollback;
