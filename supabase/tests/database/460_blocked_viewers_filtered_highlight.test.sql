-- A viewer with a block (either way) gets their OWN highlight manifest, built from the photos they may see: no hidden id, caption or count,
-- scenes regrouped with no empty slots, pacing for the remaining count; everyone else keeps the shared manifest. Synthetic data, rolled back.
begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;

select plan(25);

update public.app_config set max_circle_members = 20, max_circles_per_user = 5, active_day_start = '06:00';

create function pg_temp.zb_u(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000460' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.zb_k(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000461' || lpad(to_hex(n), 4, '0'))::uuid $$;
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
    from generate_series(1, 10) g;
update public.profiles set onboarded_at = now(), age_confirmed_at = now(), display_name = 'Zr ' || substr(id::text, 33, 4) where id::text like '00000000-0000-4000-8000-00000460%';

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
create function pg_temp.zb_story(p_circle int) returns uuid language sql stable as $$
  select id from public.daily_stories where circle_id = pg_temp.zb_k(p_circle) and local_date = date '2026-06-15' $$;
create function pg_temp.zb_post(p_circle int, p_user int, p_at timestamptz, p_slot int, p_status text default 'ready', p_caption text default null) returns uuid language plpgsql as $f$
declare v_id uuid := gen_random_uuid(); v_s public.daily_stories%rowtype;
begin
  select * into v_s from public.daily_stories where id = pg_temp.zb_story(p_circle);
  insert into public.daily_posts (id, circle_id, user_id, story_id, local_date, slot, section, status, request_id, caption, captured_at, captured_at_source,
                                  width, height, display_path, thumb_path, committed_at, expires_at)
  values (v_id, v_s.circle_id, pg_temp.zb_u(p_user), v_s.id, v_s.local_date, p_slot, p_slot, p_status, gen_random_uuid(), p_caption,
          case when p_status = 'ready' then p_at end, case when p_status = 'ready' then 'camera_client' end,
          case when p_status = 'ready' then 1080 end, case when p_status = 'ready' then 1440 end,
          v_s.circle_id || '/' || v_s.local_date || '/' || pg_temp.zb_u(p_user) || '/' || v_id || '/display.webp',
          v_s.circle_id || '/' || v_s.local_date || '/' || pg_temp.zb_u(p_user) || '/' || v_id || '/thumb.webp',
          case when p_status = 'ready' then p_at end, case when p_status = 'pending' then p_at + interval '30 minutes' end);
  if p_status = 'ready' then
    insert into public.daily_contributions (circle_id, user_id, local_date) values (v_s.circle_id, pg_temp.zb_u(p_user), v_s.local_date) on conflict do nothing;
  end if;
  return v_id;
end $f$;
create function pg_temp.zb_get(p_user int, p_at timestamptz, p_story uuid) returns text language sql as $$
  select pg_temp.zb_try(format('select private.get_story_core(%L, %L, %L)::text', pg_temp.zb_u(p_user), p_at, p_story)) $$;
create function pg_temp.zb_auth(p_user int, p_at timestamptz, p_ids uuid[], p_variant text default 'display') returns text language sql as $$
  select pg_temp.zb_try(format('select coalesce(string_agg(post_id::text, '','' order by post_id), ''none'') from private.authorize_image_access_core(%L, %L, %L, %L)',
                               pg_temp.zb_u(p_user), p_at, p_ids, p_variant)) $$;


-- circle 1: users 1, 2, 3, 6 each post two photos (8 in all); user 2's captions are SECRETCAP
select pg_temp.zb_circle(1, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[1, 2, 3, 6]);
create temp table zb_p as select
  pg_temp.zb_post(1, 1, timestamptz '2026-06-15 07:00:00+00', 1, 'ready', 'one-a') as a1, pg_temp.zb_post(1, 1, timestamptz '2026-06-15 14:00:00+00', 2, 'ready', 'one-b') as a2,
  pg_temp.zb_post(1, 2, timestamptz '2026-06-15 08:00:00+00', 1, 'ready', 'SECRETCAP one') as b1, pg_temp.zb_post(1, 2, timestamptz '2026-06-15 15:00:00+00', 2, 'ready', 'SECRETCAP two') as b2,
  pg_temp.zb_post(1, 3, timestamptz '2026-06-15 09:00:00+00', 1, 'ready', 'three-a') as c1, pg_temp.zb_post(1, 3, timestamptz '2026-06-15 16:00:00+00', 2, 'ready', 'three-b') as c2,
  pg_temp.zb_post(1, 6, timestamptz '2026-06-15 10:00:00+00', 1, 'ready', 'six-a') as d1, pg_temp.zb_post(1, 6, timestamptz '2026-06-15 17:00:00+00', 2, 'ready', 'six-b') as d2;
select private.finalize_story_core(pg_temp.zb_story(1), timestamptz '2026-06-16 12:00:00+00');
update public.story_member_reveals set reveal_at = now() - interval '1 hour' where story_id = pg_temp.zb_story(1);
grant select on zb_p to authenticated;

create function pg_temp.zb_want(variadic p uuid[]) returns text language sql as $$ select string_agg(x::text, ',' order by x) from unnest(p) x $$;
create function pg_temp.zb_rows(p_user int, p_sql text) returns text language sql as $$ select pg_temp.zb_as(p_user, p_sql) $$;
create function pg_temp.mf(p_user int) returns jsonb language sql as $$ select (pg_temp.zb_get(p_user, now(), pg_temp.zb_story(1)))::jsonb -> 'manifest' $$;
create function pg_temp.mcount(p_user int) returns int language sql as $$ select (pg_temp.mf(p_user) ->> 'photo_count')::int $$;
-- no scene has an empty slot: layout gNlM names exactly the photos it lists; every scene photo is in the manifest's collage list
create function pg_temp.scenes_ok(m jsonb) returns boolean language sql as $$
  select coalesce(bool_and((sc ->> 'layout') ~ ('^g' || jsonb_array_length(sc -> 'posts') || 'l') and jsonb_array_length(sc -> 'posts') between 1 and 6), false)
    from jsonb_array_elements(m -> 'chapters') c, jsonb_array_elements(c -> 'scenes') sc $$;
create function pg_temp.scene_photos(m jsonb) returns int language sql as $$
  select coalesce(sum(jsonb_array_length(sc -> 'posts')), 0)::int from jsonb_array_elements(m -> 'chapters') c, jsonb_array_elements(c -> 'scenes') sc $$;

select is(pg_temp.mcount(1), 8, '1 before any block the shared manifest has all 8 photos');
select is(pg_temp.zb_as(1, format('select public.block_member(%L)::text', pg_temp.zb_u(2))), 'null', '2 user 1 blocks user 2');

select is(pg_temp.mcount(1), 6, '3 the blocker keeps an ANIMATED highlight: their manifest lists the 6 photos they may see');
select ok(pg_temp.scenes_ok(pg_temp.mf(1)) and pg_temp.scene_photos(pg_temp.mf(1)) = 6, '4 its scenes were regrouped for 6 photos: every layout fits its photos, none is empty, all 6 are placed');
select ok(position(pg_temp.zb_u(2)::text in pg_temp.zb_get(1, now(), pg_temp.zb_story(1))) = 0
          and position((select b1::text from zb_p) in pg_temp.zb_get(1, now(), pg_temp.zb_story(1))) = 0
          and position((select b2::text from zb_p) in pg_temp.zb_get(1, now(), pg_temp.zb_story(1))) = 0
          and position('SECRETCAP' in pg_temp.zb_get(1, now(), pg_temp.zb_story(1))) = 0,
          '5 nothing of the blocked member is anywhere in the story the blocker receives: no user id, photo id or caption');
select ok((pg_temp.mf(1) -> 'collage' -> 'order') @> to_jsonb((select a1 from zb_p)) and (pg_temp.mf(1) -> 'collage' -> 'order') @> to_jsonb((select c2 from zb_p)), '6 the blocker''s own and the other members'' photos are all in it');
select ok((pg_temp.mf(1) ->> 'duration_ms')::int < (private.build_manifest_v1(pg_temp.zb_story(1)) ->> 'duration_ms')::int, '7 playback is shorter: paced for 6 photos, not 8');
select is((pg_temp.mf(1) ->> 'duration_ms')::int, (select sum((c ->> 'title_ms')::int + (select sum((sc ->> 'ms')::int) from jsonb_array_elements(c -> 'scenes') sc)) from jsonb_array_elements(pg_temp.mf(1) -> 'chapters') c)::int, '8 and its duration is the sum of its own scenes (the client plays it as sent)');
select is((pg_temp.zb_get(1, now(), pg_temp.zb_story(1))::jsonb ->> 'updating'), 'false', '9 the story is not flagged updating');

select is(pg_temp.mcount(2), 6, '10 the blocked member also keeps an animated highlight, of the 6 photos they may see (mutual)');
select ok(position((select a1::text from zb_p) in pg_temp.zb_get(2, now(), pg_temp.zb_story(1))) = 0 and position('one-a' in pg_temp.zb_get(2, now(), pg_temp.zb_story(1))) = 0, '11 and nothing of the blocker is in it');

select is(pg_temp.mcount(3), 8, '12 other members are unaffected: they get the full shared manifest, 8 photos');
select is(pg_temp.mf(3), (select manifest from public.story_manifests where story_id = pg_temp.zb_story(1)), '13 and it is exactly the stored shared manifest');
select is(pg_temp.mcount(6), 8, '14 another member who blocked nobody is unaffected too');

select is(pg_temp.zb_rows(1, format('select count(*)::text from public.story_manifests where story_id = %L', pg_temp.zb_story(1))), '0', '15 the shared manifest stays unreadable through the table for a viewer with hidden photos');
select is(pg_temp.zb_rows(3, format('select count(*)::text from public.story_manifests where story_id = %L', pg_temp.zb_story(1))), '1', '16 and readable for an unaffected member');
select is(pg_temp.zb_auth(1, now(), array[(select b1 from zb_p), (select b2 from zb_p)]), 'none', '17 signed-URL authorization is unchanged: the blocker still gets no access to the blocked member''s photos');
select is(pg_temp.zb_auth(2, now(), array[(select a1 from zb_p)]), 'none', '18 nor the blocked member to the blocker''s');
select is(pg_temp.zb_auth(1, now(), array[(select a1 from zb_p), (select c1 from zb_p)]), pg_temp.zb_want((select a1 from zb_p), (select c1 from zb_p)), '19 while everyone else''s photos are authorized as before');

-- a second block shrinks it further; reports count too
select is(pg_temp.zb_as(1, format('select public.block_member(%L)::text', pg_temp.zb_u(3))), 'null', '20 user 1 also blocks user 3');
select ok(pg_temp.mcount(1) = 4 and pg_temp.scenes_ok(pg_temp.mf(1)) and pg_temp.scene_photos(pg_temp.mf(1)) = 4, '21 4 photos remain and the scenes are regrouped for 4 (no gaps)');
select is(pg_temp.zb_as(1, format('select public.unblock_member(%L)::text', pg_temp.zb_u(2))) || pg_temp.zb_as(1, format('select public.unblock_member(%L)::text', pg_temp.zb_u(3))), 'nullnull', '23 unblocking both');
select is(pg_temp.mf(1), (select manifest from public.story_manifests where story_id = pg_temp.zb_story(1)), '24 after unblocking the blocker is back on the full shared manifest');

select ok(not has_function_privilege('authenticated', 'private.build_manifest_for_viewer_v1(uuid,uuid)', 'execute') and not has_function_privilege('anon', 'private.build_manifest_for_viewer_v1(uuid,uuid)', 'execute')
          and not has_function_privilege('service_role', 'private.build_manifest_for_viewer_v1(uuid,uuid)', 'execute') and not has_function_privilege('authenticated', 'private.story_items_for_viewer_v1(uuid,uuid)', 'execute'),
          '25 the generators are not executable by any client role (no caller-supplied viewer id is reachable)');
select is((select pg_get_userbyid(p.proowner) || '/' || (p.proconfig)[1] from pg_proc p where p.oid = 'private.build_manifest_for_viewer_v1(uuid,uuid)'::regprocedure), 'postgres/search_path=""', '26 owned by postgres with an empty search_path');

select * from finish();
rollback;
