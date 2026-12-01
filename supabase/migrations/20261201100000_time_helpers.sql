-- Migration 2 of 7 (Phase 1C): time_helpers.
-- Pure, DST-safe time functions built on the tz database (docs/ARCHITECTURE.md "Story date, windows and freeze").
-- Every function takes an explicit instant so tests cover DST, UTC+14, UTC-12 and travel without waiting;
-- the *_now convenience calls the same code with clock_timestamp() (the database clock, never the client's).
-- All functions live in the non-exposed `private` schema, are security invoker (they read no application data
-- except reveal_instant/2 reading app_config, called only from definer code), pin an empty search_path and are
-- executable by no client or service role. Callers inside security-definer functions run as postgres.
set local role postgres;

-- Local calendar date of an instant in a zone. Unknown names raise (22023); null gives null. NOTE: PostgreSQL also
-- accepts POSIX strings such as 'GMT+1', so these helpers do not validate: callers must only pass zones already
-- validated by private.is_valid_timezone (profiles and per-circle snapshots are).
create function private.local_date_for(tz text, as_of timestamptz) returns date
language sql stable set search_path = ''
as $$ select (as_of at time zone tz)::date $$;

create function private.local_date_now(tz text) returns date
language sql stable set search_path = ''
as $$ select private.local_date_for(tz, pg_catalog.clock_timestamp()) $$;

-- Instant of local midnight at the start of date d. A nonexistent midnight (DST gap at 00:00) resolves to the
-- next valid instant, because PostgreSQL applies the pre-transition offset.
create function private.local_midnight(tz text, d date) returns timestamptz
language sql stable set search_path = ''
as $$ select d::timestamp at time zone tz $$;

-- Submission window for local date d: [local midnight of d, local midnight of d+1), as instants.
-- prev_closes (travel): the window never opens before the member's previous window closed, so windows never
-- overlap or repeat. has_window is false when the result is empty (opens_at >= closes_at).
create function private.window_for(tz text, d date, prev_closes timestamptz default null)
returns table (opens_at timestamptz, closes_at timestamptz, has_window boolean)
language sql stable set search_path = ''
as $$
  select o.opens_at, c.closes_at, o.opens_at < c.closes_at
    from (select greatest(private.local_midnight(tz, d), prev_closes) as opens_at) o,
         (select private.local_midnight(tz, d + 1) as closes_at) c
$$;

-- First local `reveal_time` (default product value 08:00) at or after f, in zone tz. If f is exactly at the
-- reveal time the reveal is f itself (reveal is then gated on finalization, not on a later morning).
create function private.reveal_instant(tz text, f timestamptz, reveal_time time) returns timestamptz
language sql stable set search_path = ''
as $$
  select case when x.same_day >= f then x.same_day
              else ((x.d + 1) + reveal_time) at time zone tz end
    from (select (f at time zone tz)::date as d,
                 ((f at time zone tz)::date + reveal_time) at time zone tz as same_day) x
$$;

-- Two-argument form: the reveal time comes from app_config (called only from definer code).
create function private.reveal_instant(tz text, f timestamptz) returns timestamptz
language sql stable set search_path = ''
as $$ select private.reveal_instant(tz, f, (select c.reveal_local_time from public.app_config c)) $$;

-- Default-deny: explicit, as required by the function policy (the event trigger also revokes PUBLIC).
revoke all on function private.local_date_for(text, timestamptz) from public, anon, authenticated, service_role;
revoke all on function private.local_date_now(text) from public, anon, authenticated, service_role;
revoke all on function private.local_midnight(text, date) from public, anon, authenticated, service_role;
revoke all on function private.window_for(text, date, timestamptz) from public, anon, authenticated, service_role;
revoke all on function private.reveal_instant(text, timestamptz, time) from public, anon, authenticated, service_role;
revoke all on function private.reveal_instant(text, timestamptz) from public, anon, authenticated, service_role;
