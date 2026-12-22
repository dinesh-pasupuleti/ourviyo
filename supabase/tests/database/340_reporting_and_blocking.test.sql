-- Migration 28: reporting and blocking. A block hides photos both ways on every read path; a report hides one photo from
-- its reporter; neither is readable by a client; only viewable photos can be reported.
begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;

select plan(29);

update public.app_config set max_circle_members = 20, max_circles_per_user = 5, active_day_start = '06:00';

create function pg_temp.zb_u(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000340' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.zb_k(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000341' || lpad(to_hex(n), 4, '0'))::uuid $$;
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
update public.profiles set onboarded_at = now(), age_confirmed_at = now(), display_name = 'Zr ' || substr(id::text, 33, 4) where id::text like '00000000-0000-4000-8000-00000340%';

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

-- circle 1 (date 2026-06-15): 1 owner, 2, 3 Kolkata, 6 (removed later), 7 (leaves later), 8 (rejoins later); 4 joins late; 5 outsider
select pg_temp.zb_circle(1, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[1, 2, 3, 6, 7, 8]);
insert into public.circle_memberships (circle_id, user_id, role, first_eligible_date) values (pg_temp.zb_k(1), pg_temp.zb_u(4), 'member', date '2026-06-16');
select pg_temp.zb_circle(2, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[10, 2]);              -- an empty day
create temp table zb_p as select
  pg_temp.zb_post(1, 1, timestamptz '2026-06-15 07:00:00+00', 1) as p1,
  pg_temp.zb_post(1, 2, timestamptz '2026-06-15 13:00:00+00', 2, 'ready', 'Lunch with everyone') as p2,
  pg_temp.zb_post(1, 6, timestamptz '2026-06-15 18:00:00+00', 3) as p6,
  pg_temp.zb_post(1, 7, timestamptz '2026-06-15 19:00:00+00', 1, 'pending') as p7pending;


select private.finalize_story_core(pg_temp.zb_story(1), timestamptz '2026-06-16 12:00:00+00');
update public.story_member_reveals set reveal_at = now() - interval '1 hour' where story_id = pg_temp.zb_story(1);
update public.daily_stories set finalized_at = now() - interval '2 hours' where id = pg_temp.zb_story(1);
create temp table zb_at as select now() as t;
grant select on zb_p to authenticated;

create function pg_temp.zb_seen(p_user int) returns text language sql as $$
  select pg_temp.zb_auth(p_user, now(), array[(select p1 from zb_p), (select p2 from zb_p), (select p6 from zb_p)]) $$;
create function pg_temp.zb_want(variadic p uuid[]) returns text language sql as $$ select string_agg(x::text, ',' order by x) from unnest(p) x $$;
create function pg_temp.zb_rows(p_user int, p_sql text) returns text language sql as $$ select pg_temp.zb_as(p_user, p_sql) $$;

select is(pg_temp.zb_seen(3), pg_temp.zb_want((select p1 from zb_p), (select p2 from zb_p), (select p6 from zb_p)), '1 before: every ready photo can be signed');
select is(pg_temp.zb_rows(2, format('select public.block_member(%L)::text', pg_temp.zb_u(5))), 'ERR P0002 not_available', '2 a stranger cannot be blocked');
select is(pg_temp.zb_rows(2, format('select public.block_member(%L)::text', pg_temp.zb_u(2))), 'ERR P0002 not_available', '3 nor can the caller');
select is(pg_temp.zb_rows(2, format('select public.block_member(%L)::text', pg_temp.zb_u(1))), 'null', '4 a circle member can be blocked');
select is(pg_temp.zb_seen(2), pg_temp.zb_want((select p2 from zb_p), (select p6 from zb_p)), '5 the blocker no longer gets the blocked photo');
select is(pg_temp.zb_seen(1), pg_temp.zb_want((select p1 from zb_p), (select p6 from zb_p)), '6 and the blocked person no longer gets the blocker''s');
select is(pg_temp.zb_seen(3), pg_temp.zb_want((select p1 from zb_p), (select p2 from zb_p), (select p6 from zb_p)), '7 others are unaffected');
select is(pg_temp.zb_rows(2, 'select count(*)::text from public.daily_posts where user_id = ' || quote_literal(pg_temp.zb_u(1))), '0', '8 table reads hide it too');
select is(pg_temp.zb_rows(2, 'select count(*)::text from storage.objects where bucket_id = ''photos'''), '0', '9 direct Storage reads stay closed');
select is((pg_temp.zb_get(2, now(), pg_temp.zb_story(1))::jsonb -> 'posts') @> jsonb_build_array(jsonb_build_object('user_id', pg_temp.zb_u(1))), false, '10 the story omits the blocked author');
-- since 20261222170000 a viewer with hidden photos gets their OWN manifest, built without them (the shared one names every photo and stays unreadable)
select is((select (j -> 'manifest') is not null and not (j ->> 'updating')::boolean and position((select p1::text from zb_p) in (j ->> 'manifest')) = 0
                  and position(pg_temp.zb_u(1)::text in j::text) = 0 from (select pg_temp.zb_get(2, now(), pg_temp.zb_story(1))::jsonb as j) x), true,
          '11 the blocker gets a manifest that names none of the blocked person''s photos (nor the person), and is not shown as updating');
select is((select photo_count from private.list_memories_core(pg_temp.zb_u(2), now(), null, null, null, 10)), 2, '12 memories count only what the viewer may see');
select is(pg_temp.zb_rows(2, 'select count(*)::text from public.list_blocked_members()'), '1', '13 the blocker sees the list');
select is(pg_temp.zb_rows(1, 'select count(*)::text from public.list_blocked_members()'), '0', '14 the blocked person does not');
select is(pg_temp.zb_rows(2, 'select count(*)::text from public.member_blocks'), 'ERR 42501 permission denied for table member_blocks', '15 the table itself is closed');
select is((select (j -> 'manifest') is not null and position((select p2::text from zb_p) in (j ->> 'manifest')) = 0 and position(pg_temp.zb_u(2)::text in j::text) = 0
                  from (select pg_temp.zb_get(1, now(), pg_temp.zb_story(1))::jsonb as j) x), true, '11a and the blocked person gets one that names none of the blocker''s photos');
select isnt((pg_temp.zb_get(3, now(), pg_temp.zb_story(1))::jsonb ->> 'manifest'), null, '11b others keep the animated highlight');
select is(pg_temp.zb_rows(1, 'select count(*)::text from public.story_manifests') || ',' || pg_temp.zb_rows(3, 'select count(*)::text from public.story_manifests'), '0,1',
          '11c the table follows the same rule');
select is(pg_temp.zb_rows(1, format('select public.report_photo(%L, ''other'')::text', (select p2 from zb_p))), 'ERR P0002 not_available', '11d a hidden photo cannot be reported');
select is(pg_temp.zb_rows(2, format('select public.unblock_member(%L)::text', pg_temp.zb_u(1))), 'null', '16 unblock');
select isnt((pg_temp.zb_get(1, now(), pg_temp.zb_story(1))::jsonb ->> 'manifest'), null, '16a the manifest returns');
select is(pg_temp.zb_seen(1), pg_temp.zb_want((select p1 from zb_p), (select p2 from zb_p), (select p6 from zb_p)), '17 photos return for both');

select is(pg_temp.zb_rows(5, format('select public.report_photo(%L, ''other'')::text', (select p1 from zb_p))), 'ERR P0002 not_available', '18 an outsider cannot report');
select is(pg_temp.zb_rows(1, format('select public.report_photo(%L, ''other'')::text', (select p1 from zb_p))), 'ERR P0002 not_available', '19 nor an author their own photo');
select is(pg_temp.zb_rows(3, format('select public.report_photo(%L, ''nonsense'')::text', (select p1 from zb_p))), 'ERR 22023 invalid_request', '20 unknown reason');
select is(pg_temp.zb_rows(3, format('select public.report_photo(%L, ''privacy'', ''please remove'')::text', (select p1 from zb_p))), 'null', '21 a member reports a viewable photo');
select is(pg_temp.zb_seen(3), pg_temp.zb_want((select p2 from zb_p), (select p6 from zb_p)), '22 it is hidden from the reporter');
select is(pg_temp.zb_seen(2), pg_temp.zb_want((select p1 from zb_p), (select p2 from zb_p), (select p6 from zb_p)), '23 and from nobody else');
select is(pg_temp.zb_rows(3, 'select count(*)::text from public.photo_reports'), 'ERR 42501 permission denied for table photo_reports', '24 reports are not readable by clients');

select * from finish();
rollback;
