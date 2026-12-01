-- Migration 4 of 7 (Phase 1C): story_cycle.
-- Daily stories, per-member windows (frozen zone snapshots), reveal rows, capture reminders, and the real
-- ensure_frozen (replaces the migration-3 placeholder). docs/ARCHITECTURE.md "Story date, windows and freeze",
-- sections 4 and 11.
--   * freeze_date(circle, D, as_of): creates the story for D, a window per current eligible member (travel-safe
--     via window_for(prev_closes)), F = max(closes_at) over REAL windows, a reveal row per member, and capture
--     reminders (N rows for limit N, only inside the window and in the future).
--   * ensure_frozen_as_of(circle, as_of): under the circle EXCLUSIVE lock (taken by the caller; re-taken here),
--     freezes every due date in order (a date is due when the first current member eligible for it reaches it in
--     their zone). ensure_frozen(circle) = as_of clock_timestamp(): the request-time enforcement used by every RPC.
--   * freeze_due_circles(as_of): scheduler entry point (the cron job is created in migration 7).
--   * create_circle is replaced to freeze the creation date immediately.
-- Deviation from the roadmap table: get_submission_options needs post counts, so it ships with migration 5.
-- Reminders already in the past at freeze time (a circle created mid-day) are not created. Defaults used from
-- app_config: reminder window 06:00-24:00, lead 30 minutes (D11).
set local role postgres;

create table public.daily_stories (
  id uuid primary key default gen_random_uuid(),
  circle_id uuid not null references public.circles (id) on delete cascade,
  local_date date not null,
  status text not null default 'open' check (status in ('open', 'finalizing', 'finalized', 'empty')),
  photo_limit smallint not null check (photo_limit in (1, 4, 6)),
  freeze_at timestamptz not null,
  finalize_after timestamptz not null,
  locked_until timestamptz,
  attempts integer not null default 0,
  finalized_at timestamptz,
  current_revision integer not null default 0,
  manifest_stale_at timestamptz,
  unique (circle_id, local_date)
);
create index daily_stories_due_idx on public.daily_stories (finalize_after) where status = 'open';

create table public.member_day_windows (
  story_id uuid not null references public.daily_stories (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  tz text not null,
  has_window boolean not null,
  opens_at timestamptz not null,
  closes_at timestamptz not null,
  primary key (story_id, user_id),
  check (not has_window or closes_at > opens_at)
);
create index member_day_windows_user_idx on public.member_day_windows (user_id, closes_at);

create table public.story_member_reveals (
  story_id uuid not null references public.daily_stories (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  reveal_at timestamptz not null,
  notify_claimed_at timestamptz,
  notified_at timestamptz,
  attempts integer not null default 0,
  primary key (story_id, user_id)
);
create index story_member_reveals_due_idx on public.story_member_reveals (reveal_at) where notified_at is null;

create table public.capture_reminders (
  story_id uuid not null references public.daily_stories (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  k smallint not null check (k between 1 and 6),
  send_at timestamptz not null,
  status text not null default 'pending' check (status in ('pending', 'claimed', 'sent', 'skipped')),
  claimed_at timestamptz,
  sent_at timestamptz,
  attempts integer not null default 0,
  primary key (story_id, user_id, k)
);
create index capture_reminders_due_idx on public.capture_reminders (send_at) where status = 'pending';

alter table public.daily_stories enable row level security;
alter table public.member_day_windows enable row level security;
alter table public.story_member_reveals enable row level security;
alter table public.capture_reminders enable row level security;
revoke all on table public.daily_stories, public.member_day_windows, public.story_member_reveals,
  public.capture_reminders from public, anon, authenticated, service_role;
-- a member sees only their own window and reveal rows; story rows come with the viewing predicate (migration 6)
grant select on table public.member_day_windows, public.story_member_reveals to authenticated;
create policy windows_own_read on public.member_day_windows for select to authenticated
  using (user_id = (select auth.uid()));
create policy reveals_own_read on public.story_member_reveals for select to authenticated
  using (user_id = (select auth.uid()));

-- ===== freeze one date (caller holds the circle exclusive lock) ===========================================
create function private.freeze_date(p_circle uuid, p_d date, p_as_of timestamptz) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_story uuid;
  v_limit smallint := private.photo_limit_for(p_circle, p_d);
  v_f timestamptz;
  v_cfg public.app_config%rowtype;
begin
  select * into v_cfg from public.app_config;
  if not found or v_limit is null then raise exception 'freeze_inputs_missing' using errcode = 'P0001'; end if;

  insert into public.daily_stories (circle_id, local_date, photo_limit, freeze_at, finalize_after)
    values (p_circle, p_d, v_limit, p_as_of, p_as_of) returning id into v_story;

  insert into public.member_day_windows (story_id, user_id, tz, has_window, opens_at, closes_at)
  select v_story, m.user_id, p.timezone, w.has_window, w.opens_at, w.closes_at
    from public.circle_memberships m
    join public.profiles p on p.id = m.user_id
    cross join lateral private.window_for(p.timezone, p_d,
        (select max(w2.closes_at) from public.member_day_windows w2
           join public.daily_stories s2 on s2.id = w2.story_id
          where s2.circle_id = p_circle and w2.user_id = m.user_id and s2.local_date < p_d)) w
   where m.circle_id = p_circle and m.left_at is null and m.first_eligible_date <= p_d;

  -- F: the latest close among REAL windows (an empty window never holds the story); all empty -> the freeze instant
  select coalesce(max(w.closes_at) filter (where w.has_window), max(w.closes_at), p_as_of) into v_f
    from public.member_day_windows w where w.story_id = v_story;
  update public.daily_stories s set finalize_after = v_f where s.id = v_story;

  insert into public.story_member_reveals (story_id, user_id, reveal_at)
  select w.story_id, w.user_id, private.reveal_instant(w.tz, v_f, v_cfg.reveal_local_time)
    from public.member_day_windows w where w.story_id = v_story;

  -- capture reminders: k of N sections between the local reminder-window start and end, sent `lead` before each end
  insert into public.capture_reminders (story_id, user_id, k, send_at)
  select v_story, r.user_id, r.k, r.send_at
    from (select w.user_id, w.opens_at, w.closes_at, g.k,
                 s.start_t + (s.end_t - s.start_t) * g.k::double precision / v_limit
                   - pg_catalog.make_interval(mins => v_cfg.reminder_lead_minutes) as send_at
            from public.member_day_windows w
            cross join lateral (select (p_d + v_cfg.reminder_window_start) at time zone w.tz as start_t,
                                       case when v_cfg.reminder_window_end >= time '24:00'
                                            then private.local_midnight(w.tz, p_d + 1)
                                            else (p_d + v_cfg.reminder_window_end) at time zone w.tz end as end_t) s
            cross join lateral pg_catalog.generate_series(1, v_limit) as g(k)
           where w.story_id = v_story and w.has_window) r
   where r.send_at > p_as_of and r.send_at >= r.opens_at and r.send_at < r.closes_at;
  return v_story;
end $$;

-- ===== ensure_frozen: explicit-instant core and request-time wrapper =========================================
create or replace function private.ensure_frozen_as_of(p_circle uuid, p_as_of timestamptz) returns date
language plpgsql security definer set search_path = ''
as $$
declare
  v_c public.circles%rowtype;
  v_d date;
  v_n integer := 0;
begin
  -- exclusive circle lock (callers already hold it; re-taking is a no-op for the same transaction)
  select * into v_c from public.circles c where c.id = p_circle and c.deleted_at is null for update;
  if not found then return null; end if;
  loop
    exit when v_n >= 60;                     -- bounded catch-up per call; the scheduler continues next minute
    v_d := v_c.frozen_through_date + 1;
    -- due: the first current member eligible for D whose local date has reached D
    exit when not exists (select 1 from public.circle_memberships m join public.profiles p on p.id = m.user_id
                           where m.circle_id = p_circle and m.left_at is null and m.first_eligible_date <= v_d
                             and private.local_date_for(p.timezone, p_as_of) >= v_d);
    perform private.freeze_date(p_circle, v_d, p_as_of);
    update public.circles c set frozen_through_date = v_d,
           current_photo_limit = (select s.photo_limit from public.daily_stories s where s.circle_id = p_circle and s.local_date = v_d)
     where c.id = p_circle;
    v_c.frozen_through_date := v_d;
    v_n := v_n + 1;
  end loop;
  return v_c.frozen_through_date;
end $$;

create or replace function private.ensure_frozen(p_circle uuid) returns date
language sql security definer set search_path = ''
as $$ select private.ensure_frozen_as_of(p_circle, pg_catalog.clock_timestamp()) $$;

-- Scheduler entry point: freezes every due circle; returns how many circles advanced. SKIP LOCKED so a busy
-- circle (an RPC holds it) is retried on the next tick instead of blocking the job.
create function private.freeze_due_circles(p_as_of timestamptz default pg_catalog.clock_timestamp()) returns integer
language plpgsql security definer set search_path = '' set lock_timeout = '2s'
as $$
declare r record; v_before date; v_after date; v_n integer := 0;
begin
  for r in select c.id from public.circles c where c.deleted_at is null order by c.id loop
    perform 1 from public.circles c where c.id = r.id and c.deleted_at is null for update skip locked;
    if found then
      select c.frozen_through_date into v_before from public.circles c where c.id = r.id;
      v_after := private.ensure_frozen_as_of(r.id, p_as_of);
      if v_after is distinct from v_before then v_n := v_n + 1; end if;
    end if;
  end loop;
  return v_n;
end $$;

-- ===== create_circle now freezes the creation date (replaces the migration-3 body) ==========================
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
  -- freeze the creation date at once (story, windows, reveals, reminders)
  perform private.freeze_date(v_circle, v_today, pg_catalog.clock_timestamp());
  return v_circle;
end $$;

revoke all on function private.freeze_date(uuid, date, timestamptz), private.ensure_frozen_as_of(uuid, timestamptz),
  private.ensure_frozen(uuid), private.freeze_due_circles(timestamptz), private.api_create_circle(text, smallint)
  from public, anon, authenticated, service_role;
grant execute on function private.api_create_circle(text, smallint) to authenticated;
