-- Fix: the dispatcher could never claim through the Data API. PostgREST sessions (role authenticator) preload `safeupdate`, which
-- rejects any UPDATE or DELETE without a WHERE clause (SQLSTATE 21000), also inside security definer functions. Both statements on
-- the single-row public.notification_state lacked one. Direct SQL sessions (pgTAP, concurrency runner) do not load safeupdate, so
-- only the real chain showed it. Bodies are otherwise identical to migration 27. Guarded by test 330.

create or replace function private.notify_claim_work(p_as_of timestamptz, p_limit integer default 100)
returns table (claim_id uuid, user_id uuid, kind text, story_id uuid)
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '20s'
as $$
#variable_conflict use_column
declare
  v_cfg public.app_config%rowtype; r record; v_claim uuid; v_date date;
begin
  select * into v_cfg from public.app_config;
  if not v_cfg.notifications_enabled then return; end if;                                       -- the kill switch: claim nothing

  -- stale highlights are never sent (the owner-approved 12 hour cutoff); empty stories never are
  update public.story_member_reveals x set notify_status = 'skipped', notify_skip_reason = 'stale'
   where x.notify_status = 'pending' and x.reveal_at <= p_as_of - pg_catalog.make_interval(hours => v_cfg.stale_notification_hours);
  update public.story_member_reveals x set notify_status = 'skipped', notify_skip_reason = 'empty_story'
    from public.daily_stories s where s.id = x.story_id and s.status = 'empty' and x.notify_status = 'pending';

  perform private.drop_unsendable_reminders(p_as_of);                                          -- quiet hours (at send time or now) and lateness: dropped, never deferred

  -- ----- highlight-ready: one logical notification per user, all that became due ------------------------------------------------------
  for r in
    select d.user_id as uid, pg_catalog.array_agg(d.story_id order by d.reveal_at, d.story_id) as stories
      from (select x.user_id, x.story_id, x.reveal_at
              from public.story_member_reveals x
              join public.daily_stories s on s.id = x.story_id and s.status = 'finalized' and s.current_revision >= 1
              join public.profiles p on p.id = x.user_id and p.deletion_requested_at is null and p.onboarded_at is not null
              left join public.member_day_windows w on w.story_id = x.story_id and w.user_id = x.user_id
              left join public.notification_prefs np on np.user_id = x.user_id
             where x.notify_status = 'pending' and x.reveal_at <= p_as_of
               and coalesce(np.highlight_ready_enabled, true)
               and private.can_receive_push(x.user_id, p_as_of)
               and private.story_viewable(x.user_id, x.story_id, p_as_of)                       -- accessible NOW (membership, D17, circle, finalized)
               and exists (select 1 from private.story_visible_posts(x.story_id))               -- non-empty
               and not private.in_quiet_hours(np.quiet_hours_start, np.quiet_hours_end, coalesce(w.tz, p.timezone, 'UTC'), p_as_of)
             order by x.reveal_at, x.story_id, x.user_id
             limit p_limit
               for update of x skip locked) d
     group by d.user_id order by min(d.reveal_at)
  loop
    v_date := private.notification_budget_take(r.uid, p_as_of, 'highlight');
    v_claim := gen_random_uuid();
    if v_date is null then
      update public.story_member_reveals x set notify_status = 'skipped', notify_skip_reason = 'daily_cap'
       where x.user_id = r.uid and x.story_id = any (r.stories) and x.notify_status = 'pending';
      continue;
    end if;
    insert into public.notification_claims (claim_id, user_id, local_date, kind, created_at) values (v_claim, r.uid, v_date, 'highlight', p_as_of);
    update public.story_member_reveals x set notify_status = 'claimed', notify_claimed_at = p_as_of, notify_claim_id = v_claim, attempts = x.attempts + 1
     where x.user_id = r.uid and x.story_id = any (r.stories) and x.notify_status = 'pending';
    claim_id := v_claim; user_id := r.uid; kind := 'highlight';
    story_id := case when pg_catalog.cardinality(r.stories) = 1 then r.stories[1] else null end;   -- a single story deep-links to it; several go to Home
    return next;
  end loop;

  -- ----- section reminders: the Phase 4 at-most-once claim, then consolidate per user and take the budget --------------------------------
  for r in
    select c.user_id as uid, pg_catalog.array_agg(c.story_id order by c.send_at, c.section) as stories, pg_catalog.array_agg(c.section order by c.send_at, c.section) as sections
      from private.claim_section_reminders(p_as_of, p_limit) c
     group by c.user_id
  loop
    if not private.can_receive_push(r.uid, p_as_of) then                                    -- no usable token now: hand the rows back untouched (they stay eligible)
      update public.capture_reminders x set status = 'pending', claimed_at = null
        from rows from (pg_catalog.unnest(r.stories), pg_catalog.unnest(r.sections)) as u (sid, k)
       where x.story_id = u.sid and x.k = u.k and x.user_id = r.uid and x.status = 'claimed' and x.notify_claim_id is null;
      continue;
    end if;
    v_date := private.notification_budget_take(r.uid, p_as_of, 'capture');
    v_claim := gen_random_uuid();
    if v_date is null then
      update public.capture_reminders x set status = 'skipped', skip_reason = 'daily_cap'
        from rows from (pg_catalog.unnest(r.stories), pg_catalog.unnest(r.sections)) as u (sid, k)
       where x.story_id = u.sid and x.k = u.k and x.user_id = r.uid and x.status = 'claimed' and x.notify_claim_id is null;
      continue;
    end if;
    insert into public.notification_claims (claim_id, user_id, local_date, kind, created_at) values (v_claim, r.uid, v_date, 'capture', p_as_of);
    update public.capture_reminders x set notify_claim_id = v_claim
      from rows from (pg_catalog.unnest(r.stories), pg_catalog.unnest(r.sections)) as u (sid, k)
     where x.story_id = u.sid and x.k = u.k and x.user_id = r.uid and x.status = 'claimed' and x.notify_claim_id is null;
    claim_id := v_claim; user_id := r.uid; kind := 'capture'; story_id := null;
    return next;
  end loop;
  update public.notification_state set last_dispatch_at = p_as_of where singleton;             -- liveness: the dispatcher ran (written last, so concurrent claimers are not serialized by it)
end $$;

create or replace function private.notify_note_credential_error(p_as_of timestamptz) returns void
language sql security definer set search_path = ''
as $$ update public.notification_state set credential_error_at = p_as_of where singleton $$;

-- replacing a function fires the default-deny trigger; both are internal (called only by definer functions owned by postgres)
revoke all on function private.notify_claim_work(timestamptz, integer), private.notify_note_credential_error(timestamptz)
  from public, anon, authenticated, service_role;
