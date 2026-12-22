-- Blocking keeps the animation. A viewer with a block (either way) or a report in a story used to get no manifest and so only the photo grid.
-- Now get_story builds the viewer's OWN manifest from the photos they may see: scenes regrouped, layouts and pacing for that count (no empty
-- slots), no hidden id, caption or count anywhere in it. Everyone else still gets the shared manifest. The table policy that withholds the shared
-- manifest from such viewers is unchanged. The notification recheck (just before sending) now also drops a highlight whose every photo is hidden
-- from the recipient by a block made after the claim. Read-only generators; no table, grant or client function changes.
set local role postgres;

create function private.story_items_for_viewer_v1(p_story uuid, p_viewer uuid)
returns table (ord integer, post_id uuid, chapter smallint, scene integer, k integer, landscape boolean)
language sql stable security definer set search_path = ''
as $$
  with items as (
    select d.id, d.user_id,
           private.story_chapter(pg_catalog.timezone(coalesce(mw.tz, 'UTC'), coalesce(d.captured_at, d.committed_at, d.created_at))) as chapter,
           private.story_chapter_key(pg_catalog.timezone(coalesce(mw.tz, 'UTC'), coalesce(d.captured_at, d.committed_at, d.created_at))) as ckey,
           coalesce(d.captured_at, d.committed_at, d.created_at) as t,
           coalesce(d.section, d.slot, 0) as sec,
           coalesce(d.width > d.height, false) as landscape
      from public.daily_posts d
      join public.profiles pr on pr.id = d.user_id and pr.deletion_requested_at is null   -- an author being deleted is out at once (review M2)
      left join public.member_day_windows mw on mw.story_id = d.story_id and mw.user_id = d.user_id
     where d.story_id = p_story and d.status = 'ready'
       and not private.hidden_from(p_viewer, d.user_id, d.id)),   -- a block either way, or the viewer's own report: out before grouping and pacing
  ordered as (
    select i.*,
           (pg_catalog.row_number() over (order by i.chapter, i.ckey, i.t, i.user_id, i.sec, i.id) - 1)::integer as ord,
           (pg_catalog.row_number() over (partition by i.chapter order by i.ckey, i.t, i.user_id, i.sec, i.id) - 1)::integer as ci
      from items i),
  g as (select private.story_group_size(pg_catalog.count(*)::integer) as g from items),
  chap as (   -- ceil(m/g) scenes per chapter; sizes differ by at most one, larger first
    select z.chapter, z.m / z.s as q, z.m % z.s as r
      from (select o.chapter, pg_catalog.count(*)::integer as m, ((pg_catalog.count(*)::integer + g.g - 1) / g.g) as s
              from ordered o cross join g group by o.chapter, g.g) z),
  placed as (
    select o.ord, o.id, o.chapter, o.landscape,
           case when o.ci < (c.q + 1) * c.r then o.ci / (c.q + 1) else c.r + (o.ci - (c.q + 1) * c.r) / c.q end as scene
      from ordered o join chap c on c.chapter = o.chapter)
  select p.ord, p.id, p.chapter, p.scene,
         (pg_catalog.count(*) over (partition by p.chapter, p.scene))::integer as k, p.landscape
    from placed p $$;
alter function private.story_items_for_viewer_v1(uuid, uuid) owner to postgres;

create function private.build_manifest_for_viewer_v1(p_story uuid, p_viewer uuid) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_story public.daily_stories%rowtype;
  v_n integer; v_chapters integer; v_title integer; v_budget integer; v_weight integer;
  v_chapter_json jsonb; v_cover uuid; v_total integer; v_order jsonb;
begin
  select * into v_story from public.daily_stories s where s.id = p_story;
  if not found then raise exception 'story_not_found' using errcode = 'P0002'; end if;
  select pg_catalog.count(*)::integer, pg_catalog.count(distinct i.chapter)::integer into v_n, v_chapters from private.story_items_for_viewer_v1(p_story, p_viewer) i;
  if v_n = 0 then return null; end if;

  -- pacing: target minus chapter cards (none up to 4 photos, 1.2 s up to 12, then 1.5 s), shared by weight (2 + k), each scene
  -- clamped to 2.8-8.0 s and rounded down to 100 ms (the floor binds only for a single photo inside a 5-12 photo story)
  v_title := case when v_n <= 4 then 0 when v_n <= 12 then 1200 else 1500 end;
  v_budget := private.story_target_ms(v_n) - v_title * v_chapters;
  select pg_catalog.sum(2 + z.k)::integer into v_weight
    from (select distinct i.chapter, i.scene, i.k from private.story_items_for_viewer_v1(p_story, p_viewer) i) z;

  with sc as (
    select i.chapter, i.scene, i.k,
           (pg_catalog.count(*) filter (where i.landscape))::integer as l,
           case when v_n = 1 then 7000
                else least(8000, greatest(2800, ((v_budget * (2 + i.k)) / v_weight / 100) * 100)) end as ms,
           pg_catalog.jsonb_agg(i.post_id order by i.ord) as posts
      from private.story_items_for_viewer_v1(p_story, p_viewer) i group by i.chapter, i.scene, i.k),
  ch as (
    select sc.chapter,
           pg_catalog.jsonb_build_object(
             'key', case sc.chapter when 1 then 'morning' when 2 then 'afternoon' when 3 then 'evening' else 'night' end,
             'title_ms', v_title,
             'scenes', pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                         'layout', 'g' || sc.k || 'l' || sc.l,
                         'variant', (sc.chapter + sc.scene) % 4,      -- per chapter, so a deletion elsewhere never changes it
                         'ms', sc.ms,
                         'posts', sc.posts) order by sc.scene)) as obj,
           v_title + pg_catalog.sum(sc.ms)::integer as ms
      from sc group by sc.chapter)
  select pg_catalog.jsonb_agg(ch.obj order by ch.chapter), pg_catalog.sum(ch.ms)::integer into v_chapter_json, v_total from ch;

  select i.post_id into v_cover from private.story_items_for_viewer_v1(p_story, p_viewer) i order by i.ord limit 1;
  select pg_catalog.jsonb_agg(i.post_id order by i.ord) into v_order from private.story_items_for_viewer_v1(p_story, p_viewer) i;

  return pg_catalog.jsonb_build_object(
    'manifest_version', 1,
    'generator_version', '1',
    'story_id', v_story.id,
    'circle_id', v_story.circle_id,
    'local_date', v_story.local_date,
    'photo_count', v_n,
    'cover_post_id', v_cover,
    'duration_ms', v_total,
    'chapters', v_chapter_json,
    'collage', pg_catalog.jsonb_build_object('order', v_order));
end $$;
alter function private.build_manifest_for_viewer_v1(uuid, uuid) owner to postgres;
revoke all on function private.story_items_for_viewer_v1(uuid, uuid), private.build_manifest_for_viewer_v1(uuid, uuid) from public, anon, authenticated, service_role;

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
    -- A viewer with anything hidden gets their OWN manifest, built from the photos they may see only (scenes regrouped, pacing and layouts for that
  -- count), so it names no hidden id or caption and its counts do not reveal a block. Only when the shared manifest is fresh: otherwise 'updating'.
  if v_hidden and v_manifest is not null then
    v_manifest := private.manifest_document(private.build_manifest_for_viewer_v1(p_story, p_uid), v_s.current_revision);
  end if;
  -- a manifest must list exactly the visible photos; otherwise it is withheld and the collage is used (review L1)
  if v_manifest is not null and (select pg_catalog.array_agg(x order by x) from pg_catalog.jsonb_array_elements_text(v_manifest -> 'collage' -> 'order') x)
                             is distinct from (select pg_catalog.array_agg(a.post_id::text order by a.post_id::text) from private.story_visible_posts(p_story) a
                                  where not private.hidden_from(p_uid, a.user_id, a.post_id)) then   -- exactly what THIS viewer may see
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
                  and exists (select 1 from private.story_visible_posts(x.story_id) y where not private.hidden_from(x.user_id, y.user_id, y.post_id))   -- something this recipient may still see (a block since the claim)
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
