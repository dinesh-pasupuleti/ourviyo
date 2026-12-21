-- Late joiners take part immediately (owner decision of 22 December 2026; replaces "a joiner starts on the next unfrozen date").
-- A member who joins after a day was frozen now gets, for every frozen day of that circle that is still OPEN (not finalized, finalize_after in the
-- future) and whose window can still contain the present or future:
--   * their OWN window in their own time zone (window_for: local midnight to local midnight, never overlapping an earlier one),
--     with active_opens_at frozen from app_config.active_day_start, so sections that already ended stay expired (no quota is reset);
--   * the window never ends after the story's existing finalize_after: it is capped there, so no finalized story is reopened, no deadline
--     moves, and no existing member's reveal changes (the story's sections for the joiner are the equal slices of [active start, cap));
--   * a reveal row at the first local 08:00 at or after finalize_after (never earlier), so the joiner sees the story only once it is finalized;
--   * reminders for the sections that are left (existing insert_section_reminders: only future send times, deduplicated by (story, user, k)).
-- Members who already have a window row for a day (for example someone who left and came back the same day) are not touched: an earlier
-- period or an absence gap is never restored. When nothing is valid (every remaining section has ended) the member keeps the next unfrozen date.
-- Takes the circle lock exclusively (callers hold it), the same lock finalization shares, so admission and finalization are serialized.
-- first_eligible_date moves earlier only to the first date the member was admitted to. The same function also makes the members who are
-- waiting right now eligible (the backfill at the end). Rollback: supabase/rollback/20261222120000_late_joiner_participation.sql
set local role postgres;

create function private.admit_member_to_open_days(p_circle uuid, p_user uuid, p_as_of timestamptz) returns date
language plpgsql security definer set search_path = '' set lock_timeout = '5s'
as $$
declare
  v_cfg public.app_config%rowtype;
  v_tz text;
  v_local date;
  v_first date;
  v_prev timestamptz;
  v_o timestamptz;
  v_c timestamptz;
  v_a timestamptz;
  r record;
begin
  select * into v_cfg from public.app_config;
  if not found then return null; end if;
  perform 1 from public.circles c where c.id = p_circle and c.deleted_at is null for update;     -- circle lock (finalization shares it)
  if not found then return null; end if;
  if not exists (select 1 from public.circle_memberships m where m.circle_id = p_circle and m.user_id = p_user and m.left_at is null) then
    return null;
  end if;
  select p.timezone into v_tz from public.profiles p
   where p.id = p_user and p.deletion_requested_at is null and p.onboarded_at is not null;
  if v_tz is null then return null; end if;
  v_local := private.local_date_for(v_tz, p_as_of);

  for r in select s.id, s.local_date, s.finalize_after from public.daily_stories s
            where s.circle_id = p_circle and s.status = 'open' and s.finalize_after > p_as_of and s.local_date >= v_local
              and not exists (select 1 from public.member_day_windows w where w.story_id = s.id and w.user_id = p_user)
            order by s.local_date limit 3 loop
    select max(w2.closes_at) into v_prev
      from public.member_day_windows w2 join public.daily_stories s2 on s2.id = w2.story_id
     where s2.circle_id = p_circle and w2.user_id = p_user and s2.local_date < r.local_date;
    select w.opens_at, least(w.closes_at, r.finalize_after) into v_o, v_c from private.window_for(v_tz, r.local_date, v_prev) w;
    v_a := (r.local_date + v_cfg.active_day_start) at time zone v_tz;
    continue when not (v_o < v_c and v_a < v_c and v_c > p_as_of);                 -- nothing of this day is left for the member
    insert into public.member_day_windows (story_id, user_id, tz, has_window, opens_at, closes_at, active_opens_at)
      values (r.id, p_user, v_tz, true, v_o, v_c, v_a) on conflict do nothing;
    insert into public.story_member_reveals (story_id, user_id, reveal_at)
      values (r.id, p_user, private.reveal_instant(v_tz, r.finalize_after, v_cfg.reveal_local_time)) on conflict do nothing;
    perform private.insert_section_reminders(r.id, p_user, p_as_of);
    v_first := coalesce(v_first, r.local_date);
  end loop;

  if v_first is not null then
    update public.circle_memberships m set first_eligible_date = least(m.first_eligible_date, v_first)
     where m.circle_id = p_circle and m.user_id = p_user and m.left_at is null;
  end if;
  return v_first;
end $$;

alter function private.admit_member_to_open_days(uuid, uuid, timestamptz) owner to postgres;
revoke all on function private.admit_member_to_open_days(uuid, uuid, timestamptz) from public, anon, authenticated, service_role;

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
  -- Late joiners take part at once (22 December 2026): the joiner's own date may have just become due, and every frozen, still-open day
  -- that is valid for them gets their own window, reveal row and reminders. Same transaction, same circle lock.
  perform private.ensure_frozen(v_circle.id);
  perform private.admit_member_to_open_days(v_circle.id, v_uid, pg_catalog.clock_timestamp());
  insert into public.invite_attempts (user_id, succeeded) values (v_uid, true);
  return query select 'ok'::text, v_circle.id;
end $$;

alter function private.api_redeem_invite(text) owner to postgres;
revoke all on function private.api_redeem_invite(text) from public, anon, authenticated, service_role;
grant execute on function private.api_redeem_invite(text) to authenticated;

-- ===== backfill: members who are waiting right now (only where a valid section is still open; nothing is deleted or reset) =====
do $$
declare r record; n integer := 0;
begin
  for r in select distinct m.circle_id, m.user_id
             from public.circle_memberships m join public.circles c on c.id = m.circle_id and c.deleted_at is null
            where m.left_at is null
              and exists (select 1 from public.daily_stories s
                           where s.circle_id = m.circle_id and s.status = 'open' and s.finalize_after > pg_catalog.clock_timestamp()
                             and not exists (select 1 from public.member_day_windows w where w.story_id = s.id and w.user_id = m.user_id)) loop
    if private.admit_member_to_open_days(r.circle_id, r.user_id, pg_catalog.clock_timestamp()) is not null then n := n + 1; end if;
  end loop;
  raise notice 'late joiners admitted: %', n;
end $$;
