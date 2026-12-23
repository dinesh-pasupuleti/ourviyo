-- Beta usability fix: people browse a whole day's photos together and comment on many of them in one sitting.
-- Comment rate limits go from 6 per 10 minutes and 60 per day to 60 per 10 minutes and 300 per day. Unchanged: the 20 comments a person may
-- leave on one photo, the 1 to 200 character limit, the profanity and control-character checks, the access, reveal, block and report checks,
-- and the locking (lock_active_user takes the caller's profile row FOR UPDATE, so one person's comment requests run one at a time; the counter
-- upsert is atomic on its own as well; a refused attempt rolls back and does not use a slot).
create or replace function private.add_photo_comment_core(p_uid uuid, p_as_of timestamptz, p_post uuid, p_body text) returns jsonb
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '8s'
as $$
declare v_body text := pg_catalog.btrim(coalesce(p_body, '')); v_id uuid; v_at timestamptz; v_name text;
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  perform private.lock_active_user(p_uid);
  if pg_catalog.char_length(v_body) < 1 or pg_catalog.char_length(v_body) > 200
     or v_body ~ '^[[:space:]​-‏‪-‮⁠-⁩﻿]*$'                 -- nothing visible
     or v_body ~ '[\u0001-\u0008\u000b-\u001f\u007f‪-‮⁦-⁩]'            -- control and bidi override characters
  then raise exception 'invalid_request' using errcode = '22023'; end if;
  perform 1 from public.daily_posts d where d.id = p_post for share;      -- a concurrent delete either finished (then the check below fails) or waits for us
  if private.social_post(p_uid, p_as_of, p_post) is null then raise exception 'not_available' using errcode = 'P0002'; end if;
  if not private.comment_allowed(v_body) then raise exception 'comment_not_allowed' using errcode = 'P0001'; end if;
  if (select pg_catalog.count(*) from public.photo_comments c where c.post_id = p_post and c.user_id = p_uid) >= 20 then raise exception 'limit_reached' using errcode = 'P0001'; end if;
  perform private.take_interaction_slot(p_uid, 'comment_10min', 600, 60);
  perform private.take_interaction_slot(p_uid, 'comment_day', 86400, 300);
  insert into public.photo_comments (post_id, user_id, body) values (p_post, p_uid, v_body) returning id, created_at into v_id, v_at;
  select pr.display_name into v_name from public.profiles pr where pr.id = p_uid;
  return pg_catalog.jsonb_build_object('id', v_id, 'user_id', p_uid, 'display_name', v_name, 'body', v_body, 'created_at', v_at, 'mine', true);
end $$;
-- create or replace keeps the owner and grants of the existing function; restate them so the migration stands on its own
alter function private.add_photo_comment_core(uuid, timestamptz, uuid, text) owner to postgres;
revoke all on function private.add_photo_comment_core(uuid, timestamptz, uuid, text) from public, anon, authenticated, service_role;
