-- Comment replies (one level, Instagram style) and comment / reply push notifications. DEVELOPMENT FIRST: the notification switch ships OFF.
--
-- Replies
--   * photo_comments gains parent_id (the thread root: one level only, enforced by a trigger), reply_to_id / reply_to_user_id (who was answered)
--     and deleted_at. A root that has replies and is deleted (or whose author deletes the account) stays as a TOMBSTONE: no author, no text, so
--     the valid replies survive without retaining anyone's identity. user_id is therefore nullable, and the body check allows the tombstone shape.
--   * Existing functions keep their signatures, so older apps keep working: they see top-level comments only (never replies or tombstones).
--   * The 20 comments a person may leave on one photo count top-level comments only; replies have their own limit of 40 per person and photo. Both
--     share the existing 60 per 10 minutes and 300 per day rate limits.
--   * A blocked, hidden, reported or deleted parent is shown to the viewer as the same neutral placeholder as a deleted one (no name, no text,
--     no avatar), so a placeholder never reveals a block or hidden content. Counts and replies are computed per viewer.
--
-- Notifications (kinds 'comment' and 'reply')
--   * An outbox table (social_notifications) is filled inside the comment write, only while app_config.comment_notifications_enabled is on.
--     A top-level comment notifies the photo owner; a reply notifies ONLY the person it answers (the owner is not told about replies to others).
--   * Their own daily allowance (social_notification_counts, default 15 a day; comments are held to cap minus up to 3, so direct replies keep a
--     reserve), their own 30 second aggregation delay and 2 minute cooldown per recipient and kind. They never take a reminder or reveal slot.
--   * Independent preferences, default OFF, asked once through a lightweight opt-in. Existing push consent is not assumed to cover them.
--   * Everything is revalidated at claim time and again immediately before sending (access, reveal, blocks, reports, deletion, preferences,
--     quiet hours). The push payload carries no text, names or counts.
-- The dispatcher functions are WRAPPED, not rewritten, where possible: the capture and highlight code paths are the ones already in production.

-- ===== configuration =========================================================================================================================
alter table public.app_config
  add column comment_notifications_enabled boolean not null default false,
  add column social_notification_daily_cap smallint not null default 15 check (social_notification_daily_cap between 1 and 50),
  add column social_notify_delay_seconds integer not null default 30 check (social_notify_delay_seconds between 0 and 600),
  add column social_notify_cooldown_seconds integer not null default 120 check (social_notify_cooldown_seconds between 0 and 3600);

alter table public.notification_prefs
  add column comment_notifications_enabled boolean not null default false,
  add column reply_notifications_enabled boolean not null default false,
  add column social_asked_at timestamptz;

-- the new claim and delivery kinds
do $$
declare t text; c text;
begin
  for t, c in
    select cl.relname, k.conname from pg_constraint k join pg_class cl on cl.oid = k.conrelid
     where k.contype = 'c' and cl.relnamespace = 'public'::regnamespace and cl.relname in ('notification_claims', 'push_deliveries')
       and pg_get_constraintdef(k.oid) like '%kind%' and pg_get_constraintdef(k.oid) like '%highlight%'
  loop
    execute format('alter table public.%I drop constraint %I', t, c);
  end loop;
end $$;
alter table public.notification_claims add constraint notification_claims_kind_check check (kind in ('capture', 'highlight', 'test', 'comment', 'reply'));
alter table public.push_deliveries add constraint push_deliveries_kind_check check (kind in ('capture', 'highlight', 'test', 'comment', 'reply'));

-- ===== reply columns on photo_comments ======================================================================================================
do $$
declare c text;
begin
  for c in select k.conname from pg_constraint k where k.conrelid = 'public.photo_comments'::regclass and k.contype = 'c' and pg_get_constraintdef(k.oid) like '%char_length(body)%'
  loop execute format('alter table public.photo_comments drop constraint %I', c); end loop;
end $$;
alter table public.photo_comments
  add column parent_id uuid references public.photo_comments (id) on delete cascade,
  add column reply_to_id uuid references public.photo_comments (id) on delete set null,
  add column reply_to_user_id uuid references public.profiles (id) on delete set null,
  add column deleted_at timestamptz;
alter table public.photo_comments alter column user_id drop not null;
alter table public.photo_comments add constraint photo_comments_shape check (
  (deleted_at is null and user_id is not null and char_length(body) between 1 and 200 and body = btrim(body))
  or (deleted_at is not null and user_id is null and body = '' and parent_id is null));
create index photo_comments_parent_idx on public.photo_comments (parent_id, created_at, id) where parent_id is not null;
create index photo_comments_reply_user_idx on public.photo_comments (post_id, user_id) where parent_id is not null;

-- one level only, same photo (defense in depth: the functions check it too)
create function private.photo_comments_check_parent() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.parent_id is not null and not exists (select 1 from public.photo_comments p where p.id = new.parent_id and p.parent_id is null and p.post_id = new.post_id) then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  return new;
end $$;
create trigger photo_comments_check_parent before insert on public.photo_comments for each row execute function private.photo_comments_check_parent();

-- a tombstone with no reply left has nothing to keep (also runs for cascades, e.g. an account deletion removing the last reply)
create function private.photo_comments_drop_orphan_tombstone() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  delete from public.photo_comments p where p.id = old.parent_id and p.deleted_at is not null and not exists (select 1 from public.photo_comments r where r.parent_id = p.id);
  return null;
end $$;
create trigger photo_comments_drop_orphan_tombstone after delete on public.photo_comments for each row when (old.parent_id is not null) execute function private.photo_comments_drop_orphan_tombstone();

-- account deletion: the person's own comments and replies go (foreign key cascade). A top-level comment that other people replied to is first
-- turned into a tombstone, so their replies stay; the tombstone keeps no identity (no author, no text).
create function private.photo_comments_anonymize_on_profile_delete() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  update public.photo_comments c set user_id = null, body = '', deleted_at = pg_catalog.clock_timestamp()
   where c.user_id = old.id and c.parent_id is null and exists (select 1 from public.photo_comments r where r.parent_id = c.id and r.user_id is distinct from old.id);
  return old;
end $$;
create trigger profiles_anonymize_comments before delete on public.profiles for each row execute function private.photo_comments_anonymize_on_profile_delete();

-- ===== the outbox and the separate daily allowance ==========================================================================================
create table public.social_notifications (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('comment', 'reply')),
  recipient_id uuid not null references public.profiles (id) on delete cascade,
  actor_id uuid not null references public.profiles (id) on delete cascade,
  post_id uuid not null references public.daily_posts (id) on delete cascade,
  story_id uuid not null references public.daily_stories (id) on delete cascade,
  comment_id uuid not null references public.photo_comments (id) on delete cascade,
  root_id uuid not null,
  created_at timestamptz not null default clock_timestamp(),
  due_at timestamptz not null,
  state text not null default 'pending' check (state in ('pending', 'claimed', 'sent', 'skipped')),
  skip_reason text,
  attempts smallint not null default 0,
  claim_id uuid,
  sent_at timestamptz,
  unique (comment_id, recipient_id)
);
create index social_notifications_due_idx on public.social_notifications (due_at) where state = 'pending';
create index social_notifications_recipient_idx on public.social_notifications (recipient_id, kind, created_at);
create index social_notifications_actor_idx on public.social_notifications (actor_id, recipient_id, created_at);
create index social_notifications_claim_idx on public.social_notifications (claim_id) where claim_id is not null;
create index social_notifications_post_idx on public.social_notifications (post_id);
alter table public.social_notifications enable row level security;
revoke all on table public.social_notifications from public, anon, authenticated, service_role;

create table public.social_notification_counts (
  user_id uuid not null references public.profiles (id) on delete cascade,
  local_date date not null,
  n smallint not null default 0,
  primary key (user_id, local_date)
);
alter table public.social_notification_counts enable row level security;
revoke all on table public.social_notification_counts from public, anon, authenticated, service_role;

-- Comments may use cap minus up to 3 of the day's allowance; direct replies may use all of it (they are the priority).
create function private.social_budget_take(p_user uuid, p_as_of timestamptz, p_kind text) returns date
language plpgsql security definer set search_path = ''
as $$
declare v_cap integer; v_limit integer; v_date date; v_n smallint;
begin
  select c.social_notification_daily_cap into v_cap from public.app_config c;
  v_limit := case when p_kind = 'comment' then v_cap - least(3, v_cap / 2) else v_cap end;
  if v_limit < 1 then return null; end if;
  select (p_as_of at time zone coalesce(p.timezone, 'UTC'))::date into v_date from public.profiles p where p.id = p_user;
  if v_date is null then return null; end if;
  insert into public.social_notification_counts as d (user_id, local_date, n) values (p_user, v_date, 1)
    on conflict (user_id, local_date) do update set n = d.n + 1 where d.n < v_limit
    returning d.n into v_n;
  return case when v_n is null then null else v_date end;
end $$;
create function private.social_budget_refund(p_user uuid, p_date date) returns void
language sql security definer set search_path = ''
as $$ update public.social_notification_counts d set n = greatest(d.n - 1, 0)::smallint where d.user_id = p_user and d.local_date = p_date $$;

-- ===== visibility ============================================================================================================================
-- One rule for "may this viewer see this comment": it has an author, the author is not leaving, the viewer has not blocked / been blocked by
-- them, and the viewer has not reported the comment. A person always sees their own.
create function private.comment_visible_to(p_viewer uuid, p_comment uuid, p_author uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select p_author is not null
     and exists (select 1 from public.profiles pf where pf.id = p_author and pf.deletion_requested_at is null)
     and (p_author = p_viewer or not private.hidden_from(p_viewer, p_author, null))
     and not exists (select 1 from public.comment_reports cr where cr.reporter_id = p_viewer and cr.comment_id = p_comment) $$;

-- ===== enqueue (called inside the comment write; a no-op while the switch is off) ===========================================================
create function private.queue_social_notification(p_kind text, p_actor uuid, p_recipient uuid, p_post uuid, p_comment uuid, p_root uuid, p_as_of timestamptz) returns void
language plpgsql security definer set search_path = ''
as $$
declare v_cfg public.app_config%rowtype; v_story uuid;
begin
  select * into v_cfg from public.app_config;
  if not (v_cfg.notifications_enabled and v_cfg.comment_notifications_enabled) then return; end if;
  if p_recipient is null or p_recipient = p_actor then return; end if;                                -- never yourself
  if not exists (select 1 from public.notification_prefs np join public.profiles pr on pr.id = np.user_id and pr.deletion_requested_at is null and pr.onboarded_at is not null
                  where np.user_id = p_recipient and np.push_opt_in_at is not null
                    and case p_kind when 'reply' then np.reply_notifications_enabled else np.comment_notifications_enabled end) then return; end if;
  if private.hidden_from(p_recipient, p_actor, null) or private.social_post(p_recipient, p_as_of, p_post) is null then return; end if;
  if (select pg_catalog.count(*) from public.social_notifications s where s.actor_id = p_actor and s.recipient_id = p_recipient and s.created_at > p_as_of - interval '10 minutes') >= 5 then return; end if;   -- one person cannot flood another
  select d.story_id into v_story from public.daily_posts d where d.id = p_post;
  if v_story is null then return; end if;
  insert into public.social_notifications (kind, recipient_id, actor_id, post_id, story_id, comment_id, root_id, created_at, due_at)
  values (p_kind, p_recipient, p_actor, p_post, v_story, p_comment, p_root, p_as_of, p_as_of + pg_catalog.make_interval(secs => v_cfg.social_notify_delay_seconds))
  on conflict do nothing;
end $$;

-- ===== comment functions =====================================================================================================================
-- create or replace keeps owner and grants; signatures are unchanged, so older apps keep working.
create or replace function private.add_photo_comment_core(p_uid uuid, p_as_of timestamptz, p_post uuid, p_body text) returns jsonb
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '8s'
as $$
declare v_body text := pg_catalog.btrim(coalesce(p_body, '')); v_id uuid; v_at timestamptz; v_name text; v_owner uuid;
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
  if (select pg_catalog.count(*) from public.photo_comments c where c.post_id = p_post and c.user_id = p_uid and c.parent_id is null) >= 20 then raise exception 'limit_reached' using errcode = 'P0001'; end if;
  perform private.take_interaction_slot(p_uid, 'comment_10min', 600, 60);
  perform private.take_interaction_slot(p_uid, 'comment_day', 86400, 300);
  insert into public.photo_comments (post_id, user_id, body) values (p_post, p_uid, v_body) returning id, created_at into v_id, v_at;
  select pr.display_name into v_name from public.profiles pr where pr.id = p_uid;
  select d.user_id into v_owner from public.daily_posts d where d.id = p_post;
  perform private.queue_social_notification('comment', p_uid, v_owner, p_post, v_id, v_id, p_as_of);
  return pg_catalog.jsonb_build_object('id', v_id, 'user_id', p_uid, 'display_name', v_name, 'body', v_body, 'created_at', v_at, 'mine', true);
end $$;

-- A reply to a comment or to another reply. It lands in the thread of the top-level comment (one level only).
create function private.add_photo_reply_core(p_uid uuid, p_as_of timestamptz, p_reply_to uuid, p_body text) returns jsonb
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '8s'
as $$
declare v_body text := pg_catalog.btrim(coalesce(p_body, '')); v_t public.photo_comments%rowtype; v_root uuid; v_id uuid; v_at timestamptz; v_name text; v_tname text; v_post uuid;
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  perform private.lock_active_user(p_uid);
  if pg_catalog.char_length(v_body) < 1 or pg_catalog.char_length(v_body) > 200
     or v_body ~ '^[[:space:]​-‏‪-‮⁠-⁩﻿]*$'                 -- nothing visible
     or v_body ~ '[\u0001-\u0008\u000b-\u001f\u007f‪-‮⁦-⁩]'            -- control and bidi override characters
  then raise exception 'invalid_request' using errcode = '22023'; end if;
  select c.post_id into v_post from public.photo_comments c where c.id = p_reply_to;
  if v_post is null then raise exception 'not_available' using errcode = 'P0002'; end if;
  perform 1 from public.daily_posts d where d.id = v_post for share;
  if private.social_post(p_uid, p_as_of, v_post) is null then raise exception 'not_available' using errcode = 'P0002'; end if;
  select * into v_t from public.photo_comments c where c.id = p_reply_to for share;      -- serialized with the author deleting it
  if not found or v_t.deleted_at is not null or not private.comment_visible_to(p_uid, v_t.id, v_t.user_id) then raise exception 'not_available' using errcode = 'P0002'; end if;
  v_root := coalesce(v_t.parent_id, v_t.id);
  if v_t.parent_id is not null then perform 1 from public.photo_comments r where r.id = v_t.parent_id for share; end if;
  if not private.comment_allowed(v_body) then raise exception 'comment_not_allowed' using errcode = 'P0001'; end if;
  if (select pg_catalog.count(*) from public.photo_comments c where c.post_id = v_post and c.user_id = p_uid and c.parent_id is not null) >= 40 then raise exception 'limit_reached' using errcode = 'P0001'; end if;
  perform private.take_interaction_slot(p_uid, 'comment_10min', 600, 60);
  perform private.take_interaction_slot(p_uid, 'comment_day', 86400, 300);
  insert into public.photo_comments (post_id, user_id, body, parent_id, reply_to_id, reply_to_user_id) values (v_post, p_uid, v_body, v_root, v_t.id, v_t.user_id) returning id, created_at into v_id, v_at;
  select pr.display_name into v_name from public.profiles pr where pr.id = p_uid;
  select pr.display_name into v_tname from public.profiles pr where pr.id = v_t.user_id;
  perform private.queue_social_notification('reply', p_uid, v_t.user_id, v_post, v_id, v_root, p_as_of);
  return pg_catalog.jsonb_build_object('id', v_id, 'parent_id', v_root, 'user_id', p_uid, 'display_name', v_name, 'body', v_body, 'created_at', v_at, 'mine', true,
                                       'reply_to_name', case when v_t.parent_id is null then null else v_tname end);
end $$;

-- older apps: top-level, live comments only
create or replace function private.list_photo_comments_core(p_uid uuid, p_as_of timestamptz, p_post uuid, p_before timestamptz, p_limit integer)
returns table (id uuid, user_id uuid, display_name text, body text, created_at timestamptz, mine boolean)
language plpgsql stable security definer set search_path = '' set statement_timeout = '8s'
as $$
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if private.social_post(p_uid, p_as_of, p_post) is null then raise exception 'not_available' using errcode = 'P0002'; end if;
  return query
    select c.id, c.user_id, pr.display_name, c.body, c.created_at, (c.user_id = p_uid)
      from public.photo_comments c join public.profiles pr on pr.id = c.user_id and pr.deletion_requested_at is null
     where c.post_id = p_post and c.parent_id is null and c.deleted_at is null and (p_before is null or c.created_at < p_before)
       and (c.user_id = p_uid or not private.hidden_from(p_uid, c.user_id, null))
       and not exists (select 1 from public.comment_reports cr where cr.reporter_id = p_uid and cr.comment_id = c.id)
     order by c.created_at desc, c.id desc limit least(greatest(coalesce(p_limit, 30), 1), 50);
end $$;

-- the threaded list: top-level comments, newest first, each with the number of replies THIS viewer can see. A comment this viewer cannot see
-- (deleted, blocked, hidden, reported by them, author leaving) is a neutral placeholder if it has visible replies, and is left out otherwise.
create function private.list_photo_threads_core(p_uid uuid, p_as_of timestamptz, p_post uuid, p_before timestamptz, p_limit integer)
returns table (id uuid, user_id uuid, display_name text, body text, created_at timestamptz, mine boolean, reply_count integer, unavailable boolean)
language plpgsql stable security definer set search_path = '' set statement_timeout = '8s'
as $$
#variable_conflict use_column
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if private.social_post(p_uid, p_as_of, p_post) is null then raise exception 'not_available' using errcode = 'P0002'; end if;
  return query
    with r as (
      select c.id as cid, c.user_id as cuid, c.body as cbody, c.created_at as cat,
             (c.deleted_at is null and private.comment_visible_to(p_uid, c.id, c.user_id)) as live,
             (select pg_catalog.count(*)::integer from public.photo_comments x where x.parent_id = c.id and private.comment_visible_to(p_uid, x.id, x.user_id)) as rc
        from public.photo_comments c
       where c.post_id = p_post and c.parent_id is null and (p_before is null or c.created_at < p_before))
    select r.cid, case when r.live then r.cuid end, case when r.live then pr.display_name end, case when r.live then r.cbody else '' end, r.cat,
           (r.live and r.cuid = p_uid), r.rc, not r.live
      from r left join public.profiles pr on pr.id = r.cuid
     where r.live or r.rc > 0
     order by r.cat desc, r.cid desc limit least(greatest(coalesce(p_limit, 30), 1), 50);
end $$;

-- the replies of one thread, oldest first. reply_to_name only when the answered person is visible to this viewer and it is not the thread root.
create function private.list_comment_replies_core(p_uid uuid, p_as_of timestamptz, p_root uuid, p_after timestamptz, p_limit integer)
returns table (id uuid, user_id uuid, display_name text, body text, created_at timestamptz, mine boolean, reply_to_name text)
language plpgsql stable security definer set search_path = '' set statement_timeout = '8s'
as $$
#variable_conflict use_column
declare v_post uuid;
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  select c.post_id into v_post from public.photo_comments c where c.id = p_root and c.parent_id is null;
  if v_post is null or private.social_post(p_uid, p_as_of, v_post) is null then raise exception 'not_available' using errcode = 'P0002'; end if;
  return query
    select c.id, c.user_id, pr.display_name, c.body, c.created_at, (c.user_id = p_uid),
           case when c.reply_to_id is distinct from c.parent_id and t.id is not null and private.comment_visible_to(p_uid, t.id, t.user_id) then tp.display_name end
      from public.photo_comments c
      join public.profiles pr on pr.id = c.user_id
      left join public.photo_comments t on t.id = c.reply_to_id
      left join public.profiles tp on tp.id = t.user_id
     where c.parent_id = p_root and (p_after is null or c.created_at > p_after) and private.comment_visible_to(p_uid, c.id, c.user_id)
     order by c.created_at, c.id limit least(greatest(coalesce(p_limit, 20), 1), 50);
end $$;

-- delete your own: a top-level comment that has replies becomes a tombstone (the replies stay), anything else is removed
create or replace function private.delete_photo_comment_core(p_uid uuid, p_comment uuid) returns void
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '8s'
as $$
declare v_c public.photo_comments%rowtype;
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  select * into v_c from public.photo_comments c where c.id = p_comment and c.user_id = p_uid and c.deleted_at is null for update;     -- only your own; anything else is a silent no-op
  if not found then return; end if;
  if v_c.parent_id is null and exists (select 1 from public.photo_comments r where r.parent_id = v_c.id) then
    delete from public.social_notifications s where s.comment_id = v_c.id and s.state = 'pending';
    update public.photo_comments c set user_id = null, body = '', deleted_at = pg_catalog.clock_timestamp() where c.id = v_c.id;
  else
    delete from public.photo_comments c where c.id = v_c.id;
  end if;
end $$;

-- ===== client entry points ===================================================================================================================
create function private.api_add_photo_reply(p_reply_to uuid, p_body text) returns jsonb
language sql volatile security definer set search_path = ''
as $$ select private.add_photo_reply_core((select auth.uid()), pg_catalog.clock_timestamp(), p_reply_to, p_body) $$;
create function public.add_photo_reply(p_reply_to uuid, p_body text) returns jsonb
language sql volatile security invoker set search_path = ''
as $$ select private.api_add_photo_reply(p_reply_to, p_body) $$;

create function private.api_list_photo_threads(p_post uuid, p_before timestamptz, p_limit integer)
returns table (id uuid, user_id uuid, display_name text, body text, created_at timestamptz, mine boolean, reply_count integer, unavailable boolean)
language sql stable security definer set search_path = ''
as $$ select * from private.list_photo_threads_core((select auth.uid()), pg_catalog.clock_timestamp(), p_post, p_before, p_limit) $$;
create function public.list_photo_threads(p_post uuid, p_before timestamptz default null, p_limit integer default 30)
returns table (id uuid, user_id uuid, display_name text, body text, created_at timestamptz, mine boolean, reply_count integer, unavailable boolean)
language sql stable security invoker set search_path = ''
as $$ select * from private.api_list_photo_threads(p_post, p_before, p_limit) $$;

create function private.api_list_comment_replies(p_root uuid, p_after timestamptz, p_limit integer)
returns table (id uuid, user_id uuid, display_name text, body text, created_at timestamptz, mine boolean, reply_to_name text)
language sql stable security definer set search_path = ''
as $$ select * from private.list_comment_replies_core((select auth.uid()), pg_catalog.clock_timestamp(), p_root, p_after, p_limit) $$;
create function public.list_comment_replies(p_root uuid, p_after timestamptz default null, p_limit integer default 20)
returns table (id uuid, user_id uuid, display_name text, body text, created_at timestamptz, mine boolean, reply_to_name text)
language sql stable security invoker set search_path = ''
as $$ select * from private.api_list_comment_replies(p_root, p_after, p_limit) $$;

-- may this notification kind be offered at all (the switch is off in production until the owner enables it)
create function private.api_social_notifications_available() returns boolean
language sql stable security definer set search_path = ''
as $$ select coalesce((select c.notifications_enabled and c.comment_notifications_enabled from public.app_config c), false) and (select auth.uid()) is not null $$;
create function public.social_notifications_available() returns boolean
language sql stable security invoker set search_path = ''
as $$ select private.api_social_notifications_available() $$;

-- null leaves a preference unchanged. Any call counts as an answer to the one-time question (false, false is "not now").
create function private.set_social_notification_prefs_core(p_uid uuid, p_comments boolean, p_replies boolean, p_as_of timestamptz) returns void
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '8s'
as $$
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  perform private.lock_active_user(p_uid);
  update public.notification_prefs n
     set comment_notifications_enabled = coalesce(p_comments, n.comment_notifications_enabled),
         reply_notifications_enabled = coalesce(p_replies, n.reply_notifications_enabled),
         social_asked_at = coalesce(n.social_asked_at, p_as_of)
   where n.user_id = p_uid;
  if not found then raise exception 'not_found' using errcode = 'P0002'; end if;
end $$;
create function private.api_set_social_notification_prefs(p_comments boolean, p_replies boolean) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if not private.session_is_live() then raise exception 'not_authorized' using errcode = '42501'; end if;
  perform private.set_social_notification_prefs_core((select auth.uid()), p_comments, p_replies, pg_catalog.clock_timestamp());
end $$;
create function public.set_social_notification_prefs(p_comments boolean default null, p_replies boolean default null) returns void
language sql volatile security invoker set search_path = ''
as $$ select private.api_set_social_notification_prefs(p_comments, p_replies) $$;

-- ===== dispatcher: social claim, recheck, due check ==========================================================================================
-- The capture and highlight functions keep their production code under a new name; the public-facing name now wraps them and adds the social part.
alter function private.notify_claim_work(timestamptz, integer) rename to notify_claim_work_base;
alter function private.notify_recheck_core(timestamptz, uuid[]) rename to notify_recheck_base;
alter function private.notify_work_due(timestamptz) rename to notify_work_due_base;

create function private.notify_claim_work(p_as_of timestamptz, p_limit integer default 100)
returns table (claim_id uuid, user_id uuid, kind text, story_id uuid)
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '20s'
as $$
#variable_conflict use_column
declare
  v_cfg public.app_config%rowtype; r record; v_claim uuid; v_date date;
begin
  return query select * from private.notify_claim_work_base(p_as_of, p_limit);                  -- capture reminders and highlights, unchanged
  select * into v_cfg from public.app_config;
  -- housekeeping: finished outbox rows and old allowance counters
  delete from public.social_notifications x where x.id in (select s.id from public.social_notifications s where s.state in ('sent', 'skipped') and s.created_at < p_as_of - interval '3 days' limit 500);
  delete from public.social_notification_counts c where c.local_date < (p_as_of - interval '3 days')::date;
  if not (v_cfg.notifications_enabled and v_cfg.comment_notifications_enabled) then return; end if;
  -- notifications that waited too long are never sent
  update public.social_notifications x set state = 'skipped', skip_reason = 'stale'
   where x.state = 'pending' and x.created_at <= p_as_of - pg_catalog.make_interval(hours => v_cfg.stale_notification_hours);
  -- one logical notification per recipient and kind, replies first. Their own allowance, cooldown and kind: reminders and reveals are untouched.
  for r in
    select d.uid, d.k, pg_catalog.array_agg(d.id order by d.created_at, d.id) as ids
      from (select s.recipient_id as uid, s.kind as k, s.id, s.created_at
              from public.social_notifications s
              join public.profiles p on p.id = s.recipient_id and p.deletion_requested_at is null and p.onboarded_at is not null
              join public.notification_prefs np on np.user_id = s.recipient_id
             where s.state = 'pending' and s.due_at <= p_as_of
               and case s.kind when 'reply' then np.reply_notifications_enabled else np.comment_notifications_enabled end
               and private.can_receive_push(s.recipient_id, p_as_of)
               and not private.in_quiet_hours(np.quiet_hours_start, np.quiet_hours_end, coalesce(p.timezone, 'UTC'), p_as_of)
               and not exists (select 1 from public.notification_claims n
                                where n.user_id = s.recipient_id and n.kind = s.kind and n.state in ('claimed', 'dispatching', 'sent')
                                  and n.created_at > p_as_of - pg_catalog.make_interval(secs => v_cfg.social_notify_cooldown_seconds))
             order by (s.kind = 'reply') desc, s.created_at, s.id
             limit p_limit
               for update of s skip locked) d
     group by d.uid, d.k order by (d.k = 'reply') desc, pg_catalog.min(d.created_at)
  loop
    v_date := private.social_budget_take(r.uid, p_as_of, r.k);
    if v_date is null then
      update public.social_notifications x set state = 'skipped', skip_reason = 'daily_cap' where x.id = any (r.ids) and x.state = 'pending';
      continue;
    end if;
    v_claim := gen_random_uuid();
    insert into public.notification_claims (claim_id, user_id, local_date, kind, created_at) values (v_claim, r.uid, v_date, r.k, p_as_of);
    update public.social_notifications x set state = 'claimed', claim_id = v_claim, attempts = x.attempts + 1 where x.id = any (r.ids) and x.state = 'pending';
    claim_id := v_claim; user_id := r.uid; kind := r.k; story_id := null;             -- the target of a single item is looked up at send time (notify_claim_targets)
    return next;
  end loop;
end $$;

-- is any social item due (the cheap check the one-minute tick uses; the 30 second delay therefore means 30 to 90 seconds in practice)
create function private.social_work_due(p_as_of timestamptz) returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce((select c.notifications_enabled and c.comment_notifications_enabled from public.app_config c), false)
     and exists (select 1 from public.social_notifications s
                   join public.profiles pr on pr.id = s.recipient_id and pr.deletion_requested_at is null and pr.onboarded_at is not null
                   join public.notification_prefs np on np.user_id = s.recipient_id
                  where s.state = 'pending' and s.due_at <= p_as_of
                    and s.created_at > p_as_of - pg_catalog.make_interval(hours => (select c.stale_notification_hours from public.app_config c))
                    and case s.kind when 'reply' then np.reply_notifications_enabled else np.comment_notifications_enabled end
                    and not private.in_quiet_hours(np.quiet_hours_start, np.quiet_hours_end, coalesce(pr.timezone, 'UTC'), p_as_of)
                    and private.can_receive_push(s.recipient_id, p_as_of)
                    and not exists (select 1 from public.notification_claims n
                                     where n.user_id = s.recipient_id and n.kind = s.kind and n.state in ('claimed', 'dispatching', 'sent')
                                       and n.created_at > p_as_of - pg_catalog.make_interval(secs => (select c.social_notify_cooldown_seconds from public.app_config c)))) $$;
create function private.notify_work_due(p_as_of timestamptz) returns boolean
language sql stable security definer set search_path = ''
as $$ select private.notify_work_due_base(p_as_of) or private.social_work_due(p_as_of) $$;

-- Recheck, immediately before sending. Social claims are rechecked here; the others by the unchanged production function.
create function private.notify_recheck_social_core(p_as_of timestamptz, p_claims uuid[])
returns table (claim_id uuid, user_id uuid, kind text, story_id uuid, tag text, tokens text[], platforms text[], ttl_seconds integer, web jsonb)
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '15s'
as $$
#variable_conflict use_column
declare v_cfg public.app_config%rowtype; c record; v_count integer; v_tokens text[]; v_plat text[]; v_web jsonb;
begin
  select * into v_cfg from public.app_config;
  for c in select n.claim_id as cid, n.user_id as uid, n.kind as k from public.notification_claims n
            where n.claim_id = any (p_claims) and n.state = 'claimed' and n.kind in ('comment', 'reply') order by n.created_at, n.claim_id for update of n loop
    if not (v_cfg.notifications_enabled and v_cfg.comment_notifications_enabled) then          -- switched off in the meantime: nothing was sent, keep the items for later
      update public.social_notifications x set state = 'pending', claim_id = null where x.claim_id = c.cid and x.state = 'claimed';
      perform private.notify_close_claim(c.cid, 'released');
      continue;
    end if;
    -- account, in-app opt-in and the preference for THIS category
    if not exists (select 1 from public.notification_prefs np join public.profiles p on p.id = np.user_id and p.deletion_requested_at is null and p.onboarded_at is not null
                    where np.user_id = c.uid and np.push_opt_in_at is not null
                      and case c.k when 'reply' then np.reply_notifications_enabled else np.comment_notifications_enabled end) then
      update public.social_notifications x set state = 'skipped', skip_reason = 'recheck_account_or_prefs' where x.claim_id = c.cid and x.state = 'claimed';
      perform private.notify_close_claim(c.cid, 'skipped');
      continue;
    end if;
    -- quiet hours saved since the claim: defer (the 12 hour cutoff still bounds it)
    if exists (select 1 from public.profiles p join public.notification_prefs np on np.user_id = p.id
                where p.id = c.uid and private.in_quiet_hours(np.quiet_hours_start, np.quiet_hours_end, coalesce(p.timezone, 'UTC'), p_as_of)) then
      update public.social_notifications x set state = 'pending', claim_id = null where x.claim_id = c.cid and x.state = 'claimed';
      perform private.notify_close_claim(c.cid, 'released');
      continue;
    end if;
    -- each item must still be deliverable NOW: the comment exists and is live, the recipient still has access (membership, reveal, circle), nobody
    -- blocked anybody, the recipient did not report the comment, the author is not leaving, and a reply still answers the recipient
    update public.social_notifications x set state = 'skipped', skip_reason = 'recheck_ineligible'
     where x.claim_id = c.cid and x.state = 'claimed'
       and not (exists (select 1 from public.photo_comments m where m.id = x.comment_id and m.deleted_at is null and m.user_id = x.actor_id
                           and (x.kind = 'comment' or m.reply_to_user_id = x.recipient_id))
                and not (private.social_post(x.recipient_id, p_as_of, x.post_id) is null)
                and not private.hidden_from(x.recipient_id, x.actor_id, null)
                and exists (select 1 from public.profiles a where a.id = x.actor_id and a.deletion_requested_at is null)
                and not exists (select 1 from public.comment_reports cr where cr.reporter_id = x.recipient_id and cr.comment_id = x.comment_id)
                and x.created_at > p_as_of - pg_catalog.make_interval(hours => v_cfg.stale_notification_hours));
    select pg_catalog.count(*)::integer into v_count from public.social_notifications x where x.claim_id = c.cid and x.state = 'claimed';
    if v_count = 0 then perform private.notify_close_claim(c.cid, 'skipped'); continue; end if;
    -- the CURRENT tokens and web subscriptions of this account only, for the transports of this run
    v_tokens := null; v_plat := null; v_web := null;
    if private.push_transport_on('web') then
      select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', w.id, 'endpoint', w.endpoint, 'p256dh', w.p256dh, 'auth', w.auth, 'origin', w.origin) order by w.updated_at desc, w.id)
        into v_web from public.web_push_subscriptions w join auth.sessions s on s.id = w.session_id and s.user_id = w.user_id
       where w.user_id = c.uid and (s.not_after is null or s.not_after > p_as_of) and w.updated_at > p_as_of - interval '14 days';
    end if;
    select pg_catalog.array_agg(t.token order by t.updated_at desc, t.token), pg_catalog.array_agg(t.platform order by t.updated_at desc, t.token)
      into v_tokens, v_plat from public.push_tokens t join auth.sessions s on s.id = t.session_id and s.user_id = t.user_id
     where private.push_transport_on('expo') and t.user_id = c.uid and (s.not_after is null or s.not_after > p_as_of) and t.updated_at > p_as_of - interval '14 days';
    if v_tokens is null and v_web is null then
      update public.social_notifications x set state = 'pending', claim_id = null where x.claim_id = c.cid and x.state = 'claimed';
      perform private.notify_close_claim(c.cid, 'released');
      continue;
    end if;
    update public.notification_claims n set state = 'dispatching', dispatched_at = p_as_of where n.claim_id = c.cid;      -- tokens are handed out ONCE
    claim_id := c.cid; user_id := c.uid; kind := c.k; story_id := null; tag := private.notification_tag(c.uid);
    tokens := coalesce(v_tokens, '{}'); platforms := coalesce(v_plat, '{}'); web := coalesce(v_web, '[]'::jsonb); ttl_seconds := 3600;
    return next;
  end loop;
end $$;

create function private.notify_recheck_core(p_as_of timestamptz, p_claims uuid[])
returns table (claim_id uuid, user_id uuid, kind text, story_id uuid, tag text, tokens text[], platforms text[], ttl_seconds integer, web jsonb)
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '15s'
as $$
#variable_conflict use_column
begin
  if p_claims is null or pg_catalog.cardinality(p_claims) > 200 then raise exception 'invalid_request' using errcode = '22023'; end if;
  return query select * from private.notify_recheck_base(p_as_of,
    (select coalesce(pg_catalog.array_agg(n.claim_id), '{}') from public.notification_claims n where n.claim_id = any (p_claims) and n.kind not in ('comment', 'reply')));
  return query select * from private.notify_recheck_social_core(p_as_of, p_claims);
end $$;

-- What a single-item social notification opens (the dispatcher asks only for claims it holds; several items go to Home).
create function private.api_notify_claim_targets(p_claims uuid[]) returns table (claim_id uuid, story_id uuid, post_id uuid, comment_id uuid)
language plpgsql security definer set search_path = ''
as $$
#variable_conflict use_column
begin
  if p_claims is null or pg_catalog.cardinality(p_claims) > 200 then raise exception 'invalid_request' using errcode = '22023'; end if;
  return query
    select n.claim_id, (pg_catalog.array_agg(x.story_id))[1], (pg_catalog.array_agg(x.post_id))[1], (pg_catalog.array_agg(x.comment_id))[1]
      from public.notification_claims n join public.social_notifications x on x.claim_id = n.claim_id and x.state = 'claimed'
     where n.claim_id = any (p_claims) and n.state = 'dispatching' and n.kind in ('comment', 'reply')
     group by n.claim_id having pg_catalog.count(*) = 1;
end $$;
create function public.notify_claim_targets(p_claims uuid[]) returns table (claim_id uuid, story_id uuid, post_id uuid, comment_id uuid)
language sql volatile security invoker set search_path = ''
as $$ select * from private.api_notify_claim_targets(p_claims) $$;

-- ===== the rest of the dispatcher: settle, release, close, sweep (previous bodies: migrations 27, 29 and the web push migration; one branch added) =====
create or replace function private.notify_close_claim(p_claim uuid, p_state text) returns void
language plpgsql security definer set search_path = ''
as $$
declare v_u uuid; v_d date; v_k text;
begin
  update public.notification_claims c set state = p_state where c.claim_id = p_claim and c.state in ('claimed', 'dispatching') returning c.user_id, c.local_date, c.kind into v_u, v_d, v_k;
  if found and p_state in ('skipped', 'released') then
    if v_k in ('comment', 'reply') then perform private.social_budget_refund(v_u, v_d); else perform private.notification_budget_refund(v_u, v_d); end if;
  end if;   -- refunded at most once; a 'lost' or 'sent' claim keeps its slot
end $$;
create or replace function private.notify_complete_core(p_as_of timestamptz, p_claim uuid, p_results jsonb, p_unconfirmed boolean default false) returns text
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '15s'
as $$
declare e jsonb; v_kind text; v_user uuid; v_ok integer := 0; v_dead integer := 0; v_other integer := 0; v_final text; v_disp timestamptz;
begin
  select n.kind, n.user_id, n.dispatched_at into v_kind, v_user, v_disp from public.notification_claims n where n.claim_id = p_claim and n.state = 'dispatching' for update;
  if not found then return 'ignored'; end if;                                                    -- already settled, or never dispatched: idempotent
  if p_results is not null and jsonb_typeof(p_results) <> 'array' then raise exception 'invalid_request' using errcode = '22023'; end if;
  -- at most 5 Expo tickets (one per device token) and at most 5 Web Push results (one per subscription)
  if (select pg_catalog.count(*) filter (where x ? 'sub') > 5 or pg_catalog.count(*) filter (where not x ? 'sub') > 5
        from jsonb_array_elements(coalesce(p_results, '[]'::jsonb)) x) then raise exception 'invalid_request' using errcode = '22023'; end if;
  for e in select * from jsonb_array_elements(coalesce(p_results, '[]'::jsonb)) loop
    if jsonb_typeof(e) = 'object' and e ? 'sub' then
      -- Web Push: identified by the subscription row id that the recheck handed out. No ticket and no receipt, so nothing goes to push_deliveries.
      if e ? 'token' or jsonb_typeof(e -> 'sub') <> 'string' or (e ->> 'sub') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then raise exception 'invalid_request' using errcode = '22023'; end if;
      if e ->> 'status' = 'ok' then v_ok := v_ok + 1;
      elsif e ->> 'status' = 'gone' then
        delete from public.web_push_subscriptions w where w.id = (e ->> 'sub')::uuid and w.user_id = v_user and w.updated_at <= coalesce(v_disp, p_as_of);   -- only that account's own row
        v_dead := v_dead + 1;
      elsif e ->> 'status' = 'error' then v_other := v_other + 1;
      else raise exception 'invalid_request' using errcode = '22023';
      end if;
      continue;
    end if;
    if jsonb_typeof(e) <> 'object' or jsonb_typeof(e -> 'token') <> 'string' or (e ->> 'token') !~ '^Expo(nent)?PushToken\[[A-Za-z0-9_-]{10,200}\]$' then raise exception 'invalid_request' using errcode = '22023'; end if;
    if e ->> 'status' = 'ok' then
      if (e ->> 'ticket_id') is null or char_length(e ->> 'ticket_id') not between 8 and 80 then raise exception 'invalid_request' using errcode = '22023'; end if;
      insert into public.push_deliveries (user_id, token_hash, kind, ticket_id, created_at)
        values (v_user, pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(e ->> 'token', 'UTF8')), 'hex'), v_kind, e ->> 'ticket_id', p_as_of);
      v_ok := v_ok + 1;
    elsif e ->> 'status' = 'error' then
      if (e ->> 'error') = 'DeviceNotRegistered' then
        delete from public.push_tokens t where t.token = e ->> 'token' and t.user_id = v_user and t.updated_at <= coalesce(v_disp, p_as_of);   -- only that account's own token row
        v_dead := v_dead + 1;
      else v_other := v_other + 1;
      end if;
    else raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  if v_ok > 0 or coalesce(p_unconfirmed, false) then v_final := 'sent';
  elsif v_dead > 0 and v_other = 0 then v_final := 'no_registered_device';
  else v_final := 'rejected';
  end if;
  if v_final = 'sent' then
    update public.capture_reminders x set status = 'sent', sent_at = p_as_of where x.notify_claim_id = p_claim and x.status = 'claimed';
    update public.story_member_reveals x set notify_status = 'sent', notified_at = p_as_of where x.notify_claim_id = p_claim and x.notify_status = 'claimed';
    update public.social_notifications x set state = 'sent', sent_at = p_as_of where x.claim_id = p_claim and x.state = 'claimed';
    perform private.notify_close_claim(p_claim, 'sent');
  else
    update public.capture_reminders x set status = 'skipped', skip_reason = v_final where x.notify_claim_id = p_claim and x.status = 'claimed';
    update public.story_member_reveals x set notify_status = 'skipped', notify_skip_reason = v_final where x.notify_claim_id = p_claim and x.notify_status = 'claimed';
    update public.social_notifications x set state = 'skipped', skip_reason = v_final where x.claim_id = p_claim and x.state = 'claimed';
    perform private.notify_close_claim(p_claim, 'skipped');
  end if;
  return v_final;
end $$;
create or replace function private.notify_release_core(p_as_of timestamptz, p_claim uuid) returns text
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '15s'
as $$
declare v_kind text; v_n integer;
begin
  select n.kind into v_kind from public.notification_claims n where n.claim_id = p_claim and n.state in ('claimed', 'dispatching') for update;
  if not found then return 'ignored'; end if;
  if v_kind = 'capture' then
    update public.capture_reminders x set status = 'pending', claimed_at = null, notify_claim_id = null, attempts = x.attempts + 1
     where x.notify_claim_id = p_claim and x.status = 'claimed' and x.attempts < 2;
    get diagnostics v_n = row_count;
    update public.capture_reminders x set status = 'skipped', skip_reason = 'delivery_failed' where x.notify_claim_id = p_claim and x.status = 'claimed';
  elsif v_kind = 'highlight' then
    update public.story_member_reveals x set notify_status = 'pending', notify_claimed_at = null, notify_claim_id = null
     where x.notify_claim_id = p_claim and x.notify_status = 'claimed' and x.attempts < 5;
    get diagnostics v_n = row_count;
    update public.story_member_reveals x set notify_status = 'skipped', notify_skip_reason = 'delivery_failed' where x.notify_claim_id = p_claim and x.notify_status = 'claimed';
  else
    update public.social_notifications x set state = 'pending', claim_id = null where x.claim_id = p_claim and x.state = 'claimed' and x.attempts < 3;
    get diagnostics v_n = row_count;
    update public.social_notifications x set state = 'skipped', skip_reason = 'delivery_failed' where x.claim_id = p_claim and x.state = 'claimed';
  end if;
  perform private.notify_close_claim(p_claim, case when v_n > 0 then 'released' else 'skipped' end);
  return case when v_n > 0 then 'released' else 'skipped' end;
end $$;
create or replace function private.sweep_notification_claims(p_as_of timestamptz) returns integer
language plpgsql security definer set search_path = ''
as $$
declare v_n integer := 0; c record;
begin
  -- never handed out: provably unsent, so the bounded release applies (back to pending, budget refunded)
  for c in select n.claim_id as cid from public.notification_claims n where n.state = 'claimed' and n.created_at <= p_as_of - interval '10 minutes' order by n.created_at limit 200 for update skip locked loop
    perform private.notify_release_core(p_as_of, c.cid);
  end loop;
  -- handed out and never settled: Expo may or may not have accepted it, so it is NEVER retried and its budget slot is kept
  for c in select n.claim_id as cid from public.notification_claims n where n.state = 'dispatching' and n.created_at <= p_as_of - interval '10 minutes' order by n.created_at limit 200 for update skip locked loop
    update public.capture_reminders x set status = 'skipped', skip_reason = 'dispatch_lost' where x.notify_claim_id = c.cid and x.status = 'claimed';
    update public.story_member_reveals x set notify_status = 'skipped', notify_skip_reason = 'dispatch_lost' where x.notify_claim_id = c.cid and x.notify_status = 'claimed';
    update public.social_notifications x set state = 'skipped', skip_reason = 'dispatch_lost' where x.claim_id = c.cid and x.state = 'claimed';
    perform private.notify_close_claim(c.cid, 'lost');
    v_n := v_n + 1;
  end loop;
  return v_n;
end $$;

-- the photo's comment count: every comment and reply this viewer can see
create or replace function private.get_photo_social_core(p_uid uuid, p_as_of timestamptz, p_posts uuid[])
returns table (post_id uuid, reactions jsonb, mine text, comment_count integer)
language plpgsql stable security definer set search_path = '' set statement_timeout = '8s'
as $$
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if p_posts is null or pg_catalog.cardinality(p_posts) > 200 then raise exception 'invalid_request' using errcode = '22023'; end if;
  return query
    with p as (select d.id, d.user_id, d.story_id from public.daily_posts d where d.id = any (p_posts) and d.status = 'ready'),
         ok as materialized (select distinct x.story_id from p x where private.story_viewable(p_uid, x.story_id, p_as_of)),
         vis as (select x.id from p x join ok on ok.story_id = x.story_id where x.user_id = p_uid or not private.hidden_from(p_uid, x.user_id, x.id))
    select v.id,
           coalesce((select pg_catalog.jsonb_object_agg(g.reaction, g.n) from (
                       select r.reaction, pg_catalog.count(*)::integer as n from public.photo_reactions r
                        where r.post_id = v.id and (r.user_id = p_uid or not private.hidden_from(p_uid, r.user_id, null))
                          and exists (select 1 from public.profiles pf where pf.id = r.user_id and pf.deletion_requested_at is null) group by r.reaction) g), '{}'::jsonb),
           (select r.reaction from public.photo_reactions r where r.post_id = v.id and r.user_id = p_uid),
           (select pg_catalog.count(*)::integer from public.photo_comments c      -- replies included; tombstones, hidden and reported ones are not
             where c.post_id = v.id and c.deleted_at is null and private.comment_visible_to(p_uid, c.id, c.user_id))
      from vis v;
end $$;

-- ===== owners and grants =====================================================================================================================
alter function private.photo_comments_check_parent() owner to postgres;
alter function private.photo_comments_drop_orphan_tombstone() owner to postgres;
alter function private.photo_comments_anonymize_on_profile_delete() owner to postgres;
alter function private.social_budget_take(uuid, timestamptz, text) owner to postgres;
alter function private.social_budget_refund(uuid, date) owner to postgres;
alter function private.comment_visible_to(uuid, uuid, uuid) owner to postgres;
alter function private.queue_social_notification(text, uuid, uuid, uuid, uuid, uuid, timestamptz) owner to postgres;
alter function private.add_photo_reply_core(uuid, timestamptz, uuid, text) owner to postgres;
alter function private.list_photo_threads_core(uuid, timestamptz, uuid, timestamptz, integer) owner to postgres;
alter function private.list_comment_replies_core(uuid, timestamptz, uuid, timestamptz, integer) owner to postgres;
alter function private.set_social_notification_prefs_core(uuid, boolean, boolean, timestamptz) owner to postgres;
alter function private.notify_claim_work(timestamptz, integer) owner to postgres;
alter function private.social_work_due(timestamptz) owner to postgres;
alter function private.notify_work_due(timestamptz) owner to postgres;
alter function private.notify_recheck_social_core(timestamptz, uuid[]) owner to postgres;
alter function private.notify_recheck_core(timestamptz, uuid[]) owner to postgres;
alter function private.api_notify_claim_targets(uuid[]) owner to postgres;
alter function private.api_add_photo_reply(uuid, text) owner to postgres;
alter function private.api_list_photo_threads(uuid, timestamptz, integer) owner to postgres;
alter function private.api_list_comment_replies(uuid, timestamptz, integer) owner to postgres;
alter function private.api_social_notifications_available() owner to postgres;
alter function private.api_set_social_notification_prefs(boolean, boolean) owner to postgres;

revoke all on function
  private.photo_comments_check_parent(), private.photo_comments_drop_orphan_tombstone(), private.photo_comments_anonymize_on_profile_delete(),
  private.social_budget_take(uuid, timestamptz, text), private.social_budget_refund(uuid, date), private.comment_visible_to(uuid, uuid, uuid),
  private.queue_social_notification(text, uuid, uuid, uuid, uuid, uuid, timestamptz),
  private.add_photo_reply_core(uuid, timestamptz, uuid, text), private.list_photo_threads_core(uuid, timestamptz, uuid, timestamptz, integer),
  private.list_comment_replies_core(uuid, timestamptz, uuid, timestamptz, integer), private.set_social_notification_prefs_core(uuid, boolean, boolean, timestamptz),
  private.notify_claim_work(timestamptz, integer), private.notify_claim_work_base(timestamptz, integer), private.social_work_due(timestamptz),
  private.notify_work_due(timestamptz), private.notify_work_due_base(timestamptz), private.notify_recheck_social_core(timestamptz, uuid[]),
  private.notify_recheck_core(timestamptz, uuid[]), private.notify_recheck_base(timestamptz, uuid[]),
  private.api_notify_claim_targets(uuid[]), public.notify_claim_targets(uuid[]),
  private.api_add_photo_reply(uuid, text), public.add_photo_reply(uuid, text),
  private.api_list_photo_threads(uuid, timestamptz, integer), public.list_photo_threads(uuid, timestamptz, integer),
  private.api_list_comment_replies(uuid, timestamptz, integer), public.list_comment_replies(uuid, timestamptz, integer),
  private.api_social_notifications_available(), public.social_notifications_available(),
  private.api_set_social_notification_prefs(boolean, boolean), public.set_social_notification_prefs(boolean, boolean)
  from public, anon, authenticated, service_role;
grant execute on function
  private.api_add_photo_reply(uuid, text), public.add_photo_reply(uuid, text),
  private.api_list_photo_threads(uuid, timestamptz, integer), public.list_photo_threads(uuid, timestamptz, integer),
  private.api_list_comment_replies(uuid, timestamptz, integer), public.list_comment_replies(uuid, timestamptz, integer),
  private.api_social_notifications_available(), public.social_notifications_available(),
  private.api_set_social_notification_prefs(boolean, boolean), public.set_social_notification_prefs(boolean, boolean)
  to authenticated;
grant execute on function private.api_notify_claim_targets(uuid[]), public.notify_claim_targets(uuid[]) to service_role;
