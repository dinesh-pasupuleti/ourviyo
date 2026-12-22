-- Migration 23: read API (get_story, list_memories, list_memory_months, get_highlight_status) and image authorization after
-- reveal. The privacy matrix of docs/PHASE5_PLAN.md section 3, before and after each viewer's own reveal, with explicit instants
-- on the cores; the public wrappers are exercised under impersonation (real clock; the fixture dates are in the past).
begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;

select plan(75);

update public.app_config set max_circle_members = 20, max_circles_per_user = 5, active_day_start = '06:00';

create function pg_temp.zr_u(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000290' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.zr_k(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000291' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.zr_try(p_sql text) returns text language plpgsql as $f$
declare r text;
begin execute p_sql into r; return coalesce(r, 'null'); exception when others then if sqlstate in ('57014', '40P01', '40001') then raise; end if; return 'ERR ' || sqlstate || ' ' || sqlerrm; end $f$;
create function pg_temp.zr_as(n int, p_sql text) returns text language plpgsql as $f$
declare r text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', pg_temp.zr_u(n)::text, 'role', 'authenticated')::text, true);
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
  select pg_temp.zr_u(g), 'zr-' || g || '@example.invalid', json_build_object('timezone', case when g = 3 then 'Asia/Kolkata' else 'UTC' end)::jsonb
    from generate_series(1, 10) g;
update public.profiles set onboarded_at = now(), age_confirmed_at = now(), display_name = 'Zr ' || substr(id::text, 33, 4) where id::text like '00000000-0000-4000-8000-00000290%';

create function pg_temp.zr_circle(p_n int, p_date date, p_at timestamptz, p_users int[]) returns void language plpgsql as $f$
declare u int;
begin
  insert into public.circles (id, name, owner_id, current_photo_limit, frozen_through_date) values (pg_temp.zr_k(p_n), 'Circle ' || p_n, pg_temp.zr_u(p_users[1]), 4, p_date - 1);
  insert into public.circle_photo_limits (circle_id, effective_from_date, photo_limit, set_by) values (pg_temp.zr_k(p_n), p_date - 1, 4, pg_temp.zr_u(p_users[1]));
  foreach u in array p_users loop
    insert into public.circle_memberships (circle_id, user_id, role, first_eligible_date)
      values (pg_temp.zr_k(p_n), pg_temp.zr_u(u), case when u = p_users[1] then 'owner' else 'member' end, p_date);
  end loop;
  perform private.ensure_frozen_as_of(pg_temp.zr_k(p_n), p_at);
end $f$;
create function pg_temp.zr_story(p_circle int) returns uuid language sql stable as $$
  select id from public.daily_stories where circle_id = pg_temp.zr_k(p_circle) and local_date = date '2026-06-15' $$;
create function pg_temp.zr_post(p_circle int, p_user int, p_at timestamptz, p_slot int, p_status text default 'ready', p_caption text default null) returns uuid language plpgsql as $f$
declare v_id uuid := gen_random_uuid(); v_s public.daily_stories%rowtype;
begin
  select * into v_s from public.daily_stories where id = pg_temp.zr_story(p_circle);
  insert into public.daily_posts (id, circle_id, user_id, story_id, local_date, slot, section, status, request_id, caption, captured_at, captured_at_source,
                                  width, height, display_path, thumb_path, committed_at, expires_at)
  values (v_id, v_s.circle_id, pg_temp.zr_u(p_user), v_s.id, v_s.local_date, p_slot, p_slot, p_status, gen_random_uuid(), p_caption,
          case when p_status = 'ready' then p_at end, case when p_status = 'ready' then 'camera_client' end,
          case when p_status = 'ready' then 1080 end, case when p_status = 'ready' then 1440 end,
          v_s.circle_id || '/' || v_s.local_date || '/' || pg_temp.zr_u(p_user) || '/' || v_id || '/display.webp',
          v_s.circle_id || '/' || v_s.local_date || '/' || pg_temp.zr_u(p_user) || '/' || v_id || '/thumb.webp',
          case when p_status = 'ready' then p_at end, case when p_status = 'pending' then p_at + interval '30 minutes' end);
  if p_status = 'ready' then
    insert into public.daily_contributions (circle_id, user_id, local_date) values (v_s.circle_id, pg_temp.zr_u(p_user), v_s.local_date) on conflict do nothing;
  end if;
  return v_id;
end $f$;
create function pg_temp.zr_get(p_user int, p_at timestamptz, p_story uuid) returns text language sql as $$
  select pg_temp.zr_try(format('select private.get_story_core(%L, %L, %L)::text', pg_temp.zr_u(p_user), p_at, p_story)) $$;
create function pg_temp.zr_auth(p_user int, p_at timestamptz, p_ids uuid[], p_variant text default 'display') returns text language sql as $$
  select pg_temp.zr_try(format('select coalesce(string_agg(post_id::text, '','' order by post_id), ''none'') from private.authorize_image_access_core(%L, %L, %L, %L)',
                               pg_temp.zr_u(p_user), p_at, p_ids, p_variant)) $$;

-- circle 1 (date 2026-06-15): 1 owner, 2, 3 Kolkata, 6 (removed later), 7 (leaves later), 8 (rejoins later); 4 joins late; 5 outsider
select pg_temp.zr_circle(1, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[1, 2, 3, 6, 7, 8]);
insert into public.circle_memberships (circle_id, user_id, role, first_eligible_date) values (pg_temp.zr_k(1), pg_temp.zr_u(4), 'member', date '2026-06-16');
select pg_temp.zr_circle(2, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[10, 2]);              -- an empty day
create temp table zr_p as select
  pg_temp.zr_post(1, 1, timestamptz '2026-06-15 07:00:00+00', 1) as p1,
  pg_temp.zr_post(1, 2, timestamptz '2026-06-15 13:00:00+00', 2, 'ready', 'Lunch with everyone') as p2,
  pg_temp.zr_post(1, 6, timestamptz '2026-06-15 18:00:00+00', 3) as p6,
  pg_temp.zr_post(1, 7, timestamptz '2026-06-15 19:00:00+00', 1, 'pending') as p7pending;

-- ===== before finalization =========================================================================================================
select is(pg_temp.zr_get(2, timestamptz '2026-06-15 20:00:00+00', pg_temp.zr_story(1)), 'ERR P0002 not_available', '1 an open story is not available');
select is((select count(*) from private.get_highlight_status_core(pg_temp.zr_u(2), timestamptz '2026-06-15 20:00:00+00')), 0::bigint,
          '2 no highlight card while the day is still collecting');
select is(pg_temp.zr_auth(2, timestamptz '2026-06-15 20:00:00+00', array[(select p1 from zr_p)]), 'none', '3 another member''s photo cannot be signed before finalization');
select is(pg_temp.zr_auth(1, timestamptz '2026-06-15 20:00:00+00', array[(select p1 from zr_p)]), (select p1::text from zr_p), '4 the author still can (own photo)');

select private.finalize_story_core(pg_temp.zr_story(1), timestamptz '2026-06-16 00:00:00+00');
select private.finalize_story_core(pg_temp.zr_story(2), timestamptz '2026-06-16 00:00:00+00');
select is((select status from public.daily_stories where id = pg_temp.zr_story(1)) || '/' || (select status from public.daily_stories where id = pg_temp.zr_story(2)),
          'finalized/empty', '5 fixture: story 1 finalized, story 2 empty');

-- ===== simultaneous reveal: 06:00 UTC (the zone that closes last) for UTC and Kolkata viewers alike ==================================================================
select is(pg_temp.zr_get(2, timestamptz '2026-06-16 05:59:59.999999+00', pg_temp.zr_story(1)), 'ERR P0002 not_available', '6 one microsecond before the shared 06:00 reveal: not available (UTC viewer)');
select is(pg_temp.zr_get(3, timestamptz '2026-06-16 02:29:59.999999+00', pg_temp.zr_story(1)), 'ERR P0002 not_available', '7 one microsecond before the shared reveal: not available (Kolkata viewer)');
select is(pg_temp.zr_get(3, timestamptz '2026-06-16 02:30:00+00', pg_temp.zr_story(1)), 'ERR P0002 not_available', '8 at the OLD Kolkata 08:00 (02:30Z) the Kolkata viewer still waits: there is no individual reveal any more');
select is(pg_temp.zr_auth(2, timestamptz '2026-06-16 05:59:59+00', array[(select p1 from zr_p)]), 'none', '9 no signed photo for the UTC viewer before their reveal');
select is((select state || '/' || to_char(reveal_at at time zone 'UTC', 'MM-DD HH24:MI') || '/' || array_length(contributor_ids, 1)
             from private.get_highlight_status_core(pg_temp.zr_u(2), timestamptz '2026-06-16 05:00:00+00') where circle_id = pg_temp.zr_k(1)),
          'arriving/06-16 06:00/3', '10 before reveal the card carries the shared reveal instant and who contributed (no counts, no photos)');
select is((select (story_id is null and cover_post_id is null) from private.get_highlight_status_core(pg_temp.zr_u(2), timestamptz '2026-06-16 05:00:00+00') where circle_id = pg_temp.zr_k(1)),
          true, '11 and gives no story id or cover before reveal (the row exists, both are null)');
select is((select count(*) from private.list_memories_core(pg_temp.zr_u(2), timestamptz '2026-06-16 05:59:59+00', null, null, null, 30)), 0::bigint, '12 nothing in memories before reveal');

-- ===== after reveal ==================================================================================================================
create temp table zr_s as select private.get_story_core(pg_temp.zr_u(2), timestamptz '2026-06-16 06:00:00+00', pg_temp.zr_story(1)) as j;
select is((select (j ->> 'circle_name') || '/' || (j ->> 'local_date') || '/' || (j ->> 'revision') || '/' || (j ->> 'updating') from zr_s), 'Circle 1/2026-06-15/1/false',
          '13 get_story: circle, date, revision, not updating');
select is((select jsonb_array_length(j -> 'posts') || '/' || (j -> 'manifest' ->> 'photo_count') from zr_s), '3/3', '14 the three ready photos and the manifest (pending photo absent)');
select is((select string_agg(p ->> 'chapter', ',' order by (p ->> 'order')::int) from zr_s, jsonb_array_elements(j -> 'posts') p), 'morning,afternoon,evening', '15 posts carry chapter and order');
select is((select p ->> 'caption' from zr_s, jsonb_array_elements(j -> 'posts') p where p ->> 'id' = (select p2::text from zr_p)), 'Lunch with everyone', '16 captions after reveal');
select is((select jsonb_array_length(j -> 'contributors') from zr_s), 3, '17 contributor names for the three authors only');
select ok((select (j::text not like '%.webp%') and (j::text not like '%@%') and not (j ?| array['email', 'timezone']) from zr_s), '18 no path, email or time zone in the response');
select is((select count(*) from zr_s, jsonb_array_elements(j -> 'contributors') c where c ? 'display_name' and (c - 'display_name' - 'user_id') = '{}'::jsonb), 3::bigint,
          '19 contributors carry only user id and display name');
select is(pg_temp.zr_auth(2, timestamptz '2026-06-16 06:00:00+00', array[(select p1 from zr_p), (select p6 from zr_p), (select p7pending from zr_p)]),
          (select string_agg(x::text, ',' order by x) from unnest(array[(select p1 from zr_p), (select p6 from zr_p)]) x),
          '20 after reveal: others'' ready photos are signed, the pending one is skipped');
select ok((select path like '%/thumb.webp' from private.authorize_image_access_core(pg_temp.zr_u(2), timestamptz '2026-06-16 06:00:01+00', array[(select p1 from zr_p)], 'thumb')),
          '21 the thumbnail variant is authorized too (server-derived path)');
select is((select state || '/' || (story_id = pg_temp.zr_story(1)) || '/' || (cover_post_id = (select p1 from zr_p))
             from private.get_highlight_status_core(pg_temp.zr_u(2), timestamptz '2026-06-16 06:00:00+00') where circle_id = pg_temp.zr_k(1)),
          'ready/true/true', '22 the highlight card is ready with the story and the first photo as cover');
select is((select count(*) from private.get_highlight_status_core(pg_temp.zr_u(2), timestamptz '2026-06-17 06:00:01+00') where circle_id = pg_temp.zr_k(1)), 0::bigint,
          '23 the ready card ends 24 hours after the viewer''s reveal');
select is((select count(*) from private.get_highlight_status_core(pg_temp.zr_u(2), timestamptz '2026-06-16 06:00:00+00') where circle_id = pg_temp.zr_k(2)), 0::bigint,
          '24 an empty day shows no card (no playable story)');

-- positive controls for the zero-count RLS checks further down: the same queries DO return rows for an eligible member
select is(pg_temp.zr_as(2, format('select count(*)::text from public.story_manifests where story_id = %L', pg_temp.zr_story(1))), '1', '25a control: an eligible member reads the manifest row through RLS');
select is(pg_temp.zr_as(2, format('select count(*)::text from public.daily_posts where id = %L', (select p6 from zr_p))), '1', '25b control: and another member''s ready post');
select is(pg_temp.zr_as(2, format('select count(*)::text from public.get_contributor_profiles() where id = %L', pg_temp.zr_u(6))), '1', '25c control: and the contributor profile');
select is(pg_temp.zr_as(5, format('select count(*)::text from public.story_manifests where story_id = %L', pg_temp.zr_story(1))), '0', '25d an outsider reads none of them');

-- memories
select is((select story_id::text || '/' || photo_count || '/' || contributor_count || '/' || (cover_post_id = (select p1 from zr_p)) || '/' || is_new || '/' || updating
             from private.list_memories_core(pg_temp.zr_u(2), timestamptz '2026-06-16 06:00:00+00', null, null, null, 30)),
          pg_temp.zr_story(1) || '/3/3/true/true/false', '25 memories: the story with its counts, cover, new flag');
select is((select is_new from private.list_memories_core(pg_temp.zr_u(2), timestamptz '2026-06-17 09:00:00+00', null, null, null, 30)), false, '26 no longer new after 24 hours');
select is((select count(*) from private.list_memories_core(pg_temp.zr_u(2), timestamptz '2026-06-16 06:00:00+00', pg_temp.zr_k(2), null, null, 30)), 0::bigint,
          '27 the empty day is never listed');
select is((select count(*) from private.list_memories_core(pg_temp.zr_u(2), timestamptz '2026-06-16 06:00:00+00', null, date '2026-06-15', pg_temp.zr_story(1), 30)), 0::bigint,
          '28 keyset: nothing before the only story');
select is(pg_temp.zr_try(format('select count(*)::text from private.list_memories_core(%L, now(), null, %L, null, 30)', pg_temp.zr_u(2), date '2026-06-15')),
          'ERR 22023 invalid_request', '29 keyset values go together or not at all');
select is(pg_temp.zr_try(format('select count(*)::text from private.list_memories_core(%L, now(), null, null, null, 51)', pg_temp.zr_u(2))),
          'ERR 22023 invalid_request', '30 at most 50 per page');
select is((select month::text || '=' || stories from private.list_memory_months_core(pg_temp.zr_u(2), timestamptz '2026-06-16 06:00:00+00', null)), '2026-06-01=1',
          '31 months for date navigation');

-- ===== who never sees it ==============================================================================================================
select is(pg_temp.zr_get(5, timestamptz '2026-06-16 09:00:00+00', pg_temp.zr_story(1)), 'ERR P0002 not_available', '32 a non-member: not available');
select is(pg_temp.zr_get(5, timestamptz '2026-06-16 09:00:00+00', gen_random_uuid()), 'ERR P0002 not_available', '33 a nonexistent story: the same answer (no existence oracle)');
select is(pg_temp.zr_get(4, timestamptz '2026-06-16 09:00:00+00', pg_temp.zr_story(1)), 'ERR P0002 not_available', '34 a member whose first eligible date is later (D17): not available');
select is(pg_temp.zr_auth(4, timestamptz '2026-06-16 09:00:00+00', array[(select p1 from zr_p)]), 'none', '35 and cannot sign its photos');
select is((select count(*) from private.list_memories_core(pg_temp.zr_u(4), timestamptz '2026-06-16 09:00:00+00', null, null, null, 30)), 0::bigint, '36 nor list it');
select is(pg_temp.zr_auth(5, timestamptz '2026-06-16 09:00:00+00', array[(select p1 from zr_p), (select p2 from zr_p)]), 'none', '37 an outsider signs nothing');
-- removal and leaving after the story (D15): no access to others' content, own photos stay manageable
update public.circle_memberships set left_at = timestamptz '2026-06-16 08:30:00+00', left_reason = 'removed' where circle_id = pg_temp.zr_k(1) and user_id = pg_temp.zr_u(6);
update public.circle_memberships set left_at = timestamptz '2026-06-16 08:30:00+00', left_reason = 'left' where circle_id = pg_temp.zr_k(1) and user_id = pg_temp.zr_u(7);
select is(pg_temp.zr_get(6, timestamptz '2026-06-16 09:00:00+00', pg_temp.zr_story(1)), 'ERR P0002 not_available', '38 a removed member: not available');
select is(pg_temp.zr_get(7, timestamptz '2026-06-16 09:00:00+00', pg_temp.zr_story(1)), 'ERR P0002 not_available', '39 a member who left: not available');
select is(pg_temp.zr_auth(6, timestamptz '2026-06-16 09:00:00+00', array[(select p1 from zr_p), (select p6 from zr_p)]), (select p6::text from zr_p),
          '40 the removed member signs only their own retained photo');
select is((select count(*) from private.list_memories_core(pg_temp.zr_u(6), timestamptz '2026-06-16 09:00:00+00', null, null, null, 30))
          + (select count(*) from private.get_highlight_status_core(pg_temp.zr_u(6), timestamptz '2026-06-16 09:00:00+00')), 0::bigint, '41 and has no memories or cards');
select ok(pg_temp.zr_get(2, timestamptz '2026-06-16 09:00:00+00', pg_temp.zr_story(1)) like '%' || (select p6::text from zr_p) || '%',
          '42 the removed member''s photo stays in the story for the others (D15)');
-- rejoining never restores the period of absence (D17)
update public.circle_memberships set left_at = timestamptz '2026-06-16 08:30:00+00', left_reason = 'left' where circle_id = pg_temp.zr_k(1) and user_id = pg_temp.zr_u(8);
insert into public.circle_memberships (circle_id, user_id, role, first_eligible_date) values (pg_temp.zr_k(1), pg_temp.zr_u(8), 'member', date '2026-06-18');
select is(pg_temp.zr_get(8, timestamptz '2026-06-18 09:00:00+00', pg_temp.zr_story(1)), 'ERR P0002 not_available', '43 a rejoiner does not regain the earlier story');
select is(pg_temp.zr_auth(8, timestamptz '2026-06-18 09:00:00+00', array[(select p1 from zr_p)]), 'none', '44 nor its photos');

-- ===== deletion: stale fail-closed, then regenerated ============================================================================
select private.delete_post_core(pg_temp.zr_u(1), timestamptz '2026-06-16 09:10:00+00', (select p1 from zr_p), false);
create temp table zr_st as select private.get_story_core(pg_temp.zr_u(2), timestamptz '2026-06-16 09:10:01+00', pg_temp.zr_story(1)) as j;
select is((select (j -> 'manifest') is null or j -> 'manifest' = 'null'::jsonb from zr_st), true, '45 while stale no manifest is returned (fail closed)');
select is((select (j ->> 'updating') || '/' || jsonb_array_length(j -> 'posts') from zr_st), 'true/2', '46 updating, and only the remaining photos for the collage');
select ok((select position((select p1::text from zr_p) in j::text) = 0 from zr_st), '47 the deleted photo is nowhere in the response');
select is(pg_temp.zr_auth(2, timestamptz '2026-06-16 09:10:01+00', array[(select p1 from zr_p)]), 'none', '48 the deleted photo can no longer be signed');
select is(pg_temp.zr_as(2, format('select count(*)::text from public.story_manifests where story_id = %L', pg_temp.zr_story(1))), '0',
          '49 RLS also refuses the stale manifest row (defence in depth)');
select private.regenerate_story_core(pg_temp.zr_story(1), timestamptz '2026-06-16 09:11:00+00');
select is((select (j ->> 'updating') || '/' || (j -> 'manifest' ->> 'photo_count') || '/' || ((j -> 'manifest' ->> 'cover_post_id') = (select p2::text from zr_p))::text
             from (select private.get_story_core(pg_temp.zr_u(2), timestamptz '2026-06-16 09:12:00+00', pg_temp.zr_story(1)) as j) z), 'false/2/true',
          '50 after regeneration: a fresh manifest of two photos with the next photo as cover');
select is((select cover_post_id = (select p2 from zr_p) from private.list_memories_core(pg_temp.zr_u(2), timestamptz '2026-06-16 09:12:00+00', null, null, null, 30)), true,
          '51 memories follow the new cover');
-- an author whose account deletion was requested disappears at once (before the worker deletes the rows)
update public.profiles set deletion_requested_at = timestamptz '2026-06-16 09:20:00+00' where id = pg_temp.zr_u(6);
select ok((select position((select p6::text from zr_p) in (j -> 'posts')::text) = 0 from (select private.get_story_core(pg_temp.zr_u(2), timestamptz '2026-06-16 09:21:00+00', pg_temp.zr_story(1)) as j) z),
          '52 a photo whose author requested account deletion is no longer listed');
select is(pg_temp.zr_auth(2, timestamptz '2026-06-16 09:21:00+00', array[(select p6 from zr_p)]), 'none', '53 nor signed');
select ok((select manifest_stale_at is not null from public.daily_stories where id = pg_temp.zr_story(1)), '53a the request marks the author''s finalized stories stale at once (review M1)');
select is(pg_temp.zr_as(2, format('select count(*)::text from public.daily_posts where id = %L', (select p6 from zr_p))), '0', '53b RLS no longer shows the post (caption, capture time) to other members');
select is(pg_temp.zr_as(2, format('select count(*)::text from public.get_contributor_profiles() where id = %L', pg_temp.zr_u(6))), '0', '53c nor the author''s profile');
select private.regenerate_story_core(pg_temp.zr_story(1), timestamptz '2026-06-16 09:22:00+00');
select is((select j -> 'manifest' ->> 'photo_count' from (select private.get_story_core(pg_temp.zr_u(2), timestamptz '2026-06-16 09:23:00+00', pg_temp.zr_story(1)) as j) z), '1',
          '53d the regenerated manifest no longer lists the author');
-- a manifest that disagrees with the visible photos is withheld (review L1)
update public.story_manifests set manifest = jsonb_set(manifest, '{collage,order}', '[]'::jsonb) where story_id = pg_temp.zr_story(1);
select is((select (j ->> 'updating') || '/' || coalesce(j -> 'manifest' ->> 'photo_count', 'none') from (select private.get_story_core(pg_temp.zr_u(2), timestamptz '2026-06-16 09:24:00+00', pg_temp.zr_story(1)) as j) z),
          'true/none', '53e a manifest that does not match the visible photos is withheld (collage only)');
-- a story with no visible photo is not available (review L1)
update public.profiles set deletion_requested_at = timestamptz '2026-06-16 09:25:00+00' where id = pg_temp.zr_u(2);
select is(pg_temp.zr_get(10, timestamptz '2026-06-16 09:26:00+00', pg_temp.zr_story(1)), 'ERR P0002 not_available', '53f fixture viewer 10 is no member: not available');
update public.circle_memberships set left_at = null, left_reason = null where circle_id = pg_temp.zr_k(1) and user_id = pg_temp.zr_u(7);
select is(pg_temp.zr_get(7, timestamptz '2026-06-16 09:26:00+00', pg_temp.zr_story(1)), 'ERR P0002 not_available', '53g every visible author is being deleted: not available (no empty story)');
update public.profiles set deletion_requested_at = null where id = pg_temp.zr_u(2);
update public.circle_memberships set left_at = timestamptz '2026-06-16 08:30:00+00', left_reason = 'left' where circle_id = pg_temp.zr_k(1) and user_id = pg_temp.zr_u(7);
-- the viewer's own account deletion request ends everything
update public.profiles set deletion_requested_at = timestamptz '2026-06-16 09:30:00+00' where id = pg_temp.zr_u(3);
select is(pg_temp.zr_get(3, timestamptz '2026-06-16 09:31:00+00', pg_temp.zr_story(1)), 'ERR P0002 not_available', '54 a viewer being deleted sees nothing');
select is(pg_temp.zr_auth(3, timestamptz '2026-06-16 09:31:00+00', array[(select p2 from zr_p)]), 'ERR 42501 not_authorized', '55 and cannot sign anything');
select is((select count(*) from private.get_highlight_status_core(pg_temp.zr_u(3), timestamptz '2026-06-16 09:31:00+00')), 0::bigint, '56 and gets no cards');
-- a deleted circle ends access at once
update public.circles set deleted_at = timestamptz '2026-06-16 10:00:00+00' where id = pg_temp.zr_k(1);
select is(pg_temp.zr_get(2, timestamptz '2026-06-16 10:01:00+00', pg_temp.zr_story(1)), 'ERR P0002 not_available', '57 circle deleted: not available');
select is(pg_temp.zr_auth(2, timestamptz '2026-06-16 10:01:00+00', array[(select p2 from zr_p)]), 'none', '58 circle deleted: nothing signed, own photo included');
update public.circles set deleted_at = null where id = pg_temp.zr_k(1);

-- ===== wrappers and privileges ==========================================================================================================
select ok(pg_temp.zr_as(2, format('select public.get_story(%L)::text', pg_temp.zr_story(1))) like '{%', '59 the public wrapper works for an eligible member (auth.uid, real clock)');
select is(pg_temp.zr_as(5, format('select public.get_story(%L)::text', pg_temp.zr_story(1))), 'ERR P0002 not_available', '60 and refuses an outsider');
select is(pg_temp.zr_as(2, 'select count(*)::text from public.list_memories()'), '1', '61 list_memories through the wrapper');
select is((select count(*) from unnest(array['public.get_story(uuid)', 'public.list_memories(uuid,date,uuid,integer)', 'public.list_memory_months(uuid)', 'public.get_highlight_status()']) f
            where has_function_privilege('authenticated', f::regprocedure, 'execute') and not has_function_privilege('anon', f::regprocedure, 'execute')), 4::bigint,
          '62 the four read RPCs: authenticated only, never anon');
select is((select count(*) from unnest(array['private.get_story_core(uuid,timestamptz,uuid)', 'private.list_memories_core(uuid,timestamptz,uuid,date,uuid,integer)',
                                             'private.list_memory_months_core(uuid,timestamptz,uuid)', 'private.get_highlight_status_core(uuid,timestamptz)',
                                             'private.story_visible_posts(uuid)', 'private.authorize_image_access_core(uuid,timestamptz,uuid[],text)']) f
            where has_function_privilege('authenticated', f::regprocedure, 'execute') or has_function_privilege('anon', f::regprocedure, 'execute')
               or has_function_privilege('service_role', f::regprocedure, 'execute')), 0::bigint,
          '63 the cores, which take a user and an instant, are executable by no client role');
select is((select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname in ('get_story', 'list_memories', 'list_memory_months', 'get_highlight_status') and p.prosecdef), 0::bigint,
          '64 the public wrappers are SECURITY INVOKER (definer code lives in private)');

select * from finish();
rollback;
