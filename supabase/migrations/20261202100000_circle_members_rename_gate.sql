-- Migration 10 (Phase 3, stage 3B): restricted member list, owner-only rename, onboarding / 18+ gate on circle entry.
-- Approved 2026-12-02 (members see display name, avatar path, role, current-period join date; never email, time zone,
-- preferences or auth data). Same architecture as before: logic in `private` (security definer, empty search_path,
-- caller from auth.uid() only), thin invoker wrappers in `public`, explicit grants, lock order user -> circle.
--   * get_circle_members: current members only; strangers, former and removed members, unknown ids and deleted circles all
--     get the SAME empty answer (no enumeration); members whose account deletion was requested are not listed.
--   * rename_circle: owner only; same name rules as display names (1-60, no control or bidirectional-override chars).
--   * create_circle and redeem_invite now require profiles.onboarded_at (the 18+ declaration is database-enforced).
--     (replaces the deployed bodies of private.api_create_circle and private.api_redeem_invite; grants re-applied)
set local role postgres;

alter table public.circles
  add constraint circles_name_safe check (pg_catalog.btrim(name) <> '' and name !~ '[[:cntrl:]\u0080-\u009F\u061C\u200B-\u200F\u2028\u2029\u202A-\u202E\u2066-\u2069\uFEFF]');

-- Display names: the migration-8 constraint is replaced by the stronger character rule (C1 controls, Arabic letter mark,
-- line and paragraph separators and the zero-width no-break space are now refused too). Existing data was checked first.
alter table public.profiles drop constraint profiles_display_name_safe;
alter table public.profiles
  add constraint profiles_display_name_safe check (pg_catalog.btrim(display_name) <> '' and display_name !~ '[[:cntrl:]\u0080-\u009F\u061C\u200B-\u200F\u2028\u2029\u202A-\u202E\u2066-\u2069\uFEFF]');

-- A member whose account deletion was requested must not stay visible to co-members through the table policy either.
create function private.account_is_active(p_user uuid) returns boolean
language sql stable security definer set search_path = ''
as $$ select exists (select 1 from public.profiles p where p.id = p_user and p.deletion_requested_at is null) $$;
revoke all on function private.account_is_active(uuid) from public, anon, authenticated, service_role;
grant execute on function private.account_is_active(uuid) to authenticated;
drop policy memberships_read on public.circle_memberships;
create policy memberships_read on public.circle_memberships for select to authenticated
  using (user_id = (select auth.uid())
         or (left_at is null and (select private.is_circle_member(circle_id)) and (select private.account_is_active(user_id))));

-- ===== member list ====================================================================================================
create function private.get_circle_members_core(p_uid uuid, p_circle uuid)
returns table (user_id uuid, display_name text, avatar_path text, role text, joined_at timestamptz)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if not exists (select 1 from public.circle_memberships m
                   join public.circles c on c.id = m.circle_id and c.deleted_at is null
                   join public.profiles p on p.id = m.user_id and p.deletion_requested_at is null
                  where m.circle_id = p_circle and m.user_id = p_uid and m.left_at is null) then
    return;   -- identical empty answer for strangers, former members, unknown circles and deleted circles
  end if;
  return query
    select m.user_id, p.display_name, p.avatar_path, m.role, m.joined_at
      from public.circle_memberships m
      join public.profiles p on p.id = m.user_id and p.deletion_requested_at is null
     where m.circle_id = p_circle and m.left_at is null
     order by (m.role = 'owner') desc, m.joined_at, m.id;
end $$;

create function private.api_get_circle_members(p_circle uuid)
returns table (user_id uuid, display_name text, avatar_path text, role text, joined_at timestamptz)
language sql stable security definer set search_path = ''
as $$ select * from private.get_circle_members_core((select auth.uid()), p_circle) $$;
create function public.get_circle_members(p_circle uuid)
returns table (user_id uuid, display_name text, avatar_path text, role text, joined_at timestamptz)
language sql stable security invoker set search_path = ''
as $$ select * from private.api_get_circle_members(p_circle) $$;

-- ===== rename ============================================================================================================
create function private.rename_circle_core(p_uid uuid, p_circle uuid, p_name text) returns void
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '15s'
as $$
declare v_name text := pg_catalog.btrim(coalesce(p_name, ''));
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  perform private.lock_active_user(p_uid);                                              -- 1. user
  perform 1 from public.circles c where c.id = p_circle and c.deleted_at is null for update;   -- 2. circle
  if not found or not exists (select 1 from public.circle_memberships m where m.circle_id = p_circle and m.user_id = p_uid
                                  and m.role = 'owner' and m.left_at is null) then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  if pg_catalog.char_length(v_name) not between 1 and 60 or v_name ~ '[[:cntrl:]\u0080-\u009F\u061C\u200B-\u200F\u2028\u2029\u202A-\u202E\u2066-\u2069\uFEFF]' then
    raise exception 'invalid_name' using errcode = '22023';
  end if;
  update public.circles c set name = v_name where c.id = p_circle;
end $$;
create function private.api_rename_circle(p_circle uuid, p_name text) returns void
language sql security definer set search_path = ''
as $$ select private.rename_circle_core((select auth.uid()), p_circle, p_name) $$;
create function public.rename_circle(p_circle uuid, p_name text) returns void
language sql security invoker set search_path = ''
as $$ select private.api_rename_circle(p_circle, p_name) $$;

-- ===== onboarding gate: replaced bodies ===========================================================================
create or replace function private.api_create_circle(p_name text, p_photo_limit smallint default null) returns uuid
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '15s'
as $$
declare
  v_uid uuid := (select auth.uid());
  v_profile public.profiles%rowtype;
  v_cfg public.app_config%rowtype;
  v_name text := pg_catalog.btrim(coalesce(p_name, ''));
  v_limit smallint;
  v_today date;
  v_circle uuid;
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  select * into v_profile from public.profiles where id = v_uid for update;        -- 1. user lock
  if not found or v_profile.deletion_requested_at is not null then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  if v_profile.onboarded_at is null then raise exception 'not_onboarded' using errcode = 'P0001'; end if;   -- 18+ declared and profile complete
  select * into v_cfg from public.app_config;
  if not found then raise exception 'config_missing' using errcode = 'P0001'; end if;
  if pg_catalog.char_length(v_name) not between 1 and 60 or v_name ~ '[[:cntrl:]\u0080-\u009F\u061C\u200B-\u200F\u2028\u2029\u202A-\u202E\u2066-\u2069\uFEFF]' then raise exception 'invalid_name' using errcode = '22023'; end if;
  v_limit := coalesce(p_photo_limit, v_cfg.default_photo_limit);
  if not (v_cfg.photo_limit_options @> array[v_limit]) then raise exception 'invalid_photo_limit' using errcode = '22023'; end if;
  if private.count_user_circles(v_uid) >= v_cfg.max_circles_per_user then
    raise exception 'circle_limit_reached' using errcode = 'P0001';
  end if;

  v_today := private.local_date_now(v_profile.timezone);   -- a new circle freezes the creator's current local date
  insert into public.circles (name, owner_id, current_photo_limit, frozen_through_date)
    values (v_name, v_uid, v_limit, v_today) returning id into v_circle;       -- 2. circle row (new, unshared)
  insert into public.circle_photo_limits (circle_id, effective_from_date, photo_limit, set_by)
    values (v_circle, v_today, v_limit, v_uid);
  insert into public.circle_memberships (circle_id, user_id, role, first_eligible_date)
    values (v_circle, v_uid, 'owner', v_today);
  -- freeze the creation date at once (story, windows, reveals, reminders)
  perform private.freeze_date(v_circle, v_today, pg_catalog.clock_timestamp());
  return v_circle;
end $$;

create or replace function private.api_redeem_invite(p_code text) returns table (status text, circle_id uuid)
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '15s'
as $$
declare
  v_uid uuid := (select auth.uid());
  v_profile public.profiles%rowtype;
  v_cfg public.app_config%rowtype;
  v_norm text := private.normalize_invite_code(p_code);
  v_invite public.circle_invites%rowtype;
  v_circle public.circles%rowtype;
  v_used uuid;
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  select * into v_profile from public.profiles where id = v_uid for update;        -- 1. user lock (serializes this user)
  if not found or v_profile.deletion_requested_at is not null then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  if v_profile.onboarded_at is null then raise exception 'not_onboarded' using errcode = 'P0001'; end if;   -- 18+ declared and profile complete
  select * into v_cfg from public.app_config;
  if not found then raise exception 'config_missing' using errcode = 'P0001'; end if;

  if (select count(*) from public.invite_attempts a
       where a.user_id = v_uid and not a.succeeded and a.attempted_at > pg_catalog.clock_timestamp() - interval '10 minutes') >= 5 then
    return query select 'rate_limited'::text, null::uuid; return;
  end if;

  if pg_catalog.char_length(v_norm) = 20 then
    select * into v_invite from public.circle_invites i
     where i.secret_hash = pg_catalog.sha256(pg_catalog.convert_to(v_norm, 'UTF8'));
  end if;
  if v_invite.id is not null and (v_invite.revoked_at is not null or v_invite.used_count >= v_invite.max_uses
                                  or v_invite.expires_at <= pg_catalog.clock_timestamp()) then
    v_invite.id := null;                      -- dead code: same answer as an unknown code, no circle lock, no freeze
  end if;
  if v_invite.id is not null then
    select * into v_circle from public.circles c where c.id = v_invite.circle_id and c.deleted_at is null for update;  -- 2. circle lock
  end if;
  if v_invite.id is null or v_circle.id is null then
    insert into public.invite_attempts (user_id, succeeded) values (v_uid, false);
    return query select 'invalid'::text, null::uuid; return;
  end if;

  -- a removed member cannot come back with an invite issued before their removal
  if exists (select 1 from public.circle_memberships m where m.circle_id = v_circle.id and m.user_id = v_uid
              and m.left_reason = 'removed' and m.left_at > v_invite.created_at) then
    insert into public.invite_attempts (user_id, succeeded) values (v_uid, false);
    return query select 'invalid'::text, null::uuid; return;
  end if;

  perform private.ensure_frozen(v_circle.id);

  if exists (select 1 from public.circle_memberships m where m.circle_id = v_circle.id and m.user_id = v_uid and m.left_at is null) then
    return query select 'already_member'::text, v_circle.id; return;
  end if;
  if private.count_user_circles(v_uid) >= v_cfg.max_circles_per_user then
    return query select 'circle_limit'::text, null::uuid; return;
  end if;
  if (select count(*) from public.circle_memberships m where m.circle_id = v_circle.id and m.left_at is null) >= v_cfg.max_circle_members then
    return query select 'circle_full'::text, null::uuid; return;
  end if;

  -- single conditional update: unused capacity, not revoked, not expired
  update public.circle_invites i set used_count = i.used_count + 1
   where i.id = v_invite.id and i.revoked_at is null and i.used_count < i.max_uses
     and i.expires_at > pg_catalog.clock_timestamp()
  returning i.id into v_used;
  if v_used is null then
    insert into public.invite_attempts (user_id, succeeded) values (v_uid, false);
    return query select 'invalid'::text, null::uuid; return;
  end if;

  insert into public.circle_memberships (circle_id, user_id, role, first_eligible_date)
    values (v_circle.id, v_uid, 'member', private.next_unfrozen_date(v_circle.id));
  insert into public.invite_attempts (user_id, succeeded) values (v_uid, true);
  return query select 'ok'::text, v_circle.id;
end $$;

-- ===== grants =======================================================================================================
revoke all on function
  private.get_circle_members_core(uuid, uuid), private.api_get_circle_members(uuid), public.get_circle_members(uuid),
  private.rename_circle_core(uuid, uuid, text), private.api_rename_circle(uuid, text), public.rename_circle(uuid, text),
  private.api_create_circle(text, smallint), private.api_redeem_invite(text)
  from public, anon, authenticated, service_role;
grant execute on function
  private.api_get_circle_members(uuid), public.get_circle_members(uuid),
  private.api_rename_circle(uuid, text), public.rename_circle(uuid, text),
  private.api_create_circle(text, smallint), private.api_redeem_invite(text)
  to authenticated;
