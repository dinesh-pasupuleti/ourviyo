-- Notification wording and accuracy; the false overdue alarm (release gates of 21 December 2026).
--   * The reminder text now says "Your photo window closes in 30 minutes", so it must not arrive late: a reminder is dropped (skip reason `late`) when it
--     is more than 5 minutes after its time, not 35, and the push lifetime is whatever is left of those 5 minutes (at least 60 s), never longer.
--     Section ends and quiet hours are checked as before. Highlights are unchanged (valid until the 12 hour stale cutoff; "yesterday" stays true).
--   * notify_overdue no longer fires for work that is never sent (a reminder whose section already has a photo, a highlight of an empty or unreachable story).
-- Rollback: supabase/rollback/20261222090000_notification_wording_accuracy.sql
set local role postgres;

create or replace function private.notify_work_due(p_as_of timestamptz) returns boolean
language sql stable security definer set search_path = ''
as $$
  select ((select c.notifications_enabled from public.app_config c) and (
    exists (select 1 from public.capture_reminders r join public.daily_stories s on s.id = r.story_id and s.status = 'open'
              join public.member_day_windows w on w.story_id = r.story_id and w.user_id = r.user_id and w.has_window
              left join public.notification_prefs np on np.user_id = r.user_id
             where r.status = 'pending' and r.send_at <= p_as_of and r.send_at > p_as_of - interval '5 minutes'
               and coalesce(np.capture_reminders_enabled, true)
               and not private.in_quiet_hours(np.quiet_hours_start, np.quiet_hours_end, w.tz, p_as_of)
               and private.can_receive_push(r.user_id, p_as_of)
               and exists (select 1 from public.circle_memberships m where m.circle_id = s.circle_id and m.user_id = r.user_id and m.left_at is null and m.first_eligible_date <= s.local_date)
               and not exists (select 1 from public.daily_posts d where d.circle_id = s.circle_id and d.user_id = r.user_id and d.local_date = s.local_date and d.section = r.k and d.status = 'ready'))
    or exists (select 1 from public.story_member_reveals x join public.daily_stories s on s.id = x.story_id and s.status = 'finalized'
                 join public.profiles pr on pr.id = x.user_id and pr.deletion_requested_at is null and pr.onboarded_at is not null
                 left join public.member_day_windows w on w.story_id = x.story_id and w.user_id = x.user_id
                 left join public.notification_prefs np on np.user_id = x.user_id
                where x.notify_status = 'pending' and x.reveal_at <= p_as_of and x.reveal_at > p_as_of - pg_catalog.make_interval(hours => (select c.stale_notification_hours from public.app_config c))
                  and coalesce(np.highlight_ready_enabled, true)
                  and not private.in_quiet_hours(np.quiet_hours_start, np.quiet_hours_end, coalesce(w.tz, pr.timezone, 'UTC'), p_as_of)
                  and private.can_receive_push(x.user_id, p_as_of)
                  and private.story_viewable(x.user_id, x.story_id, p_as_of)))
    -- receipts and unfinished claims are settled even while the switch is off (a dead token must still be removed)
    or exists (select 1 from public.push_deliveries d where d.receipt_checked_at is null and d.created_at <= p_as_of - interval '15 minutes' and d.created_at >= p_as_of - interval '24 hours'
                  and (d.receipt_claimed_until is null or d.receipt_claimed_until <= p_as_of))
    or exists (select 1 from public.notification_claims n where n.state = 'claimed' and n.created_at <= p_as_of - interval '1 minute')) $$;

create or replace function private.drop_unsendable_reminders(p_as_of timestamptz) returns integer
language plpgsql security definer set search_path = ''
as $$
declare v_n integer;
begin
  update public.capture_reminders x
     set status = 'skipped', skip_reason = case
           when x.send_at > p_as_of - interval '5 minutes' then 'quiet_hours'
           when exists (select 1 from public.daily_stories s join public.daily_posts d on d.circle_id = s.circle_id and d.local_date = s.local_date
                         where s.id = x.story_id and d.user_id = x.user_id and d.section = x.k and d.status = 'ready') then 'section_filled'
           else 'late' end
   where x.status = 'pending' and x.send_at <= p_as_of
     and (x.send_at <= p_as_of - interval '5 minutes'
          or exists (select 1 from public.member_day_windows w join public.notification_prefs np on np.user_id = x.user_id and np.quiet_hours_start is not null
                      where w.story_id = x.story_id and w.user_id = x.user_id and w.has_window
                        and (private.in_quiet_hours(np.quiet_hours_start, np.quiet_hours_end, w.tz, p_as_of)
                             or private.in_quiet_hours(np.quiet_hours_start, np.quiet_hours_end, w.tz, x.send_at))));
  get diagnostics v_n = row_count;
  return v_n;
end $$;

-- Work that the dispatcher would really send and that has waited 3 to 5 minutes (a reminder is dropped after 5). The earlier alarm also counted
-- reminders that a photo had suppressed and highlights of empty or unreachable stories, which are never sent and so looked overdue forever.
create or replace function private.notify_overdue_work(p_as_of timestamptz) returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.capture_reminders r join public.daily_stories s on s.id = r.story_id and s.status = 'open'
                   join public.member_day_windows w on w.story_id = r.story_id and w.user_id = r.user_id and w.has_window
                   left join public.notification_prefs np on np.user_id = r.user_id
                  where r.status = 'pending' and r.send_at <= p_as_of - interval '3 minutes' and r.send_at > p_as_of - interval '5 minutes'
                    and coalesce(np.capture_reminders_enabled, true)
                    and not private.in_quiet_hours(np.quiet_hours_start, np.quiet_hours_end, w.tz, p_as_of)
                    and private.can_receive_push(r.user_id, p_as_of)
                    and exists (select 1 from public.circle_memberships m where m.circle_id = s.circle_id and m.user_id = r.user_id and m.left_at is null and m.first_eligible_date <= s.local_date)
                    and not exists (select 1 from public.daily_posts d where d.circle_id = s.circle_id and d.user_id = r.user_id and d.local_date = s.local_date and d.section = r.k and d.status = 'ready'))
      or exists (select 1 from public.story_member_reveals x join public.daily_stories s on s.id = x.story_id and s.status = 'finalized'
                   join public.profiles pr on pr.id = x.user_id and pr.deletion_requested_at is null and pr.onboarded_at is not null
                   left join public.member_day_windows w on w.story_id = x.story_id and w.user_id = x.user_id
                   left join public.notification_prefs np on np.user_id = x.user_id
                  where x.notify_status = 'pending' and x.reveal_at <= p_as_of - interval '5 minutes'
                    and x.reveal_at > p_as_of - pg_catalog.make_interval(hours => (select c.stale_notification_hours from public.app_config c))
                    and coalesce(np.highlight_ready_enabled, true)
                    and not private.in_quiet_hours(np.quiet_hours_start, np.quiet_hours_end, coalesce(w.tz, pr.timezone, 'UTC'), p_as_of)
                    and private.can_receive_push(x.user_id, p_as_of)
                    and private.story_viewable(x.user_id, x.story_id, p_as_of)
                    and exists (select 1 from private.story_visible_posts(x.story_id))) $$;

create or replace function private.notify_recheck_core(p_as_of timestamptz, p_claims uuid[])
returns table (claim_id uuid, user_id uuid, kind text, story_id uuid, tag text, tokens text[], platforms text[], ttl_seconds integer, web jsonb)
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '15s'
as $$
#variable_conflict use_column
declare
  v_cfg public.app_config%rowtype; c record; v_left integer; v_ttl integer; v_story uuid; v_tokens text[]; v_plat text[]; v_web jsonb; v_count integer; v_first timestamptz;
begin
  select * into v_cfg from public.app_config;
  if p_claims is null or pg_catalog.cardinality(p_claims) > 200 then raise exception 'invalid_request' using errcode = '22023'; end if;
  for c in select n.claim_id as cid, n.user_id as uid, n.kind as k from public.notification_claims n where n.claim_id = any (p_claims) and n.state = 'claimed' order by n.created_at, n.claim_id for update of n loop
    -- account, switch and preferences first
    if not v_cfg.notifications_enabled then                                                   -- switched off in the meantime: nothing was sent, so keep everything for later
      update public.capture_reminders x set status = 'pending', claimed_at = null, notify_claim_id = null where x.notify_claim_id = c.cid and x.status = 'claimed';
      update public.story_member_reveals x set notify_status = 'pending', notify_claimed_at = null, notify_claim_id = null where x.notify_claim_id = c.cid and x.notify_status = 'claimed';
      perform private.notify_close_claim(c.cid, 'released');
      continue;
    end if;
    if not exists (select 1 from public.notification_prefs np where np.user_id = c.uid and np.push_opt_in_at is not null)   -- never without the in-app opt-in
       or not exists (select 1 from public.profiles p where p.id = c.uid and p.deletion_requested_at is null and p.onboarded_at is not null)   -- never to an account that has not onboarded
       or not coalesce((select case when c.k = 'capture' then np.capture_reminders_enabled else np.highlight_ready_enabled end from public.notification_prefs np where np.user_id = c.uid), true) then
      update public.capture_reminders x set status = 'skipped', skip_reason = 'recheck_account_or_prefs' where x.notify_claim_id = c.cid and x.status = 'claimed';
      update public.story_member_reveals x set notify_status = 'skipped', notify_skip_reason = 'recheck_account_or_prefs' where x.notify_claim_id = c.cid and x.notify_status = 'claimed';
      perform private.notify_close_claim(c.cid, 'skipped');
      continue;
    end if;
    if c.k = 'capture' then
      -- (1) the section is over or about to be (or the story is no longer open): closed for good
      update public.capture_reminders x set status = 'skipped', skip_reason = 'section_ended'
       where x.notify_claim_id = c.cid and x.status = 'claimed'
         and not exists (select 1 from public.daily_stories s
                           join public.member_day_windows w on w.story_id = s.id and w.user_id = x.user_id and w.has_window and w.active_opens_at is not null
                           join lateral private.section_effective(w.active_opens_at, w.opens_at, w.closes_at, s.photo_limit::integer) e on e.k = x.k
                           join public.circles ci on ci.id = s.circle_id and ci.deleted_at is null
                          where s.id = x.story_id and s.status = 'open' and p_as_of < e.ends_at - interval '60 seconds');
      -- (2) quiet hours (at the send instant or now): DROPPED, never deferred
      update public.capture_reminders x set status = 'skipped', skip_reason = 'quiet_hours'
        from public.member_day_windows w, public.notification_prefs np
       where x.notify_claim_id = c.cid and x.status = 'claimed' and w.story_id = x.story_id and w.user_id = x.user_id and np.user_id = x.user_id
         and (private.in_quiet_hours(np.quiet_hours_start, np.quiet_hours_end, w.tz, p_as_of) or private.in_quiet_hours(np.quiet_hours_start, np.quiet_hours_end, w.tz, x.send_at));
      -- (3) anything else that is only transiently ineligible (the section was filled, the member left): provably unsent, so the row goes back to
      --     pending untouched and stays eligible if the situation reverses (a removed photo makes the section reminder-eligible again)
      update public.capture_reminders x set status = 'pending', claimed_at = null, notify_claim_id = null
       where x.notify_claim_id = c.cid and x.status = 'claimed'
         and not (exists (select 1 from public.daily_stories s where s.id = x.story_id
                            and exists (select 1 from public.circle_memberships m where m.circle_id = s.circle_id and m.user_id = x.user_id and m.left_at is null and m.first_eligible_date <= s.local_date)
                            and not exists (select 1 from public.daily_posts d where d.circle_id = s.circle_id and d.user_id = x.user_id and d.local_date = s.local_date and d.section = x.k and d.status = 'ready')));
      select pg_catalog.count(*)::integer, pg_catalog.min(pg_catalog.floor(extract(epoch from (e.ends_at - p_as_of)))::integer), pg_catalog.min(x.send_at)
        into v_count, v_left, v_first
        from public.capture_reminders x
        join public.daily_stories s on s.id = x.story_id
        join public.member_day_windows w on w.story_id = s.id and w.user_id = x.user_id
        join lateral private.section_effective(w.active_opens_at, w.opens_at, w.closes_at, s.photo_limit::integer) e on e.k = x.k
       where x.notify_claim_id = c.cid and x.status = 'claimed';
      v_story := null;
      -- the text says the window closes in 30 minutes: the push may be delivered at most 5 minutes after it was due, never later
      v_ttl := greatest(60, least(coalesce(v_left, 60), 300 - pg_catalog.floor(extract(epoch from (p_as_of - coalesce(v_first, p_as_of))))::integer));                              -- never delivered after the earliest section ends
    else
      -- quiet hours saved since the claim: DEFER (back to pending, sent when they end, still bounded by the stale cutoff)
      update public.story_member_reveals x set notify_status = 'pending', notify_claimed_at = null, notify_claim_id = null
        from public.profiles pr
        left join public.notification_prefs np on np.user_id = pr.id
       where x.notify_claim_id = c.cid and x.notify_status = 'claimed' and pr.id = x.user_id
         and private.in_quiet_hours(np.quiet_hours_start, np.quiet_hours_end, coalesce((select w.tz from public.member_day_windows w where w.story_id = x.story_id and w.user_id = x.user_id), pr.timezone, 'UTC'), p_as_of);
      update public.story_member_reveals x set notify_status = 'skipped', notify_skip_reason = 'recheck_ineligible'
       where x.notify_claim_id = c.cid and x.notify_status = 'claimed'
         and not (private.story_viewable(x.user_id, x.story_id, p_as_of)
                  and exists (select 1 from private.story_visible_posts(x.story_id))
                  and x.reveal_at > p_as_of - pg_catalog.make_interval(hours => v_cfg.stale_notification_hours));
      select pg_catalog.count(*)::integer, case when pg_catalog.count(*) = 1 then pg_catalog.min(x.story_id::text)::uuid else null end,
             coalesce(pg_catalog.min(pg_catalog.floor(extract(epoch from (x.reveal_at + pg_catalog.make_interval(hours => v_cfg.stale_notification_hours) - p_as_of)))::integer), 60)
        into v_count, v_story, v_ttl
        from public.story_member_reveals x where x.notify_claim_id = c.cid and x.notify_status = 'claimed';
      v_ttl := greatest(60, v_ttl);
    end if;
    if coalesce(v_count, 0) = 0 then perform private.notify_close_claim(c.cid, case when c.k = 'highlight' then 'released' else 'skipped' end); continue; end if;
    -- the CURRENT tokens and web subscriptions of this account only, for the transports of this run
    v_tokens := null; v_plat := null; v_web := null;
    if private.push_transport_on('web') then
      select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', w.id, 'endpoint', w.endpoint, 'p256dh', w.p256dh, 'auth', w.auth, 'origin', w.origin) order by w.updated_at desc, w.id)
        into v_web from public.web_push_subscriptions w join auth.sessions s on s.id = w.session_id and s.user_id = w.user_id
       where w.user_id = c.uid and (s.not_after is null or s.not_after > p_as_of) and w.updated_at > p_as_of - interval '14 days';
    end if;
    select pg_catalog.array_agg(t.token order by t.updated_at desc, t.token), pg_catalog.array_agg(t.platform order by t.updated_at desc, t.token)
      into v_tokens, v_plat from public.push_tokens t join auth.sessions s on s.id = t.session_id and s.user_id = t.user_id
     where private.push_transport_on('expo') and t.user_id = c.uid and (s.not_after is null or s.not_after > p_as_of) and t.updated_at > p_as_of - interval '14 days';                 -- only tokens whose registering session is still alive
    if v_tokens is null and v_web is null then
      update public.capture_reminders x set status = 'pending', claimed_at = null, notify_claim_id = null where x.notify_claim_id = c.cid and x.status = 'claimed';   -- no usable token: unsent, stays eligible
      update public.story_member_reveals x set notify_status = 'pending', notify_claimed_at = null, notify_claim_id = null where x.notify_claim_id = c.cid and x.notify_status = 'claimed';
      perform private.notify_close_claim(c.cid, 'released');
      continue;
    end if;
    update public.notification_claims n set state = 'dispatching', dispatched_at = p_as_of where n.claim_id = c.cid;      -- tokens are handed out ONCE: a second recheck of this claim returns nothing
    claim_id := c.cid; user_id := c.uid; kind := c.k; story_id := v_story; tag := private.notification_tag(c.uid);
    tokens := coalesce(v_tokens, '{}'); platforms := coalesce(v_plat, '{}'); web := coalesce(v_web, '[]'::jsonb); ttl_seconds := v_ttl;
    return next;
  end loop;
end $$;

create or replace function private.scheduler_tick(p_as_of timestamptz default pg_catalog.clock_timestamp()) returns jsonb
language plpgsql security definer set search_path = '' set statement_timeout = '50s'
as $$
declare v_frozen integer := 0; v_expired integer := 0; v_jobs integer := 0; v_orphans integer := 0; v_ok boolean := true;
        v_note text; v_started timestamptz := pg_catalog.clock_timestamp();
        v_fin jsonb := '{}'::jsonb; v_regen jsonb := '{}'::jsonb; v_nnote text; v_lost integer := 0;
begin
  if not pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtext('ourviyo_scheduler_tick')) then
    return pg_catalog.jsonb_build_object('skipped', true);
  end if;
  begin v_frozen := private.freeze_due_circles(p_as_of); exception when others then v_ok := false; end;
  begin v_expired := private.sweep_expired_pending(p_as_of); exception when others then v_ok := false; end;
  begin v_fin := private.finalize_due_stories(p_as_of, 100); exception when others then v_ok := false; end;
  begin v_jobs := private.process_deletion_jobs(5, p_as_of); exception when others then v_ok := false; end;
  begin v_regen := private.regenerate_stale_stories(p_as_of, 100); exception when others then v_ok := false; end;
  if pg_catalog.floor(pg_catalog.date_part('minute', p_as_of))::integer % 10 = 0 then
    begin v_orphans := private.sweep_orphan_objects(p_as_of); exception when others then v_ok := false; end;
  end if;
  begin v_note := private.invoke_cleanup(p_as_of); exception when others then v_note := 'cleanup:invoke_failed'; end;
  begin perform private.drop_unsendable_reminders(p_as_of); exception when others then v_ok := false; end;
  begin v_lost := private.sweep_notification_claims(p_as_of); exception when others then v_ok := false; end;
  begin v_nnote := private.invoke_notifications(p_as_of); exception when others then v_nnote := 'notify_invoke_failed'; end;
  if exists (select 1 from public.deletion_jobs d where d.status = 'failed' and d.attempts >= 5) then v_ok := false; end if;   -- needs an operator
  if exists (select 1 from public.storage_cleanup_queue q where q.dead_at is not null) then v_ok := false; end if;            -- dead cleanup row
  if exists (select 1 from public.storage_cleanup_queue q
              where q.dead_at is null and q.next_attempt_at <= p_as_of - interval '30 minutes'
                and (q.claimed_until is null or q.claimed_until <= p_as_of)) then v_ok := false; end if;   -- cleanup is stuck
  if exists (select 1 from public.daily_stories s join public.circles c on c.id = s.circle_id and c.deleted_at is null
              where s.status = 'open' and s.finalize_after <= p_as_of - interval '15 minutes') then v_ok := false; end if;   -- finalization overdue
  if exists (select 1 from public.daily_stories s join public.circles c on c.id = s.circle_id and c.deleted_at is null
              where s.status = 'finalized' and s.manifest_stale_at <= p_as_of - interval '15 minutes') then v_ok := false; end if;   -- regeneration overdue
  if exists (select 1 from public.daily_stories s join public.circles c on c.id = s.circle_id and c.deleted_at is null
              where s.status in ('open', 'finalized') and s.attempts >= 3) then v_ok := false; end if;   -- repeated failures
  if coalesce((v_fin ->> 'failed')::integer, 0) > 0 or coalesce((v_regen ->> 'failed')::integer, 0) > 0 then
    v_note := pg_catalog.left(coalesce(v_note || ':', '') || 'story_retry', 60);
  end if;
  if v_nnote = 'notify_invoked' then v_nnote := null; end if;                                   -- a plain invocation is not a note unless an alarm follows
  -- notifications: the dispatcher is overdue when SENDABLE work has been due for 3 minutes without any dispatch, a claim was lost, or receipts are late
  if (select c.notifications_enabled from public.app_config c) and private.notify_overdue_work(p_as_of)
     and coalesce((select s.last_dispatch_at from public.notification_state s), '-infinity'::timestamptz) <= p_as_of - interval '3 minutes' then
    v_ok := false; v_nnote := pg_catalog.left(coalesce(v_nnote || ':', '') || 'notify_overdue', 60);   -- classes are appended: one alarm never hides another
  end if;
  if exists (select 1 from public.notification_state ns where ns.credential_error_at > p_as_of - interval '30 minutes') then
    v_ok := false; v_nnote := pg_catalog.left(coalesce(v_nnote || ':', '') || 'notify_credentials', 60);   -- classes are appended: one alarm never hides another
  end if;
  if v_lost > 0 or exists (select 1 from public.push_deliveries d where d.receipt_checked_at is null and d.created_at <= p_as_of - interval '45 minutes') then
    v_ok := false; v_nnote := pg_catalog.left(coalesce(v_nnote || ':', '') || 'notify_lost_or_late', 60);   -- classes are appended: one alarm never hides another
  end if;
  if v_nnote is not null then v_note := pg_catalog.left(coalesce(v_note || ':', '') || v_nnote, 60); end if;
  insert into public.job_runs (job, started_at, finished_at, ok, note) values ('tick', v_started, pg_catalog.clock_timestamp(), v_ok, v_note);
  return pg_catalog.jsonb_build_object('frozen', v_frozen, 'expired', v_expired, 'jobs', v_jobs, 'orphans', v_orphans, 'cleanup', v_note,
                                       'finalize', v_fin, 'regenerate', v_regen, 'notify', v_nnote, 'lost', v_lost, 'ok', v_ok);
end $$;
revoke all on function private.notify_work_due(timestamptz), private.drop_unsendable_reminders(timestamptz), private.notify_overdue_work(timestamptz),
  private.notify_recheck_core(timestamptz, uuid[]), private.scheduler_tick(timestamptz)
  from public, anon, authenticated, service_role;
