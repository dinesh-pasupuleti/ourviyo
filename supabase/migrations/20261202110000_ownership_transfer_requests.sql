-- Migration 11 (Phase 3, stage 3B): ownership transfer WITH recipient acceptance. Approved 2026-12-02.
--   request (owner picks a current member) -> pending in-app request -> recipient accepts or declines, owner may cancel.
--   * Ownership changes ONLY on successful acceptance; until then the owner keeps full responsibility and powers.
--   * One active (pending) request per circle (partial unique index); a bounded lifetime (app_config, default 7 days).
--   * Acceptance re-validates under the locks: request pending and unexpired, circle alive, requester STILL the owner,
--     recipient STILL a current member with an active account, requester's account not being deleted.
--   * Pending requests are invalidated by triggers on ANY path that removes the member, deletes the circle, changes the
--     owner, or flags an account for deletion; a stale request can never change ownership.
--   * Outcomes that must persist (expired, stale) are RETURNED by accept_ownership_transfer (an exception would roll the
--     state change back).
--   * The old immediate transfer_ownership RPC is DROPPED (public wrapper and private api), so it cannot bypass consent.
--   * The table has RLS and NO client grants: clients read only through the RPCs below (participants only).
-- Lock order everywhere: user -> circle -> request row.
set local role postgres;

alter table public.app_config
  add column transfer_request_ttl_days smallint not null default 7 check (transfer_request_ttl_days between 1 and 30);

create table public.ownership_transfer_requests (
  id uuid primary key default gen_random_uuid(),
  circle_id uuid not null references public.circles (id) on delete cascade,
  from_user_id uuid not null references public.profiles (id) on delete cascade,
  to_user_id uuid not null references public.profiles (id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'accepted', 'declined', 'cancelled', 'expired', 'invalidated')),
  created_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null,
  resolved_at timestamptz,
  check (from_user_id <> to_user_id),
  check ((status = 'pending') = (resolved_at is null))
);
create unique index ownership_transfer_one_pending_idx on public.ownership_transfer_requests (circle_id) where status = 'pending';
create index ownership_transfer_to_idx on public.ownership_transfer_requests (to_user_id) where status = 'pending';
alter table public.ownership_transfer_requests enable row level security;
revoke all on table public.ownership_transfer_requests from public, anon, authenticated, service_role;

-- the consent bypass goes away
drop function public.transfer_ownership(uuid, uuid);
drop function private.api_transfer_ownership(uuid, uuid);

-- ===== invalidation triggers (stale requests can never act) =====================================================
create function private.transfer_invalidate_on_member_left() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.left_at is not null and old.left_at is null then
    update public.ownership_transfer_requests t set status = 'invalidated', resolved_at = pg_catalog.clock_timestamp()
     where t.circle_id = new.circle_id and t.status = 'pending' and (t.from_user_id = new.user_id or t.to_user_id = new.user_id);
  end if;
  return new;
end $$;
create trigger transfer_invalidate_on_member_left after update of left_at on public.circle_memberships
  for each row execute function private.transfer_invalidate_on_member_left();

create function private.transfer_invalidate_on_circle() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if (new.deleted_at is not null and old.deleted_at is null) or new.owner_id is distinct from old.owner_id then
    update public.ownership_transfer_requests t set status = 'invalidated', resolved_at = pg_catalog.clock_timestamp()
     where t.circle_id = new.id and t.status = 'pending';
  end if;
  return new;
end $$;
create trigger transfer_invalidate_on_circle after update of deleted_at, owner_id on public.circles
  for each row execute function private.transfer_invalidate_on_circle();

create function private.transfer_invalidate_on_profile() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.deletion_requested_at is not null and old.deletion_requested_at is null then
    update public.ownership_transfer_requests t set status = 'invalidated', resolved_at = pg_catalog.clock_timestamp()
     where t.status = 'pending' and (t.from_user_id = new.id or t.to_user_id = new.id);
  end if;
  return new;
end $$;
create trigger transfer_invalidate_on_profile after update of deletion_requested_at on public.profiles
  for each row execute function private.transfer_invalidate_on_profile();

-- ===== request ======================================================================================================
create function private.request_ownership_transfer_core(p_uid uuid, p_as_of timestamptz, p_circle uuid, p_to uuid) returns uuid
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '15s'
as $$
declare v_now timestamptz := coalesce(p_as_of, pg_catalog.clock_timestamp()); v_cfg public.app_config%rowtype; v_id uuid;
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if p_to is null or p_to = p_uid then raise exception 'invalid_target' using errcode = '22023'; end if;
  perform private.lock_active_user(p_uid);                                              -- 1. user
  select * into v_cfg from public.app_config;
  if not found then raise exception 'config_missing' using errcode = 'P0001'; end if;
  perform 1 from public.circles c where c.id = p_circle and c.deleted_at is null for update;   -- 2. circle
  if not found or not exists (select 1 from public.circle_memberships m where m.circle_id = p_circle and m.user_id = p_uid
                                  and m.role = 'owner' and m.left_at is null) then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  if not exists (select 1 from public.circle_memberships m join public.profiles p on p.id = m.user_id and p.deletion_requested_at is null and p.onboarded_at is not null   -- recipient must have declared 18+
                  where m.circle_id = p_circle and m.user_id = p_to and m.role = 'member' and m.left_at is null) then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  update public.ownership_transfer_requests t set status = 'expired', resolved_at = v_now
   where t.circle_id = p_circle and t.status = 'pending' and t.expires_at <= v_now;   -- an abandoned request never blocks a circle
  if exists (select 1 from public.ownership_transfer_requests t where t.circle_id = p_circle and t.status = 'pending') then
    raise exception 'transfer_pending' using errcode = 'P0001';
  end if;
  insert into public.ownership_transfer_requests (circle_id, from_user_id, to_user_id, created_at, expires_at)
    values (p_circle, p_uid, p_to, v_now, v_now + pg_catalog.make_interval(days => v_cfg.transfer_request_ttl_days))
    returning id into v_id;
  return v_id;
end $$;

create function private.cancel_ownership_transfer_core(p_uid uuid, p_as_of timestamptz, p_circle uuid) returns void
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '15s'
as $$
declare v_n integer;
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  perform private.lock_active_user(p_uid);                                              -- 1. user
  perform 1 from public.circles c where c.id = p_circle and c.deleted_at is null for update;   -- 2. circle
  if not found or not exists (select 1 from public.circle_memberships m where m.circle_id = p_circle and m.user_id = p_uid
                                  and m.role = 'owner' and m.left_at is null) then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  update public.ownership_transfer_requests t set status = 'cancelled', resolved_at = coalesce(p_as_of, pg_catalog.clock_timestamp())
   where t.circle_id = p_circle and t.status = 'pending' and t.from_user_id = p_uid;
  get diagnostics v_n = row_count;
  if v_n = 0 then raise exception 'not_found' using errcode = 'P0002'; end if;
end $$;

create function private.decline_ownership_transfer_core(p_uid uuid, p_as_of timestamptz, p_request uuid) returns void
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '15s'
as $$
declare v_circle uuid; v_n integer;
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  perform private.lock_active_user(p_uid);                                              -- 1. user
  select t.circle_id into v_circle from public.ownership_transfer_requests t where t.id = p_request and t.to_user_id = p_uid;
  if v_circle is null then raise exception 'not_found' using errcode = 'P0002'; end if;   -- unknown id and "not yours" look identical
  perform 1 from public.circles c where c.id = v_circle for update;                      -- 2. circle
  update public.ownership_transfer_requests t set status = 'declined', resolved_at = coalesce(p_as_of, pg_catalog.clock_timestamp())   -- 3. request
   where t.id = p_request and t.to_user_id = p_uid and t.status = 'pending';
  get diagnostics v_n = row_count;
  if v_n = 0 then raise exception 'not_found' using errcode = 'P0002'; end if;
end $$;

-- Returns 'accepted', 'expired' or 'stale' (state changes for the last two persist: they are values, not exceptions).
create function private.accept_ownership_transfer_core(p_uid uuid, p_as_of timestamptz, p_request uuid) returns text
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '15s'
as $$
declare v_now timestamptz; v_circle uuid; r public.ownership_transfer_requests%rowtype;
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  perform private.lock_active_user(p_uid);                                              -- 1. user (the recipient; refuses a deleting account)
  select t.circle_id into v_circle from public.ownership_transfer_requests t where t.id = p_request and t.to_user_id = p_uid;
  if v_circle is null then raise exception 'not_found' using errcode = 'P0002'; end if;
  perform 1 from public.circles c where c.id = v_circle and c.deleted_at is null for update;   -- 2. circle
  if not found then raise exception 'not_found' using errcode = 'P0002'; end if;
  select * into r from public.ownership_transfer_requests t where t.id = p_request for update;   -- 3. request
  v_now := coalesce(p_as_of, pg_catalog.clock_timestamp());
  if r.status <> 'pending' then raise exception 'transfer_not_pending' using errcode = 'P0001'; end if;
  if r.expires_at <= v_now then
    update public.ownership_transfer_requests t set status = 'expired', resolved_at = v_now where t.id = r.id;
    return 'expired';
  end if;
  -- everything is re-checked NOW, under the locks
  if not exists (select 1 from public.circle_memberships m join public.circles c on c.id = m.circle_id
                  where m.circle_id = r.circle_id and m.user_id = r.from_user_id and m.role = 'owner' and m.left_at is null and c.owner_id = r.from_user_id)
     or not exists (select 1 from public.profiles p where p.id = r.from_user_id and p.deletion_requested_at is null)
     or not exists (select 1 from public.circle_memberships m join public.profiles pr on pr.id = m.user_id and pr.onboarded_at is not null
                     where m.circle_id = r.circle_id and m.user_id = r.to_user_id and m.role = 'member' and m.left_at is null) then
    update public.ownership_transfer_requests t set status = 'invalidated', resolved_at = v_now where t.id = r.id;
    return 'stale';
  end if;
  update public.ownership_transfer_requests t set status = 'accepted', resolved_at = v_now where t.id = r.id;   -- first: the owner-change trigger then finds nothing pending
  update public.circle_memberships m set role = 'member' where m.circle_id = r.circle_id and m.user_id = r.from_user_id and m.left_at is null;
  update public.circle_memberships m set role = 'owner' where m.circle_id = r.circle_id and m.user_id = r.to_user_id and m.left_at is null;
  update public.circles c set owner_id = r.to_user_id where c.id = r.circle_id;
  return 'accepted';
end $$;

-- ===== reads (participants only) =====================================================================================
create function private.get_circle_transfer_request_core(p_uid uuid, p_circle uuid)
returns table (request_id uuid, from_user_id uuid, from_display_name text, to_user_id uuid, to_display_name text, expires_at timestamptz, i_am_recipient boolean)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  return query
    select t.id, t.from_user_id, pf.display_name, t.to_user_id, pt.display_name, t.expires_at, (t.to_user_id = p_uid)
      from public.ownership_transfer_requests t
      join public.circles c on c.id = t.circle_id and c.deleted_at is null
      join public.profiles pf on pf.id = t.from_user_id
      join public.profiles pt on pt.id = t.to_user_id
     where t.circle_id = p_circle and t.status = 'pending' and t.expires_at > pg_catalog.clock_timestamp()
       and (t.from_user_id = p_uid or t.to_user_id = p_uid)
       and exists (select 1 from public.circle_memberships m where m.circle_id = p_circle and m.user_id = p_uid and m.left_at is null);
end $$;

create function private.get_incoming_transfer_requests_core(p_uid uuid)
returns table (request_id uuid, circle_id uuid, circle_name text, from_display_name text, expires_at timestamptz)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  return query
    select t.id, t.circle_id, c.name, pf.display_name, t.expires_at
      from public.ownership_transfer_requests t
      join public.circles c on c.id = t.circle_id and c.deleted_at is null
      join public.profiles pf on pf.id = t.from_user_id
     where t.to_user_id = p_uid and t.status = 'pending' and t.expires_at > pg_catalog.clock_timestamp()
       and exists (select 1 from public.circle_memberships m where m.circle_id = t.circle_id and m.user_id = p_uid and m.left_at is null)
     order by t.created_at;
end $$;

-- ===== client API (auth.uid() only) + thin invoker wrappers =========================================================
create function private.api_request_ownership_transfer(p_circle uuid, p_to uuid) returns uuid
language sql security definer set search_path = '' as $$ select private.request_ownership_transfer_core((select auth.uid()), null, p_circle, p_to) $$;
create function private.api_cancel_ownership_transfer(p_circle uuid) returns void
language sql security definer set search_path = '' as $$ select private.cancel_ownership_transfer_core((select auth.uid()), null, p_circle) $$;
create function private.api_decline_ownership_transfer(p_request uuid) returns void
language sql security definer set search_path = '' as $$ select private.decline_ownership_transfer_core((select auth.uid()), null, p_request) $$;
create function private.api_accept_ownership_transfer(p_request uuid) returns text
language sql security definer set search_path = '' as $$ select private.accept_ownership_transfer_core((select auth.uid()), null, p_request) $$;
create function private.api_get_circle_transfer_request(p_circle uuid)
returns table (request_id uuid, from_user_id uuid, from_display_name text, to_user_id uuid, to_display_name text, expires_at timestamptz, i_am_recipient boolean)
language sql stable security definer set search_path = '' as $$ select * from private.get_circle_transfer_request_core((select auth.uid()), p_circle) $$;
create function private.api_get_incoming_transfer_requests()
returns table (request_id uuid, circle_id uuid, circle_name text, from_display_name text, expires_at timestamptz)
language sql stable security definer set search_path = '' as $$ select * from private.get_incoming_transfer_requests_core((select auth.uid())) $$;

create function public.request_ownership_transfer(p_circle uuid, p_to uuid) returns uuid
language sql security invoker set search_path = '' as $$ select private.api_request_ownership_transfer(p_circle, p_to) $$;
create function public.cancel_ownership_transfer(p_circle uuid) returns void
language sql security invoker set search_path = '' as $$ select private.api_cancel_ownership_transfer(p_circle) $$;
create function public.decline_ownership_transfer(p_request uuid) returns void
language sql security invoker set search_path = '' as $$ select private.api_decline_ownership_transfer(p_request) $$;
create function public.accept_ownership_transfer(p_request uuid) returns text
language sql security invoker set search_path = '' as $$ select private.api_accept_ownership_transfer(p_request) $$;
create function public.get_circle_transfer_request(p_circle uuid)
returns table (request_id uuid, from_user_id uuid, from_display_name text, to_user_id uuid, to_display_name text, expires_at timestamptz, i_am_recipient boolean)
language sql stable security invoker set search_path = '' as $$ select * from private.api_get_circle_transfer_request(p_circle) $$;
create function public.get_incoming_transfer_requests()
returns table (request_id uuid, circle_id uuid, circle_name text, from_display_name text, expires_at timestamptz)
language sql stable security invoker set search_path = '' as $$ select * from private.api_get_incoming_transfer_requests() $$;

-- ===== grants ========================================================================================================
revoke all on function
  private.transfer_invalidate_on_member_left(), private.transfer_invalidate_on_circle(), private.transfer_invalidate_on_profile(),
  private.request_ownership_transfer_core(uuid, timestamptz, uuid, uuid), private.cancel_ownership_transfer_core(uuid, timestamptz, uuid),
  private.decline_ownership_transfer_core(uuid, timestamptz, uuid), private.accept_ownership_transfer_core(uuid, timestamptz, uuid),
  private.get_circle_transfer_request_core(uuid, uuid), private.get_incoming_transfer_requests_core(uuid),
  private.api_request_ownership_transfer(uuid, uuid), private.api_cancel_ownership_transfer(uuid), private.api_decline_ownership_transfer(uuid),
  private.api_accept_ownership_transfer(uuid), private.api_get_circle_transfer_request(uuid), private.api_get_incoming_transfer_requests(),
  public.request_ownership_transfer(uuid, uuid), public.cancel_ownership_transfer(uuid), public.decline_ownership_transfer(uuid),
  public.accept_ownership_transfer(uuid), public.get_circle_transfer_request(uuid), public.get_incoming_transfer_requests()
  from public, anon, authenticated, service_role;
grant execute on function
  private.api_request_ownership_transfer(uuid, uuid), private.api_cancel_ownership_transfer(uuid), private.api_decline_ownership_transfer(uuid),
  private.api_accept_ownership_transfer(uuid), private.api_get_circle_transfer_request(uuid), private.api_get_incoming_transfer_requests(),
  public.request_ownership_transfer(uuid, uuid), public.cancel_ownership_transfer(uuid), public.decline_ownership_transfer(uuid),
  public.accept_ownership_transfer(uuid), public.get_circle_transfer_request(uuid), public.get_incoming_transfer_requests()
  to authenticated;
