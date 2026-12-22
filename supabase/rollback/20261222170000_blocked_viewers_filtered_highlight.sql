-- Restores the previous behaviour: a viewer with hidden photos gets no manifest, and the recheck does not look at hidden photos.
set local role postgres;
create or replace function private.get_story_core(p_uid uuid, p_as_of timestamptz, p_story uuid) returns jsonb
language plpgsql stable security definer set search_path = '' set statement_timeout = '8s'
as $$
declare v_s public.daily_stories%rowtype; v_circle text; v_manifest jsonb; v_reveal timestamptz; v_posts jsonb; v_people jsonb; v_hidden boolean;
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if p_story is null or not private.story_viewable(p_uid, p_story, p_as_of) then
    raise exception 'not_available' using errcode = 'P0002';                             -- one answer for missing, early and forbidden
  end if;
  select * into v_s from public.daily_stories s where s.id = p_story;
  select c.name into v_circle from public.circles c where c.id = v_s.circle_id;
  select r.reveal_at into v_reveal from public.story_member_reveals r where r.story_id = p_story and r.user_id = p_uid;
  if v_s.manifest_stale_at is null then                                                   -- never serve a stale manifest
    select m.manifest into v_manifest from public.story_manifests m where m.story_id = p_story and m.revision = v_s.current_revision;
  end if;
  v_hidden := exists (select 1 from private.story_visible_posts(p_story) p where private.hidden_from(p_uid, p.user_id, p.post_id));
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'id', p.post_id, 'user_id', p.user_id, 'width', p.width, 'height', p.height, 'caption', p.caption,
           'chapter', case p.chapter when 1 then 'morning' when 2 then 'afternoon' when 3 then 'evening' else 'night' end,
           'order', p.ord) order by p.ord), '[]'::jsonb)
    into v_posts from private.story_visible_posts(p_story) p where not private.hidden_from(p_uid, p.user_id, p.post_id);
  if v_posts = '[]'::jsonb then raise exception 'not_available' using errcode = 'P0002'; end if;   -- nothing visible: same as no story (review L1)
  -- A manifest names every photo, so a viewer with anything hidden never receives it: ids and counts would reveal a block.
  if v_hidden then v_manifest := null; end if;
  -- a manifest must list exactly the visible photos; otherwise it is withheld and the collage is used (review L1)
  if v_manifest is not null and (select pg_catalog.array_agg(x order by x) from pg_catalog.jsonb_array_elements_text(v_manifest -> 'collage' -> 'order') x)
                             is distinct from (select pg_catalog.array_agg(a.post_id::text order by a.post_id::text) from private.story_visible_posts(p_story) a) then
    v_manifest := null;
  end if;
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('user_id', pr.id, 'display_name', pr.display_name) order by pr.id), '[]'::jsonb)
    into v_people
    from public.profiles pr
   where pr.id in (select p.user_id from private.story_visible_posts(p_story) p where not private.hidden_from(p_uid, p.user_id, p.post_id));
  return pg_catalog.jsonb_build_object(
    'story_id', v_s.id, 'circle_id', v_s.circle_id, 'circle_name', v_circle, 'local_date', v_s.local_date,
    'revision', v_s.current_revision, 'updating', v_s.manifest_stale_at is not null or (v_manifest is null and not v_hidden),
    'reveal_at', v_reveal, 'manifest', v_manifest, 'posts', v_posts, 'contributors', v_people);
end $$;

CREATE OR REPLACE FUNCTION private.notify_recheck_core(p_as_of timestamp with time zone, p_claims uuid[])
 RETURNS TABLE(claim_id uuid, user_id uuid, kind text, story_id uuid, tag text, tokens text[], platforms text[], ttl_seconds integer, web jsonb)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET lock_timeout TO '5s'
 SET statement_timeout TO '15s'
AS $function$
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
                           join lateral private.section_effective(w.active_opens_at, w.opens_at, w.closes_at, s.photo_limit::integer, w.tz) e on e.k = x.k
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
        join lateral private.section_effective(w.active_opens_at, w.opens_at, w.closes_at, s.photo_limit::integer, w.tz) e on e.k = x.k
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
end $function$;

drop function if exists private.build_manifest_for_viewer_v1(uuid, uuid);
drop function if exists private.story_items_for_viewer_v1(uuid, uuid);
