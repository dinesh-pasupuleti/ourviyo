-- Migration 32 (release): controls for a publicly downloadable, invite-only app.
--   * Demo accounts (app-store review): one may sign in with a password until a set time; its sample friends never can.
--     login_until = null switches it off (refreshes included, so an open session ends within one token lifetime).
--   * Demo and real accounts can never share a circle.
--   * Registration mode and account cap; total and per-account photo storage caps. All are app_config columns.
--   * A highlight notification is not sent when everything in the story is hidden from the recipient.
set local role postgres;

alter table public.app_config
  add column registration_mode text not null default 'invite' check (registration_mode in ('invite', 'closed')),
  add column max_accounts integer not null default 50 check (max_accounts >= 0),
  add column storage_total_limit_mb integer not null default 900 check (storage_total_limit_mb >= 0),
  add column storage_user_limit_mb integer not null default 100 check (storage_user_limit_mb >= 0);

create table private.demo_accounts (
  user_id uuid primary key references auth.users (id) on delete cascade,
  login_until timestamptz
);
alter table private.demo_accounts enable row level security;
revoke all on table private.demo_accounts from public, anon, authenticated, service_role;

create function private.is_demo_account(p_uid uuid) returns boolean
language sql stable security definer set search_path = ''
as $$ select exists (select 1 from private.demo_accounts d where d.user_id = p_uid) $$;

-- ===== sign-in ==============================================================================================================
-- Still refuses every password session (account pre-hijacking), except for a demo account that is switched on. Password
-- guessing is limited by Auth's own per-address rate limits and by the generated 24-character password.
create or replace function private.custom_access_token_hook(event jsonb) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_uid uuid;
  v_until timestamptz;
  v_demo boolean := false;
begin
  -- never fail on the shape of the event: only a well-formed id is looked up
  if event ->> 'user_id' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    v_uid := (event ->> 'user_id')::uuid;
    select d.login_until into v_until from private.demo_accounts d where d.user_id = v_uid;
    v_demo := found;
  end if;
  if v_demo then
    if v_until is null or v_until <= pg_catalog.clock_timestamp() then
      return pg_catalog.jsonb_build_object('error', pg_catalog.jsonb_build_object('http_code', 403, 'message', 'This sample account is switched off.'));
    end if;
    return event;
  end if;
  if event ->> 'authentication_method' = 'password' then
    return pg_catalog.jsonb_build_object('error', pg_catalog.jsonb_build_object('http_code', 403, 'message', 'Password sign-in is disabled. Use an email code.'));
  end if;
  return event;
end $$;

-- ===== demo and real accounts never meet =====================================================================================
create function private.circle_memberships_keep_demo_apart() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if private.is_demo_account(new.user_id) <> private.is_demo_account((select c.owner_id from public.circles c where c.id = new.circle_id)) then
    raise exception 'not_available' using errcode = 'P0002';
  end if;
  return new;
end $$;
create trigger circle_memberships_keep_demo_apart before insert on public.circle_memberships
  for each row execute function private.circle_memberships_keep_demo_apart();

-- ===== registration =========================================================================================================
create or replace function private.before_user_created_hook(event jsonb) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_email text := pg_catalog.lower(pg_catalog.btrim(event -> 'user' ->> 'email'));
  v_mode text;
  v_max integer;
  v_refusal text;
begin
  select c.registration_mode, c.max_accounts into v_mode, v_max from public.app_config c;
  if not found or v_mode = 'closed' then
    v_refusal := 'signup_closed';
  elsif v_mode = 'invite' and (v_email is null or not exists (select 1 from public.signup_allowlist a
                                 where a.email_sha256 = pg_catalog.sha256(pg_catalog.convert_to(v_email, 'UTF8')))) then
    v_refusal := 'signup_not_allowed';
  elsif (select pg_catalog.count(*) from auth.users u where not private.is_demo_account(u.id)) >= v_max then
    v_refusal := 'signup_full';
  end if;
  if v_refusal is null then return '{}'::jsonb; end if;
  return pg_catalog.jsonb_build_object('error', pg_catalog.jsonb_build_object('http_code', 403, 'message', v_refusal));
end $$;

-- ===== storage caps =========================================================================================================
-- Checked when an upload is requested. A request already in flight can overshoot by its own two files (at most 1 MiB each).
create function private.daily_posts_enforce_storage() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare v_total_mb integer; v_user_mb integer;
begin
  select c.storage_total_limit_mb, c.storage_user_limit_mb into v_total_mb, v_user_mb from public.app_config c;
  if (select coalesce(pg_catalog.sum((o.metadata ->> 'size')::bigint), 0) from storage.objects o where o.bucket_id = 'photos')
       >= v_total_mb::bigint * 1048576 then
    raise exception 'storage_full' using errcode = 'P0001';
  end if;
  if (select coalesce(pg_catalog.sum((o.metadata ->> 'size')::bigint), 0)
        from public.daily_posts d
        cross join lateral (values (d.display_path), (d.thumb_path)) p (path)
        join storage.objects o on o.bucket_id = 'photos' and o.name = p.path
       where d.user_id = new.user_id) >= v_user_mb::bigint * 1048576 then
    raise exception 'user_storage_full' using errcode = 'P0001';
  end if;
  return new;
end $$;
create trigger daily_posts_enforce_storage before insert on public.daily_posts
  for each row when (new.status = 'pending') execute function private.daily_posts_enforce_storage();

-- ===== no highlight push for a story the recipient would see nothing of ======================================================
create function private.reveals_skip_fully_hidden() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if not exists (select 1 from private.story_visible_posts(new.story_id) y where not private.hidden_from(new.user_id, y.user_id, y.post_id)) then
    new.notify_status := 'skipped';
    new.notify_skip_reason := 'all_hidden';
    new.notify_claim_id := null;
    new.notify_claimed_at := null;
  end if;
  return new;
end $$;
create trigger reveals_skip_fully_hidden before update on public.story_member_reveals
  for each row when (old.notify_status = 'pending' and new.notify_status = 'claimed')
  execute function private.reveals_skip_fully_hidden();

-- ===== grants (after every create: the default-deny trigger resets them) =====================================================
revoke all on function private.is_demo_account(uuid), private.custom_access_token_hook(jsonb), private.before_user_created_hook(jsonb),
  private.circle_memberships_keep_demo_apart(), private.daily_posts_enforce_storage(), private.reveals_skip_fully_hidden()
  from public, anon, authenticated, service_role;
grant execute on function private.custom_access_token_hook(jsonb), private.before_user_created_hook(jsonb) to supabase_auth_admin;
