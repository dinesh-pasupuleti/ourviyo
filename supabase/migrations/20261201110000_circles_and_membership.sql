-- Migration 3 of 7 (Phase 1C): circles_and_membership.
-- Circles, membership periods (Option B), photo-limit schedule, hashed invites, invite attempts, and the RPCs
-- create_circle / create_invite / revoke_invite / redeem_invite / leave_circle / remove_member /
-- transfer_ownership / set_photo_limit / cancel_pending_limit.
--
-- RPC ACCESSIBILITY DESIGN (reviewed before implementation; docs/ARCHITECTURE.md section 6):
--   * Logic lives in `private` as SECURITY DEFINER functions (owner postgres, empty search_path, caller identity
--     only from auth.uid(), never a caller-supplied user for authorization).
--   * PostgREST exposes only `public`, so each client RPC is a thin SECURITY INVOKER wrapper in `public`.
--   * An invoker wrapper can call a private function only if `authenticated` has USAGE on schema `private` and
--     EXECUTE on that exact function. Both are granted here, narrowly: `private` is NOT exposed through the Data
--     API, authenticated gets no table privilege and no CREATE there, and only the functions named below are
--     executable. This is audited by 020 (function allow-list) and 030 (schema usage allow-list); 040 no longer
--     treats `private` reachability as "none" (it still pins cron, net and vault).
--   * RLS helper predicates (is_circle_member/is_circle_owner) are definer functions for the same reason
--     (they avoid policy recursion on circle_memberships).
--
-- LOCK ORDER (docs/ARCHITECTURE.md section 9): user (profile row) -> circle row. Circle caps are counted under
-- both locks, so concurrent joins and creations cannot exceed 20 members or 5 circles.
-- private.ensure_frozen(circle) is a no-op placeholder here and is REPLACED in migration 4 (story_cycle) with
-- the real freeze; every RPC below already calls it at the documented point (after the circle lock).
-- [Default] invite parameters (not owner-approved): ttl 168 h (1..720), max uses 10 (1..member cap),
-- 5 failed redemptions per 10 minutes per user.
set local role postgres;

-- ===== tables ===============================================================================================
create table public.circles (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 60),
  owner_id uuid not null references public.profiles (id) on delete restrict,
  current_photo_limit smallint not null check (current_photo_limit in (1, 4, 6)),
  frozen_through_date date,
  created_at timestamptz not null default now(),
  deleted_at timestamptz
);
create index circles_owner_idx on public.circles (owner_id);

create table public.circle_memberships (
  id bigint generated always as identity primary key,
  circle_id uuid not null references public.circles (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  role text not null check (role in ('owner', 'member')),
  joined_at timestamptz not null default clock_timestamp(),
  first_eligible_date date not null,
  left_at timestamptz,
  left_reason text check (left_reason in ('left', 'removed')),
  check ((left_at is null) = (left_reason is null)),
  check (role = 'member' or left_reason is null or left_reason = 'left')
);
-- one open period per user and circle; exactly one open owner period per circle
create unique index circle_memberships_open_idx on public.circle_memberships (circle_id, user_id) where left_at is null;
create unique index circle_memberships_open_owner_idx on public.circle_memberships (circle_id) where left_at is null and role = 'owner';
create index circle_memberships_user_open_idx on public.circle_memberships (user_id) where left_at is null;

create table public.circle_photo_limits (
  circle_id uuid not null references public.circles (id) on delete cascade,
  effective_from_date date not null,
  photo_limit smallint not null check (photo_limit in (1, 4, 6)),
  set_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (circle_id, effective_from_date)
);

create table public.circle_invites (
  id uuid primary key default gen_random_uuid(),
  circle_id uuid not null references public.circles (id) on delete cascade,
  secret_hash bytea not null unique,                      -- sha256 of the normalized code; the code is never stored
  created_by uuid references public.profiles (id) on delete set null,
  expires_at timestamptz not null,
  max_uses smallint not null check (max_uses >= 1),
  used_count smallint not null default 0 check (used_count >= 0 and used_count <= max_uses),
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);
create index circle_invites_circle_idx on public.circle_invites (circle_id);

create table public.invite_attempts (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles (id) on delete cascade,
  attempted_at timestamptz not null default clock_timestamp(),
  succeeded boolean not null
);
create index invite_attempts_user_idx on public.invite_attempts (user_id, attempted_at desc);

-- ===== RLS and grants (default deny; clients read only, all writes through RPCs) ==========================
alter table public.circles enable row level security;
alter table public.circle_memberships enable row level security;
alter table public.circle_photo_limits enable row level security;
alter table public.circle_invites enable row level security;
alter table public.invite_attempts enable row level security;
revoke all on table public.circles, public.circle_memberships, public.circle_photo_limits,
  public.circle_invites, public.invite_attempts from public, anon, authenticated, service_role;
revoke all on sequence public.circle_memberships_id_seq, public.invite_attempts_id_seq from public, anon, authenticated, service_role;

grant select on table public.circles, public.circle_memberships, public.circle_photo_limits to authenticated;
-- the hash is never needed by a client
grant select (id, circle_id, created_by, expires_at, max_uses, used_count, revoked_at, created_at)
  on table public.circle_invites to authenticated;

-- ===== private helpers =====================================================================================
-- Placeholder, replaced in migration 4: freezes due story dates under the circle lock. Returns the frozen date.
create function private.ensure_frozen(p_circle uuid) returns date
language plpgsql security definer set search_path = ''
as $$
begin
  return (select c.frozen_through_date from public.circles c where c.id = p_circle);
end $$;

-- Next date that is not frozen yet: where a joiner's first_eligible_date and a limit change start.
create function private.next_unfrozen_date(p_circle uuid) returns date
language sql stable security invoker set search_path = ''
as $$ select c.frozen_through_date + 1 from public.circles c where c.id = p_circle $$;

-- Photo limit in force for a story date: latest row with effective_from_date <= date.
create function private.photo_limit_for(p_circle uuid, p_date date) returns smallint
language sql stable security invoker set search_path = ''
as $$ select l.photo_limit from public.circle_photo_limits l
       where l.circle_id = p_circle and l.effective_from_date <= p_date
       order by l.effective_from_date desc limit 1 $$;

create function private.count_user_circles(p_user uuid) returns integer
language sql stable security invoker set search_path = ''
as $$ select count(*)::integer from public.circle_memberships m join public.circles c on c.id = m.circle_id
       where m.user_id = p_user and m.left_at is null and c.deleted_at is null $$;

-- Locks the caller's profile row (lock order step 1) and refuses accounts that do not exist or have requested deletion.
create function private.lock_active_user(p_uid uuid) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform 1 from public.profiles p where p.id = p_uid and p.deletion_requested_at is null for update;
  if not found then raise exception 'not_authorized' using errcode = '42501'; end if;
end $$;

create function private.normalize_invite_code(p_code text) returns text
language sql immutable set search_path = ''
as $$ select pg_catalog.upper(pg_catalog.regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9]', '', 'g')) $$;

-- RLS predicates about the caller (auth.uid()); definer so policies on circle_memberships do not recurse.
create function private.is_circle_member(p_circle uuid) returns boolean
language sql stable security definer set search_path = ''
as $$ select exists (select 1 from public.circle_memberships m join public.circles c on c.id = m.circle_id
                      where m.circle_id = p_circle and m.user_id = (select auth.uid())
                        and m.left_at is null and c.deleted_at is null) $$;

create function private.is_circle_owner(p_circle uuid) returns boolean
language sql stable security definer set search_path = ''
as $$ select exists (select 1 from public.circle_memberships m join public.circles c on c.id = m.circle_id
                      where m.circle_id = p_circle and m.user_id = (select auth.uid())
                        and m.left_at is null and m.role = 'owner' and c.deleted_at is null) $$;

create policy circles_member_read on public.circles for select to authenticated
  using ((select private.is_circle_member(id)));
create policy memberships_read on public.circle_memberships for select to authenticated
  using (user_id = (select auth.uid()) or (left_at is null and (select private.is_circle_member(circle_id))));
create policy photo_limits_member_read on public.circle_photo_limits for select to authenticated
  using ((select private.is_circle_member(circle_id)));
create policy invites_owner_read on public.circle_invites for select to authenticated
  using ((select private.is_circle_owner(circle_id)));

-- ===== RPC implementations (private, security definer) =====================================================
create function private.api_create_circle(p_name text, p_photo_limit smallint default null) returns uuid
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
  select * into v_cfg from public.app_config;
  if not found then raise exception 'config_missing' using errcode = 'P0001'; end if;
  if pg_catalog.char_length(v_name) not between 1 and 60 then raise exception 'invalid_name' using errcode = '22023'; end if;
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
  return v_circle;
end $$;

create function private.api_create_invite(p_circle uuid, p_ttl_hours integer default 168, p_max_uses integer default 10)
returns text
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '15s'
as $$
declare
  v_uid uuid := (select auth.uid());
  v_cfg public.app_config%rowtype;
  v_code text;
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  perform private.lock_active_user(v_uid);                                       -- 1. user lock
  select * into v_cfg from public.app_config;
  if not found then raise exception 'config_missing' using errcode = 'P0001'; end if;
  if p_ttl_hours is null or p_ttl_hours not between 1 and 720 then raise exception 'invalid_ttl' using errcode = '22023'; end if;
  if p_max_uses is null or p_max_uses not between 1 and v_cfg.max_circle_members then raise exception 'invalid_max_uses' using errcode = '22023'; end if;
  perform 1 from public.circles c where c.id = p_circle and c.deleted_at is null for share;   -- serializes with transfer
  if not found or not private.is_circle_owner(p_circle) then raise exception 'not_authorized' using errcode = '42501'; end if;
  -- 80 random bits; the plaintext is returned once and only its hash is stored
  v_code := pg_catalog.upper(pg_catalog.substr(pg_catalog.replace(gen_random_uuid()::text, '-', ''), 1, 12)
                             || pg_catalog.substr(pg_catalog.replace(gen_random_uuid()::text, '-', ''), 1, 8));
  insert into public.circle_invites (circle_id, secret_hash, created_by, expires_at, max_uses)
    values (p_circle, pg_catalog.sha256(pg_catalog.convert_to(v_code, 'UTF8')), v_uid,
            pg_catalog.clock_timestamp() + pg_catalog.make_interval(hours => p_ttl_hours), p_max_uses);
  return v_code;
end $$;

create function private.api_revoke_invite(p_invite uuid) returns void
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '15s'
as $$
declare v_uid uuid := (select auth.uid()); v_n integer;
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  perform private.lock_active_user(v_uid);
  update public.circle_invites i set revoked_at = pg_catalog.clock_timestamp()
   where i.id = p_invite and i.revoked_at is null and private.is_circle_owner(i.circle_id);
  get diagnostics v_n = row_count;
  if v_n = 0 then raise exception 'not_authorized' using errcode = '42501'; end if;
end $$;

-- Returns a status instead of raising on user-level failures, so failed attempts are committed (rate limit).
create function private.api_redeem_invite(p_code text) returns table (status text, circle_id uuid)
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

create function private.api_leave_circle(p_circle uuid) returns void
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '15s'
as $$
declare v_uid uuid := (select auth.uid()); v_member public.circle_memberships%rowtype; v_c uuid;
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  perform private.lock_active_user(v_uid);                                       -- 1. user lock
  select c.id into v_c from public.circles c where c.id = p_circle and c.deleted_at is null for update;   -- 2. circle lock
  if v_c is null then raise exception 'not_authorized' using errcode = '42501'; end if;
  perform private.ensure_frozen(p_circle);
  select * into v_member from public.circle_memberships m
   where m.circle_id = p_circle and m.user_id = v_uid and m.left_at is null for update;
  if not found then raise exception 'not_authorized' using errcode = '42501'; end if;
  if v_member.role = 'owner' then raise exception 'owner_must_transfer_or_delete' using errcode = 'P0001'; end if;
  update public.circle_memberships m set left_at = pg_catalog.clock_timestamp(), left_reason = 'left' where m.id = v_member.id;
end $$;

create function private.api_remove_member(p_circle uuid, p_user uuid) returns void
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '15s'
as $$
declare v_uid uuid := (select auth.uid()); v_c uuid; v_target public.circle_memberships%rowtype;
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  perform private.lock_active_user(v_uid);                                       -- 1. user lock
  select c.id into v_c from public.circles c where c.id = p_circle and c.deleted_at is null for update;   -- 2. circle lock
  if v_c is null or not private.is_circle_owner(p_circle) then raise exception 'not_authorized' using errcode = '42501'; end if;
  perform private.ensure_frozen(p_circle);
  select * into v_target from public.circle_memberships m
   where m.circle_id = p_circle and m.user_id = p_user and m.left_at is null and m.role = 'member' for update;
  if not found then raise exception 'not_found' using errcode = 'P0002'; end if;
  update public.circle_memberships m set left_at = pg_catalog.clock_timestamp(), left_reason = 'removed' where m.id = v_target.id;
end $$;

create function private.api_transfer_ownership(p_circle uuid, p_new_owner uuid) returns void
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '15s'
as $$
declare v_uid uuid := (select auth.uid()); v_c uuid; v_target bigint;
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if p_new_owner = v_uid then raise exception 'invalid_target' using errcode = '22023'; end if;
  perform 1 from public.profiles p where p.id in (v_uid, p_new_owner) order by p.id for update;   -- 1. user locks, ascending id
  if (select count(*) from public.profiles p where p.id in (v_uid, p_new_owner) and p.deletion_requested_at is null) <> 2 then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  select c.id into v_c from public.circles c where c.id = p_circle and c.deleted_at is null for update;   -- 2. circle lock
  if v_c is null or not private.is_circle_owner(p_circle) then raise exception 'not_authorized' using errcode = '42501'; end if;
  perform private.ensure_frozen(p_circle);
  select m.id into v_target from public.circle_memberships m
   where m.circle_id = p_circle and m.user_id = p_new_owner and m.left_at is null and m.role = 'member' for update;
  if v_target is null then raise exception 'not_found' using errcode = 'P0002'; end if;
  update public.circle_memberships m set role = 'member' where m.circle_id = p_circle and m.user_id = v_uid and m.left_at is null;
  update public.circle_memberships m set role = 'owner' where m.id = v_target;
  update public.circles c set owner_id = p_new_owner where c.id = p_circle;
end $$;

-- Takes effect from the next unfrozen date; replaces a pending (not yet effective) change.
create function private.api_set_photo_limit(p_circle uuid, p_limit smallint) returns date
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '15s'
as $$
declare v_uid uuid := (select auth.uid()); v_cfg public.app_config%rowtype; v_c uuid; v_date date;
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  select * into v_cfg from public.app_config;
  if not found then raise exception 'config_missing' using errcode = 'P0001'; end if;
  if p_limit is null or not (v_cfg.photo_limit_options @> array[p_limit]) then
    raise exception 'invalid_photo_limit' using errcode = '22023';
  end if;
  perform private.lock_active_user(v_uid);                                       -- 1. user lock
  select c.id into v_c from public.circles c where c.id = p_circle and c.deleted_at is null for update;   -- 2. circle lock
  if v_c is null or not private.is_circle_owner(p_circle) then raise exception 'not_authorized' using errcode = '42501'; end if;
  perform private.ensure_frozen(p_circle);
  v_date := private.next_unfrozen_date(p_circle);
  insert into public.circle_photo_limits (circle_id, effective_from_date, photo_limit, set_by)
    values (p_circle, v_date, p_limit, v_uid)
  on conflict (circle_id, effective_from_date)
    do update set photo_limit = excluded.photo_limit, set_by = excluded.set_by, created_at = pg_catalog.now();
  return v_date;
end $$;

create function private.api_cancel_pending_limit(p_circle uuid) returns integer
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '15s'
as $$
declare v_uid uuid := (select auth.uid()); v_c uuid; v_n integer;
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  perform private.lock_active_user(v_uid);                                       -- 1. user lock
  select c.id into v_c from public.circles c where c.id = p_circle and c.deleted_at is null for update;   -- 2. circle lock
  if v_c is null or not private.is_circle_owner(p_circle) then raise exception 'not_authorized' using errcode = '42501'; end if;
  perform private.ensure_frozen(p_circle);
  delete from public.circle_photo_limits l
   where l.circle_id = p_circle
     and l.effective_from_date > (select c.frozen_through_date from public.circles c where c.id = p_circle);
  get diagnostics v_n = row_count;
  return v_n;
end $$;

-- ===== public RPC wrappers (security invoker; PostgREST exposes only these) ================================
create function public.create_circle(p_name text, p_photo_limit smallint default null) returns uuid
language sql security invoker set search_path = ''
as $$ select private.api_create_circle(p_name, p_photo_limit) $$;
create function public.create_invite(p_circle uuid, p_ttl_hours integer default 168, p_max_uses integer default 10) returns text
language sql security invoker set search_path = ''
as $$ select private.api_create_invite(p_circle, p_ttl_hours, p_max_uses) $$;
create function public.revoke_invite(p_invite uuid) returns void
language sql security invoker set search_path = ''
as $$ select private.api_revoke_invite(p_invite) $$;
create function public.redeem_invite(p_code text) returns table (status text, circle_id uuid)
language sql security invoker set search_path = ''
as $$ select r.status, r.circle_id from private.api_redeem_invite(p_code) r $$;
create function public.leave_circle(p_circle uuid) returns void
language sql security invoker set search_path = ''
as $$ select private.api_leave_circle(p_circle) $$;
create function public.remove_member(p_circle uuid, p_user uuid) returns void
language sql security invoker set search_path = ''
as $$ select private.api_remove_member(p_circle, p_user) $$;
create function public.transfer_ownership(p_circle uuid, p_new_owner uuid) returns void
language sql security invoker set search_path = ''
as $$ select private.api_transfer_ownership(p_circle, p_new_owner) $$;
create function public.set_photo_limit(p_circle uuid, p_limit smallint) returns date
language sql security invoker set search_path = ''
as $$ select private.api_set_photo_limit(p_circle, p_limit) $$;
create function public.cancel_pending_limit(p_circle uuid) returns integer
language sql security invoker set search_path = ''
as $$ select private.api_cancel_pending_limit(p_circle) $$;

-- ===== function grants: revoke everything, then grant exactly the intended roles ============================
revoke all on function
  private.ensure_frozen(uuid), private.next_unfrozen_date(uuid), private.photo_limit_for(uuid, date),
  private.count_user_circles(uuid), private.normalize_invite_code(text), private.lock_active_user(uuid),
  private.is_circle_member(uuid), private.is_circle_owner(uuid),
  private.api_create_circle(text, smallint), private.api_create_invite(uuid, integer, integer),
  private.api_revoke_invite(uuid), private.api_redeem_invite(text), private.api_leave_circle(uuid),
  private.api_remove_member(uuid, uuid), private.api_transfer_ownership(uuid, uuid),
  private.api_set_photo_limit(uuid, smallint), private.api_cancel_pending_limit(uuid),
  public.create_circle(text, smallint), public.create_invite(uuid, integer, integer), public.revoke_invite(uuid),
  public.redeem_invite(text), public.leave_circle(uuid), public.remove_member(uuid, uuid),
  public.transfer_ownership(uuid, uuid), public.set_photo_limit(uuid, smallint), public.cancel_pending_limit(uuid)
  from public, anon, authenticated, service_role;

grant usage on schema private to authenticated;
grant execute on function
  private.is_circle_member(uuid), private.is_circle_owner(uuid),
  private.api_create_circle(text, smallint), private.api_create_invite(uuid, integer, integer),
  private.api_revoke_invite(uuid), private.api_redeem_invite(text), private.api_leave_circle(uuid),
  private.api_remove_member(uuid, uuid), private.api_transfer_ownership(uuid, uuid),
  private.api_set_photo_limit(uuid, smallint), private.api_cancel_pending_limit(uuid)
  to authenticated;
grant execute on function
  public.create_circle(text, smallint), public.create_invite(uuid, integer, integer), public.revoke_invite(uuid),
  public.redeem_invite(text), public.leave_circle(uuid), public.remove_member(uuid, uuid),
  public.transfer_ownership(uuid, uuid), public.set_photo_limit(uuid, smallint), public.cancel_pending_limit(uuid)
  to authenticated;
