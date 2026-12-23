-- (header of the 460 helpers reused)  gets their OWN highlight manifest, built from the photos they may see: no hidden id, caption or count,
-- scenes regrouped with no empty slots, pacing for the remaining count; everyone else keeps the shared manifest. Synthetic data, rolled back.
begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;

select plan(24);

update public.app_config set max_circle_members = 20, max_circles_per_user = 5, active_day_start = '06:00';

create function pg_temp.zb_u(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000500' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.zb_k(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000501' || lpad(to_hex(n), 4, '0'))::uuid $$;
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
update public.profiles set onboarded_at = now(), age_confirmed_at = now(), display_name = 'Zr ' || substr(id::text, 33, 4) where id::text like '00000000-0000-4000-8000-00000500%';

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




-- circle 1 (revealed): users 1, 2, 3, 6; user 5 outsider; circle 2 (revealed): users 1, 2 only; circle 3 (not revealed): users 1, 2, 3
select pg_temp.zb_circle(1, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[1, 2, 3, 6]);
select pg_temp.zb_circle(2, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[1, 2]);
select pg_temp.zb_circle(3, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[1, 2, 3]);
create temp table zb_p as select
  pg_temp.zb_post(1, 1, timestamptz '2026-06-15 07:00:00+00', 1, 'ready', 'one') as a1,
  pg_temp.zb_post(1, 2, timestamptz '2026-06-15 08:00:00+00', 1, 'ready', 'two') as b1,
  pg_temp.zb_post(1, 3, timestamptz '2026-06-15 09:00:00+00', 1, 'ready', 'three') as c1,
  pg_temp.zb_post(2, 1, timestamptz '2026-06-15 10:00:00+00', 1, 'ready', 'p21') as a2,
  pg_temp.zb_post(2, 2, timestamptz '2026-06-15 10:30:00+00', 1, 'ready', 'p22') as b2,
  pg_temp.zb_post(3, 2, timestamptz '2026-06-15 11:00:00+00', 1, 'ready', 'p32') as b3;
select private.finalize_story_core(pg_temp.zb_story(1), timestamptz '2026-06-16 12:00:00+00');
select private.finalize_story_core(pg_temp.zb_story(2), timestamptz '2026-06-16 12:00:00+00');
select private.finalize_story_core(pg_temp.zb_story(3), timestamptz '2026-06-16 12:00:00+00');
update public.story_member_reveals set reveal_at = now() - interval '1 hour' where story_id in (pg_temp.zb_story(1), pg_temp.zb_story(2));
update public.story_member_reveals set reveal_at = now() + interval '1 day' where story_id = pg_temp.zb_story(3);

create function pg_temp.mg(p_user int, p_circle int default null) returns jsonb language sql as $$
  select (pg_temp.zb_as(p_user, format('select public.get_mystery_photos(%L)::text', case when p_circle is null then null else pg_temp.zb_k(p_circle) end)))::jsonb $$;
create function pg_temp.game(p_user int, p_circle int) returns jsonb language sql as $$ select pg_temp.mg(p_user, p_circle) -> 'games' -> 0 $$;
create function pg_temp.ans(p_user int, p_circle int, p_choice uuid) returns text language sql as $$
  select pg_temp.zb_as(p_user, format('select public.answer_mystery(%L, %L, %L)::text', pg_temp.zb_k(p_circle), pg_temp.zb_story(p_circle), p_choice)) $$;
create function pg_temp.zb_rows(p_user int, p_sql text) returns text language sql as $$ select pg_temp.zb_as(p_user, p_sql) $$;

select is(jsonb_array_length(pg_temp.mg(1) -> 'games'), 1, '1 user 1 has one game: circle 1 (circle 2 has too few choices, circle 3 is not revealed)');
select ok((select (g ->> 'post_id')::uuid in ((select b1 from zb_p), (select c1 from zb_p)) from (select pg_temp.game(1, 1) g) x), '2 the photo is never the viewer''s own');
select ok((select jsonb_array_length(g -> 'choices') between 2 and 4 and not (g -> 'choices') @> jsonb_build_array(jsonb_build_object('user_id', pg_temp.zb_u(1), 'display_name', (select display_name from public.profiles where id = pg_temp.zb_u(1)))) from (select pg_temp.game(1, 1) g) x), '3 two to four choices, none of them the viewer');
select ok((select jsonb_array_length(g -> 'choices') = 2 from (select pg_temp.game(1, 1) g) x), '3b two here: the author and the one other contributor (choices come from the day''s contributors, so a block or a non-poster cannot be told apart)');
select ok((select not (g ? 'correct_user_id') and not (g ? 'caption') and not (g ? 'correct_name') and g ->> 'state' = 'open' from (select pg_temp.game(1, 1) g) x), '4 before the guess the answer, the name and the caption are not in the payload');
select ok((select (c ->> 'display_name') is not null from (select jsonb_array_elements(pg_temp.game(1, 1) -> 'choices') c limit 1) q), '5 each choice has a name (the app shows the avatar from it)');
select is(pg_temp.mg(5) -> 'games', '[]'::jsonb, '6 an outsider has no game');
select is(pg_temp.mg(1, 2) -> 'games', '[]'::jsonb, '7 a circle with only one other member has no game (fewer than two choices)');
select is(pg_temp.mg(1, 3) -> 'games', '[]'::jsonb, '8 a day that is not revealed to the viewer has no game');
select ok((pg_temp.game(2, 1) ->> 'post_id')::uuid in ((select a1 from zb_p), (select c1 from zb_p)), '9 another member gets a photo that is not their own');

-- answering
select is(pg_temp.ans(1, 1, pg_temp.zb_u(5)) like 'ERR 22023%', true, '10 a choice that is not on offer (a person outside the circle) is refused');
select is(pg_temp.ans(5, 1, pg_temp.zb_u(1)), 'ERR P0002 not_available', '11 an outsider cannot answer');
select is(pg_temp.zb_as(1, format('select public.answer_mystery(%L, %L, %L)::text', pg_temp.zb_k(1), pg_temp.zb_story(2), pg_temp.zb_u(2))), 'ERR P0002 not_available', '12 a story that is not the circle''s current game is refused');
create temp table zb_a as select (pg_temp.game(1, 1) ->> 'post_id')::uuid as post, (select user_id from public.daily_posts where id = (pg_temp.game(1, 1) ->> 'post_id')::uuid) as author;
create temp table zb_r as select pg_temp.ans(1, 1, (select author from zb_a))::jsonb as j;
select ok((select (j ->> 'correct')::boolean and (j ->> 'correct_user_id') = (select author::text from zb_a) and j ->> 'caption' is not null from zb_r), '13 the right answer is recorded as correct and returns the name and the caption');
select is(pg_temp.ans(1, 1, (select author from zb_a)), 'ERR P0001 already_answered', '14 one guess per user, circle and day');
select ok((select g ->> 'state' = 'answered' and (g ->> 'correct')::boolean and g ->> 'caption' is not null from (select pg_temp.game(1, 1) g) x), '15 afterwards the game shows the result and the caption');
select is((select count(*) from public.mystery_guesses where user_id = pg_temp.zb_u(1)), 1::bigint, '16 exactly one row');
select is(pg_temp.zb_rows(1, 'select count(*)::text from public.mystery_guesses'), 'ERR 42501 permission denied for table mystery_guesses', '17 the table is closed to clients');
create temp table zb_w as select (select c ->> 'user_id' from (select jsonb_array_elements(pg_temp.game(2, 1) -> 'choices') c) q where (c ->> 'user_id')::uuid <> (select user_id from public.daily_posts where id = (pg_temp.game(2, 1) ->> 'post_id')::uuid) limit 1)::uuid as wrong;
select ok((select (pg_temp.ans(2, 1, (select wrong from zb_w))::jsonb ->> 'correct')::boolean = false from (select 1) q), '18 a wrong guess is recorded as wrong');
select is((pg_temp.mg(2) -> 'stats' ->> 'guesses') || '/' || (pg_temp.mg(2) -> 'stats' ->> 'correct') || '/' || (pg_temp.mg(2) -> 'stats' ->> 'current_run'), '1/0/0', '19 personal stats: 1 guess, 0 correct, run 0');
select is((pg_temp.mg(1) -> 'stats' ->> 'current_run') || '/' || (pg_temp.mg(1) -> 'stats' ->> 'best_run'), '1/1', '20 and a correct guess starts a run');

-- blocking: user 3 blocks user 2 (circle 1): user 2 is no photo and no choice for user 3
select is(pg_temp.zb_as(3, format('select public.block_member(%L)::text', pg_temp.zb_u(2))), 'null', '21 user 3 blocks user 2');
select ok(pg_temp.mg(3) ->> 'games' not like '%' || pg_temp.zb_u(2)::text || '%', '22 for the blocker the blocked member is neither the photo nor a choice (here that leaves one choice, so no game: nothing shows a block)');
select ok(not has_function_privilege('anon', 'public.get_mystery_photos(uuid)', 'execute') and has_function_privilege('authenticated', 'public.answer_mystery(uuid,uuid,uuid)', 'execute')
          and not has_function_privilege('authenticated', 'private.mystery_pick_core(uuid,timestamptz,uuid)', 'execute') and not has_function_privilege('authenticated', 'private.answer_mystery_core(uuid,timestamptz,uuid,uuid,uuid)', 'execute'), '23 client functions for signed-in users only; the cores are not reachable');
update public.circle_memberships set left_at = now(), left_reason = 'left' where circle_id = pg_temp.zb_k(1) and user_id = pg_temp.zb_u(6);
select is(pg_temp.mg(6, 1) -> 'games', '[]'::jsonb, '24 a former member has no game');

select * from finish();
rollback;
