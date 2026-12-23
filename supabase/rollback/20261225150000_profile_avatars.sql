set local role postgres;
drop policy if exists avatars_insert on storage.objects;
drop trigger if exists profiles_enqueue_avatar_cleanup on public.profiles;
drop function if exists public.get_avatars(uuid[]), public.authorize_avatar_access(uuid[]), public.begin_avatar_upload(), public.set_avatar(text, text), public.set_display_name(text),
  private.api_get_avatars(uuid[]), private.api_authorize_avatar_access(uuid[]), private.api_begin_avatar_upload(), private.api_set_avatar(text, text), private.api_set_display_name(text),
  private.get_avatars_core(uuid, uuid[]), private.authorize_avatar_access_core(uuid, uuid[]), private.begin_avatar_upload_core(uuid), private.set_avatar_core(uuid, text, text),
  private.set_display_name_core(uuid, text), private.visible_avatars(uuid, uuid[]), private.can_write_avatar(text), private.profiles_enqueue_avatar_cleanup(), private.avatar_rate_hit(uuid, text, integer);
drop table if exists public.avatar_rate;
drop table if exists public.avatar_uploads;
-- the avatars bucket and its files are removed through the Storage API (emptying it first), not here
create or replace function private.is_cleanup_path(p_bucket text, p_path text) returns boolean
language sql immutable set search_path = ''
as $$ select p_bucket = 'photos'
          and p_path ~ '^[0-9a-f-]{36}/[0-9]{4}-[0-9]{2}-[0-9]{2}/[0-9a-f-]{36}/[0-9a-f-]{36}/(display|thumb)\.(webp|jpg)$' $$;
