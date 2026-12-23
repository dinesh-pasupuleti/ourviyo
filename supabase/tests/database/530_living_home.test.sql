-- (header of the 460 helpers reused)  gets their OWN highlight manifest, built from the photos they may see: no hidden id, caption or count,
-- scenes regrouped with no empty slots, pacing for the remaining count; everyone else keeps the shared manifest. Synthetic data, rolled back.
begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;

select plan(15);

update public.app_config set max_circle_members = 20, max_circles_per_user = 5, active_day_start = '06:00';

create function pg_temp.zb_u(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000530' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.zb_k(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000531' || lpad(to_hex(n), 4, '0'))::uuid $$;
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
update public.profiles set onboarded_at = now(), age_confirmed_at = now(), display_name = 'Zr ' || substr(id::text, 33, 4) where id::text like '00000000-0000-4000-8000-00000530%';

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

create function pg_temp.part(p_user int, p_circle int, p_date date default date '2026-06-15') returns text language sql as $$
  select pg_temp.zb_as(p_user, format('select public.get_circle_participation(%L, %L)::text', pg_temp.zb_k(p_circle), p_date)) $$;
create function pg_temp.members(p_user int, p_circle int) returns jsonb language sql as $$ select (pg_temp.part(p_user, p_circle, current_date))::jsonb -> 'members' $$;
update public.circle_memberships set first_eligible_date = date '2026-01-01';
insert into public.daily_contributions (circle_id, user_id, local_date) values (pg_temp.zb_k(1), pg_temp.zb_u(1), current_date), (pg_temp.zb_k(1), pg_temp.zb_u(2), current_date)
  on conflict do nothing;
select is(jsonb_array_length(pg_temp.members(1, 1)), 4, '1 the viewer sees the four people of the circle');
select is((pg_temp.members(1, 1) -> 0 ->> 'me')::boolean, true, '2 the viewer comes first, marked as me');
select is((select count(*) from jsonb_array_elements(pg_temp.members(1, 1)) e where (e ->> 'posted')::boolean), 2::bigint, '3 two of them posted today (who, never what)');
select ok(pg_temp.part(1, 1, current_date) not like '%photo%' and pg_temp.part(1, 1, current_date) not like '%caption%', '4 nothing about photos is in the answer');
select is(pg_temp.part(5, 1, current_date), 'ERR P0002 not_available', '5 an outsider gets nothing');
select is(pg_temp.part(1, 1, current_date + 30) like 'ERR 22023%', true, '6 a day far from today is refused');
select is(pg_temp.zb_as(3, format('select public.block_member(%L)::text', pg_temp.zb_u(2))), 'null', '7 user 3 blocks user 2');
select is((select (e ->> 'posted')::boolean from jsonb_array_elements(pg_temp.members(3, 1)) e where e ->> 'user_id' = pg_temp.zb_u(2)::text), false, '8 the blocker still sees the blocked person listed, but never as posted');
select is((select (e ->> 'posted')::boolean from jsonb_array_elements(pg_temp.members(2, 1)) e where e ->> 'user_id' = pg_temp.zb_u(3)::text), false, '9 the blocked person still sees the blocker listed (nothing tells them)');
select is(jsonb_array_length(pg_temp.members(1, 1)), 4, '10a a third person still sees everyone');
update public.circle_memberships set first_eligible_date = current_date + 1 where circle_id = pg_temp.zb_k(1) and user_id = pg_temp.zb_u(2);
select is(pg_temp.part(2, 1, current_date - 1), 'ERR P0002 not_available', '10b a late joiner cannot ask about days before they joined');
select is(pg_temp.part(2, 1, current_date + 1) like '{%', true, '10c on or after their first day they can');
select is(pg_temp.part(1, 1, current_date + 3) like 'ERR 22023%', true, '10d three days from today is refused');
select is(pg_temp.zb_as(1, 'select count(*)::text from public.get_circle_milestones()'), '3', '11 milestones list the viewer''s three circles');
select ok(not has_function_privilege('anon', 'public.get_circle_milestones()', 'execute') and not has_function_privilege('authenticated', 'private.get_circle_participation_core(uuid,timestamptz,uuid,date)', 'execute'), '12 signed-in users only; cores unreachable');

select * from finish();
rollback;
