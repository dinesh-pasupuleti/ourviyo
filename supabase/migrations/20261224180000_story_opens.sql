-- "Opened" state of a daily memory (owner request of 24 December 2026): once a person has entered the cinematic playback of a revealed daily memory,
-- the Home card shows the photo and Browse photos for them, on every device. One row per person and story (a story is one circle and one day).
-- Rollback: supabase/rollback/20261224180000_story_opens.sql
set local role postgres;

create table public.story_opens (
  story_id uuid not null references public.daily_stories (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  opened_at timestamptz not null default now(),
  primary key (story_id, user_id)
);
create index story_opens_user_idx on public.story_opens (user_id);
alter table public.story_opens enable row level security;
revoke all on table public.story_opens from public, anon, authenticated, service_role;

create function private.mark_story_opened_core(p_uid uuid, p_as_of timestamptz, p_story uuid) returns void
language plpgsql volatile security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '8s'
as $$
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  perform private.lock_active_user(p_uid);
  if p_story is null or not private.story_viewable(p_uid, p_story, p_as_of) then raise exception 'not_available' using errcode = 'P0002'; end if;
  insert into public.story_opens (story_id, user_id) values (p_story, p_uid) on conflict do nothing;
end $$;

-- only the caller's own rows; at most 50 ids
create function private.get_opened_stories_core(p_uid uuid, p_stories uuid[]) returns setof uuid
language plpgsql stable security definer set search_path = '' set statement_timeout = '8s'
as $$
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  return query select o.story_id from public.story_opens o where o.user_id = p_uid and o.story_id = any (p_stories[1:50]);
end $$;

create function private.api_mark_story_opened(p_story uuid) returns void
language sql volatile security definer set search_path = ''
as $$ select private.mark_story_opened_core((select auth.uid()), pg_catalog.clock_timestamp(), p_story) $$;
create function public.mark_story_opened(p_story uuid) returns void
language sql volatile security invoker set search_path = ''
as $$ select private.api_mark_story_opened(p_story) $$;
create function private.api_get_opened_stories(p_stories uuid[]) returns setof uuid
language sql stable security definer set search_path = ''
as $$ select * from private.get_opened_stories_core((select auth.uid()), p_stories) $$;
create function public.get_opened_stories(p_stories uuid[]) returns setof uuid
language sql stable security invoker set search_path = ''
as $$ select * from private.api_get_opened_stories(p_stories) $$;

alter function private.mark_story_opened_core(uuid, timestamptz, uuid) owner to postgres;
alter function private.get_opened_stories_core(uuid, uuid[]) owner to postgres;
alter function private.api_mark_story_opened(uuid) owner to postgres;
alter function private.api_get_opened_stories(uuid[]) owner to postgres;
revoke all on function private.mark_story_opened_core(uuid, timestamptz, uuid), private.get_opened_stories_core(uuid, uuid[]),
  private.api_mark_story_opened(uuid), public.mark_story_opened(uuid), private.api_get_opened_stories(uuid[]), public.get_opened_stories(uuid[])
  from public, anon, authenticated, service_role;
grant execute on function private.api_mark_story_opened(uuid), public.mark_story_opened(uuid), private.api_get_opened_stories(uuid[]), public.get_opened_stories(uuid[]) to authenticated;
