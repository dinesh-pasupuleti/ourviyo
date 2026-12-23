-- Exact notification target and locate_comment (migration 20261226110000). Synthetic data, rolled back. Needs the development project.
begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;

select plan(14);

update public.app_config set max_circle_members = 20, max_circles_per_user = 5, active_day_start = '06:00';

create function pg_temp.zb_u(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000560' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.zb_k(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000561' || lpad(to_hex(n), 4, '0'))::uuid $$;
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
    from generate_series(1, 9) g;
update public.profiles set onboarded_at = now(), age_confirmed_at = now(), display_name = 'Zr ' || substr(id::text, 33, 4) where id::text like '00000000-0000-4000-8000-00000560%';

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



-- circle 1 (revealed): users 1, 2, 3, 6; user 7 joins and leaves; user 5 is an outsider. circle 2 (NOT revealed yet): users 1, 2.
select pg_temp.zb_circle(1, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[1, 2, 3, 4, 6, 7]);
select pg_temp.zb_circle(2, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[1, 2]);
create temp table zb_p as select
  pg_temp.zb_post(1, 1, timestamptz '2026-06-15 07:00:00+00', 1, 'ready', 'one') as a1,
  pg_temp.zb_post(1, 2, timestamptz '2026-06-15 08:00:00+00', 1, 'ready', 'two') as b1,
  pg_temp.zb_post(1, 3, timestamptz '2026-06-15 09:00:00+00', 1, 'ready', 'three') as c1,
  pg_temp.zb_post(2, 1, timestamptz '2026-06-15 10:00:00+00', 1, 'ready', 'early') as e1;
select private.finalize_story_core(pg_temp.zb_story(1), timestamptz '2026-06-16 12:00:00+00');
select private.finalize_story_core(pg_temp.zb_story(2), timestamptz '2026-06-16 12:00:00+00');
update public.story_member_reveals set reveal_at = now() - interval '1 hour' where story_id = pg_temp.zb_story(1);
update public.story_member_reveals set reveal_at = now() + interval '1 day' where story_id = pg_temp.zb_story(2);
grant select on zb_p to authenticated;


-- helpers
create function pg_temp.cm(p_user int, p_post uuid, p_body text) returns text language sql as $$
  select pg_temp.zb_as(p_user, format('select (public.add_photo_comment(%L, %L)->>''body'')', p_post, p_body)) $$;
create function pg_temp.rep(p_user int, p_to uuid, p_body text) returns text language sql as $$
  select pg_temp.zb_as(p_user, format('select (public.add_photo_reply(%L, %L)->>''body'')', p_to, p_body)) $$;
create function pg_temp.cid(p_body text) returns uuid language sql stable as $$ select id from public.photo_comments where body = p_body $$;
create function pg_temp.thr(p_user int, p_post uuid) returns text language sql as $$
  select pg_temp.zb_as(p_user, format('select coalesce(string_agg(case when unavailable then ''[gone]'' else body end || '':'' || reply_count, '','' order by created_at, id), ''none'') from public.list_photo_threads(%L)', p_post)) $$;
create function pg_temp.rpl(p_user int, p_root uuid) returns text language sql as $$
  select pg_temp.zb_as(p_user, format('select coalesce(string_agg(body || coalesce(''>'' || reply_to_name, ''''), '','' order by created_at, id), ''none'') from public.list_comment_replies(%L)', p_root)) $$;
create function pg_temp.old(p_user int, p_post uuid) returns text language sql as $$
  select pg_temp.zb_as(p_user, format('select coalesce(string_agg(body, '','' order by created_at, id), ''none'') from public.list_photo_comments(%L)', p_post)) $$;
create function pg_temp.cnt(p_user int, p_post uuid) returns text language sql as $$
  select pg_temp.zb_as(p_user, format('select comment_count::text from public.get_photo_social(array[%L::uuid]) limit 1', p_post)) $$;
create function pg_temp.del(p_user int, p_id uuid) returns text language sql as $$
  select pg_temp.zb_as(p_user, format('select public.delete_photo_comment(%L)::text', p_id)) $$;

-- legacy comments written before replies existed (the old shape)

create function pg_temp.loc(p_user int, p_id uuid) returns text language sql as $$
  select pg_temp.zb_as(p_user, format('select public.locate_comment(%L)::text', p_id)) $$;

insert into public.photo_comments (post_id, user_id, body, created_at)
  select (select a1 from zb_p), pg_temp.zb_u(2), 'root ' || g, clock_timestamp() - make_interval(mins => 200 - g) from generate_series(1, 45) g;
select pg_temp.rep(3, pg_temp.cid('root 3'), 'first reply');
select pg_temp.rep(4, pg_temp.cid('first reply'), 'second reply');
select pg_temp.rep(6, pg_temp.cid('root 3'), 'third reply');

select is((pg_temp.loc(4, pg_temp.cid('root 3'))::jsonb)->>'root_id', pg_temp.cid('root 3')::text, '1 a top-level comment locates itself');
select is((pg_temp.loc(4, pg_temp.cid('root 3'))::jsonb)->>'is_reply', 'false', '2 and is not a reply');
select is((pg_temp.loc(4, pg_temp.cid('second reply'))::jsonb)->>'root_id', pg_temp.cid('root 3')::text, '3 a reply locates the thread root it sits under');
select is((pg_temp.loc(4, pg_temp.cid('second reply'))::jsonb)->>'post_id', (select a1 from zb_p)::text, '4 with the photo');
-- the cursors make the existing lists start at the item (older than page 1: root 3 is 43 comments from the newest)
select is(pg_temp.zb_as(4, format('select (select body from public.list_photo_threads(%L, %L, 30) order by created_at desc, id desc limit 1)', (select a1 from zb_p), ((pg_temp.loc(4, pg_temp.cid('root 3'))::jsonb)->>'thread_before')::timestamptz)), 'root 3', '5 the thread cursor makes the paged list start exactly at the comment');
select is(pg_temp.zb_as(4, format('select (select body from public.list_comment_replies(%L, %L, 20) order by created_at, id limit 1)', pg_temp.cid('root 3'), ((pg_temp.loc(4, pg_temp.cid('second reply'))::jsonb)->>'replies_after')::timestamptz)), 'second reply', '6 the reply cursor makes the replies start exactly at the reply');
select is(pg_temp.loc(5, pg_temp.cid('root 3')), 'ERR P0002 not_available', '7 a non-member cannot locate anything');
select is(pg_temp.loc(4, gen_random_uuid()), 'ERR P0002 not_available', '8 an unknown id is the same error');
-- reported by the viewer
select pg_temp.zb_as(4, format('select public.report_comment(%L, %L)::text', pg_temp.cid('third reply'), 'harassment'));
select is(pg_temp.loc(4, pg_temp.cid('third reply')), 'ERR P0002 not_available', '9 an item the viewer reported is not available, with the same error');
-- blocked: the blocker cannot locate the blocked person's reply, with the same error as every other reason; the blocked person is not told
insert into public.member_blocks (blocker_id, blocked_id) values (pg_temp.zb_u(4), pg_temp.zb_u(6));
select is(pg_temp.loc(4, pg_temp.cid('third reply')), 'ERR P0002 not_available', '10 a blocked reply is not available to the blocker');
select is(pg_temp.loc(6, pg_temp.cid('second reply')), 'ERR P0002 not_available', '11 blocking is mutual: the blocked person gets the same error, and anyone else is unaffected');
-- deleted
select pg_temp.del(3, pg_temp.cid('first reply'));
select is(pg_temp.loc(2, pg_temp.cid('root 3')) like '%root_id%', true, '12 an author locates their own comment');
select is(pg_temp.loc(4, pg_temp.cid('first reply')), 'ERR P0002 not_available', '13 a deleted reply is not available');
select is(has_function_privilege('authenticated', 'public.locate_comment(uuid)', 'execute') and not has_function_privilege('anon', 'public.locate_comment(uuid)', 'execute') and not has_function_privilege('authenticated', 'private.locate_comment_core(uuid,timestamptz,uuid)', 'execute'), true, '14 only signed-in members can call the lookup');

select * from finish();
rollback;
