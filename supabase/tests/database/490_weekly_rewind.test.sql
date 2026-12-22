-- (header of the 460 helpers reused)  gets their OWN highlight manifest, built from the photos they may see: no hidden id, caption or count,
-- scenes regrouped with no empty slots, pacing for the remaining count; everyone else keeps the shared manifest. Synthetic data, rolled back.
begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;

select plan(28);

update public.app_config set max_circle_members = 20, max_circles_per_user = 5, active_day_start = '06:00';

create function pg_temp.zb_u(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000490' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.zb_k(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000491' || lpad(to_hex(n), 4, '0'))::uuid $$;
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
  select pg_temp.zb_u(g), 'zb-' || g || '@example.invalid', json_build_object('timezone', case when g in (3, 5) then 'Asia/Kolkata' else 'UTC' end)::jsonb
    from generate_series(1, 12) g;
update public.profiles set onboarded_at = now(), age_confirmed_at = now(), display_name = 'Zr ' || substr(id::text, 33, 4) where id::text like '00000000-0000-4000-8000-00000490%';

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




-- members joined before the days under test (the shared fixture stamps joined_at with the clock)
create function pg_temp.zc(k int, d date, at timestamptz, users int[]) returns void language plpgsql as $f$
begin
  perform pg_temp.zb_circle(k, d, at, users);
  update public.circle_memberships set joined_at = timestamptz '2026-05-30 00:00:00+00' where circle_id = pg_temp.zb_k(k);
end $f$;
-- members joined before the days under test (the shared fixture stamps joined_at with the clock)
create function pg_temp.sd(k int, d date) returns uuid language sql stable as $$ select id from public.daily_stories where circle_id = pg_temp.zb_k(k) and local_date = d $$;
-- a ready post by user u on day d
create function pg_temp.sp(k int, u int, d date, slot int default 1) returns void language plpgsql as $f$
declare v_s public.daily_stories%rowtype; v_id uuid := gen_random_uuid(); v_at timestamptz := (d + time '12:00') at time zone 'UTC' + slot * interval '1 minute';
begin
  select * into v_s from public.daily_stories where id = pg_temp.sd(k, d);
  insert into public.daily_posts (id, circle_id, user_id, story_id, local_date, slot, section, status, request_id, captured_at, captured_at_source, width, height, display_path, thumb_path, committed_at)
  values (v_id, v_s.circle_id, pg_temp.zb_u(u), v_s.id, d, slot, slot, 'ready', gen_random_uuid(), v_at, 'camera_client', 1080, 1440,
          v_s.circle_id || '/' || d || '/' || pg_temp.zb_u(u) || '/' || v_id || '/display.webp', v_s.circle_id || '/' || d || '/' || pg_temp.zb_u(u) || '/' || v_id || '/thumb.webp', v_at);
  insert into public.daily_contributions (circle_id, user_id, local_date) values (v_s.circle_id, pg_temp.zb_u(u), d) on conflict do nothing;
end $f$;
create function pg_temp.sday(k int, d date, users int[]) returns void language plpgsql as $f$ declare u int; begin foreach u in array users loop perform pg_temp.sp(k, u, d); end loop; end $f$;
create function pg_temp.close_day(k int, d date) returns text language sql as $$ select private.finalize_story_core(pg_temp.sd(k, d), timestamptz '2026-07-30 00:00:00+00') $$;

create function pg_temp.zb_rows(p_user int, p_sql text) returns text language sql as $$ select pg_temp.zb_as(p_user, p_sql) $$;
create function pg_temp.wk(p_user int, k int) returns text language sql as $$
  select pg_temp.zb_as(p_user, format('select coalesce(string_agg(week_start || ''/'' || moment_count || ''/'' || photo_total, '','' order by week_start desc), ''none'') from public.list_week_rewinds(%L)', pg_temp.zb_k(k))) $$;
create function pg_temp.rid(p_user int, k int, d date) returns uuid language sql as $$
  select (pg_temp.zb_as(p_user, format('select rewind_id::text from public.list_week_rewinds(%L) where week_start = %L', pg_temp.zb_k(k), d)))::uuid $$;
create function pg_temp.rw(p_user int, p_id uuid) returns jsonb language sql as $$ select (pg_temp.zb_try(format('select private.get_story_core(%L, now(), %L)::text', pg_temp.zb_u(p_user), p_id)))::jsonb $$;

-- circle 1: users 1, 2, 3; weeks Mon 1 June and Mon 8 June; the 8 June week is the one under test. User 1 is prolific (42 photos), 2 posts 4, 3 posts 2.
select pg_temp.zc(1, date '2026-06-01', timestamptz '2026-06-16 03:00:00+00', array[1, 2, 3]);
-- week of 1 June (1 to 7): only two photos in all: no rewind
select pg_temp.sday(1, date '2026-06-02', array[1]); select pg_temp.sp(1, 2, date '2026-06-04');
-- week of 8 June (8 to 14)
do $d$ declare d date; i int; begin
  for d in select x::date from generate_series(date '2026-06-08', date '2026-06-14', interval '1 day') x loop
    for i in 1..6 loop perform pg_temp.sp(1, 1, d, i); end loop;                   -- 6 a day from user 1 (42)
  end loop;
  perform pg_temp.sp(1, 2, date '2026-06-08'); perform pg_temp.sp(1, 2, date '2026-06-10'); perform pg_temp.sp(1, 2, date '2026-06-12'); perform pg_temp.sp(1, 2, date '2026-06-14');
  perform pg_temp.sp(1, 3, date '2026-06-09'); perform pg_temp.sp(1, 3, date '2026-06-13');
end $d$;
update public.daily_posts set caption = 'Cap ' || left(id::text, 4) where circle_id = pg_temp.zb_k(1) and user_id = pg_temp.zb_u(2);
select pg_temp.close_day(1, d::date) from generate_series(date '2026-06-01', date '2026-06-14', interval '1 day') d;
update public.story_member_reveals set reveal_at = now() - interval '1 hour' where story_id in (select id from public.daily_stories where circle_id = pg_temp.zb_k(1));

select is(pg_temp.wk(1, 1) like '2026-06-08/30/48', true, '1 the completed week is listed with 30 moments picked from 48 photos; the 2-photo week is not');
select is(pg_temp.wk(1, 1) not like '%2026-06-01%', true, '2 a quiet week (fewer than 3 photos) has no rewind');
select is(pg_temp.wk(1, 1), pg_temp.wk(2, 1), '3 members of the circle see the same list');
select is(pg_temp.wk(5, 1), 'none', '4 an outsider gets no rewinds');
select is(pg_temp.rid(1, 1, date '2026-06-08'), pg_temp.rid(1, 1, date '2026-06-08'), '5 the rewind id is stable across listings');

create temp table rw as select pg_temp.rw(1, pg_temp.rid(1, 1, date '2026-06-08')) as j, pg_temp.rid(1, 1, date '2026-06-08') as id;
select is((select j ->> 'rewind' from rw), 'true', '6 get_story serves the rewind in the story shape, flagged as a rewind');
select is((select j ->> 'story_id' from rw), (select id::text from rw), '7 and under its own id');
select is((select jsonb_array_length(j -> 'posts') from rw), 30, '8 30 moments');
select is((select (j -> 'manifest' ->> 'photo_count')::int from rw), 30, '9 the manifest is built for exactly those 30');
select ok((select bool_and((sc ->> 'layout') ~ ('^g' || jsonb_array_length(sc -> 'posts') || 'l')) from rw, jsonb_array_elements(j -> 'manifest' -> 'chapters') c, jsonb_array_elements(c -> 'scenes') sc), '10 every scene layout fits its photos (no empty slots)');
select ok((select count(distinct (p ->> 'user_id')) = 3 from rw, jsonb_array_elements(j -> 'posts') p), '11 all three contributors are in it, though one posted 42 of 48');
select ok((select count(distinct d.local_date) = 7 from rw, jsonb_array_elements(j -> 'posts') p join public.daily_posts d on d.id = (p ->> 'id')::uuid), '12 every day of the week is represented');
select ok((select count(*) filter (where p ->> 'user_id' = pg_temp.zb_u(1)::text) <= 24 from rw, jsonb_array_elements(j -> 'posts') p), '13 the prolific member holds 24 of the 30 moments: everyone else''s photos all fit first');
select ok((select bool_and(p ->> 'caption' is not null) filter (where p ->> 'user_id' = pg_temp.zb_u(2)::text) from rw, jsonb_array_elements(j -> 'posts') p), '14 captions travel with the photos');
select ok((select count(*) = 3 from rw, jsonb_array_elements(j -> 'contributors') c), '15 contributor names are included');

select ok((select count(*) filter (where p ->> 'user_id' = pg_temp.zb_u(2)::text) = 4 and count(*) filter (where p ->> 'user_id' = pg_temp.zb_u(3)::text) = 2 from rw, jsonb_array_elements(j -> 'posts') p), '15a every photo of the less active members is included before the prolific one fills the rest (4 and 2)');
select ok((select (j -> 'manifest' ->> 'duration_ms')::int between 40000 and 70000 from rw), '15b the playback time scales with the 30 photos (about 50 seconds, not the 12-photo 28)');

-- privacy: blocks, deletion, access
select is(pg_temp.zb_as(1, format('select public.block_member(%L)::text', pg_temp.zb_u(2))), 'null', '16 user 1 blocks user 2');
select ok((select not exists (select 1 from jsonb_array_elements(pg_temp.rw(1, (select id from rw)) -> 'posts') p where p ->> 'user_id' = pg_temp.zb_u(2)::text)), '17 the blocker''s rewind has none of the blocked member''s photos');
select ok(position(pg_temp.zb_u(2)::text in (pg_temp.rw(1, (select id from rw)))::text) = 0, '18 nor their id, name or caption anywhere in it');
select ok((select jsonb_array_length(pg_temp.rw(3, (select id from rw)) -> 'posts') = 30 and exists (select 1 from jsonb_array_elements(pg_temp.rw(3, (select id from rw)) -> 'posts') p where p ->> 'user_id' = pg_temp.zb_u(2)::text)), '19 another member''s rewind is unaffected');
select is(pg_temp.zb_as(1, format('select public.unblock_member(%L)::text', pg_temp.zb_u(2))), 'null', '20 unblocked');
update public.daily_posts set status = 'deleted' where id in (select (p ->> 'id')::uuid from rw, jsonb_array_elements(j -> 'posts') p limit 2);
select is((select jsonb_array_length(pg_temp.rw(1, (select id from rw)) -> 'posts')), 30, '21 a deleted photo disappears from the rewind (the next moment takes its place)');
select ok((select not exists (select 1 from jsonb_array_elements(pg_temp.rw(1, (select id from rw)) -> 'posts') p join public.daily_posts d on d.id = (p ->> 'id')::uuid where d.status <> 'ready')), '22 and no deleted photo is ever in it');
select is((pg_temp.zb_try(format('select private.get_story_core(%L, now(), %L)::text', pg_temp.zb_u(5), (select id from rw)))), 'ERR P0002 not_available', '23 an outsider cannot open someone else''s rewind');

-- a week that is not complete or not revealed is not offered
update public.story_member_reveals set reveal_at = now() + interval '1 hour' where story_id = pg_temp.sd(1, date '2026-06-14') and user_id = pg_temp.zb_u(3);
select is(pg_temp.wk(3, 1), 'none', '24 until the last day of the week is revealed to the member, they have no rewind (others do)');
select is(pg_temp.wk(1, 1) like '2026-06-08/%', true, '25 (control) the other members still do');
select is(pg_temp.zb_try(format('select private.get_story_core(%L, now(), %L)::text', pg_temp.zb_u(3), (select id from rw))), 'ERR P0002 not_available', '26 and opening it early is refused');

select * from finish();
rollback;
