-- Notification content (migration 20261228100000): names, counts, circle and the exact target for one item or several on one photo. Synthetic data, rolled back. Needs the development project.
begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;

select plan(27);

update public.app_config set max_circle_members = 20, max_circles_per_user = 5, active_day_start = '06:00';

create function pg_temp.zb_u(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000580' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.zb_k(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000581' || lpad(to_hex(n), 4, '0'))::uuid $$;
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
update public.profiles set onboarded_at = now(), age_confirmed_at = now(), display_name = 'Zr ' || substr(id::text, 33, 4) where id::text like '00000000-0000-4000-8000-00000580%';

create function pg_temp.zb_circle(p_n int, p_date date, p_at timestamptz, p_users int[]) returns void language plpgsql as $f$
declare u int;
begin
  insert into public.circles (id, name, owner_id, current_photo_limit, frozen_through_date) values (pg_temp.zb_k(p_n), (case when p_n = 1 then 'Love ' || chr(10084) else 'Circle ' || p_n end), pg_temp.zb_u(p_users[1]), 4, p_date - 1);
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
update public.story_member_reveals set reveal_at = now() - interval '1 hour' where story_id = pg_temp.zb_story(2);   -- both circles are revealed here
create temp table zb_q as select pg_temp.zb_post(1, 1, timestamptz '2026-06-15 09:30:00+00', 2, 'ready', 'second') as a2;
grant select on zb_p to authenticated;


-- helpers
create function pg_temp.cm(p_user int, p_post uuid, p_body text) returns text language sql as $$
  select pg_temp.zb_as(p_user, format('select (public.add_photo_comment(%L, %L)->>''body'')', p_post, p_body)) $$;
create function pg_temp.rep(p_user int, p_to uuid, p_body text) returns text language sql as $$
  select pg_temp.zb_as(p_user, format('select (public.add_photo_reply(%L, %L)->>''body'')', p_to, p_body)) $$;
create function pg_temp.cid(p_body text) returns uuid language sql stable as $$ select id from public.photo_comments where body = p_body $$;

update public.profiles set display_name = case id when pg_temp.zb_u(2) then 'Vikas' when pg_temp.zb_u(3) then 'Ashish' when pg_temp.zb_u(4) then 'Zoe' else display_name end where id::text like '00000000-0000-4000-8000-00000580%';
update public.app_config set notifications_enabled = true, comment_notifications_enabled = true;
insert into auth.sessions (id, user_id) select ('00000000-0000-4000-8000-00000582' || lpad(to_hex(g), 4, '0'))::uuid, pg_temp.zb_u(g) from generate_series(1, 4) g;
insert into public.push_tokens (token, user_id, platform, session_id, updated_at)
  select 'ExponentPushToken[zn' || lpad(g::text, 6, '0') || 'abcdefghijkl]', pg_temp.zb_u(g), 'android', ('00000000-0000-4000-8000-00000582' || lpad(to_hex(g), 4, '0'))::uuid, now() from generate_series(1, 4) g;
update public.notification_prefs set push_opt_in_at = timestamptz '2026-01-01 00:00+00', comment_notifications_enabled = true, reply_notifications_enabled = true where user_id = pg_temp.zb_u(1) or user_id = pg_temp.zb_u(2);
delete from public.social_notifications;
create temp table zn_c (claim_id uuid);
create temp table zn_t (n int not null);
insert into zn_t values (0);
create function pg_temp.drain() returns void language plpgsql as $f$
declare v_at timestamptz;
begin
  -- a claim as the dispatcher holds it: claimed, rechecked, dispatching. The fake clock moves on every time (the per-recipient cooldown).
  update zn_t set n = n + 1;
  v_at := now() + make_interval(secs => (select n from zn_t) * 1000);
  truncate zn_c;
  insert into zn_c select claim_id from private.notify_claim_work(v_at, 100) where kind in ('comment', 'reply');
  perform 1 from private.notify_recheck_core(v_at + interval '10 seconds', array(select claim_id from zn_c));
end $f$;

-- 1. one comment: the commenter's name, the circle's name, the exact target
select pg_temp.cm(2, (select a1 from zb_p), 'c one');
select pg_temp.drain();
select is((select (item_count, post_count, actor_name, circle_name)::text from private.api_notify_claim_content(array(select claim_id from zn_c))), '(1,1,Vikas,"Love ' || chr(10084) || '")', '1 one comment: count, the actor and the circle');
select is((select (comment_id = pg_temp.cid('c one') and item_id = pg_temp.cid('c one') and post_id = (select a1 from zb_p) and story_id = pg_temp.zb_story(1))::text from private.api_notify_claim_content(array(select claim_id from zn_c))), 'true', '2 and the exact target');
-- 2. nothing is returned for a claim that is not being dispatched, or for ids nobody holds
select is((select count(*) from private.api_notify_claim_content(array[gen_random_uuid()])), 0::bigint, '3 unknown claims return nothing');
update public.social_notifications set state = 'sent', sent_at = now() where claim_id in (select claim_id from zn_c);
select is((select count(*) from private.api_notify_claim_content(array(select claim_id from zn_c))), 0::bigint, '4 items that are no longer claimed are not described');
update public.social_notifications set state = 'claimed' where claim_id in (select claim_id from zn_c);
update public.notification_claims set state = 'sent' where claim_id in (select claim_id from zn_c);
select is((select count(*) from private.api_notify_claim_content(array(select claim_id from zn_c))), 0::bigint, '5 a claim that is not dispatching is not described');
update public.notification_claims set state = 'dispatching' where claim_id in (select claim_id from zn_c);
-- 3. a reply
select pg_temp.cm(1, (select a1 from zb_p), 'own comment');
select pg_temp.rep(3, pg_temp.cid('own comment'), 'r one');
delete from public.social_notifications where state = 'pending' and recipient_id <> pg_temp.zb_u(1);
update public.social_notifications set state = 'skipped' where claim_id in (select claim_id from zn_c);
select pg_temp.drain();
select is((select (item_count, actor_name, circle_name)::text from private.api_notify_claim_content(array(select c.claim_id from zn_c c join public.notification_claims n on n.claim_id = c.claim_id where n.kind = 'reply'))), '(1,Ashish,"Love ' || chr(10084) || '")', '6 a reply names who answered');
select is((select (comment_id = pg_temp.cid('own comment') and item_id = pg_temp.cid('r one'))::text from private.api_notify_claim_content(array(select c.claim_id from zn_c c join public.notification_claims n on n.claim_id = c.claim_id where n.kind = 'reply'))), 'true', '7 and opens the thread root with the exact reply');
-- 4. several comments on one photo: a count, no name, and a target (the newest)
delete from public.social_notifications; update public.notification_claims set state = 'sent' where state in ('claimed', 'dispatching');
select pg_temp.cm(2, (select a1 from zb_p), 'm one'); select pg_temp.cm(3, (select a1 from zb_p), 'm two'); select pg_temp.cm(4, (select a1 from zb_p), 'm three');
update public.notification_prefs set comment_notifications_enabled = true where user_id = pg_temp.zb_u(1);
select pg_temp.drain();
select is((select (item_count, post_count, actor_name is null, circle_name)::text from private.api_notify_claim_content(array(select claim_id from zn_c))), '(3,1,t,"Love ' || chr(10084) || '")', '8 three comments on one photo: counted, nobody named');
select is((select (item_id = pg_temp.cid('m three') and comment_id = pg_temp.cid('m three') and post_id = (select a1 from zb_p))::text from private.api_notify_claim_content(array(select claim_id from zn_c))), 'true', '9 and the notification opens that photo at the newest comment instead of Home');
-- 5. comments on two photos: counted, no single target
delete from public.social_notifications; update public.notification_claims set state = 'sent' where state in ('claimed', 'dispatching');
select pg_temp.cm(2, (select a1 from zb_p), 'p one'); select pg_temp.cm(2, (select a2 from zb_q), 'p two');
select pg_temp.drain();
select is((select (item_count, post_count, post_id is null, story_id is null)::text from private.api_notify_claim_content(array(select claim_id from zn_c))), '(2,2,t,t)', '10 two photos: no single target (Home), still counted');
-- 6. a photo in another circle: the circle is named only when it is the same circle
delete from public.social_notifications; update public.notification_claims set state = 'sent' where state in ('claimed', 'dispatching');
select pg_temp.cm(2, (select e1 from zb_p), 'x one');
select pg_temp.drain();
select is((select (actor_name, circle_name)::text from private.api_notify_claim_content(array(select claim_id from zn_c))), '(Vikas,"Circle 2")', '11 the circle of THAT photo');
delete from public.social_notifications; update public.notification_claims set state = 'sent' where state in ('claimed', 'dispatching');
select pg_temp.cm(2, (select a1 from zb_p), 'y one'); select pg_temp.cm(2, (select e1 from zb_p), 'y two');
select pg_temp.drain();
select is((select (item_count, post_count, circle_name is null)::text from private.api_notify_claim_content(array(select claim_id from zn_c))), '(2,2,t)', '12 two circles: neither is named');
-- 7. authorization at the moment of use
delete from public.social_notifications; update public.notification_claims set state = 'sent' where state in ('claimed', 'dispatching');
select pg_temp.cm(2, (select a1 from zb_p), 'z one');
select pg_temp.drain();
insert into public.member_blocks (blocker_id, blocked_id) values (pg_temp.zb_u(1), pg_temp.zb_u(2));
select is((select count(*) from private.api_notify_claim_content(array(select claim_id from zn_c))), 0::bigint, '13 a block placed after the claim: nothing is described, no name is read');
delete from public.member_blocks;
select is((select count(*) from private.api_notify_claim_content(array(select claim_id from zn_c))), 1::bigint, '14 and it is back when the block is lifted');
update public.circle_memberships set left_at = clock_timestamp() + interval '1 second', left_reason = 'left' where circle_id = pg_temp.zb_k(1) and user_id = pg_temp.zb_u(2);
select is((select count(*) from private.api_notify_claim_content(array(select claim_id from zn_c))), 0::bigint, '15 an actor who has left the circle is not named');
update public.circle_memberships set left_at = null, left_reason = null where circle_id = pg_temp.zb_k(1) and user_id = pg_temp.zb_u(2);
update public.profiles set deletion_requested_at = now() where id = pg_temp.zb_u(2);
select is((select count(*) from private.api_notify_claim_content(array(select claim_id from zn_c))), 0::bigint, '17 an actor who is deleting their account is not named');
update public.profiles set deletion_requested_at = null where id = pg_temp.zb_u(2);
select pg_temp.zb_as(2, format('select public.delete_photo_comment(%L)::text', pg_temp.cid('z one')));
select is((select count(*) from private.api_notify_claim_content(array(select claim_id from zn_c))), 0::bigint, '16 a deleted comment is not described');
-- 8. one item of several fails: it is neither counted nor named
delete from public.social_notifications; update public.notification_claims set state = 'sent' where state in ('claimed', 'dispatching');
select pg_temp.cm(2, (select a1 from zb_p), 'w one'); select pg_temp.cm(4, (select a1 from zb_p), 'w two');
select pg_temp.drain();
insert into public.member_blocks (blocker_id, blocked_id) values (pg_temp.zb_u(1), pg_temp.zb_u(4));
select is((select (item_count, actor_name)::text from private.api_notify_claim_content(array(select claim_id from zn_c))), '(1,Vikas)', '18 only the authorized item is counted and named');
delete from public.member_blocks;
-- 9. what the function never returns
select is((select pg_catalog.pg_get_function_result('public.notify_claim_content(uuid[])'::regprocedure)), 'TABLE(claim_id uuid, story_id uuid, post_id uuid, comment_id uuid, item_id uuid, item_count integer, post_count integer, actor_name text, circle_name text)', '21 only ids, counts and the two names: never comment text, a caption or a photo');
-- 10. privileges
select is(has_function_privilege('service_role', 'public.notify_claim_content(uuid[])', 'execute'), true, '22 the dispatcher can call it');
select is(has_function_privilege('authenticated', 'public.notify_claim_content(uuid[])', 'execute') or has_function_privilege('anon', 'public.notify_claim_content(uuid[])', 'execute') or has_function_privilege('public', 'public.notify_claim_content(uuid[])', 'execute'), false, '23 nobody else can');
select is(has_function_privilege('authenticated', 'private.api_notify_claim_content(uuid[])', 'execute') or has_function_privilege('anon', 'private.api_notify_claim_content(uuid[])', 'execute'), false, '24 nor the private function');
select throws_ok('select * from private.api_notify_claim_content(array(select gen_random_uuid() from generate_series(1, 201)))', '22023', 'invalid_request', '25 more than 200 claims is refused');
-- 11. device receipts: comment and reply kinds and the tap
select is(private.record_web_push_events_core(pg_temp.zb_u(1), now(), jsonb_build_array(jsonb_build_object('claim', (select claim_id from zn_c limit 1), 'stage', 'clicked', 'kind', 'comment', 'at', (extract(epoch from now()) * 1000)::bigint))), 1, '27 a tap on a comment notification is recorded');
select is(private.record_web_push_events_core(pg_temp.zb_u(1), now(), jsonb_build_array(jsonb_build_object('claim', (select claim_id from zn_c limit 1), 'stage', 'shown', 'kind', 'reply', 'at', (extract(epoch from now()) * 1000)::bigint))), 1, '28 and a reply notification that was shown');
select is(private.record_web_push_events_core(pg_temp.zb_u(1), now(), jsonb_build_array(jsonb_build_object('claim', (select claim_id from zn_c limit 1), 'stage', 'nope', 'kind', 'comment', 'at', (extract(epoch from now()) * 1000)::bigint))), 0, '29 an unknown stage is still skipped');
select is(private.record_web_push_events_core(pg_temp.zb_u(5), now(), jsonb_build_array(jsonb_build_object('claim', (select claim_id from zn_c limit 1), 'stage', 'clicked', 'kind', 'comment', 'at', (extract(epoch from now()) * 1000)::bigint))), 0, '30 another account cannot report on this claim');

select * from finish();
rollback;
