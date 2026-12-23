-- Profile pictures (owner request of 24 December 2026). The profiles.avatar_path column has existed since the first migration and is already
-- returned to people who may see a profile; this migration adds the write path and the read path.
--   avatar_path is one of: null (initials), 'builtin:1'..'builtin:20' (artwork bundled in the app, nothing stored), or '<user id>/<upload id>.webp'
--   (a file in the private `avatars` bucket).
--   begin_avatar_upload() registers ONE pending upload path per user (the only path the client may write); set_avatar() then confirms it, points
--   profiles.avatar_path at it, and queues the replaced file (and any abandoned pending upload) in storage_cleanup_queue for the existing
--   service-role worker. No client may read, list, update or delete avatar objects: reads go through the sign-images function after
--   authorize_avatar_access(), which applies the profile visibility rules (self, a shared circle, or a contributor to a memory you may see;
--   never anyone hidden by blocking; never accounts being deleted).
--   get_avatars(): the same visibility, returns the avatar_path values (so the app can show initials, built-in art or a picture).
--   set_display_name(): the profile name edit (same rules as onboarding).
-- Account deletion: a BEFORE DELETE trigger on profiles queues the avatar file and any pending upload.
-- Rollback: supabase/rollback/20261225150000_profile_avatars.sql
set local role postgres;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('avatars', 'avatars', false, 65536, array['image/webp'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

create table public.avatar_uploads (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  path text not null check (path ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}\.webp$'),
  created_at timestamptz not null default now()
);
alter table public.avatar_uploads enable row level security;

-- one small counter table for both limits: 'write' (begin/set, per hour) and 'sign' (avatar signing, per minute)
create table public.avatar_rate (
  user_id uuid not null references public.profiles (id) on delete cascade,
  kind text not null check (kind in ('write', 'sign')),
  window_start timestamptz not null,
  calls integer not null default 0,
  primary key (user_id, kind, window_start)
);
create index avatar_rate_window_idx on public.avatar_rate (window_start);
alter table public.avatar_rate enable row level security;
revoke all on table public.avatar_rate from public, anon, authenticated, service_role;   -- definer functions only

create function private.avatar_rate_hit(p_uid uuid, p_kind text, p_limit integer) returns void
language plpgsql security definer set search_path = ''
as $$
declare v_win timestamptz := pg_catalog.date_trunc(case when p_kind = 'write' then 'hour' else 'minute' end, pg_catalog.now()); v_calls integer;
begin
  insert into public.avatar_rate as r (user_id, kind, window_start, calls) values (p_uid, p_kind, v_win, 1)
    on conflict (user_id, kind, window_start) do update set calls = r.calls + 1
    returning r.calls into v_calls;
  if v_calls > p_limit then raise exception 'rate_limited' using errcode = 'P0001'; end if;
  if pg_catalog.random() < 0.02 then delete from public.avatar_rate q where q.window_start < pg_catalog.now() - interval '1 day'; end if;
end $$;
revoke all on table public.avatar_uploads from public, anon, authenticated, service_role;   -- definer functions only

-- ===== Storage: the client may insert only the one path registered for it; no select, update or delete =============================
create function private.can_write_avatar(p_name text) returns boolean
language sql stable security definer set search_path = ''
as $$ select exists (select 1 from public.avatar_uploads u join public.profiles p on p.id = u.user_id and p.deletion_requested_at is null and p.onboarded_at is not null
                      where u.user_id = (select auth.uid()) and u.path = p_name) $$;
create policy avatars_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'avatars' and (select private.can_write_avatar(name)));

-- ===== the cleanup worker may remove avatar files too (the same queue, a second immutable path shape) ==============================
create or replace function private.is_cleanup_path(p_bucket text, p_path text) returns boolean
language sql immutable set search_path = ''
as $$ select (p_bucket = 'photos'
              and p_path ~ '^[0-9a-f-]{36}/[0-9]{4}-[0-9]{2}-[0-9]{2}/[0-9a-f-]{36}/[0-9a-f-]{36}/(display|thumb)\.(webp|jpg)$')
          or (p_bucket = 'avatars' and p_path ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}\.webp$') $$;

-- ===== who may see whose avatar ==================================================================================================
create function private.visible_avatars(p_uid uuid, p_users uuid[])
returns table (user_id uuid, avatar_path text)
language sql stable security definer set search_path = ''
as $$
  select p.id, p.avatar_path
    from public.profiles p
   where p.id = any (p_users) and p.deletion_requested_at is null
     and (p.id = p_uid
          or (not private.hidden_from(p_uid, p.id, null)
              and (exists (select 1 from public.circle_memberships a
                             join public.circle_memberships b on b.circle_id = a.circle_id and b.left_at is null and b.user_id = p.id
                             join public.circles c on c.id = a.circle_id and c.deleted_at is null
                            where a.user_id = p_uid and a.left_at is null)
                   or exists (select 1 from public.daily_posts d
                               where d.user_id = p.id and d.status = 'ready'
                                 and private.story_viewable(p_uid, d.story_id, pg_catalog.clock_timestamp())))))
$$;

create function private.get_avatars_core(p_uid uuid, p_users uuid[]) returns table (user_id uuid, avatar_path text)
language plpgsql stable security definer set search_path = '' set statement_timeout = '8s'
as $$
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if p_users is null or pg_catalog.cardinality(p_users) > 50 then raise exception 'invalid_request' using errcode = '22023'; end if;
  if not exists (select 1 from public.profiles p where p.id = p_uid and p.deletion_requested_at is null) then raise exception 'not_authorized' using errcode = '42501'; end if;
  return query select v.user_id, v.avatar_path from private.visible_avatars(p_uid, p_users) v;
end $$;

create function private.authorize_avatar_access_core(p_uid uuid, p_users uuid[]) returns table (user_id uuid, path text)
language plpgsql volatile security definer set search_path = '' set statement_timeout = '8s'
as $$
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if p_users is null or pg_catalog.cardinality(p_users) > 50 then raise exception 'invalid_request' using errcode = '22023'; end if;
  if not exists (select 1 from public.profiles p where p.id = p_uid and p.deletion_requested_at is null) then raise exception 'not_authorized' using errcode = '42501'; end if;
  perform private.avatar_rate_hit(p_uid, 'sign', 60);
  return query select v.user_id, v.avatar_path from private.visible_avatars(p_uid, p_users) v
                where v.avatar_path is not null and v.avatar_path !~ '^builtin:';
end $$;

-- ===== writing ====================================================================================================================
create function private.begin_avatar_upload_core(p_uid uuid) returns text
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '15s'
as $$
declare v_old text; v_path text;
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  perform private.lock_active_user(p_uid);
  if not exists (select 1 from public.profiles p where p.id = p_uid and p.onboarded_at is not null) then raise exception 'not_authorized' using errcode = '42501'; end if;
  perform private.avatar_rate_hit(p_uid, 'write', 20);
  select u.path into v_old from public.avatar_uploads u where u.user_id = p_uid for update;
  -- only a file that exists needs deleting; a path that was never uploaded to is simply replaced
  if v_old is not null and exists (select 1 from storage.objects o where o.bucket_id = 'avatars' and o.name = v_old) then
    insert into public.storage_cleanup_queue (bucket, path) values ('avatars', v_old) on conflict (bucket, path) do nothing;   -- an abandoned earlier upload
  end if;
  v_path := p_uid::text || '/' || pg_catalog.gen_random_uuid()::text || '.webp';
  insert into public.avatar_uploads (user_id, path) values (p_uid, v_path)
    on conflict (user_id) do update set path = excluded.path, created_at = pg_catalog.now();
  return v_path;
end $$;

create function private.set_avatar_core(p_uid uuid, p_kind text, p_value text) returns text
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '15s'
as $$
declare v_old text; v_new text; v_pending text;
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  perform private.lock_active_user(p_uid);
  if not exists (select 1 from public.profiles p where p.id = p_uid and p.onboarded_at is not null) then raise exception 'not_authorized' using errcode = '42501'; end if;
  perform private.avatar_rate_hit(p_uid, 'write', 20);
  select p.avatar_path into v_old from public.profiles p where p.id = p_uid for update;
  select u.path into v_pending from public.avatar_uploads u where u.user_id = p_uid for update;
  if p_kind = 'none' then
    v_new := null;
  elsif p_kind = 'builtin' then
    if p_value is null or p_value !~ '^([1-9]|1[0-9]|20)$' then raise exception 'invalid_request' using errcode = '22023'; end if;
    v_new := 'builtin:' || p_value;
  elsif p_kind = 'upload' then
    if v_pending is null or p_value is distinct from v_pending then raise exception 'invalid_request' using errcode = '22023'; end if;
    if not exists (select 1 from storage.objects o where o.bucket_id = 'avatars' and o.name = v_pending) then raise exception 'not_available' using errcode = 'P0002'; end if;
    v_new := v_pending;
  else
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  update public.profiles p set avatar_path = v_new where p.id = p_uid;
  if v_old is not null and v_old !~ '^builtin:' and v_old is distinct from v_new then
    insert into public.storage_cleanup_queue (bucket, path) values ('avatars', v_old) on conflict (bucket, path) do nothing;
  end if;
  if v_pending is not null then
    if p_kind <> 'upload' then   -- an abandoned upload that was never confirmed
      insert into public.storage_cleanup_queue (bucket, path) values ('avatars', v_pending) on conflict (bucket, path) do nothing;
    end if;
    delete from public.avatar_uploads u where u.user_id = p_uid;
  end if;
  return v_new;
end $$;

create function private.set_display_name_core(p_uid uuid, p_name text) returns text
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '15s'
as $$
declare v_name text := pg_catalog.btrim(coalesce(p_name, ''));
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  perform private.lock_active_user(p_uid);
  if pg_catalog.char_length(v_name) not between 1 and 50 or v_name ~ '[[:cntrl:]\u0080-\u009F؜​-‏  ‪-‮⁦-⁩﻿]' then
    raise exception 'invalid_name' using errcode = '22023';
  end if;
  update public.profiles p set display_name = v_name where p.id = p_uid and p.onboarded_at is not null;
  if not found then raise exception 'not_available' using errcode = 'P0002'; end if;
  return v_name;
end $$;

-- ===== account deletion: queue the files ==========================================================================================
create function private.profiles_enqueue_avatar_cleanup() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if old.avatar_path is not null and old.avatar_path !~ '^builtin:' then
    insert into public.storage_cleanup_queue (bucket, path) values ('avatars', old.avatar_path) on conflict (bucket, path) do nothing;
  end if;
  insert into public.storage_cleanup_queue (bucket, path) select 'avatars', u.path from public.avatar_uploads u where u.user_id = old.id on conflict (bucket, path) do nothing;
  return old;
end $$;
create trigger profiles_enqueue_avatar_cleanup before delete on public.profiles
  for each row execute function private.profiles_enqueue_avatar_cleanup();

-- ===== api_* (auth.uid()) and public invoker wrappers ==============================================================================
create function private.api_get_avatars(p_users uuid[]) returns table (user_id uuid, avatar_path text)
language sql stable security definer set search_path = '' as $$ select * from private.get_avatars_core((select auth.uid()), p_users) $$;
create function public.get_avatars(p_users uuid[]) returns table (user_id uuid, avatar_path text)
language sql stable security invoker set search_path = '' as $$ select * from private.api_get_avatars(p_users) $$;
create function private.api_authorize_avatar_access(p_users uuid[]) returns table (user_id uuid, path text)
language sql volatile security definer set search_path = '' as $$ select * from private.authorize_avatar_access_core((select auth.uid()), p_users) $$;
create function public.authorize_avatar_access(p_users uuid[]) returns table (user_id uuid, path text)
language sql volatile security invoker set search_path = '' as $$ select * from private.api_authorize_avatar_access(p_users) $$;
create function private.api_begin_avatar_upload() returns text
language sql volatile security definer set search_path = '' as $$ select private.begin_avatar_upload_core((select auth.uid())) $$;
create function public.begin_avatar_upload() returns text
language sql volatile security invoker set search_path = '' as $$ select private.api_begin_avatar_upload() $$;
create function private.api_set_avatar(p_kind text, p_value text) returns text
language sql volatile security definer set search_path = '' as $$ select private.set_avatar_core((select auth.uid()), p_kind, p_value) $$;
create function public.set_avatar(p_kind text, p_value text) returns text
language sql volatile security invoker set search_path = '' as $$ select private.api_set_avatar(p_kind, p_value) $$;
create function private.api_set_display_name(p_name text) returns text
language sql volatile security definer set search_path = '' as $$ select private.set_display_name_core((select auth.uid()), p_name) $$;
create function public.set_display_name(p_name text) returns text
language sql volatile security invoker set search_path = '' as $$ select private.api_set_display_name(p_name) $$;

alter function private.avatar_rate_hit(uuid, text, integer) owner to postgres;
alter function private.can_write_avatar(text) owner to postgres;
alter function private.visible_avatars(uuid, uuid[]) owner to postgres;
alter function private.get_avatars_core(uuid, uuid[]) owner to postgres;
alter function private.authorize_avatar_access_core(uuid, uuid[]) owner to postgres;
alter function private.begin_avatar_upload_core(uuid) owner to postgres;
alter function private.set_avatar_core(uuid, text, text) owner to postgres;
alter function private.set_display_name_core(uuid, text) owner to postgres;
alter function private.profiles_enqueue_avatar_cleanup() owner to postgres;
alter function private.api_get_avatars(uuid[]) owner to postgres;
alter function private.api_authorize_avatar_access(uuid[]) owner to postgres;
alter function private.api_begin_avatar_upload() owner to postgres;
alter function private.api_set_avatar(text, text) owner to postgres;
alter function private.api_set_display_name(text) owner to postgres;

revoke all on function
  private.avatar_rate_hit(uuid, text, integer), private.can_write_avatar(text), private.visible_avatars(uuid, uuid[]), private.get_avatars_core(uuid, uuid[]), private.authorize_avatar_access_core(uuid, uuid[]),
  private.begin_avatar_upload_core(uuid), private.set_avatar_core(uuid, text, text), private.set_display_name_core(uuid, text), private.profiles_enqueue_avatar_cleanup(),
  private.api_get_avatars(uuid[]), private.api_authorize_avatar_access(uuid[]), private.api_begin_avatar_upload(), private.api_set_avatar(text, text), private.api_set_display_name(text),
  public.get_avatars(uuid[]), public.authorize_avatar_access(uuid[]), public.begin_avatar_upload(), public.set_avatar(text, text), public.set_display_name(text)
  from public, anon, authenticated, service_role;
-- the storage policy calls can_write_avatar as the caller
grant execute on function private.can_write_avatar(text) to authenticated;
grant execute on function
  private.api_get_avatars(uuid[]), private.api_authorize_avatar_access(uuid[]), private.api_begin_avatar_upload(), private.api_set_avatar(text, text), private.api_set_display_name(text),
  public.get_avatars(uuid[]), public.authorize_avatar_access(uuid[]), public.begin_avatar_upload(), public.set_avatar(text, text), public.set_display_name(text)
  to authenticated;
