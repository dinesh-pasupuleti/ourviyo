-- Migration 33: owner controls. Pause registrations (existing registration_mode), pause uploads, maintenance mode, storage
-- thresholds, optional photo retention (permanent by default) and an audit log. Only someone with the database password can
-- change them (app_config has no client write grant). Nothing here deletes a photo: retention deletion happens only when the
-- owner runs private.purge_expired_photos (scripts/ops/admin.py purge) and confirms the exact count.
set local role postgres;

alter table public.app_config
  add column uploads_paused boolean not null default false,
  add column maintenance_mode boolean not null default false,
  add column maintenance_message text check (char_length(maintenance_message) <= 200),
  add column storage_warn_percent smallint not null default 75 check (storage_warn_percent between 1 and 100),
  add column retention_days smallint check (retention_days in (30, 90, 180, 365)),   -- null = permanent
  add column retention_notice_days smallint not null default 30 check (retention_notice_days >= 14),
  add column retention_effective_at timestamptz,                                     -- maintained by the trigger below
  add constraint app_config_retention_dated check ((retention_days is null) = (retention_effective_at is null));

create table private.admin_audit (
  id bigint generated always as identity primary key,
  at timestamptz not null default clock_timestamp(),
  actor text not null default session_user,
  action text not null check (char_length(action) between 1 and 40),
  detail jsonb not null default '{}'::jsonb
);
alter table private.admin_audit enable row level security;
revoke all on table private.admin_audit from public, anon, authenticated, service_role;
revoke all on sequence private.admin_audit_id_seq from public, anon, authenticated, service_role;

-- ===== a changed retention period always starts a fresh notice period, however it was changed ================================
create function private.app_config_retention_notice() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.retention_days is null then
    new.retention_effective_at := null;
  elsif new.retention_days is distinct from old.retention_days then
    new.retention_effective_at := greatest(old.retention_effective_at,   -- never earlier than members were already told (null when permanent)
      pg_catalog.clock_timestamp() + pg_catalog.make_interval(days => new.retention_notice_days::integer));
  else
    new.retention_effective_at := greatest(new.retention_effective_at, old.retention_effective_at);   -- may only move later
  end if;
  return new;
end $$;
create trigger app_config_retention_notice before update on public.app_config
  for each row execute function private.app_config_retention_notice();

create function private.app_config_audit() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare v_changes jsonb;
begin
  select pg_catalog.jsonb_object_agg(n.key, pg_catalog.jsonb_build_array(o.value, n.value)) into v_changes
    from pg_catalog.jsonb_each(pg_catalog.to_jsonb(new)) n
    join pg_catalog.jsonb_each(pg_catalog.to_jsonb(old)) o on o.key = n.key
   where n.value is distinct from o.value;
  if v_changes is not null then insert into private.admin_audit (action, detail) values ('config', v_changes); end if;
  return new;
end $$;
create trigger app_config_audit after update on public.app_config
  for each row execute function private.app_config_audit();

-- ===== uploads: paused, in maintenance, or out of room =====================================================================
create function private.photo_bytes(p_uid uuid default null) returns bigint
language sql stable security definer set search_path = ''
as $$
  select case when p_uid is null
    then (select coalesce(pg_catalog.sum((o.metadata ->> 'size')::bigint), 0) from storage.objects o where o.bucket_id = 'photos')
    else (select coalesce(pg_catalog.sum((o.metadata ->> 'size')::bigint), 0)
            from public.daily_posts d
            cross join lateral (values (d.display_path), (d.thumb_path)) p (path)
            join storage.objects o on o.bucket_id = 'photos' and o.name = p.path
           where d.user_id = p_uid)
  end::bigint $$;

-- Room still owed to started uploads: each may write two files of at most 1 MiB (the bucket's limit), so it holds 2 MiB
-- minus what has already arrived. Kept for a few minutes past expiry, so an upload already in flight stays covered.
create function private.reserved_bytes(p_uid uuid default null) returns bigint
language sql stable security definer set search_path = ''
as $$
  select coalesce(pg_catalog.sum(greatest(0, 2097152 - coalesce((select pg_catalog.sum((o.metadata ->> 'size')::bigint) from storage.objects o
                                                                  where o.bucket_id = 'photos' and o.name in (d.display_path, d.thumb_path)), 0))), 0)::bigint
    from public.daily_posts d
   where d.status = 'pending' and d.expires_at > pg_catalog.clock_timestamp() - interval '5 minutes'
     and (p_uid is null or d.user_id = p_uid) $$;

-- Replaces the migration-32 body. Every new upload request is checked alone (the lock is held until its transaction
-- ends) and must fit together with everything stored and everything still owed: the limit cannot be passed by racing.
create or replace function private.daily_posts_enforce_storage() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare v_cfg public.app_config%rowtype;
begin
  select * into v_cfg from public.app_config;
  if not found then raise exception 'config_missing' using errcode = 'P0001'; end if;   -- never an unlimited upload
  if v_cfg.maintenance_mode then raise exception 'maintenance' using errcode = 'P0001'; end if;
  if v_cfg.uploads_paused then raise exception 'uploads_paused' using errcode = 'P0001'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('ourviyo_storage_limit'));
  if private.photo_bytes() + private.reserved_bytes() + 2097152 > v_cfg.storage_total_limit_mb::bigint * 1048576 then
    raise exception 'storage_full' using errcode = 'P0001';
  end if;
  if private.photo_bytes(new.user_id) + private.reserved_bytes(new.user_id) + 2097152 > v_cfg.storage_user_limit_mb::bigint * 1048576 then
    raise exception 'user_storage_full' using errcode = 'P0001';
  end if;
  return new;
end $$;

-- The storage service writes the file: a pause also stops an upload that was already started.
create or replace function private.can_write_photo(p_name text) returns boolean
language sql stable security definer set search_path = ''
as $$ select not exists (select 1 from public.app_config c where c.uploads_paused or c.maintenance_mode)
         and exists (select 1 from public.daily_posts d
                       join public.member_day_windows w on w.story_id = d.story_id and w.user_id = d.user_id
                       join public.circles c on c.id = d.circle_id and c.deleted_at is null
                       join public.profiles p on p.id = d.user_id and p.deletion_requested_at is null
                      where d.user_id = (select auth.uid()) and d.status = 'pending'
                        and (d.display_path = p_name or d.thumb_path = p_name)
                        and d.expires_at > pg_catalog.clock_timestamp()
                        and w.has_window and w.opens_at <= pg_catalog.clock_timestamp() and pg_catalog.clock_timestamp() < w.closes_at
                        and exists (select 1 from public.circle_memberships m where m.circle_id = d.circle_id and m.user_id = d.user_id and m.left_at is null
                                       and m.first_eligible_date <= d.local_date)) $$;

-- no notifications while the app cannot be opened
create or replace function private.can_receive_push(p_uid uuid, p_as_of timestamptz) returns boolean
language sql stable security definer set search_path = ''
as $$ select not exists (select 1 from public.app_config c where c.maintenance_mode)
          and private.has_live_push_token(p_uid, p_as_of)
          and exists (select 1 from public.notification_prefs np where np.user_id = p_uid and np.push_opt_in_at is not null) $$;

-- ===== maintenance: every signed-in API request is refused, except status, account deletion and unregistering ===============
create function private.refuse_in_maintenance() returns void
language plpgsql stable security definer set search_path = ''
as $$
begin
  if exists (select 1 from public.app_config c where c.maintenance_mode)
     and coalesce(pg_catalog.current_setting('request.path', true), '') not in
         ('/rpc/app_status', '/rpc/request_account_deletion', '/rpc/get_deletion_status', '/rpc/unregister_push_token') then
    raise exception 'maintenance' using errcode = 'PT503';
  end if;
end $$;
-- run by PostgREST before every request; it must be callable by every API role, so it is in public and does nothing itself
create function public.api_gate() returns void
language plpgsql security invoker set search_path = ''
as $$
begin
  if current_user = 'authenticated' then perform private.refuse_in_maintenance(); end if;
end $$;

-- ===== what the app is told =================================================================================================
create function private.post_delete_at(p_committed timestamptz, p_days smallint, p_effective timestamptz) returns timestamptz
language sql stable set search_path = ''
as $$ select case when p_days is null then null else greatest(p_committed + pg_catalog.make_interval(days => p_days::integer), p_effective) end $$;

create function private.app_status_core(p_uid uuid, p_as_of timestamptz) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare v_cfg public.app_config%rowtype; v_total bigint; v_mine bigint; v_owed bigint; v_owed_mine bigint; v_next timestamptz; v_soon integer;
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  select * into v_cfg from public.app_config;
  v_total := private.photo_bytes();
  v_mine := private.photo_bytes(p_uid);
  v_owed := private.reserved_bytes();
  v_owed_mine := private.reserved_bytes(p_uid);
  select pg_catalog.min(x.at), pg_catalog.count(*) filter (where x.at <= p_as_of + pg_catalog.make_interval(days => v_cfg.retention_notice_days::integer + 1)) into v_next, v_soon
    from (select private.post_delete_at(d.committed_at, v_cfg.retention_days, v_cfg.retention_effective_at) as at
            from public.daily_posts d join public.circles c on c.id = d.circle_id and c.deleted_at is null
           where d.user_id = p_uid and d.status = 'ready') x
   where x.at is not null;
  return pg_catalog.jsonb_build_object(
    'maintenance', v_cfg.maintenance_mode,
    'message', v_cfg.maintenance_message,
    'uploads_paused', v_cfg.uploads_paused,
    'storage', case when v_total + v_owed + 2097152 > v_cfg.storage_total_limit_mb::bigint * 1048576 then 'full'
                    when v_total >= v_cfg.storage_total_limit_mb::bigint * 1048576 * v_cfg.storage_warn_percent / 100 then 'warning'
                    else 'ok' end,
    'used_bytes', v_mine,
    'user_full', v_mine + v_owed_mine + 2097152 > v_cfg.storage_user_limit_mb::bigint * 1048576,
    'limit_bytes', v_cfg.storage_user_limit_mb::bigint * 1048576,
    'warn_percent', v_cfg.storage_warn_percent,
    'retention_days', v_cfg.retention_days,
    'next_deletion_at', v_next,
    'expiring_soon', coalesce(v_soon, 0));
end $$;
create function private.api_app_status() returns jsonb
language sql stable security definer set search_path = ''
as $$ select private.app_status_core((select auth.uid()), pg_catalog.clock_timestamp()) $$;
create function public.app_status() returns jsonb
language sql stable security invoker set search_path = ''
as $$ select private.api_app_status() $$;

-- ===== retention deletion: owner only, exact count confirmed =================================================================
create function private.retention_due(p_as_of timestamptz)
returns table (post_id uuid, user_id uuid)
language sql stable security definer set search_path = ''
as $$ select d.id, d.user_id
        from public.app_config cfg
        join public.daily_posts d on d.status = 'ready'
         and private.post_delete_at(d.committed_at, cfg.retention_days, cfg.retention_effective_at) <= p_as_of
        join public.circles c on c.id = d.circle_id and c.deleted_at is null
        join public.profiles p on p.id = d.user_id and p.deletion_requested_at is null
       order by d.committed_at, d.id
       limit 100 $$;

create function private.purge_expired_photos(p_expected integer, p_as_of timestamptz default pg_catalog.clock_timestamp()) returns integer
language plpgsql security definer set search_path = ''
as $$
declare v_ids uuid[]; v_users uuid[]; v_due integer;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('ourviyo_purge'));
  perform 1 from public.app_config c for share;   -- the retention setting cannot change under the purge
  select coalesce(pg_catalog.array_agg(x.post_id), '{}'), coalesce(pg_catalog.array_agg(x.user_id), '{}'), pg_catalog.count(*)
    into v_ids, v_users, v_due from private.retention_due(p_as_of) x;
  if p_expected is null or v_due <> p_expected then raise exception 'count_changed' using errcode = 'P0001'; end if;
  for i in 1 .. v_due loop
    perform private.delete_post_core(v_users[i], p_as_of, v_ids[i], false);   -- the same path as a member's own deletion
  end loop;
  if v_due > 0 then
    insert into private.admin_audit (action, detail) values ('purge', pg_catalog.jsonb_build_object('photos', v_due));
  end if;
  return v_due;
end $$;

-- ===== grants (after every create: the default-deny trigger resets them) =====================================================
revoke all on function private.app_config_retention_notice(), private.app_config_audit(), private.photo_bytes(uuid), private.reserved_bytes(uuid),
  private.refuse_in_maintenance(), private.post_delete_at(timestamptz, smallint, timestamptz), private.app_status_core(uuid, timestamptz),
  private.api_app_status(), private.retention_due(timestamptz), private.purge_expired_photos(integer, timestamptz),
  public.api_gate(), public.app_status(), private.daily_posts_enforce_storage(), private.can_write_photo(text), private.can_receive_push(uuid, timestamptz)
  from public, anon, authenticated, service_role;
grant execute on function private.can_write_photo(text) to authenticated;   -- the storage upload policy
grant execute on function private.refuse_in_maintenance(), private.api_app_status(), public.app_status() to authenticated;
grant execute on function public.api_gate() to anon, authenticated, service_role;

alter role authenticator set pgrst.db_pre_request = 'public.api_gate';
notify pgrst, 'reload config';
notify pgrst, 'reload schema';
