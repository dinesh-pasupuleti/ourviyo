-- Migration 2: time_helpers. Every helper takes an explicit instant, so DST, UTC+14, UTC-12, travel and the
-- reveal rule are tested without waiting. Pure functions: no data is created.
begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;

select plan(42);

-- ===== local_date_for: local calendar date of an instant, midnight boundaries are exact ====================
select is(private.local_date_for('UTC', '2026-06-15 23:59:59.999999+00'), date '2026-06-15', '1 UTC just before midnight');
select is(private.local_date_for('UTC', '2026-06-16 00:00:00+00'), date '2026-06-16', '2 UTC exactly at midnight');
select is(private.local_date_for('Europe/London', '2026-06-14 22:59:59.999999+00'), date '2026-06-14', '3 London (BST) one microsecond before local midnight');
select is(private.local_date_for('Europe/London', '2026-06-14 23:00:00+00'), date '2026-06-15', '4 London (BST) exactly at local midnight');
select is(private.local_date_for('Pacific/Kiritimati', '2026-06-15 09:59:59+00'), date '2026-06-15', '5 UTC+14 before local midnight');
select is(private.local_date_for('Pacific/Kiritimati', '2026-06-15 10:00:00+00'), date '2026-06-16', '6 UTC+14 is already on the next date');
select is(private.local_date_for('Etc/GMT+12', '2026-06-15 11:59:59+00'), date '2026-06-14', '7 UTC-12 still on the previous date');
select is(private.local_date_for('Etc/GMT+12', '2026-06-15 12:00:00+00'), date '2026-06-15', '8 UTC-12 reaches the date 12 hours later');
select is(private.local_date_for('America/New_York', '2026-03-08 06:59:59+00'), date '2026-03-08', '9 New York just before the spring-forward hour');
select is(private.local_date_for('America/New_York', '2026-03-09 03:59:59+00'), date '2026-03-08', '10 New York last second of the 23-hour day');
select is(private.local_date_for('America/New_York', '2026-03-09 04:00:00+00'), date '2026-03-09', '11 New York next date after the 23-hour day');
select throws_ok($$select private.local_date_for('Mars/Base', now())$$, '22023', null, '12 an unknown zone name raises instead of guessing');
select is(private.local_date_for(null, now()), null::date, '13 null zone gives null');

-- ===== window_for: [local midnight of D, local midnight of D+1) as instants ================================
select is((select opens_at from private.window_for('America/New_York', date '2026-03-08')), '2026-03-08 05:00:00+00'::timestamptz, '14 spring-forward day opens at 05:00Z');
select is((select closes_at from private.window_for('America/New_York', date '2026-03-08')), '2026-03-09 04:00:00+00'::timestamptz, '15 spring-forward day is 23 hours long');
select is((select closes_at - opens_at from private.window_for('America/New_York', date '2026-11-01')), interval '25 hours', '16 fall-back day is 25 hours long');
select is((select closes_at - opens_at from private.window_for('Europe/London', date '2026-03-29')), interval '23 hours', '17 London spring-forward day is 23 hours long');
select is((select closes_at - opens_at from private.window_for('Europe/London', date '2026-06-15')), interval '24 hours', '18 an ordinary day is 24 hours');
select is((select opens_at from private.window_for('America/Havana', date '2026-03-08')), '2026-03-08 05:00:00+00'::timestamptz, '19 nonexistent local midnight (Havana) resolves to the next valid instant, 01:00 local');
select is((select closes_at from private.window_for('Pacific/Kiritimati', date '2026-06-15')), '2026-06-15 10:00:00+00'::timestamptz, '20 UTC+14 day closes at 10:00Z');
select is((select opens_at from private.window_for('Etc/GMT+12', date '2026-06-15')), '2026-06-15 12:00:00+00'::timestamptz, '21 UTC-12 day opens at 12:00Z');
select is((select has_window from private.window_for('Europe/London', date '2026-06-15')), true, '22 a normal day has a window');
select is((select (select count(*) from private.window_for('Europe/London', date '2026-06-15')) + (select count(*) from private.window_for('Europe/London', date '2026-06-16'))), 2::bigint, '23 one row per call');

-- consecutive windows in one zone tile the timeline: no gap, no overlap, across DST
select is((select a.closes_at = b.opens_at from private.window_for('America/New_York', date '2026-03-08') a,
                                                 private.window_for('America/New_York', date '2026-03-09') b), true, '24 consecutive windows touch exactly (spring forward)');
select is((select a.closes_at = b.opens_at from private.window_for('America/New_York', date '2026-11-01') a,
                                                 private.window_for('America/New_York', date '2026-11-02') b), true, '25 consecutive windows touch exactly (fall back)');

-- travel: the next window opens at max(local midnight, previous closes_at)
select is((select opens_at from private.window_for('Europe/London', date '2026-06-15', '2026-06-15 03:00:00+00')), '2026-06-15 03:00:00+00'::timestamptz, '26 previous close inside the day delays the open (no overlap)');
select is((select opens_at from private.window_for('Europe/London', date '2026-06-15', '2026-06-14 12:00:00+00')), '2026-06-14 23:00:00+00'::timestamptz, '27 an earlier previous close changes nothing');
select is((select has_window from private.window_for('Pacific/Auckland', date '2026-01-15', '2026-01-16 08:00:00+00')), false, '28 eastward jump after a western close leaves an empty window');
select is((select has_window from private.window_for('Pacific/Auckland', date '2026-01-15', '2026-01-15 11:00:00+00')), false, '29 previous close equal to this close is empty (opens_at = closes_at)');
select is((select has_window from private.window_for('Pacific/Auckland', date '2026-01-15', '2026-01-15 10:59:59+00')), true, '30 one second of window remains');

-- ===== reveal_instant: first local 08:00 at or after F ====================================================
select is(private.reveal_instant('Europe/London', '2026-06-15 07:00:00+00', time '08:00'), '2026-06-15 07:00:00+00'::timestamptz, '31 F exactly at local 08:00 reveals at F (not a day later)');
select is(private.reveal_instant('Europe/London', '2026-06-15 07:00:01+00', time '08:00'), '2026-06-16 07:00:00+00'::timestamptz, '32 one second after 08:00 waits for the next morning');
select is(private.reveal_instant('Europe/London', '2026-06-15 06:59:59+00', time '08:00'), '2026-06-15 07:00:00+00'::timestamptz, '33 before 08:00 reveals the same morning');
select is(private.reveal_instant('America/Los_Angeles', '2026-06-15 15:00:00+00', time '08:00'), '2026-06-15 15:00:00+00'::timestamptz, '34 Los Angeles 08:00 can coincide with F');
select is(private.reveal_instant('Pacific/Kiritimati', '2026-06-15 10:00:00+00', time '08:00'), '2026-06-15 18:00:00+00'::timestamptz, '35 UTC+14 member, F at their midnight: reveal 08:00 local the same local date');
select is(private.reveal_instant('America/New_York', '2026-03-08 06:30:00+00', time '08:00'), '2026-03-08 12:00:00+00'::timestamptz, '36 08:00 after spring forward uses the new offset (EDT)');
select is(private.reveal_instant('America/New_York', '2026-11-01 04:30:00+00', time '08:00'), '2026-11-01 13:00:00+00'::timestamptz, '37 08:00 on the fall-back day uses the new offset (EST)');
select is(private.reveal_instant('Europe/London', '2026-06-15 07:00:00+00', time '09:30'), '2026-06-15 08:30:00+00'::timestamptz, '38 the reveal time is a parameter');
select is(private.reveal_instant('Europe/London', '2026-06-15 07:00:00+00'), '2026-06-16 05:00:00+00'::timestamptz, '39 the two-argument form reads reveal_local_time from app_config (06:00; 06:00 BST on the 15th has passed, so the next morning)');

-- ===== clock convenience and privileges ===================================================================
select is((select private.local_date_now('Pacific/Kiritimati') between private.local_date_for('Pacific/Kiritimati', clock_timestamp() - interval '5 seconds')
                                                                 and private.local_date_for('Pacific/Kiritimati', clock_timestamp() + interval '5 seconds')), true, '40 local_date_now follows the database clock');
select is((select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'private' and p.proname in ('local_date_for', 'local_date_now', 'local_midnight', 'window_for', 'reveal_instant')
              and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute')
                   or has_function_privilege('service_role', p.oid, 'execute'))), 0::bigint, '41 no time helper is executable by a client or service role');
select is((select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'private' and p.proname in ('local_date_for', 'local_date_now', 'local_midnight', 'window_for', 'reveal_instant')
              and not (p.proconfig @> array['search_path=""'])), 0::bigint, '42 every time helper pins an empty search_path');

select * from finish();
rollback;
