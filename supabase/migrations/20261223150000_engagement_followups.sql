-- Engagement follow-ups (owner decisions of 23 December 2026):
--   * comment-report evidence is kept for at most 90 days (daily purge), and goes earlier with the photo or the account (foreign keys);
--   * comments and reactions of former circle members are kept (nothing here removes them);
--   * a weekly rewind picks up to 30 moments (was 12), still round by round fair to authors, then days; pacing already scales with the photo count;
--   * the delete race: a reaction or comment now takes a shared lock on the photo row before checking access, so it either sees the photo gone or makes
--     the deleting transaction wait; any leftover from before is removed once below.
-- Rollback: supabase/rollback/20261223150000_engagement_followups.sql
set local role postgres;

create or replace function private.set_photo_reaction_core(p_uid uuid, p_as_of timestamptz, p_post uuid, p_reaction text) returns void
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '8s'
as $$
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  perform private.lock_active_user(p_uid);
  if p_reaction is not null and p_reaction not in ('heart', 'laugh', 'fire', 'love', 'wow', 'tear') then raise exception 'invalid_request' using errcode = '22023'; end if;
  perform 1 from public.daily_posts d where d.id = p_post for share;      -- a concurrent delete either finished (then the check below fails) or waits for us
  if private.social_post(p_uid, p_as_of, p_post) is null then raise exception 'not_available' using errcode = 'P0002'; end if;
  if p_reaction is null then
    delete from public.photo_reactions r where r.post_id = p_post and r.user_id = p_uid;
    return;
  end if;
  perform private.take_interaction_slot(p_uid, 'reaction_hour', 3600, 120);
  insert into public.photo_reactions as r (post_id, user_id, reaction) values (p_post, p_uid, p_reaction)
  on conflict (post_id, user_id) do update set reaction = excluded.reaction, updated_at = pg_catalog.now()
   where r.reaction is distinct from excluded.reaction;
end $$;

create or replace function private.add_photo_comment_core(p_uid uuid, p_as_of timestamptz, p_post uuid, p_body text) returns jsonb
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '8s'
as $$
declare v_body text := pg_catalog.btrim(coalesce(p_body, '')); v_id uuid; v_at timestamptz; v_name text;
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  perform private.lock_active_user(p_uid);
  if pg_catalog.char_length(v_body) < 1 or pg_catalog.char_length(v_body) > 200
     or v_body ~ '^[[:space:]\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]*$'                 -- nothing visible
     or v_body ~ '[\u0001-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]'            -- control and bidi override characters
  then raise exception 'invalid_request' using errcode = '22023'; end if;
  perform 1 from public.daily_posts d where d.id = p_post for share;      -- a concurrent delete either finished (then the check below fails) or waits for us
  if private.social_post(p_uid, p_as_of, p_post) is null then raise exception 'not_available' using errcode = 'P0002'; end if;
  if not private.comment_allowed(v_body) then raise exception 'comment_not_allowed' using errcode = 'P0001'; end if;
  if (select pg_catalog.count(*) from public.photo_comments c where c.post_id = p_post and c.user_id = p_uid) >= 20 then raise exception 'limit_reached' using errcode = 'P0001'; end if;
  perform private.take_interaction_slot(p_uid, 'comment_10min', 600, 6);
  perform private.take_interaction_slot(p_uid, 'comment_day', 86400, 60);
  insert into public.photo_comments (post_id, user_id, body) values (p_post, p_uid, v_body) returning id, created_at into v_id, v_at;
  select pr.display_name into v_name from public.profiles pr where pr.id = p_uid;
  return pg_catalog.jsonb_build_object('id', v_id, 'user_id', p_uid, 'display_name', v_name, 'body', v_body, 'created_at', v_at, 'mine', true);
end $$;

create or replace function private.rewind_pick_core(p_uid uuid, p_as_of timestamptz, p_circle uuid, p_week date)
returns table (post_id uuid, photo_total integer)
language plpgsql stable security definer set search_path = '' set statement_timeout = '8s'
as $$
declare
  c_pid uuid[]; c_uid uuid[]; c_ld date[]; n integer; used boolean[]; cu jsonb := '{}'::jsonb; cd jsonb := '{}'::jsonb;
  i integer; k integer; best integer; bu integer; bd integer; u integer; d integer;
begin
  if not exists (select 1 from public.circle_memberships m join public.circles c on c.id = m.circle_id and c.deleted_at is null
                  where m.circle_id = p_circle and m.user_id = p_uid and m.left_at is null) then return; end if;
  if extract(isodow from p_week) <> 1 then return; end if;
  if not exists (select 1 from public.circles c where c.id = p_circle and c.frozen_through_date >= p_week + 6) then return; end if;
  if exists (select 1 from public.daily_stories s where s.circle_id = p_circle and s.local_date between p_week and p_week + 6 and s.status in ('open', 'finalizing')) then return; end if;
  if exists (select 1 from public.daily_stories s join public.story_member_reveals r on r.story_id = s.id and r.user_id = p_uid
              where s.circle_id = p_circle and s.local_date between p_week and p_week + 6 and r.reveal_at > p_as_of) then return; end if;
  -- everything this viewer may see in the week, in a stable (hash) order
  with st as materialized (
         select s.id, s.local_date from public.daily_stories s
          where s.circle_id = p_circle and s.local_date between p_week and p_week + 6 and s.status = 'finalized' and private.story_viewable(p_uid, s.id, p_as_of)),
       cand as (
         select v.post_id as pid, v.user_id as uid, st.local_date as ld, pg_catalog.md5(v.post_id::text) as h
           from st cross join lateral private.story_visible_posts(st.id) v
          where v.user_id = p_uid or not private.hidden_from(p_uid, v.user_id, v.post_id))
  select pg_catalog.array_agg(c.pid order by c.h), pg_catalog.array_agg(c.uid order by c.h), pg_catalog.array_agg(c.ld order by c.h), pg_catalog.count(*)::integer
    into c_pid, c_uid, c_ld, n from cand c;
  if coalesce(n, 0) = 0 then return; end if;
  used := pg_catalog.array_fill(false, array[n]);
  -- up to 30 moments, each time the photo whose author, then whose day, has been used least so far (ties: the stable hash order): fair to
  -- contributors first and spread over the days second, however many photos one person or one day has
  for k in 1 .. least(30, n) loop
    best := 0; bu := 0; bd := 0;
    for i in 1 .. n loop
      continue when used[i];
      u := coalesce((cu ->> c_uid[i]::text)::integer, 0);
      d := coalesce((cd ->> c_ld[i]::text)::integer, 0);
      if best = 0 or u < bu or (u = bu and d < bd) then best := i; bu := u; bd := d; end if;
    end loop;
    used[best] := true;
    cu := pg_catalog.jsonb_set(cu, array[c_uid[best]::text], pg_catalog.to_jsonb(bu + 1), true);
    cd := pg_catalog.jsonb_set(cd, array[c_ld[best]::text], pg_catalog.to_jsonb(bd + 1), true);
    post_id := c_pid[best]; photo_total := n;
    return next;
  end loop;
end $$;

-- one-time cleanup of anything left on a photo that is no longer ready (nobody can read it; it should not be stored)
delete from public.photo_comments c using public.daily_posts d where d.id = c.post_id and d.status <> 'ready';
delete from public.photo_reactions r using public.daily_posts d where d.id = r.post_id and d.status <> 'ready';

-- 90-day retention of reported-comment evidence
create function private.purge_comment_reports() returns integer
language plpgsql security definer set search_path = ''
as $$
declare v_n integer;
begin
  delete from public.comment_reports r where r.created_at < pg_catalog.now() - interval '90 days';
  get diagnostics v_n = row_count;
  return v_n;
end $$;
alter function private.purge_comment_reports() owner to postgres;
revoke all on function private.purge_comment_reports() from public, anon, authenticated, service_role;
select cron.schedule('ourviyo_purge_comment_reports', '23 3 * * *', 'select private.purge_comment_reports()');


-- a photo that stops being ready also takes its comment-report snapshots (the evidence goes with the photo); the account's go with the profile (foreign key)
create or replace function private.drop_photo_interactions() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  delete from public.photo_reactions r where r.post_id = old.id;
  delete from public.photo_comments c where c.post_id = old.id;
  delete from public.comment_reports x where x.post_id = old.id;
  return new;
end $$;
