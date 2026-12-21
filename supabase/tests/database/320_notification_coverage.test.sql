-- Phase 6 extended coverage: DST and extreme time zones, 1 and 6 section circles, highlight eligibility edge cases, reminder release limits, expiry and
-- sweep, quiet hours across midnight and zone changes, token / session reconciliation, deduplication and daily caps across circles and devices, and the
-- in-app opt-in (Android 12 and older). Synthetic data, explicit instants, rolled back.
begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;

select plan(64);

update public.app_config set notifications_enabled = true, max_circle_members = 20, max_circles_per_user = 5, active_day_start = '06:00', reminder_lead_minutes = 30, daily_notification_cap = 10, stale_notification_hours = 12;

create function pg_temp.zx_u(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000320' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.zx_k(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000321' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.zx_s(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000322' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.zx_tok(n int, d int default 1) returns text language sql immutable as $$ select 'ExponentPushToken[zx' || lpad(n::text, 4, '0') || lpad(d::text, 3, '0') || 'abcdefghij]' $$;
create function pg_temp.zx_try(p_sql text) returns text language plpgsql as $f$
declare r text;
begin execute p_sql into r; return coalesce(r, 'null'); exception when others then if sqlstate in ('57014', '40P01', '40001') then raise; end if; return 'ERR ' || sqlstate || ' ' || sqlerrm; end $f$;

-- users 1..16 (UTC unless noted) with an auth session each; zone-specific users are created with their zone so frozen windows snapshot it
insert into auth.users (id, email, raw_user_meta_data)
  select pg_temp.zx_u(g), 'zx-' || g || '@example.invalid', json_build_object('timezone', case g when 10 then 'Pacific/Kiritimati' when 11 then 'Pacific/Pago_Pago' when 12 then 'Asia/Kolkata' when 13 then 'Asia/Kathmandu' when 14 then 'America/New_York' else 'UTC' end)::jsonb
    from generate_series(1, 36) g;
update public.profiles set onboarded_at = now(), age_confirmed_at = now() where id::text like '00000000-0000-4000-8000-00000320%';
insert into auth.sessions (id, user_id) select pg_temp.zx_s(g), pg_temp.zx_u(g) from generate_series(1, 36) g;
-- a user ready to receive: token bound to the session, and opted in inside the app
create function pg_temp.zx_ready(n int, devices int default 1) returns void language plpgsql as $f$
declare d int;
begin
  for d in 1..devices loop
    insert into public.push_tokens (token, user_id, platform, updated_at, session_id) values (pg_temp.zx_tok(n, d), pg_temp.zx_u(n), 'ios', timestamptz '2026-06-14 00:00+00', pg_temp.zx_s(n));
  end loop;
  update public.notification_prefs set push_opt_in_at = timestamptz '2026-06-01 00:00+00' where user_id = pg_temp.zx_u(n);
end $f$;
create function pg_temp.zx_circle(p_n int, p_date date, p_at timestamptz, p_users int[], p_limit int default 4) returns void language plpgsql as $f$
declare u int;
begin
  insert into public.circles (id, name, owner_id, current_photo_limit, frozen_through_date) values (pg_temp.zx_k(p_n), 'zx' || p_n, pg_temp.zx_u(p_users[1]), p_limit, p_date - 1);
  insert into public.circle_photo_limits (circle_id, effective_from_date, photo_limit, set_by) values (pg_temp.zx_k(p_n), p_date - 1, p_limit, pg_temp.zx_u(p_users[1]));
  foreach u in array p_users loop
    insert into public.circle_memberships (circle_id, user_id, role, first_eligible_date) values (pg_temp.zx_k(p_n), pg_temp.zx_u(u), case when u = p_users[1] then 'owner' else 'member' end, p_date);
  end loop;
  perform private.ensure_frozen_as_of(pg_temp.zx_k(p_n), p_at);
end $f$;
create function pg_temp.zx_story(p_circle int) returns uuid language sql stable as $$ select id from public.daily_stories where circle_id = pg_temp.zx_k(p_circle) order by local_date desc limit 1 $$;
create function pg_temp.zx_post(p_circle int, p_user int, p_at timestamptz, p_slot int) returns uuid language plpgsql as $f$
declare v_id uuid := gen_random_uuid(); v_s public.daily_stories%rowtype;
begin
  select * into v_s from public.daily_stories where id = pg_temp.zx_story(p_circle);
  insert into public.daily_posts (id, circle_id, user_id, story_id, local_date, slot, section, status, request_id, captured_at, captured_at_source, width, height, display_path, thumb_path, committed_at)
  values (v_id, v_s.circle_id, pg_temp.zx_u(p_user), v_s.id, v_s.local_date, p_slot, p_slot, 'ready', gen_random_uuid(), p_at, 'camera_client', 1080, 1440,
          v_s.circle_id || '/' || v_s.local_date || '/' || pg_temp.zx_u(p_user) || '/' || v_id || '/display.webp', v_s.circle_id || '/' || v_s.local_date || '/' || pg_temp.zx_u(p_user) || '/' || v_id || '/thumb.webp', p_at);
  insert into public.daily_contributions (circle_id, user_id, local_date) values (v_s.circle_id, pg_temp.zx_u(p_user), v_s.local_date) on conflict do nothing;
  return v_id;
end $f$;
-- a finalized story of a circle (UTC users): posts from the listed users; reveal 2026-06-16 08:00Z
create function pg_temp.zx_finalized(p_n int, p_users int[], p_limit int default 4) returns void language plpgsql as $f$
declare u int; i int := 0;
begin
  perform pg_temp.zx_circle(p_n, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', p_users, p_limit);
  foreach u in array p_users loop i := i + 1; perform pg_temp.zx_post(p_n, u, timestamptz '2026-06-15 07:00:00+00' + (i || ' minutes')::interval, 1); end loop;
  perform private.finalize_story_core(pg_temp.zx_story(p_n), timestamptz '2026-06-16 00:00:00+00');
end $f$;
create function pg_temp.zx_claims(p_at timestamptz) returns text language sql as $$
  select coalesce(string_agg(right(user_id::text, 2) || ':' || kind, ',' order by user_id, kind), 'none') from private.notify_claim_work(p_at, 100) where user_id::text like '00000000-0000-4000-8000-00000320%' $$;   -- files may share one request: only this file's users

-- one assertion per line; labels explain the rule. Results are collected so the plan can be set from the count.
create temp table zx_r (n serial, ok boolean, label text);
create function pg_temp.zx_check(p_ok boolean, p_label text) returns void language sql as $$ insert into zx_r (ok, label) values (coalesce(p_ok, false), p_label) $$;
-- an action (any expression returning text) and THEN a check, as two separate statements: the check sees the action's effects ($1 = the action's result)
create function pg_temp.zx_step(p_action text, p_check text, p_label text) returns void language plpgsql as $f$
declare v_r text; v_ok boolean;
begin
  execute 'select (' || p_action || ')::text' into v_r;
  execute 'select (' || p_check || ')' into v_ok using v_r;
  insert into zx_r (ok, label) values (coalesce(v_ok, false), p_label || case when coalesce(v_ok, false) then '' else ' [got ' || coalesce(v_r, 'null') || ']' end);
end $f$;

-- ===== A. daily budget: local date in extreme zones and across DST =============================================================================
update public.profiles set timezone = 'Pacific/Kiritimati' where id = pg_temp.zx_u(10);
update public.profiles set timezone = 'Pacific/Pago_Pago' where id = pg_temp.zx_u(11);
update public.profiles set timezone = 'Asia/Kolkata' where id = pg_temp.zx_u(12);
update public.profiles set timezone = 'Asia/Kathmandu' where id = pg_temp.zx_u(13);
update public.profiles set timezone = 'America/New_York' where id = pg_temp.zx_u(14);
select pg_temp.zx_check(private.notification_budget_take(pg_temp.zx_u(10), timestamptz '2026-06-15 10:30+00', 'capture') = date '2026-06-16', 'A1 UTC+14 (Kiritimati): 10:30Z is already the next local day');
select pg_temp.zx_check(private.notification_budget_take(pg_temp.zx_u(11), timestamptz '2026-06-15 10:30+00', 'capture') = date '2026-06-14', 'A2 UTC-11 (Pago Pago): 10:30Z is still the previous local day');
select pg_temp.zx_check(private.notification_budget_take(pg_temp.zx_u(12), timestamptz '2026-06-15 20:00+00', 'capture') = date '2026-06-16', 'A3 UTC+5:30 (Kolkata): 20:00Z is 01:30 the next day');
select pg_temp.zx_check(private.notification_budget_take(pg_temp.zx_u(13), timestamptz '2026-06-15 18:14+00', 'capture') = date '2026-06-15' and private.notification_budget_take(pg_temp.zx_u(13), timestamptz '2026-06-15 18:15+00', 'capture') = date '2026-06-16', 'A4 UTC+5:45 (Kathmandu): the local date changes at 18:15Z exactly');
select pg_temp.zx_step($a$select private.notification_budget_take(pg_temp.zx_u(14), timestamptz '2026-03-08 06:59+00', 'highlight')::text || private.notification_budget_take(pg_temp.zx_u(14), timestamptz '2026-03-08 07:30+00', 'highlight')::text$a$, $c$$1 = '2026-03-082026-03-08' and (select n from public.notification_daily_counts where user_id = pg_temp.zx_u(14) and local_date = date '2026-03-08') = 2$c$, $l$A5 New York spring-forward day (23 hours): 01:59 EST and 03:30 EDT are one local date, one counter$l$);
select pg_temp.zx_check(private.notification_budget_take(pg_temp.zx_u(14), timestamptz '2026-03-09 03:59+00', 'highlight') = date '2026-03-08' and private.notification_budget_take(pg_temp.zx_u(14), timestamptz '2026-03-09 04:00+00', 'highlight') = date '2026-03-09', 'A6 and local midnight on that day is 04:00Z (EDT), not 05:00Z');
select pg_temp.zx_step($a$select private.notification_budget_take(pg_temp.zx_u(14), timestamptz '2026-11-01 05:30+00', 'highlight')::text || private.notification_budget_take(pg_temp.zx_u(14), timestamptz '2026-11-01 06:30+00', 'highlight')::text$a$, $c$$1 = '2026-11-012026-11-01' and (select n from public.notification_daily_counts where user_id = pg_temp.zx_u(14) and local_date = date '2026-11-01') = 2$c$, $l$A7 fall-back day (25 hours): the repeated 01:30 hour is one local date, one counter$l$);
-- cap arithmetic: 12 reminder attempts in one day grant 9; the 10th slot belongs to a highlight; the 11th is refused
select pg_temp.zx_check((select count(*) filter (where d is not null) from (select private.notification_budget_take(pg_temp.zx_u(15), timestamptz '2026-06-15 09:00+00', 'capture') d from generate_series(1, 12)) q) = 9, 'A8 reminders take at most 9 of 10 slots');
select pg_temp.zx_check(private.notification_budget_take(pg_temp.zx_u(15), timestamptz '2026-06-15 09:00+00', 'highlight') is not null and private.notification_budget_take(pg_temp.zx_u(15), timestamptz '2026-06-15 09:00+00', 'highlight') is null, 'A9 the reserved slot goes to a highlight, then nothing');
update public.app_config set daily_notification_cap = 1;
select pg_temp.zx_check(private.notification_budget_take(pg_temp.zx_u(16), timestamptz '2026-06-15 09:00+00', 'capture') is null and private.notification_budget_take(pg_temp.zx_u(16), timestamptz '2026-06-15 09:00+00', 'highlight') is not null, 'A10 with a cap of 1 there are no reminders at all and one highlight');
update public.app_config set daily_notification_cap = 10;

-- ===== B. 1 and 6 section circles, DST and extreme-zone windows ====================================================================================
select pg_temp.zx_circle(1, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[1], 1);
select pg_temp.zx_circle(2, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[1], 6);
select pg_temp.zx_check((select count(*) from public.capture_reminders where story_id = pg_temp.zx_story(1) and user_id = pg_temp.zx_u(1)) = 1, 'B1 a 1-section circle has exactly one reminder');
select pg_temp.zx_check((select count(*) from public.capture_reminders where story_id = pg_temp.zx_story(2) and user_id = pg_temp.zx_u(1)) = 6, 'B2 a 6-section circle has six reminders');
select pg_temp.zx_check((select max(send_at) - min(send_at) from public.capture_reminders where story_id = pg_temp.zx_story(2) and user_id = pg_temp.zx_u(1)) = interval '15 hours', 'B3 six equal 3-hour sections: first and last reminder 15 hours apart');
select pg_temp.zx_check((select send_at from public.capture_reminders where story_id = pg_temp.zx_story(1) and user_id = pg_temp.zx_u(1)) = (select max(send_at) from public.capture_reminders where story_id = pg_temp.zx_story(2) and user_id = pg_temp.zx_u(1)), 'B4 the 1-section reminder and the last of the 6-section circle share an instant (23:30)');
select pg_temp.zx_ready(1);
select pg_temp.zx_step($a$select pg_temp.zx_claims(timestamptz '2026-06-15 08:31:00+00')$a$, $c$$1 = '01:capture' and (select count(*) from public.capture_reminders where user_id = pg_temp.zx_u(1) and status = 'claimed') = 1$c$, $l$B5 the first 6-section reminder (08:30) is one logical notification with one reminder$l$);
select pg_temp.zx_step($a$select pg_temp.zx_claims(timestamptz '2026-06-15 23:31:00+00')$a$, $c$$1 = '01:capture' and (select count(*) from public.capture_reminders where user_id = pg_temp.zx_u(1) and notify_claim_id = (select claim_id from public.notification_claims where user_id = pg_temp.zx_u(1) order by created_at desc limit 1)) = 2$c$, $l$B6 at 23:30 the 1-section reminder and the 6th of the other circle are CONSOLIDATED into one notification carrying both$l$);
-- the last section of the day ends at the member's local midnight, whatever the offset or DST: send time = local midnight - 30 minutes
select pg_temp.zx_circle(3, date '2026-03-08', timestamptz '2026-03-08 06:00:00+00', array[14], 6);
select pg_temp.zx_check((select count(*) from public.capture_reminders where story_id = pg_temp.zx_story(3)) = 6 and (select max(send_at) from public.capture_reminders where story_id = pg_temp.zx_story(3)) = (timestamp '2026-03-09 00:00' at time zone 'America/New_York') - interval '30 minutes', 'B7 spring-forward day: still six sections, the last reminder 30 minutes before local midnight (03:30Z)');
select pg_temp.zx_circle(4, date '2026-11-01', timestamptz '2026-11-01 12:00:00+00', array[14], 6);
select pg_temp.zx_check((select count(*) from public.capture_reminders where story_id = pg_temp.zx_story(4)) = 6 and (select max(send_at) from public.capture_reminders where story_id = pg_temp.zx_story(4)) = (timestamp '2026-11-02 00:00' at time zone 'America/New_York') - interval '30 minutes', 'B8 fall-back day: six sections, last reminder 30 minutes before local midnight (04:30Z)');
select pg_temp.zx_circle(5, date '2026-06-15', timestamptz '2026-06-14 12:00:00+00', array[10], 4);
select pg_temp.zx_check((select count(*) from public.capture_reminders where story_id = pg_temp.zx_story(5)) = 4 and (select max(send_at) from public.capture_reminders where story_id = pg_temp.zx_story(5)) = (timestamp '2026-06-16 00:00' at time zone 'Pacific/Kiritimati') - interval '30 minutes', 'B9 UTC+14: four sections, the last reminder at 23:30 local (09:30Z the same UTC day)');
select pg_temp.zx_circle(6, date '2026-06-15', timestamptz '2026-06-15 12:00:00+00', array[11], 4);
select pg_temp.zx_check((select count(*) from public.capture_reminders where story_id = pg_temp.zx_story(6)) = 4 and (select max(send_at) from public.capture_reminders where story_id = pg_temp.zx_story(6)) = (timestamp '2026-06-16 00:00' at time zone 'Pacific/Pago_Pago') - interval '30 minutes', 'B10 UTC-11: four sections, the last reminder at 23:30 local (10:30Z the next UTC day)');
-- the daily cap applied to reminders across a day of six sections
update public.app_config set daily_notification_cap = 3;
select pg_temp.zx_circle(7, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[2], 6);
select pg_temp.zx_ready(2);
select pg_temp.zx_check(pg_temp.zx_claims(timestamptz '2026-06-15 08:31+00') = '02:capture' and pg_temp.zx_claims(timestamptz '2026-06-15 11:31+00') = '02:capture' and pg_temp.zx_claims(timestamptz '2026-06-15 14:31+00') = 'none', 'B11 with a cap of 3 only two reminders go out (one slot is kept for a highlight); the third is not claimed');
select pg_temp.zx_check((select skip_reason from public.capture_reminders where story_id = pg_temp.zx_story(7) and user_id = pg_temp.zx_u(2) and k = 3) = 'daily_cap' and private.notification_budget_take(pg_temp.zx_u(2), timestamptz '2026-06-15 15:00+00', 'highlight') is not null, 'B12 the refused reminder is closed as daily_cap, and a highlight still fits');
update public.app_config set daily_notification_cap = 10;


-- ===== C. highlight eligibility edge cases ===========================================================================================================
select pg_temp.zx_ready(3); select pg_temp.zx_ready(4); select pg_temp.zx_ready(5); select pg_temp.zx_ready(6); select pg_temp.zx_ready(7);
select pg_temp.zx_finalized(20, array[3, 4, 5]);
insert into public.circle_memberships (circle_id, user_id, role, first_eligible_date) values (pg_temp.zx_k(20), pg_temp.zx_u(6), 'member', date '2026-06-16');   -- a late joiner (D17)
insert into public.circle_memberships (circle_id, user_id, role, first_eligible_date, left_at, left_reason) values (pg_temp.zx_k(20), pg_temp.zx_u(7), 'member', date '2026-06-15', timestamptz '2026-06-15 20:00+00', 'left');
insert into public.story_member_reveals (story_id, user_id, reveal_at) values (pg_temp.zx_story(20), pg_temp.zx_u(6), timestamptz '2026-06-16 08:00+00'), (pg_temp.zx_story(20), pg_temp.zx_u(7), timestamptz '2026-06-16 08:00+00') on conflict do nothing;
create temp table zx_c1 as select * from private.notify_claim_work(timestamptz '2026-06-16 08:00:00+00', 100) where user_id::text like '00000000-0000-4000-8000-00000320%';
select pg_temp.zx_check((select string_agg(right(user_id::text, 2), ',' order by user_id) from zx_c1) = '03,04,05', 'C1 members are claimed; a late joiner (first eligible the next day) and a former member are not');
select pg_temp.zx_check((select story_id from zx_c1 where user_id = pg_temp.zx_u(3)) = pg_temp.zx_story(20), 'C1b a single story is addressed by its id');
select pg_temp.zx_check((select string_agg(notify_status, ',' order by user_id) from public.story_member_reveals where story_id = pg_temp.zx_story(20) and user_id in (pg_temp.zx_u(6), pg_temp.zx_u(7))) = 'pending,pending', 'C2 the ineligible reveals stay pending (never announced)');
select pg_temp.zx_step($a$select pg_temp.zx_claims(timestamptz '2026-06-16 20:00:00+00')$a$, $c$$1 = 'none' and (select string_agg(notify_skip_reason, ',' order by user_id) from public.story_member_reveals where story_id = pg_temp.zx_story(20) and user_id in (pg_temp.zx_u(6), pg_temp.zx_u(7))) = 'stale,stale'$c$, $l$C3 at exactly 12 hours they are closed as stale$l$);
select pg_temp.zx_ready(8); select pg_temp.zx_ready(9);
select pg_temp.zx_finalized(21, array[8, 9]);
update public.story_member_reveals set reveal_at = timestamptz '2026-06-16 07:59:59+00' where story_id = pg_temp.zx_story(21) and user_id = pg_temp.zx_u(8);
update public.story_member_reveals set reveal_at = timestamptz '2026-06-16 08:00:00+00' where story_id = pg_temp.zx_story(21) and user_id = pg_temp.zx_u(9);
select pg_temp.zx_step($a$select pg_temp.zx_claims(timestamptz '2026-06-16 19:59:59+00')$a$, $c$$1 = '09:highlight' and (select notify_skip_reason from public.story_member_reveals where story_id = pg_temp.zx_story(21) and user_id = pg_temp.zx_u(8)) = 'stale'$c$, $l$C4 stale boundary: a reveal 12h0m0s old is stale, one second younger is announced$l$);
select pg_temp.zx_ready(31);
select pg_temp.zx_finalized(22, array[31]);
update public.story_member_reveals set reveal_at = timestamptz '2026-06-16 08:30+00' where story_id = pg_temp.zx_story(22);
select pg_temp.zx_step($a$select pg_temp.zx_claims(timestamptz '2026-06-16 08:29:59+00') || '/' || pg_temp.zx_claims(timestamptz '2026-06-16 08:30:00+00')$a$, $c$$1 = 'none/1f:highlight'$c$, $l$C5 a delayed reveal (08:30) is announced at 08:30:00 and not a second earlier$l$);
update public.notification_claims set state = 'sent' where user_id = pg_temp.zx_u(31) and state = 'claimed';
update public.story_member_reveals set notify_status = 'sent', notified_at = timestamptz '2026-06-16 08:30:05+00' where story_id = pg_temp.zx_story(22) and user_id = pg_temp.zx_u(31);
update public.daily_stories set manifest_stale_at = timestamptz '2026-06-16 09:00+00' where id = pg_temp.zx_story(22);
select private.regenerate_story_core(pg_temp.zx_story(22), timestamptz '2026-06-16 09:05+00');
select pg_temp.zx_step($a$select pg_temp.zx_claims(timestamptz '2026-06-16 09:10+00')$a$, $c$$1 = 'none' and (select notify_status from public.story_member_reveals where story_id = pg_temp.zx_story(22) and user_id = pg_temp.zx_u(31)) = 'sent'$c$, $l$C6 a regenerated story is never announced again$l$);
select pg_temp.zx_ready(32);
select pg_temp.zx_finalized(23, array[32]);
delete from public.daily_posts where story_id = pg_temp.zx_story(23);
select pg_temp.zx_check(pg_temp.zx_claims(timestamptz '2026-06-16 08:05+00') = 'none', 'C7 a finalized story whose photos were all removed is not announced');
select pg_temp.zx_ready(33);
select pg_temp.zx_finalized(24, array[33]);
update public.circles set deleted_at = timestamptz '2026-06-16 07:00+00' where id = pg_temp.zx_k(24);
select pg_temp.zx_check(pg_temp.zx_claims(timestamptz '2026-06-16 08:05+00') = 'none', 'C8 a story of a deleted circle is not announced');
select pg_temp.zx_ready(34);
select pg_temp.zx_finalized(25, array[34]); select pg_temp.zx_finalized(26, array[34]);
create temp table zx_c10 as select * from private.notify_claim_work(timestamptz '2026-06-16 08:10+00', 100) where user_id = pg_temp.zx_u(34);
select pg_temp.zx_check((select count(*) from zx_c10) = 1 and (select story_id from zx_c10) is null, 'C9 two stories at once are ONE notification with no story link (it opens Home)');
select pg_temp.zx_check((select count(distinct notify_claim_id) from public.story_member_reveals where user_id = pg_temp.zx_u(34) and notify_status = 'claimed') = 1 and (select coalesce(sum(n), 0) from public.notification_daily_counts where user_id = pg_temp.zx_u(34)) = 1, 'C10 both reveals share the claim and cost one budget slot');

-- ===== D. capture reminder release limits, expiry and sweep ============================================================================================
select pg_temp.zx_ready(17); select pg_temp.zx_ready(18); select pg_temp.zx_ready(19); select pg_temp.zx_ready(20);
select pg_temp.zx_circle(30, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[17], 4);
create temp table zx_d1 as select claim_id from private.notify_claim_work(timestamptz '2026-06-15 10:00:10+00', 100) where user_id = pg_temp.zx_u(17);
select pg_temp.zx_step($a$select private.notify_release_core(timestamptz '2026-06-15 10:00:20+00', (select claim_id from zx_d1))$a$, $c$$1 = 'released' and (select status || '/' || attempts from public.capture_reminders where story_id = pg_temp.zx_story(30) and k = 1) = 'pending/1'$c$, $l$D1 the first release returns the reminder to pending (attempt 1)$l$);
create temp table zx_d2 as select claim_id from private.notify_claim_work(timestamptz '2026-06-15 10:00:30+00', 100) where user_id = pg_temp.zx_u(17);
select pg_temp.zx_step($a$select private.notify_release_core(timestamptz '2026-06-15 10:00:40+00', (select claim_id from zx_d2))$a$, $c$$1 = 'released' and (select status || '/' || attempts from public.capture_reminders where story_id = pg_temp.zx_story(30) and k = 1) = 'pending/2'$c$, $l$D2 the second release too (attempt 2): at most two retries$l$);
create temp table zx_d3 as select claim_id from private.notify_claim_work(timestamptz '2026-06-15 10:00:50+00', 100) where user_id = pg_temp.zx_u(17);
select pg_temp.zx_step($a$select private.notify_release_core(timestamptz '2026-06-15 10:01:00+00', (select claim_id from zx_d3))$a$, $c$$1 = 'skipped' and (select status || '/' || skip_reason from public.capture_reminders where story_id = pg_temp.zx_story(30) and k = 1) = 'skipped/delivery_failed'$c$, $l$D3 the third release is refused: the reminder is dropped, never retried forever$l$);
select pg_temp.zx_check((select coalesce(sum(n), 0) from public.notification_daily_counts where user_id = pg_temp.zx_u(17)) = 0, 'D4 every release refunded its slot, exactly once each');
-- expiry: dispatch less than a minute before the section ends
select pg_temp.zx_circle(31, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[18], 4);
select count(*) from private.notify_claim_work(timestamptz '2026-06-15 14:31+00', 100) where user_id = pg_temp.zx_u(18);
select pg_temp.zx_step($a$select count(*) from private.notify_recheck_core(timestamptz '2026-06-15 14:59:30+00', array(select claim_id from public.notification_claims where user_id = pg_temp.zx_u(18) and state = 'claimed'))$a$, $c$$1 = '0' and (select skip_reason from public.capture_reminders where story_id = pg_temp.zx_story(31) and k = 2) = 'section_ended'$c$, $l$D5 a reminder rechecked with under a minute left in its section is never sent (section_ended)$l$);
-- sweep: never handed out -> released; handed out and unsettled -> lost, slot kept
select pg_temp.zx_circle(32, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[19], 4);
select count(*) from private.notify_claim_work(timestamptz '2026-06-15 10:01+00', 100) where user_id = pg_temp.zx_u(19);
select private.sweep_notification_claims(timestamptz '2026-06-15 10:10:59+00');
select pg_temp.zx_check((select state from public.notification_claims where user_id = pg_temp.zx_u(19)) = 'claimed', 'D6 the sweep leaves a claim younger than 10 minutes alone');
select private.sweep_notification_claims(timestamptz '2026-06-15 10:11:00+00');
select pg_temp.zx_check((select state from public.notification_claims where user_id = pg_temp.zx_u(19)) = 'released' and (select status from public.capture_reminders where story_id = pg_temp.zx_story(32) and k = 1) = 'pending', 'D7 at 10 minutes a claim that was never handed out is released (provably unsent)');
select pg_temp.zx_circle(33, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[20], 4);
select count(*) from private.notify_claim_work(timestamptz '2026-06-15 10:01+00', 100) where user_id = pg_temp.zx_u(20);
select count(*) from private.notify_recheck_core(timestamptz '2026-06-15 10:02+00', array(select claim_id from public.notification_claims where user_id = pg_temp.zx_u(20) and state = 'claimed'));
select private.sweep_notification_claims(timestamptz '2026-06-15 10:13+00');
select pg_temp.zx_check((select state from public.notification_claims where user_id = pg_temp.zx_u(20)) = 'lost' and (select skip_reason from public.capture_reminders where story_id = pg_temp.zx_story(33) and k = 1) = 'dispatch_lost' and (select coalesce(sum(n), 0) from public.notification_daily_counts where user_id = pg_temp.zx_u(20)) = 1, 'D8 a handed-out, unsettled claim is closed as lost, never retried, and keeps its budget slot');

-- ===== E. quiet hours across midnight and with a changed time zone ========================================================================================
select pg_temp.zx_ready(21); select pg_temp.zx_ready(22); select pg_temp.zx_ready(23);
select pg_temp.zx_circle(34, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[21], 4);
update public.notification_prefs set quiet_hours_start = '22:00', quiet_hours_end = '07:00' where user_id = pg_temp.zx_u(21);
select pg_temp.zx_step($a$select pg_temp.zx_claims(timestamptz '2026-06-15 19:01+00')$a$, $c$$1 like '%15:capture%'$c$, 'E1 22:00-07:00: a 19:00 reminder is outside the window and is sent');
select private.drop_unsendable_reminders(timestamptz '2026-06-15 23:31+00');
select pg_temp.zx_check((select skip_reason from public.capture_reminders where story_id = pg_temp.zx_story(34) and k = 4) = 'quiet_hours', 'E2 the 23:30 reminder is inside a window that wraps midnight: dropped, not deferred');
select pg_temp.zx_check(pg_temp.zx_claims(timestamptz '2026-06-16 07:05+00') = 'none', 'E3 and nothing is delivered after the window ends');
select pg_temp.zx_finalized(35, array[22]);
update public.notification_prefs set quiet_hours_start = '22:00', quiet_hours_end = '09:00' where user_id = pg_temp.zx_u(22);
select pg_temp.zx_step($a$select pg_temp.zx_claims(timestamptz '2026-06-16 08:30+00') || '/' || pg_temp.zx_claims(timestamptz '2026-06-16 08:59:59+00') || '/' || pg_temp.zx_claims(timestamptz '2026-06-16 09:00:00+00')$a$, $c$$1 = 'none/none/16:highlight'$c$, $l$E4 a highlight revealed at 08:00 inside 22:00-09:00 waits and is sent at 09:00:00 (half-open window)$l$);
-- the day's frozen zone decides, not today's profile zone
select pg_temp.zx_finalized(36, array[23]);
update public.member_day_windows set tz = 'Asia/Kolkata' where story_id = pg_temp.zx_story(36) and user_id = pg_temp.zx_u(23);
update public.profiles set timezone = 'America/New_York' where id = pg_temp.zx_u(23);
update public.notification_prefs set quiet_hours_start = '03:00', quiet_hours_end = '05:00' where user_id = pg_temp.zx_u(23);
update public.story_member_reveals set reveal_at = timestamptz '2026-06-16 22:00+00' where story_id = pg_temp.zx_story(36) and user_id = pg_temp.zx_u(23);
select pg_temp.zx_step($a$select pg_temp.zx_claims(timestamptz '2026-06-16 22:30+00') || '/' || pg_temp.zx_claims(timestamptz '2026-06-16 23:30+00')$a$, $c$$1 = 'none/17:highlight'$c$, $l$E5 the frozen day zone (Kolkata, 04:00 at 22:30Z) decides; a later profile zone change (New York) does not move the window$l$);

-- ===== F. tokens, sessions and offline sign-out reconciliation ============================================================================================
select pg_temp.zx_ready(24);
update public.push_tokens set updated_at = timestamptz '2026-06-06 12:01+00' where user_id = pg_temp.zx_u(24);
select pg_temp.zx_check(private.has_live_push_token(pg_temp.zx_u(24), timestamptz '2026-06-20 12:00+00'), 'F1 a device last registered 13 days 23 hours 59 minutes ago is still used');
update public.push_tokens set updated_at = timestamptz '2026-06-06 12:00+00' where user_id = pg_temp.zx_u(24);
select pg_temp.zx_check(not private.has_live_push_token(pg_temp.zx_u(24), timestamptz '2026-06-20 12:00+00'), 'F2 at exactly 14 days it is not (an offline sign-out cannot keep delivering for long)');
update public.push_tokens set updated_at = timestamptz '2026-06-19 00:00+00' where user_id = pg_temp.zx_u(24);
update auth.sessions set not_after = timestamptz '2026-06-20 11:00+00' where id = pg_temp.zx_s(24);
select pg_temp.zx_check(not private.has_live_push_token(pg_temp.zx_u(24), timestamptz '2026-06-20 12:00+00'), 'F3 a session past its not_after is dead');
update auth.sessions set not_after = timestamptz '2026-06-21 00:00+00' where id = pg_temp.zx_s(24);
select pg_temp.zx_check(private.has_live_push_token(pg_temp.zx_u(24), timestamptz '2026-06-20 12:00+00'), 'F4 and live again while it has not expired');
-- offline sign-out: A (25) keeps a server session; B (26) takes the same device
select pg_temp.zx_ready(25);
select pg_temp.zx_check(private.can_receive_push(pg_temp.zx_u(25), timestamptz '2026-06-15 12:00+00'), 'F5 control: the first account receives');
select private.register_push_token_core(pg_temp.zx_u(26), timestamptz '2026-06-15 12:05+00', pg_temp.zx_tok(25, 1), 'ios', pg_temp.zx_s(26));
select pg_temp.zx_check(not private.has_live_push_token(pg_temp.zx_u(25), timestamptz '2026-06-15 12:06+00') and private.has_live_push_token(pg_temp.zx_u(26), timestamptz '2026-06-15 12:06+00'), 'F6 the next account registers the same device: the token moves, the first account (whose server session still exists) stops receiving');
select pg_temp.zx_check(not private.can_receive_push(pg_temp.zx_u(26), timestamptz '2026-06-15 12:06+00'), 'F7 and the new account receives nothing until it opts in inside the app');
-- revocation between claim and dispatch, and a partially moved set of devices
select pg_temp.zx_ready(27, 3);
select pg_temp.zx_finalized(40, array[27]);
select count(*) from private.notify_claim_work(timestamptz '2026-06-16 08:00+00', 100) where user_id = pg_temp.zx_u(27);
update public.push_tokens set user_id = pg_temp.zx_u(26) where token = pg_temp.zx_tok(27, 3);
create temp table zx_f8 as select * from private.notify_recheck_core(timestamptz '2026-06-16 08:00:10+00', array(select claim_id from public.notification_claims where user_id = pg_temp.zx_u(27) and state = 'claimed'));
select pg_temp.zx_check((select cardinality(tokens) from zx_f8) = 2 and not (select pg_temp.zx_tok(27, 3) = any (tokens) from zx_f8), 'F8 a device reassigned after the claim is left out: only the account''s current devices are returned');
select pg_temp.zx_ready(28);
select pg_temp.zx_finalized(41, array[28]);
select count(*) from private.notify_claim_work(timestamptz '2026-06-16 08:00+00', 100) where user_id = pg_temp.zx_u(28);
delete from auth.sessions where id = pg_temp.zx_s(28);
select pg_temp.zx_step($a$select count(*) from private.notify_recheck_core(timestamptz '2026-06-16 08:00:10+00', array(select claim_id from public.notification_claims where user_id = pg_temp.zx_u(28) and state = 'claimed'))$a$, $c$$1 = '0' and (select notify_status from public.story_member_reveals where story_id = pg_temp.zx_story(41) and user_id = pg_temp.zx_u(28)) = 'pending'$c$, $l$F9 a session revoked between claim and dispatch hands nothing out and keeps the highlight for later$l$);

-- ===== G. in-app opt-in, devices and deduplication ===========================================================================================================
select pg_temp.zx_ready(29, 3);
update public.notification_prefs set push_opt_in_at = null where user_id = pg_temp.zx_u(29);
select pg_temp.zx_finalized(42, array[29]);
select pg_temp.zx_check(pg_temp.zx_claims(timestamptz '2026-06-16 08:00+00') not like '%1d:%', 'G1 a token that is live but whose account never opted in (older Android grants permission itself) is never delivered to');
update public.notification_prefs set push_opt_in_at = timestamptz '2026-06-16 08:01+00' where user_id = pg_temp.zx_u(29);
create temp table zx_g2 as select * from private.notify_claim_work(timestamptz '2026-06-16 08:02+00', 100) where user_id = pg_temp.zx_u(29);
select pg_temp.zx_check((select count(*) from zx_g2) = 1, 'G2 after the in-app opt-in the highlight (still pending) is announced');
select pg_temp.zx_check((select cardinality(tokens) from private.notify_recheck_core(timestamptz '2026-06-16 08:02:10+00', array(select claim_id from zx_g2))) = 3 and (select coalesce(sum(n), 0) from public.notification_daily_counts where user_id = pg_temp.zx_u(29)) = 1, 'G3 three devices are ONE logical notification and cost one slot');
select pg_temp.zx_ready(30);
select pg_temp.zx_finalized(43, array[30]);
select count(*) from private.notify_claim_work(timestamptz '2026-06-16 08:00+00', 100) where user_id = pg_temp.zx_u(30);
update public.notification_prefs set push_opt_in_at = null where user_id = pg_temp.zx_u(30);
select pg_temp.zx_step($a$select count(*) from private.notify_recheck_core(timestamptz '2026-06-16 08:00:10+00', array(select claim_id from public.notification_claims where user_id = pg_temp.zx_u(30) and state = 'claimed'))$a$, $c$$1 = '0' and (select state from public.notification_claims where user_id = pg_temp.zx_u(30)) = 'skipped'$c$, $l$G4 turning notifications off between claim and dispatch stops the send$l$);
-- the reminder path for an account with a live token that never opted in: never claimed at all (stays pending, untouched), claimed once it opts in
select pg_temp.zx_ready(35);
update public.notification_prefs set push_opt_in_at = null where user_id = pg_temp.zx_u(35);
select pg_temp.zx_circle(44, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[35], 4);
select pg_temp.zx_step($a$select pg_temp.zx_claims(timestamptz '2026-06-15 10:01+00')$a$, $c$$1 not like '%23:%' and (select status || '/' || (claimed_at is null)::text || '/' || attempts from public.capture_reminders where story_id = pg_temp.zx_story(44) and k = 1) = 'pending/true/0' and not exists (select 1 from public.notification_claims where user_id = pg_temp.zx_u(35)) and not exists (select 1 from public.notification_daily_counts where user_id = pg_temp.zx_u(35))$c$, 'G6 a reminder for an account that has not opted in is not claimed: it stays pending, untouched, with no claim and no budget taken');
select pg_temp.zx_check((select count(*) from private.claim_section_reminders(timestamptz '2026-06-15 10:02+00', 100) where user_id = pg_temp.zx_u(35)) = 0 and (select attempts from public.capture_reminders where story_id = pg_temp.zx_story(44) and k = 1) = 0, 'G6b the reminder claim itself never takes a not-opted-in account''s row (no claim-and-release churn), however often it runs');
select private.set_push_opt_in_core(pg_temp.zx_u(35), true, null);
select pg_temp.zx_check((select count(*) from private.notify_claim_work(timestamptz '2026-06-15 10:04+00', 100) where user_id = pg_temp.zx_u(35)) = 1, 'G7 after the in-app opt-in the same reminder is claimed (still within its section)');
-- the consent time is the server's
select pg_temp.zx_check((select push_opt_in_at from public.notification_prefs where user_id = pg_temp.zx_u(35)) > timestamptz '2026-12-01 00:00+00', 'G8 whatever a client sends, the stored opt-in time is the server clock (not a client-chosen value)');
select pg_temp.zx_check(pg_temp.zx_claims(timestamptz '2026-06-16 08:00:30+00') = 'none', 'G5 the same instant never claims the same items twice (deduplication)');

select count(*) as checks from zx_r;
select ok(ok, label) from zx_r order by n;
select * from finish();
rollback;
