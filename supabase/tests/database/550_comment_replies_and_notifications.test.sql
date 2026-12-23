-- Comment replies and comment / reply notifications (migration 20261226090000). Synthetic data, rolled back. Needs the development project.
begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;

select plan(128);

update public.app_config set max_circle_members = 20, max_circles_per_user = 5, active_day_start = '06:00';

create function pg_temp.zb_u(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000550' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.zb_k(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000551' || lpad(to_hex(n), 4, '0'))::uuid $$;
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
update public.profiles set onboarded_at = now(), age_confirmed_at = now(), display_name = 'Zr ' || substr(id::text, 33, 4) where id::text like '00000000-0000-4000-8000-00000550%';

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
insert into public.photo_comments (post_id, user_id, body, created_at)
  values ((select a1 from zb_p), pg_temp.zb_u(2), 'legacy one', clock_timestamp() - interval '2 days'), ((select a1 from zb_p), pg_temp.zb_u(3), 'legacy two', clock_timestamp() - interval '1 day');
select is(pg_temp.old(4, (select a1 from zb_p)), 'legacy one,legacy two', '01 existing comments are intact and listed by the old function');
select is(pg_temp.thr(4, (select a1 from zb_p)), 'legacy one:0,legacy two:0', '02 and by the threaded list, with no replies');
select is(pg_temp.cnt(4, (select a1 from zb_p)), '2', '03 the comment count is unchanged');

-- replies
select is(pg_temp.rep(1, pg_temp.cid('legacy one'), 'reply one'), 'reply one', '04 a member replies to a comment');
select is(pg_temp.rep(3, pg_temp.cid('reply one'), 'reply two'), 'reply two', '05 and to a reply');
select is((select parent_id from public.photo_comments where body = 'reply two'), pg_temp.cid('legacy one'), '06 the reply to a reply stays in the thread of the top-level comment (one level)');
select is((select reply_to_user_id from public.photo_comments where body = 'reply two'), pg_temp.zb_u(1), '07 and remembers who it answers');
select is(pg_temp.thr(4, (select a1 from zb_p)), 'legacy one:2,legacy two:0', '08 reply counts per thread');
select is(pg_temp.rpl(4, pg_temp.cid('legacy one')), 'reply one,reply two>Zr 0001', '09 replies are oldest first; a reply to a reply names who it answers, a reply to the top-level comment does not');
select is(pg_temp.old(4, (select a1 from zb_p)), 'legacy one,legacy two', '10 older apps still see only the top-level comments');
select is(pg_temp.cnt(4, (select a1 from zb_p)), '4', '11 the comment count includes the replies');
select is(pg_temp.rep(5, pg_temp.cid('reply one'), 'outsider'), 'ERR P0002 not_available', '12 a non-member cannot reply');
select is(pg_temp.rep(4, gen_random_uuid(), 'nothing'), 'ERR P0002 not_available', '13 nor to a comment that does not exist');
select is(pg_temp.rep(4, pg_temp.cid('legacy one'), repeat('x', 201)), 'ERR 22023 invalid_request', '14 the 200 character limit applies to replies');
select is(pg_temp.rep(4, pg_temp.cid('legacy one'), 'This is shit'), 'ERR P0001 comment_not_allowed', '15 and so does the moderation filter');
select is(pg_temp.rep(4, pg_temp.cid('legacy one'), '   '), 'ERR 22023 invalid_request', '16 and an empty reply is refused');
select is(pg_temp.zb_as(3, format('select public.report_comment(%L, %L)::text', pg_temp.cid('reply one'), 'harassment')), 'null', '17 a reply can be reported');
select is(pg_temp.rpl(3, pg_temp.cid('legacy one')), 'reply two', '18 the reporter no longer sees it, and the reply that answered it no longer names its author');
select is((select count(*) from public.comment_reports where body_snapshot = 'reply one'), 1::bigint, '19 the snapshot of the reported reply exists');

-- limits: 20 top-level comments and 40 replies per person and photo, both inside the shared rate limits
insert into public.photo_comments (post_id, user_id, body) select (select b1 from zb_p), pg_temp.zb_u(6), 'top ' || g from generate_series(1, 20) g;
select is(pg_temp.cm(6, (select b1 from zb_p), 'twenty-first'), 'ERR P0001 limit_reached', '20 the 20 top-level comments per photo limit holds');
select is(pg_temp.rep(6, pg_temp.cid('top 1'), 'my first reply'), 'my first reply', '21 and replies are counted separately');
insert into public.photo_comments (post_id, user_id, body, parent_id, reply_to_id, reply_to_user_id)
  select (select b1 from zb_p), pg_temp.zb_u(6), 'filler ' || g, pg_temp.cid('top 1'), pg_temp.cid('top 1'), pg_temp.zb_u(6) from generate_series(1, 39) g;
select is(pg_temp.rep(6, pg_temp.cid('top 1'), 'reply 41'), 'ERR P0001 limit_reached', '22 40 replies per person and photo, then the limit');
select pg_temp.cm(2, (select c1 from zb_p), 'c1 root');
select is(pg_temp.rep(6, pg_temp.cid('c1 root'), 'other photo'), 'other photo', '23 the reply limit is per photo');
insert into public.interaction_counters (user_id, kind, bucket, n) values (pg_temp.zb_u(4), 'comment_10min', floor(extract(epoch from clock_timestamp()) / 600)::bigint, 59)
  on conflict (user_id, kind, bucket) do update set n = 59;
select is(pg_temp.rep(4, pg_temp.cid('legacy one'), 'sixtieth'), 'sixtieth', '24 replies use the same 60 per 10 minutes allowance as comments');
select is(pg_temp.cm(4, (select a1 from zb_p), 'sixty-first'), 'ERR P0001 limit_reached', '25 so the next comment is refused');
select is(pg_temp.rep(4, pg_temp.cid('legacy one'), 'sixty-second'), 'ERR P0001 limit_reached', '26 and the next reply');

-- deleting: a reply goes; a comment with replies becomes a tombstone; the last reply under a tombstone removes it
select is(pg_temp.del(3, pg_temp.cid('reply two')), 'null', '27 an author deletes their reply');
select is(pg_temp.thr(7, (select a1 from zb_p)), 'legacy one:2,legacy two:0', '28 the thread now has the other replies (reply one by user 1 and sixtieth by user 4)');
select is(pg_temp.del(2, pg_temp.cid('legacy one')), 'null', '29 the author deletes a comment that has replies');
select is((select (user_id is null and body = '' and deleted_at is not null)::text from public.photo_comments where id = (select parent_id from public.photo_comments where body = 'reply one')), 'true', '30 it becomes a tombstone with no author and no text');
select is(pg_temp.thr(7, (select a1 from zb_p)), '[gone]:2,legacy two:0', '31 viewers see a neutral placeholder and the replies stay');
select is(pg_temp.old(7, (select a1 from zb_p)), 'legacy two', '32 older apps do not see the tombstone');
select is(pg_temp.cnt(7, (select a1 from zb_p)), '3', '33 the count does not include the tombstone');
select is(pg_temp.rep(7, (select parent_id from public.photo_comments where body = 'reply one'), 'to a tombstone'), 'ERR P0002 not_available', '34 you cannot reply to the tombstone itself');
select is(pg_temp.rep(7, pg_temp.cid('reply one'), 'still welcome'), 'still welcome', '35 but a reply in its thread is fine');
select pg_temp.del(1, pg_temp.cid('reply one')); select pg_temp.del(4, pg_temp.cid('sixtieth')); select pg_temp.del(7, pg_temp.cid('still welcome'));
select is((select count(*) from public.photo_comments where body = '' and deleted_at is not null), 0::bigint, '36 when the last reply goes, the tombstone goes with it');

-- blocked, reported and hidden parents: the same neutral placeholder as a deleted one, no identity, no hint of a block
select pg_temp.cm(1, (select c1 from zb_p), 'by one'); select pg_temp.rep(6, pg_temp.cid('by one'), 'six answers one');
select pg_temp.cm(2, (select c1 from zb_p), 'by two, no replies');
insert into public.member_blocks (blocker_id, blocked_id) values (pg_temp.zb_u(4), pg_temp.zb_u(1));
select is(pg_temp.thr(4, (select c1 from zb_p)), 'c1 root:1,[gone]:1,by two, no replies:0', '37 a blocked author with replies is a placeholder for the blocker');
select is(pg_temp.zb_as(4, format('select (unavailable, user_id, display_name, body, mine)::text from public.list_photo_threads(%L) where id = %L', (select c1 from zb_p), pg_temp.cid('by one'))), '(t,,,"",f)', '38 with no name, no id and no text');
select is(pg_temp.thr(1, (select c1 from zb_p)), 'c1 root:1,by one:1,by two, no replies:0', '39 the blocked person sees everything as before (nothing reveals the block)');
select pg_temp.cm(1, (select c1 from zb_p), 'by one, alone');
select is(pg_temp.thr(4, (select c1 from zb_p)) like '%by one, alone%', false, '40 a blocked comment with no replies is simply absent');
select is(pg_temp.rpl(4, pg_temp.cid('by one')), 'six answers one', '41 replies to a blocked comment from others stay visible');
delete from public.member_blocks;
select pg_temp.cm(6, (select a1 from zb_p), 'six top'); select pg_temp.rep(2, pg_temp.cid('six top'), 'two answers six');
select is(pg_temp.zb_as(4, format('select public.report_comment(%L, %L)::text', pg_temp.cid('six top'), 'harassment')), 'null', '42 a viewer reports a comment that has a reply');
select is(pg_temp.zb_as(4, format('select (unavailable, user_id, display_name, body, mine)::text from public.list_photo_threads(%L) where id = %L', (select a1 from zb_p), pg_temp.cid('six top'))), '(t,,,"",f)', '43 for them it is the same placeholder, and the reply stays');
select is(pg_temp.thr(2, (select a1 from zb_p)) like '%six top:1%', true, '44 everyone else is unaffected');

-- ================= notifications ===========================================================================================================
update public.app_config set notifications_enabled = true, comment_notifications_enabled = false;
insert into auth.sessions (id, user_id) select ('00000000-0000-4000-8000-00000552' || lpad(to_hex(g), 4, '0'))::uuid, pg_temp.zb_u(g) from generate_series(1, 4) g;
insert into public.push_tokens (token, user_id, platform, session_id, updated_at)
  select 'ExponentPushToken[zn' || lpad(g::text, 6, '0') || 'abcdefghijkl]', pg_temp.zb_u(g), 'android', ('00000000-0000-4000-8000-00000552' || lpad(to_hex(g), 4, '0'))::uuid, now() from generate_series(1, 4) g;
update public.notification_prefs set push_opt_in_at = timestamptz '2026-01-01 00:00+00' where user_id in (pg_temp.zb_u(1), pg_temp.zb_u(2), pg_temp.zb_u(3), pg_temp.zb_u(4));
delete from public.social_notifications;
delete from public.interaction_counters;
select is((select count(*) from public.notification_prefs where comment_notifications_enabled or reply_notifications_enabled), 0::bigint, '45 existing push consent does not switch the new categories on');
select pg_temp.cm(3, (select a1 from zb_p), 'n flag off');
select is((select count(*) from public.social_notifications), 0::bigint, '46 nothing is queued while the production switch is off');
update public.app_config set comment_notifications_enabled = true;
select pg_temp.cm(3, (select a1 from zb_p), 'n prefs off');
select is((select count(*) from public.social_notifications), 0::bigint, '47 nothing is queued for someone who has not chosen the category');
select is(pg_temp.zb_as(1, 'select public.social_notifications_available()::text'), 'true', '48 the opt-in question is offered once the switch is on');
select is(pg_temp.zb_as(1, 'select public.set_social_notification_prefs(true, true)::text'), 'ERR 42501 not_authorized', '49 preferences are written only by a live session');
select private.set_social_notification_prefs_core(pg_temp.zb_u(1), true, true, now());
select is((select (comment_notifications_enabled, reply_notifications_enabled, social_asked_at is not null)::text from public.notification_prefs where user_id = pg_temp.zb_u(1)), '(t,t,t)', '50 the two preferences are independent and recorded');
select private.set_social_notification_prefs_core(pg_temp.zb_u(2), false, false, now());
select is((select (comment_notifications_enabled, reply_notifications_enabled, social_asked_at is not null)::text from public.notification_prefs where user_id = pg_temp.zb_u(2)), '(f,f,t)', '51 "not now" is remembered and enables nothing');
select private.set_social_notification_prefs_core(pg_temp.zb_u(3), null, true, now());
select is((select (comment_notifications_enabled, reply_notifications_enabled)::text from public.notification_prefs where user_id = pg_temp.zb_u(3)), '(f,t)', '52 one can be on without the other');

select pg_temp.cm(2, (select a1 from zb_p), 'n comment by two');
select is((select (kind, recipient_id = pg_temp.zb_u(1), actor_id = pg_temp.zb_u(2), state)::text from public.social_notifications), '(comment,t,t,pending)', '53 a comment queues one notification for the photo owner');
select is((select (due_at - created_at = interval '30 seconds')::text from public.social_notifications), 'true', '54 due after the 30 second aggregation delay');
select pg_temp.cm(1, (select a1 from zb_p), 'n own comment');
select is((select count(*) from public.social_notifications), 1::bigint, '55 never to yourself');
select pg_temp.rep(2, pg_temp.cid('n own comment'), 'n two answers one');
select is((select string_agg(kind || ':' || (recipient_id = pg_temp.zb_u(1))::text, ',' order by kind) from public.social_notifications), 'comment:true,reply:true', '56 a reply notifies the person it answers');
select pg_temp.rep(3, pg_temp.cid('n comment by two'), 'n three answers two');
select is((select count(*) from public.social_notifications where recipient_id = pg_temp.zb_u(1)), 2::bigint, '57 the photo owner is not told about replies addressed to somebody else');
select is((select count(*) from public.social_notifications where recipient_id = pg_temp.zb_u(2)), 0::bigint, '58 and the person answered is not queued when they have not chosen replies');
insert into public.member_blocks (blocker_id, blocked_id) values (pg_temp.zb_u(1), pg_temp.zb_u(6));
select pg_temp.cm(6, (select a1 from zb_p), 'n by blocked six');
select is((select count(*) from public.social_notifications where actor_id = pg_temp.zb_u(6)), 0::bigint, '59 a blocked person cannot notify the person who blocked them');
delete from public.member_blocks;
-- the claim: not before the delay, one per recipient and kind, replies first
select is((select count(*) from private.notify_claim_work(now() + interval '5 seconds', 100) where kind in ('comment', 'reply')), 0::bigint, '60 nothing is claimed before the delay has passed');
select is(private.social_work_due(now() + interval '5 seconds'), false, '60b and the cheap due check agrees');
select is(private.social_work_due(now() + interval '60 seconds'), true, '60c once it is due the tick will run the dispatcher');
create temp table zn_c as select * from private.notify_claim_work(now() + interval '60 seconds', 100) where kind in ('comment', 'reply');
select is((select string_agg(kind, ',' order by kind) from zn_c), 'comment,reply', '61 one claim per kind for the recipient');
select is((select count(*) from public.notification_claims where kind in ('comment', 'reply') and state = 'claimed'), 2::bigint, '62 recorded as claims of their own kinds');
select is(coalesce((select n from public.notification_daily_counts where user_id = pg_temp.zb_u(1)), 0)::bigint, (select count(*) from public.notification_claims where user_id = pg_temp.zb_u(1) and kind in ('capture', 'highlight')), '63 and they take nothing from the reminder and reveal allowance (only reminder and reveal claims are counted there)');
select is((select string_agg(n::text, ',') from public.social_notification_counts where user_id = pg_temp.zb_u(1)), '2', '64 their own allowance is used');
-- recheck
create temp table zn_r as select * from private.notify_recheck_core(now() + interval '70 seconds', array(select claim_id from zn_c));
select is((select string_agg(kind || ':' || cardinality(tokens) || ':' || ttl_seconds, ',' order by kind) from zn_r), 'comment:1:3600,reply:1:3600', '65 the recheck hands out only that account''s own token');
select is((select count(*) from public.notification_claims where kind in ('comment', 'reply') and state = 'dispatching'), 2::bigint, '66 and marks the claims as being dispatched');
select is((select count(*) from private.notify_recheck_core(now() + interval '70 seconds', array(select claim_id from zn_c))), 0::bigint, '67 a second recheck of the same claims hands out nothing');
select is((select count(*) from private.api_notify_claim_targets(array(select claim_id from zn_c))), 2::bigint, '68 single-item claims name their target (photo and comment)');
select is((select (post_id = (select a1 from zb_p))::text from private.api_notify_claim_targets(array(select claim_id from zn_c where kind = 'reply'))), 'true', '69 the target is the right photo');
select is((select (comment_id = pg_temp.cid('n own comment'))::text from private.api_notify_claim_targets(array(select claim_id from zn_c where kind = 'reply'))), 'true', '69b a reply opens the thread it sits under (the top-level comment)');
select is((select (comment_id = pg_temp.cid('n comment by two'))::text from private.api_notify_claim_targets(array(select claim_id from zn_c where kind = 'comment'))), 'true', '69c and a comment opens itself');
select is((select (item_id = (select id from public.photo_comments where id = item_id and parent_id = comment_id limit 1) and item_id <> comment_id)::text from private.api_notify_claim_targets(array(select claim_id from zn_c where kind = 'reply'))), 'true', '69d and a reply also names the exact reply (item_id), next to its thread');
-- settle
select is(private.notify_complete_core(now() + interval '75 seconds', (select claim_id from zn_c where kind = 'reply'), jsonb_build_array(jsonb_build_object('token', (select tokens[1] from zn_r where kind = 'reply'), 'status', 'ok', 'ticket_id', 'ticket-reply-0001')), false), 'sent', '70 a delivered reply is settled as sent');
select is((select state from public.social_notifications where kind = 'reply'), 'sent', '71 and its outbox row is sent');
select is((select kind from public.push_deliveries where ticket_id = 'ticket-reply-0001'), 'reply', '72 the receipt ledger accepts the new kind');
-- cooldown: 2 minutes per recipient and kind
select pg_temp.rep(2, pg_temp.cid('n own comment'), 'n two again');
select is((select count(*) from private.notify_claim_work(now() + interval '100 seconds', 100) where kind = 'reply'), 0::bigint, '73 the 2 minute cooldown holds a second reply back');
select is((select state from public.social_notifications where recipient_id = pg_temp.zb_u(1) and kind = 'reply' and claim_id is null), 'pending', '74 and it stays queued for later');
create temp table zn_c2 as select * from private.notify_claim_work(now() + interval '200 seconds', 100) where kind = 'reply';
select is((select count(*) from zn_c2), 1::bigint, '75 after the cooldown it goes out');
select is((select count(*) from public.social_notifications where claim_id = (select claim_id from zn_c2)), 1::bigint, '76 as its own notification');
-- the daily allowance: comments keep a reserve for replies
update public.social_notification_counts set n = 12 where user_id = pg_temp.zb_u(1);
select pg_temp.cm(3, (select a1 from zb_p), 'n cap comment'); select pg_temp.rep(3, pg_temp.cid('n own comment'), 'n cap reply');
create temp table zn_c3 as select * from private.notify_claim_work(now() + interval '400 seconds', 100) where kind in ('comment', 'reply');
select is((select string_agg(kind, ',') from zn_c3), 'reply', '77 at 12 of 15 the comment is dropped and the direct reply still goes out');
select is((select skip_reason from public.social_notifications where comment_id = pg_temp.cid('n cap comment')), 'daily_cap', '78 with its reason recorded');
select is((select n::text from public.social_notification_counts where user_id = pg_temp.zb_u(1)), '13', '79 the reply used the reserve');
select is(coalesce((select n from public.notification_daily_counts where user_id = pg_temp.zb_u(1)), 0)::bigint, (select count(*) from public.notification_claims where user_id = pg_temp.zb_u(1) and kind in ('capture', 'highlight')), '80 still nothing taken from reminders and reveals');
-- revalidation before sending
select pg_temp.del(3, pg_temp.cid('n cap reply'));
select is((select count(*) from private.notify_recheck_core(now() + interval '410 seconds', array(select claim_id from zn_c3))), 0::bigint, '81 a reply deleted after the claim is not sent');
select is((select state from public.notification_claims where claim_id = (select claim_id from zn_c3)), 'skipped', '82 the claim is closed');
select is((select n::text from public.social_notification_counts where user_id = pg_temp.zb_u(1)), '12', '83 and its slot is given back');
select pg_temp.rep(4, pg_temp.cid('n own comment'), 'n block reply');
create temp table zn_c4 as select * from private.notify_claim_work(now() + interval '600 seconds', 100) where kind = 'reply';
insert into public.member_blocks (blocker_id, blocked_id) values (pg_temp.zb_u(1), pg_temp.zb_u(4));
select is((select count(*) from private.notify_recheck_core(now() + interval '610 seconds', array(select claim_id from zn_c4))), 0::bigint, '84 a block placed after the claim stops the notification');
select is((select skip_reason from public.social_notifications where comment_id = pg_temp.cid('n block reply')), 'recheck_ineligible', '85 and is recorded as such');
delete from public.member_blocks;
select pg_temp.rep(6, pg_temp.cid('n own comment'), 'n pref reply');
create temp table zn_c5 as select * from private.notify_claim_work(now() + interval '800 seconds', 100) where kind = 'reply';
update public.notification_prefs set reply_notifications_enabled = false where user_id = pg_temp.zb_u(1);
select is((select count(*) from private.notify_recheck_core(now() + interval '810 seconds', array(select claim_id from zn_c5))), 0::bigint, '86 switching the category off after the claim stops the notification');
select is((select skip_reason from public.social_notifications where comment_id = pg_temp.cid('n pref reply')), 'recheck_account_or_prefs', '87 and is recorded as such');
update public.notification_prefs set reply_notifications_enabled = true where user_id = pg_temp.zb_u(1);
update public.notification_prefs set quiet_hours_start = time '00:00', quiet_hours_end = time '23:59' where user_id = pg_temp.zb_u(1);
select pg_temp.rep(7, pg_temp.cid('n own comment'), 'n quiet reply');
select is((select count(*) from private.notify_claim_work(now() + interval '1000 seconds', 100) where kind = 'reply'), 0::bigint, '88 quiet hours hold social notifications back');
select is((select state from public.social_notifications where comment_id = pg_temp.cid('n quiet reply')), 'pending', '89 they wait, they are not dropped');
update public.notification_prefs set quiet_hours_start = null, quiet_hours_end = null where user_id = pg_temp.zb_u(1);
create temp table zn_c6 as select * from private.notify_claim_work(now() + interval '1200 seconds', 100) where kind = 'reply';
update public.app_config set comment_notifications_enabled = false;
select is((select count(*) from private.notify_recheck_core(now() + interval '1210 seconds', array(select claim_id from zn_c6))), 0::bigint, '90 switching the feature off after the claim sends nothing');
select is((select state from public.social_notifications where comment_id = pg_temp.cid('n quiet reply')), 'pending', '91 and keeps the item for later');
select is((select count(*) from private.notify_claim_work(now() + interval '3000 seconds', 100) where kind in ('comment', 'reply')), 0::bigint, '92 with the switch off nothing is claimed');
update public.app_config set comment_notifications_enabled = true;
-- aggregation: several comments in the window are one notification
update public.social_notification_counts set n = 0 where user_id = pg_temp.zb_u(1);
select pg_temp.cm(2, (select a1 from zb_p), 'n agg one'); select pg_temp.cm(3, (select a1 from zb_p), 'n agg two'); select pg_temp.cm(6, (select a1 from zb_p), 'n agg three');
create temp table zn_c7 as select * from private.notify_claim_work(now() + interval '4000 seconds', 100) where kind = 'comment';
select is((select count(*) from zn_c7), 1::bigint, '93 several comments are one notification');
select is((select count(*) from public.social_notifications where claim_id = (select claim_id from zn_c7)), 3::bigint, '94 covering all of them');
select is((select count(*) from private.notify_recheck_core(now() + interval '4010 seconds', array(select claim_id from zn_c7))), 1::bigint, '95 delivered once');
select is((select count(*) from private.api_notify_claim_targets(array(select claim_id from zn_c7))), 0::bigint, '96 and with no single target (it opens Home)');
-- spam protection and housekeeping
select pg_temp.rep(7, pg_temp.cid('n own comment'), 'spam 1'); select pg_temp.rep(7, pg_temp.cid('n own comment'), 'spam 2'); select pg_temp.rep(7, pg_temp.cid('n own comment'), 'spam 3');
select pg_temp.rep(7, pg_temp.cid('n own comment'), 'spam 4'); select pg_temp.rep(7, pg_temp.cid('n own comment'), 'spam 5'); select pg_temp.rep(7, pg_temp.cid('n own comment'), 'spam 6');
select is((select count(*) from public.social_notifications where actor_id = pg_temp.zb_u(7) and recipient_id = pg_temp.zb_u(1)), 5::bigint, '97 one person can queue at most 5 notifications for another in 10 minutes (the replies themselves are unaffected)');
select is((select count(*) from public.photo_comments where body like 'spam %'), 6::bigint, '98 and all six replies were posted');
insert into public.social_notifications (kind, recipient_id, actor_id, post_id, story_id, comment_id, root_id, created_at, due_at, state)
  select 'comment', pg_temp.zb_u(4), pg_temp.zb_u(2), (select a1 from zb_p), pg_temp.zb_story(1), pg_temp.cid('n comment by two'), pg_temp.cid('n comment by two'), now() - interval '4 days', now() - interval '4 days', 'sent';
select count(*) from private.notify_claim_work(now() + interval '5000 seconds', 100);
select is((select count(*) from public.social_notifications where recipient_id = pg_temp.zb_u(4) and state = 'sent'), 0::bigint, '99 finished outbox rows older than 3 days are purged');
select is((select schedule from cron.job where jobname = 'ourviyo_tick'), '* * * * *', '100 the existing one-minute scheduler tick drives the dispatcher (no new job or cost)');
-- account deletion
select pg_temp.cm(2, (select a1 from zb_p), 'two root');
select pg_temp.rep(7, pg_temp.cid('two root'), 'seven answers two');
select pg_temp.cm(7, (select a1 from zb_p), 'seven top'); select pg_temp.rep(2, pg_temp.cid('seven top'), 'two answers seven');
delete from public.profiles where id = pg_temp.zb_u(7);
select is((select count(*) from public.photo_comments where user_id = pg_temp.zb_u(7) or reply_to_user_id = pg_temp.zb_u(7)), 0::bigint, '101 account deletion removes the person''s comments and replies and every reference to them');
select is((select count(*) from public.photo_comments where body in ('seven answers two', 'seven top', 'spam 1')), 0::bigint, '102 including the text');
select is((select (user_id is null and body = '' and deleted_at is not null)::text from public.photo_comments where id = (select parent_id from public.photo_comments where body = 'two answers seven')), 'true', '103 a comment that others replied to becomes an anonymous tombstone');
select is((select count(*) from public.photo_comments where body = 'two answers seven'), 1::bigint, '104 and the other people''s replies stay');
select is(pg_temp.thr(4, (select a1 from zb_p)) like '%[gone]:1%', true, '105 shown to others as the neutral placeholder');
select is((select count(*) from public.social_notifications where actor_id = pg_temp.zb_u(7) or recipient_id = pg_temp.zb_u(7)), 0::bigint, '106 their notification records are removed too');
select is((select count(*) from public.notification_claims where user_id = pg_temp.zb_u(7)), 0::bigint, '107 and their claims');
-- privileges and shape
select is((select count(*) from pg_proc p where p.pronamespace = 'private'::regnamespace and p.proname in ('add_photo_reply_core', 'list_photo_threads_core', 'list_comment_replies_core', 'queue_social_notification', 'comment_visible_to',
          'social_budget_take', 'social_budget_refund', 'notify_recheck_social_core', 'notify_claim_work', 'notify_recheck_core', 'social_work_due', 'set_social_notification_prefs_core', 'api_notify_claim_targets')
          and (not p.prosecdef or pg_get_userbyid(p.proowner) <> 'postgres' or not ('search_path=""' = any (p.proconfig)))), 0::bigint, '108 every new function is a definer owned by postgres with an empty search_path');
select is((select count(*) from unnest(array['private.add_photo_reply_core(uuid,timestamptz,uuid,text)', 'private.queue_social_notification(text,uuid,uuid,uuid,uuid,uuid,timestamptz)', 'private.notify_recheck_social_core(timestamptz,uuid[])',
          'private.social_budget_take(uuid,timestamptz,text)', 'private.comment_visible_to(uuid,uuid,uuid)', 'private.notify_claim_work_base(timestamptz,integer)', 'private.notify_recheck_base(timestamptz,uuid[])']) f
          where has_function_privilege('authenticated', f::regprocedure, 'execute') or has_function_privilege('anon', f::regprocedure, 'execute') or has_function_privilege('service_role', f::regprocedure, 'execute')), 0::bigint, '109 none of the internals is callable by a client role');
select is(has_function_privilege('authenticated', 'public.add_photo_reply(uuid,text)', 'execute') and has_function_privilege('authenticated', 'public.list_photo_threads(uuid,timestamptz,integer)', 'execute')
          and has_function_privilege('authenticated', 'public.list_comment_replies(uuid,timestamptz,integer)', 'execute') and has_function_privilege('authenticated', 'public.set_social_notification_prefs(boolean,boolean)', 'execute'), true, '110 the client entry points are open to signed-in users');
select is(has_function_privilege('anon', 'public.add_photo_reply(uuid,text)', 'execute') or has_function_privilege('anon', 'public.list_photo_threads(uuid,timestamptz,integer)', 'execute')
          or has_function_privilege('authenticated', 'public.notify_claim_targets(uuid[])', 'execute'), false, '111 and closed to anonymous callers; the dispatcher lookup is not a client function');
select is(has_function_privilege('service_role', 'public.notify_claim_targets(uuid[])', 'execute'), true, '112 only the dispatcher may look up targets');
select is(pg_get_function_result('public.list_photo_comments(uuid,timestamptz,integer)'::regprocedure), 'TABLE(id uuid, user_id uuid, display_name text, body text, created_at timestamp with time zone, mine boolean)', '113 the older list function keeps its exact shape (older apps keep working)');
select is(has_function_privilege('authenticated', 'public.add_photo_comment(uuid,text)', 'execute') and has_function_privilege('authenticated', 'public.delete_photo_comment(uuid)', 'execute') and has_function_privilege('authenticated', 'public.report_comment(uuid,text,text)', 'execute'), true, '114 and so do add, delete and report');
select throws_ok($$insert into public.notification_claims (claim_id, user_id, local_date, kind) values (gen_random_uuid(), (select id from public.profiles limit 1), current_date, 'bogus')$$, '23514', null, '115 an unknown claim kind is still refused');
select lives_ok($$insert into public.notification_claims (claim_id, user_id, local_date, kind) values (gen_random_uuid(), (select id from public.profiles limit 1), current_date, 'capture')$$, '116 and the existing kinds are still accepted');
select is((select (social_notification_daily_cap, social_notify_delay_seconds, social_notify_cooldown_seconds)::text from public.app_config), '(15,30,120)', '117 the configurable limits default to 15 a day, a 30 second delay and a 2 minute cooldown');
select is((select count(*) from information_schema.table_privileges where table_schema = 'public' and table_name in ('social_notifications', 'social_notification_counts') and grantee in ('anon', 'authenticated', 'service_role', 'PUBLIC')), 0::bigint, '118 the outbox and counters are not reachable by any client role');
select is((select count(*) from pg_tables where schemaname = 'public' and tablename in ('social_notifications', 'social_notification_counts') and not rowsecurity), 0::bigint, '119 and have row level security enabled');
-- deduplication
select private.queue_social_notification('comment', pg_temp.zb_u(2), pg_temp.zb_u(1), (select a1 from zb_p), pg_temp.cid('n agg one'), pg_temp.cid('n agg one'), now());
select private.queue_social_notification('comment', pg_temp.zb_u(2), pg_temp.zb_u(1), (select a1 from zb_p), pg_temp.cid('n agg one'), pg_temp.cid('n agg one'), now());
select is((select count(*) from public.social_notifications where comment_id = pg_temp.cid('n agg one') and recipient_id = pg_temp.zb_u(1)), 1::bigint, '120 the same event can only be queued once for a recipient');
create temp table zn_first as select * from private.notify_claim_work(now() + interval '9000 seconds', 100) where kind in ('comment', 'reply');
select is((select count(*) from private.notify_claim_work(now() + interval '9000 seconds', 100) where kind in ('comment', 'reply')), 0::bigint, '121 running the dispatcher again claims nothing that is already claimed (no duplicate notification)');
select is((select count(*) from private.notify_recheck_base(now() + interval '9000 seconds', array(select claim_id from zn_first))), 0::bigint, '122 and the reminder and reveal recheck never touches a comment or reply claim');
select is((select count(*) from public.notification_claims a join public.notification_claims b on a.user_id = b.user_id and a.kind = b.kind and a.claim_id < b.claim_id and a.state in ('claimed', 'dispatching', 'sent') and b.state in ('claimed', 'dispatching', 'sent') and abs(extract(epoch from (a.created_at - b.created_at))) < 120 where a.kind in ('comment', 'reply')), 0::bigint, '123 no recipient gets two notifications of one kind less than 2 minutes apart');

select * from finish();
rollback;
