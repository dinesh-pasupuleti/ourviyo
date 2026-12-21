-- Rollback of 20261222120000_late_joiner_participation.sql: restores the previous join behavior (a joiner starts on the next unfrozen date).
-- Windows, reveal rows and reminders already created for admitted members stay (they are valid frozen data); nothing is deleted.
set local role postgres;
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

alter function private.api_redeem_invite(text) owner to postgres;
revoke all on function private.api_redeem_invite(text) from public, anon, authenticated, service_role;
grant execute on function private.api_redeem_invite(text) to authenticated;
drop function if exists private.admit_member_to_open_days(uuid, uuid, timestamptz);
