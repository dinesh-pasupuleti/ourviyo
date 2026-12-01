-- Migration 1 of 7 (Phase 1C): app_config_and_identity.
-- Product config (single row), user profiles, timezone audit, notification prefs, push tokens, and the
-- profile-creation trigger on auth.users. Default-deny: every table enables RLS and grants explicitly.
-- Decisions: docs/PRD.md D1, D8, D11; docs/ARCHITECTURE.md section 6 (function and grant hardening).
-- Deferred on purpose (not exposed half-finished): set_timezone and its cooldown (migration 4, needs circle
-- snapshots), avatar_path writes (migration 6, needs Storage policies), push token registration (Phase 6 RPC),
-- quiet-hours writes (Phase 6, semantics unresolved).
set local role postgres;

-- ===== app_config: one row of product configuration ======================================================
create table public.app_config (
  id boolean primary key default true check (id),   -- single-row guard: only one row can exist
  max_circle_members smallint not null default 20 check (max_circle_members >= 1),
  max_circles_per_user smallint not null default 5 check (max_circles_per_user >= 1),
  photo_limit_options smallint[] not null default '{1,4,6}'
    check (cardinality(photo_limit_options) between 1 and 3 and photo_limit_options <@ '{1,4,6}'::smallint[]),
  default_photo_limit smallint not null default 4,
  reveal_local_time time not null default '08:00',
  reminder_window_start time not null default '06:00',
  reminder_window_end time not null default '24:00',
  reminder_lead_minutes smallint not null default 30 check (reminder_lead_minutes >= 0),
  pending_upload_ttl_minutes smallint not null default 30 check (pending_upload_ttl_minutes >= 1),
  -- Defaults (not yet owner-approved: D14 and others), changeable without a migration
  caption_max_chars smallint not null default 100 check (caption_max_chars >= 0),
  signed_url_ttl_seconds smallint not null default 300 check (signed_url_ttl_seconds >= 1),
  stale_notification_hours smallint not null default 12 check (stale_notification_hours >= 1),
  check (photo_limit_options @> array[default_photo_limit]),
  check (reminder_window_start < reminder_window_end)
);
insert into public.app_config default values;

alter table public.app_config enable row level security;
revoke all on table public.app_config from public, anon, authenticated, service_role;
grant select on table public.app_config to authenticated;
create policy app_config_read on public.app_config for select to authenticated using (true);

-- max_story_photos(): derived capacity = member cap x largest photo limit (120 with the defaults)
create function public.max_story_photos() returns integer
language sql stable security invoker set search_path = ''
as $$ select (c.max_circle_members * (select max(o) from pg_catalog.unnest(c.photo_limit_options) o))::integer
        from public.app_config c $$;
revoke all on function public.max_story_photos() from public, anon, authenticated, service_role;
grant execute on function public.max_story_photos() to authenticated;

-- ===== timezone validation: only names in pg_timezone_names, exactly as spelled ===========================
create function private.is_valid_timezone(tz text) returns boolean
language sql stable security invoker set search_path = ''
as $$ select tz is not null
          and exists (select 1 from pg_catalog.pg_timezone_names z
                       where z.name = tz and z.name !~ '^(posix|right)/' and z.name <> 'Factory') $$;
revoke all on function private.is_valid_timezone(text) from public, anon, authenticated, service_role;

-- ===== profiles ===========================================================================================
create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text not null default 'New member' check (char_length(display_name) between 1 and 50),
  avatar_path text check (avatar_path is null or char_length(avatar_path) <= 300),
  timezone text not null default 'UTC',
  timezone_changed_at timestamptz,
  deletion_requested_at timestamptz,
  created_at timestamptz not null default now()
);

create function private.profiles_validate() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if not private.is_valid_timezone(new.timezone) then
    raise exception 'invalid timezone' using errcode = '22023';
  end if;
  return new;
end $$;
revoke all on function private.profiles_validate() from public, anon, authenticated, service_role;

create trigger profiles_validate before insert or update of timezone on public.profiles
  for each row execute function private.profiles_validate();

alter table public.profiles enable row level security;
revoke all on table public.profiles from public, anon, authenticated, service_role;
grant select on table public.profiles to authenticated;
grant update (display_name) on table public.profiles to authenticated;
create policy profiles_self_read on public.profiles for select to authenticated
  using (id = (select auth.uid()));
create policy profiles_self_update on public.profiles for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

-- ===== timezone_changes: server-side audit (cooldown logic arrives with set_timezone) ====================
create table public.timezone_changes (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles (id) on delete cascade,
  old_tz text not null,
  new_tz text not null,
  changed_at timestamptz not null default now()
);
create index timezone_changes_user_idx on public.timezone_changes (user_id, changed_at desc);
alter table public.timezone_changes enable row level security;
revoke all on table public.timezone_changes from public, anon, authenticated, service_role;

-- ===== notification_prefs =================================================================================
create table public.notification_prefs (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  capture_reminders_enabled boolean not null default true,
  highlight_ready_enabled boolean not null default true,
  quiet_hours_start time,   -- semantics unresolved (Phase 6): stored, never client-writable yet
  quiet_hours_end time,
  check ((quiet_hours_start is null) = (quiet_hours_end is null))
);
alter table public.notification_prefs enable row level security;
revoke all on table public.notification_prefs from public, anon, authenticated, service_role;
grant select on table public.notification_prefs to authenticated;
grant update (capture_reminders_enabled, highlight_ready_enabled) on table public.notification_prefs to authenticated;
create policy notification_prefs_owner_read on public.notification_prefs for select to authenticated
  using (user_id = (select auth.uid()));
create policy notification_prefs_owner_update on public.notification_prefs for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- ===== push_tokens: server-only until the Phase 6 registration RPC (a token can move between accounts) ===
create table public.push_tokens (
  token text primary key check (char_length(token) between 10 and 512),
  user_id uuid not null references public.profiles (id) on delete cascade,
  platform text not null check (platform in ('ios', 'android')),
  updated_at timestamptz not null default now()
);
create index push_tokens_user_idx on public.push_tokens (user_id);
alter table public.push_tokens enable row level security;
revoke all on table public.push_tokens from public, anon, authenticated, service_role;

-- ===== profile creation on sign-up ========================================================================
-- Runs as postgres inside the auth.users insert. Never fails sign-up: bad metadata falls back to defaults.
create function private.handle_new_user() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_name text := nullif(pg_catalog.left(pg_catalog.btrim(coalesce(new.raw_user_meta_data ->> 'display_name', '')), 50), '');
  v_tz text := new.raw_user_meta_data ->> 'timezone';
begin
  insert into public.profiles (id, display_name, timezone)
  values (new.id, coalesce(v_name, 'New member'),
          case when private.is_valid_timezone(v_tz) then v_tz else 'UTC' end);
  insert into public.notification_prefs (user_id) values (new.id);
  return new;
end $$;
revoke all on function private.handle_new_user() from public, anon, authenticated, service_role;

create trigger on_auth_user_created after insert on auth.users
  for each row execute function private.handle_new_user();
