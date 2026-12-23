-- (header of the 460 helpers reused)  gets their OWN highlight manifest, built from the photos they may see: no hidden id, caption or count,
-- scenes regrouped with no empty slots, pacing for the remaining count; everyone else keeps the shared manifest. Synthetic data, rolled back.
begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;

select plan(62);

update public.app_config set max_circle_members = 20, max_circles_per_user = 5, active_day_start = '06:00';

create function pg_temp.zb_u(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000470' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.zb_k(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000471' || lpad(to_hex(n), 4, '0'))::uuid $$;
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
update public.profiles set onboarded_at = now(), age_confirmed_at = now(), display_name = 'Zr ' || substr(id::text, 33, 4) where id::text like '00000000-0000-4000-8000-00000470%';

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
select pg_temp.zb_circle(1, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[1, 2, 3, 6, 7]);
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

create function pg_temp.zb_rows(p_user int, p_sql text) returns text language sql as $$ select pg_temp.zb_as(p_user, p_sql) $$;
create function pg_temp.react(p_user int, p_post uuid, p_key text) returns text language sql as $$
  select pg_temp.zb_as(p_user, format('select public.set_photo_reaction(%L, %L)::text', p_post, p_key)) $$;
create function pg_temp.social(p_user int, p_post uuid) returns text language sql as $$
  select pg_temp.zb_as(p_user, format('select coalesce((select reactions::text || ''|'' || coalesce(mine, ''-'') || ''|'' || comment_count from public.get_photo_social(array[%L::uuid]) limit 1), ''none'')', p_post)) $$;
create function pg_temp.comment(p_user int, p_post uuid, p_body text) returns text language sql as $$
  select pg_temp.zb_as(p_user, format('select (public.add_photo_comment(%L, %L)->>''body'')', p_post, p_body)) $$;
create function pg_temp.comments(p_user int, p_post uuid) returns text language sql as $$
  select pg_temp.zb_as(p_user, format('select coalesce(string_agg(body, '','' order by created_at, id), ''none'') from public.list_photo_comments(%L)', p_post)) $$;

-- reactions
select is(pg_temp.react(1, (select b1 from zb_p), 'heart'), 'null', '1 a member reacts to a revealed photo');
select is(pg_temp.social(1, (select b1 from zb_p)), '{"heart": 1}|heart|0', '2 count 1 and "mine"');
select is(pg_temp.react(1, (select b1 from zb_p), 'fire'), 'null', '3 a reaction can be changed');
select is(pg_temp.social(1, (select b1 from zb_p)), '{"fire": 1}|fire|0', '4 still ONE reaction per member and photo (the heart is gone)');
select is(pg_temp.react(3, (select b1 from zb_p), 'laugh'), 'null', '5 a second member adds theirs');
select is(pg_temp.social(2, (select b1 from zb_p)), '{"fire": 1, "laugh": 1}|-|0', '6 the photo''s author sees both counts');
select is((select count(*) from public.photo_reactions where post_id = (select b1 from zb_p)), 2::bigint, '7 exactly two rows');
select is(pg_temp.zb_as(2, format('select string_agg(display_name || '':'' || reaction, '','' order by reaction) from public.list_photo_reactions(%L)', (select b1 from zb_p))), 'Zr 0001:fire,Zr 0003:laugh', '8 and who reacted is listed with names');
select is(pg_temp.react(1, (select b1 from zb_p), null), 'null', '9 a reaction can be removed');
select is(pg_temp.social(2, (select b1 from zb_p)), '{"laugh": 1}|-|0', '10 only theirs is left');
select ok(pg_temp.react(1, (select b1 from zb_p), 'thumbs') like 'ERR 22023%', '11 only the six reactions exist');
select is(pg_temp.react(1, (select a1 from zb_p), 'love'), 'null', '12 reacting to your own photo is allowed');

-- reveal, membership, outsiders
select is(pg_temp.react(5, (select b1 from zb_p), 'heart'), 'ERR P0002 not_available', '13 an outsider cannot react');
select is(pg_temp.social(5, (select b1 from zb_p)), 'none', '14 and sees no counts');
select is(pg_temp.react(1, (select e1 from zb_p), 'heart'), 'ERR P0002 not_available', '15 a photo that is not revealed to the member yet takes no reaction (even their own circle''s)');
select is(pg_temp.comment(1, (select e1 from zb_p), 'hello'), 'ERR P0002 not_available', '16 nor a comment');
select is(pg_temp.zb_rows(1, format('select count(*)::text from public.photo_reactions')), 'ERR 42501 permission denied for table photo_reactions', '17 no client can read the table directly');

-- comments
select is(pg_temp.comment(1, (select b1 from zb_p), 'Great shot!'), 'Great shot!', '18 a member comments');
select ok(pg_temp.comment(1, (select b1 from zb_p), repeat('x', 201)) like 'ERR 22023%', '19 more than 200 characters is refused');
select is(pg_temp.comment(1, (select b1 from zb_p), repeat('x', 200)), repeat('x', 200), '20 exactly 200 is fine');
select ok(pg_temp.comment(1, (select b1 from zb_p), '   ') like 'ERR 22023%', '21 empty is refused');
select ok(pg_temp.comment(3, (select b1 from zb_p), E'\u200b\u200b') like 'ERR 22023%', '22b a comment of invisible characters only is refused');
select is(pg_temp.comment(3, (select b1 from zb_p), 'This is shit'), 'ERR P0001 comment_not_allowed', '22 profanity is refused server side');
select is(pg_temp.comment(3, (select b1 from zb_p), 'f.u.c.k this'), 'ERR P0001 comment_not_allowed', '23 also when disguised (punctuation)');
select is(pg_temp.comment(3, (select b1 from zb_p), 'what a b1tch of a hill'), 'ERR P0001 comment_not_allowed', '24 and with digits for letters');
select is(pg_temp.comment(3, (select b1 from zb_p), 'A classic assist at the shiitake dinner'), 'A classic assist at the shiitake dinner', '25 innocent words that contain bad ones pass');
select is(pg_temp.comments(2, (select b1 from zb_p)), 'Great shot!,' || repeat('x', 200) || ',A classic assist at the shiitake dinner', '26 comments list oldest first for the author, with no outsiders');
select is(pg_temp.social(3, (select b1 from zb_p)), '{"laugh": 1}|laugh|3', '27 the comment count is on the social row');

-- rate limit: 60 per ten minutes and 300 per day (20261225180000); the later tests at the end exercise the edges
select pg_temp.comment(1, (select c1 from zb_p), 'one'); select pg_temp.comment(1, (select c1 from zb_p), 'two'); select pg_temp.comment(1, (select c1 from zb_p), 'three'); select pg_temp.comment(1, (select c1 from zb_p), 'four');
select is((select sum(n)::int from public.interaction_counters where user_id = pg_temp.zb_u(1) and kind = 'comment_10min'), 6, '28 a burst of six comments is counted and none is refused (the old limit was 6 per 10 minutes)');

-- blocks, both ways, including the counts
select is(pg_temp.zb_as(1, format('select public.block_member(%L)::text', pg_temp.zb_u(2))), 'null', '29 user 1 blocks user 2');
select is(pg_temp.social(1, (select c1 from zb_p)), '{}|-|4', '30 (control) the blocker still sees the third photo and its comments');
select is(pg_temp.react(2, (select a1 from zb_p), 'heart'), 'ERR P0002 not_available', '31 the blocked member cannot react to the blocker''s photo');
select is(pg_temp.social(1, (select b1 from zb_p)), 'none', '32 the blocker has nothing at all about the blocked member''s photo (no count either)');
select is(pg_temp.comments(3, (select b1 from zb_p)) like 'Great shot!%', true, '33 an unaffected member still sees every comment');

-- delete and report
select is(pg_temp.zb_as(3, format('select public.delete_photo_comment(%L)::text', (select id from public.photo_comments where body = 'one'))), 'null', '34 deleting someone else''s comment does nothing');
select is((select count(*) from public.photo_comments where body = 'one'), 1::bigint, '35 it is still there');
select is(pg_temp.zb_as(1, format('select public.delete_photo_comment(%L)::text', (select id from public.photo_comments where body = 'one'))), 'null', '36 the author deletes their own');
select is((select count(*) from public.photo_comments where body = 'one'), 0::bigint, '37 and it is gone');
select is(pg_temp.zb_as(3, format('select public.report_comment(%L, %L)::text', (select id from public.photo_comments where body = 'two'), 'harassment')), 'null', '38 a member reports a comment');
select is(pg_temp.comments(3, (select c1 from zb_p)) like '%two%', false, '39 the reported comment is hidden from the reporter at once');
select is(pg_temp.comments(6, (select c1 from zb_p)) like '%two%', true, '40 and stays for everyone else; the operator keeps a snapshot');
select is(pg_temp.zb_as(1, format('select public.report_comment(%L, %L)::text', (select id from public.photo_comments where body = 'three'), 'other')), 'ERR P0002 not_available', '41 you cannot report your own comment');

-- follow-ups (20261223150000): former members, report retention, the delete race
select is(pg_temp.comment(7, (select a1 from zb_p), 'I was here'), 'I was here', '42 a member (later to leave) comments');
update public.circle_memberships set left_at = now(), left_reason = 'left' where circle_id = pg_temp.zb_k(1) and user_id = pg_temp.zb_u(7);
select is(pg_temp.comments(3, (select a1 from zb_p)) like '%I was here%', true, '43 (control) an unaffected member sees it too');
select is(pg_temp.comments(1, (select a1 from zb_p)) like '%I was here%', true, '44 after the member leaves, their comment stays for the members who remain');
select is(pg_temp.social(1, (select a1 from zb_p)) like '%|%|1', true, '45 and it is still counted');
insert into public.comment_reports (reporter_id, comment_id, post_id, reported_user_id, circle_id, body_snapshot, reason, created_at)
  select pg_temp.zb_u(3), null, (select c1 from zb_p), pg_temp.zb_u(1), pg_temp.zb_k(1), 'old evidence', 'other', now() - interval '91 days';
insert into public.comment_reports (reporter_id, comment_id, post_id, reported_user_id, circle_id, body_snapshot, reason, created_at)
  select pg_temp.zb_u(3), null, (select c1 from zb_p), pg_temp.zb_u(1), pg_temp.zb_k(1), 'recent evidence', 'other', now() - interval '89 days';
select is(private.purge_comment_reports(), 1, '46 the daily purge removes reported text older than 90 days');
select is((select string_agg(body_snapshot, ',') from public.comment_reports where body_snapshot like '%evidence'), 'recent evidence', '47 and keeps the newer');
update public.daily_posts set status = 'deleted' where id = (select c1 from zb_p);
select is((select count(*) from public.comment_reports where post_id = (select c1 from zb_p)), 0::bigint, '48 deleting the photo removes the report snapshots at once');
insert into public.comment_reports (reporter_id, comment_id, post_id, reported_user_id, circle_id, body_snapshot, reason)
  select pg_temp.zb_u(3), null, null, pg_temp.zb_u(7), pg_temp.zb_k(1), 'account evidence', 'other';
delete from public.profiles where id = pg_temp.zb_u(7);
select is((select count(*) from public.comment_reports where body_snapshot = 'account evidence'), 0::bigint, '48b deleting the author''s account removes the report snapshots at once');
select is((select (schedule, command, active, username)::text from cron.job where jobname = 'ourviyo_purge_comment_reports'), '("23 3 * * *","select private.purge_comment_reports()",t,postgres)', '49 the purge is scheduled daily');
select ok(pg_get_functiondef('private.add_photo_comment_core(uuid,timestamptz,uuid,text)'::regprocedure) like '%for share%' and pg_get_functiondef('private.set_photo_reaction_core(uuid,timestamptz,uuid,text)'::regprocedure) like '%for share%'
          and not has_function_privilege('authenticated', 'private.purge_comment_reports()', 'execute'), '50 writes lock the photo row before the access check (no comment survives a concurrent delete); the purge is not client-callable');

-- rate limit edges: 60 per ten minutes, 300 per day, 20 per photo; counters are set directly in the current window, then the real function is used
insert into public.interaction_counters (user_id, kind, bucket, n)
  values (pg_temp.zb_u(6), 'comment_10min', floor(extract(epoch from clock_timestamp()) / 600)::bigint, 58)
  on conflict (user_id, kind, bucket) do update set n = excluded.n;
select is(pg_temp.comment(6, (select a1 from zb_p), 'burst 59'), 'burst 59', '51 the 59th comment in ten minutes is accepted');
select is(pg_temp.comment(6, (select a1 from zb_p), 'burst 60'), 'burst 60', '52 the 60th is accepted');
select is(pg_temp.comment(6, (select a1 from zb_p), 'burst 61'), 'ERR P0001 limit_reached', '53 the 61st in ten minutes is refused');
select is((select string_agg(kind || '=' || n, ',' order by kind) from public.interaction_counters where user_id = pg_temp.zb_u(6)), 'comment_10min=60,comment_day=2',
          '54 a refused attempt uses no slot (the ten minute counter stays at 60 and the daily one counts only the two accepted)');
insert into public.interaction_counters (user_id, kind, bucket, n)
  values (pg_temp.zb_u(3), 'comment_day', floor(extract(epoch from clock_timestamp()) / 86400)::bigint, 298)
  on conflict (user_id, kind, bucket) do update set n = excluded.n;
select is(pg_temp.comment(3, (select b1 from zb_p), 'day 299'), 'day 299', '55 the 299th comment of the day is accepted');
select is(pg_temp.comment(3, (select b1 from zb_p), 'day 300'), 'day 300', '56 the 300th is accepted');
select is(pg_temp.comment(3, (select b1 from zb_p), 'day 301'), 'ERR P0001 limit_reached', '57 the 301st in a day is refused');
delete from public.interaction_counters where user_id = pg_temp.zb_u(6);
insert into public.photo_comments (post_id, user_id, body) select (select b1 from zb_p), pg_temp.zb_u(6), 'fill ' || g from generate_series(1, 20) g;
select is(pg_temp.comment(6, (select b1 from zb_p), 'twenty-first'), 'ERR P0001 limit_reached', '58 the 20 comments per photo limit still holds, whatever the rate counters say');
select is((select count(*) from public.interaction_counters where user_id = pg_temp.zb_u(6)), 0::bigint, '59 and it is checked before any rate slot is taken');
select is(pg_temp.comment(6, (select b1 from zb_p), repeat('y', 201)), 'ERR 22023 invalid_request', '60 the 200 character limit and the moderation checks still apply');
select ok(pg_get_functiondef('private.add_photo_comment_core(uuid,timestamptz,uuid,text)'::regprocedure) ~ 'lock_active_user.*take_interaction_slot\(p_uid, ''comment_10min'', 600, 60\).*take_interaction_slot\(p_uid, ''comment_day'', 86400, 300\)'
          and (select string_agg(a.attname, ',' order by a.attnum) from pg_index i join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any (i.indkey)
                where i.indrelid = 'public.interaction_counters'::regclass and i.indisprimary) = 'user_id,kind,bucket',
          '61 concurrency: the caller''s profile row is locked first (one person''s requests run one at a time) and the counter is an atomic upsert on a primary key');

select * from finish();
rollback;
