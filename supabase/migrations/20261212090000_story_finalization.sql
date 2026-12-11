-- Migration 22 (Phase 5, stage 5.1): story finalization, deterministic manifest generation (v1) and regeneration.
-- docs/PHASE5_PLAN.md sections 0, 0.1, 0.2, 2.1-2.4 and 2.7; docs/ARCHITECTURE.md sections 4 ("Finalization"), 7 and 9.
--   * build_manifest_v1(story): a PURE function of the story's ready posts and their frozen zones (no clock, no randomness).
--     Chapters by capture time in the contributor's frozen zone (morning 05-12, afternoon 12-17, evening 17-21, night 21-05,
--     wrap-around from 21:00), stable tie-breakers, adaptive grouping and pacing (owner P5-D1 targets), layout ids g<k>l<L>,
--     per-chapter variants, cover = first photo, content_hash over the body without the revision.
--   * finalize_story_core(story, as_of): the finalization barrier (circle share -> story update -> member-day rows ascending),
--     open -> finalized (revision 1) or empty. Never locks post rows (a deletion holding a post row can never wait on it).
--   * regenerate_story_core(story, as_of): same barrier; rebuilds with the story's ORIGINAL generator version, swaps the
--     revision atomically, purges superseded revisions, and clears manifest_stale_at only if it is unchanged since the read.
--   * finalize_due_stories / regenerate_stale_stories: bounded per-story isolation (one failure never blocks another),
--     backoff in locked_until, wired into scheduler_tick with two heartbeat alarms (overdue finalization or regeneration).
--   * Fix (finding 0.2): delete_post_core locks the story row FOR NO KEY UPDATE instead of FOR SHARE, so two deletions in a
--     finalized story can no longer deadlock on the stale-flag update. Same position in the lock order.
--   * The stale triggers now record the LATEST deletion instant (was: the first), so the compare-and-clear guard is meaningful.
-- No client grants: every new function is executable by its owner only (the tick runs as postgres from pg_cron).
set local role postgres;

alter table public.daily_stories add column last_error text;   -- SQLSTATE of the last failed finalization or regeneration (no ids); not granted to clients

-- ===== pacing and chapters (immutable helpers) ==========================================================================
-- Target total duration in ms for n photos: piecewise linear through the approved bands (docs/PHASE5_PLAN.md 0.1).
create function private.story_target_ms(p_n integer) returns integer
language plpgsql immutable set search_path = ''
as $$
declare
  xs integer[] := array[1, 2, 4, 5, 12, 13, 24, 25, 60, 61, 120];
  ys integer[] := array[7000, 10500, 15000, 19000, 28000, 31000, 42000, 46000, 62000, 66000, 86000];
  i integer;
begin
  if p_n is null or p_n < 1 then return 0; end if;
  if p_n >= 120 then return 86000; end if;
  for i in 1 .. pg_catalog.array_length(xs, 1) - 1 loop
    if p_n >= xs[i] and p_n <= xs[i + 1] then
      return ys[i] + ((ys[i + 1] - ys[i]) * (p_n - xs[i])) / (xs[i + 1] - xs[i]);   -- integer arithmetic: deterministic
    end if;
  end loop;
  return 86000;
end $$;

-- Photos per scene for a story of n photos.
create function private.story_group_size(p_n integer) returns integer
language sql immutable set search_path = ''
as $$ select case when p_n <= 4 then 1 when p_n <= 12 then 2 when p_n <= 24 then 3 when p_n <= 60 then 4 when p_n <= 90 then 5 else 6 end $$;

-- Chapter (1 morning, 2 afternoon, 3 evening, 4 night) and the chapter-local sort key of a local wall-clock time.
create function private.story_chapter(p_local timestamp) returns smallint
language sql immutable set search_path = ''
as $$ select (case when p_local::time >= time '05:00' and p_local::time < time '12:00' then 1
                   when p_local::time >= time '12:00' and p_local::time < time '17:00' then 2
                   when p_local::time >= time '17:00' and p_local::time < time '21:00' then 3
                   else 4 end)::smallint $$;
create function private.story_chapter_key(p_local timestamp) returns interval
language sql immutable set search_path = ''
as $$ select case when p_local::time >= time '21:00' then p_local::time - time '21:00'     -- night wraps around from 21:00
                  when p_local::time < time '05:00' then (p_local::time - time '00:00') + interval '3 hours'
                  else p_local::time - time '00:00' end $$;

-- ===== generator v1 ======================================================================================================
-- The ready posts of a story in story order, with chapter, scene and orientation. A pure read; the caller holds the barrier.
create function private.story_items_v1(p_story uuid)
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
     where d.story_id = p_story and d.status = 'ready'),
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

-- The manifest BODY (no revision, no content_hash), or null when the story has no ready post.
create function private.build_manifest_v1(p_story uuid) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_story public.daily_stories%rowtype;
  v_n integer; v_chapters integer; v_title integer; v_budget integer; v_weight integer;
  v_chapter_json jsonb; v_cover uuid; v_total integer; v_order jsonb;
begin
  select * into v_story from public.daily_stories s where s.id = p_story;
  if not found then raise exception 'story_not_found' using errcode = 'P0002'; end if;
  select pg_catalog.count(*)::integer, pg_catalog.count(distinct i.chapter)::integer into v_n, v_chapters from private.story_items_v1(p_story) i;
  if v_n = 0 then return null; end if;

  -- pacing: target minus chapter cards (none up to 4 photos, 1.2 s up to 12, then 1.5 s), shared by weight (2 + k), each scene
  -- clamped to 2.8-8.0 s and rounded down to 100 ms (the floor binds only for a single photo inside a 5-12 photo story)
  v_title := case when v_n <= 4 then 0 when v_n <= 12 then 1200 else 1500 end;
  v_budget := private.story_target_ms(v_n) - v_title * v_chapters;
  select pg_catalog.sum(2 + z.k)::integer into v_weight
    from (select distinct i.chapter, i.scene, i.k from private.story_items_v1(p_story) i) z;

  with sc as (
    select i.chapter, i.scene, i.k,
           (pg_catalog.count(*) filter (where i.landscape))::integer as l,
           case when v_n = 1 then 7000
                else least(8000, greatest(2800, ((v_budget * (2 + i.k)) / v_weight / 100) * 100)) end as ms,
           pg_catalog.jsonb_agg(i.post_id order by i.ord) as posts
      from private.story_items_v1(p_story) i group by i.chapter, i.scene, i.k),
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

  select i.post_id into v_cover from private.story_items_v1(p_story) i order by i.ord limit 1;
  select pg_catalog.jsonb_agg(i.post_id order by i.ord) into v_order from private.story_items_v1(p_story) i;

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

-- Dispatcher: generators are never removed; regeneration passes the story's original version.
create function private.build_manifest(p_story uuid, p_generator text) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  if p_generator = '1' then return private.build_manifest_v1(p_story); end if;
  raise exception 'unknown_generator' using errcode = '22023';
end $$;

-- The stored document: body plus revision plus content_hash (SHA-256 of the canonical jsonb text of the body).
create function private.manifest_document(p_body jsonb, p_revision integer) returns jsonb
language sql immutable set search_path = ''
as $$ select p_body || pg_catalog.jsonb_build_object(
          'revision', p_revision,
          'content_hash', pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_body::text, 'UTF8')), 'hex')) $$;

-- ===== the barrier ===========================================================================================================
-- circle (share) -> story (update) -> every member-day row of the story (update, ascending user id) -> its ready posts (share),
-- all NOWAIT: the tick
-- already holds circle locks from freezing, so it must never wait on a user request (no deadlock is possible); a busy story
-- raises lock_not_available (55P03) and is retried on the next tick. An in-flight commit or deletion therefore always
-- completes before the barrier is taken. Returns the story row, or null when the story is gone or its circle is deleted.
create function private.lock_story_barrier(p_story uuid) returns public.daily_stories
language plpgsql security definer set search_path = ''
as $$
declare v_circle uuid; v_story public.daily_stories%rowtype;
begin
  select s.circle_id into v_circle from public.daily_stories s where s.id = p_story;
  if not found then return null; end if;
  perform 1 from public.circles c where c.id = v_circle and c.deleted_at is null for share nowait;          -- 2. circle
  if not found then return null; end if;
  select * into v_story from public.daily_stories s where s.id = p_story for update nowait;                  -- 3. story
  perform 1 from public.member_day_windows w where w.story_id = p_story order by w.user_id for update nowait;   -- 4. member-day rows
  -- 5. the story's ready posts, share NOWAIT (review M1): a deletion that does not take the story lock (an operator-run worker, a
  --    direct Auth-user delete cascading to posts) and is still uncommitted makes the barrier fail with 55P03 instead of building a
  --    manifest that would list the post after it commits. Never waits, so the lock order is unaffected.
  perform 1 from public.daily_posts d where d.story_id = p_story and d.status = 'ready' order by d.id for share nowait;
  return v_story;
end $$;

-- ===== finalization ==========================================================================================================
create function private.finalize_story_core(p_story uuid, p_as_of timestamptz) returns text
language plpgsql security definer set search_path = ''
as $$
declare v_story public.daily_stories%rowtype; v_body jsonb;
begin
  v_story := private.lock_story_barrier(p_story);
  if v_story.id is null then return 'skipped'; end if;
  if v_story.status <> 'open' or v_story.finalize_after > p_as_of then return 'not_due'; end if;
  v_body := private.build_manifest(p_story, '1');
  if v_body is null then
    update public.daily_stories s set status = 'empty', finalized_at = p_as_of, manifest_stale_at = null, locked_until = null, attempts = 0, last_error = null where s.id = p_story;
    return 'empty';
  end if;
  delete from public.story_manifests m where m.story_id = p_story;                                    -- none expected; keeps revision 1 unique
  insert into public.story_manifests (story_id, revision, manifest_version, generator_version, manifest)
  values (p_story, 1, 1, '1', private.manifest_document(v_body, 1));
  update public.daily_stories s
     set status = 'finalized', finalized_at = p_as_of, current_revision = 1, manifest_stale_at = null, locked_until = null, attempts = 0, last_error = null
   where s.id = p_story;
  return 'finalized';
end $$;

create function private.finalize_due_stories(p_as_of timestamptz default pg_catalog.clock_timestamp(), p_limit integer default 100) returns jsonb
language plpgsql security definer set search_path = '' set lock_timeout = '2s'
as $$
declare r record; v_res text; v_fin integer := 0; v_empty integer := 0; v_fail integer := 0; v_t0 timestamptz := pg_catalog.clock_timestamp();
begin
  for r in select s.id, s.attempts from public.daily_stories s
            where s.status = 'open' and s.finalize_after <= p_as_of and (s.locked_until is null or s.locked_until <= p_as_of)
            order by s.finalize_after, s.id limit greatest(1, least(p_limit, 100)) loop
    exit when pg_catalog.clock_timestamp() - v_t0 > interval '10 seconds';   -- time budget: the tick holds circle locks (review M3)
    begin
      v_res := private.finalize_story_core(r.id, p_as_of);
      if v_res = 'finalized' then v_fin := v_fin + 1; elsif v_res = 'empty' then v_empty := v_empty + 1;
      elsif v_res = 'skipped' then
        update public.daily_stories s set locked_until = p_as_of + interval '30 minutes' where s.id = r.id;   -- deleted circle: purge cascades
      end if;
    exception
      when lock_not_available then null;                                                            -- busy: retried on the next tick
      when others then
      v_fail := v_fail + 1;
      update public.daily_stories s
         set attempts = s.attempts + 1, last_error = sqlstate,
             locked_until = p_as_of + pg_catalog.make_interval(mins => least(30, (2 ^ least(s.attempts, 5))::integer))
       where s.id = r.id;
    end;
  end loop;
  return pg_catalog.jsonb_build_object('finalized', v_fin, 'empty', v_empty, 'failed', v_fail);
end $$;

-- ===== regeneration ==========================================================================================================
create function private.regenerate_story_core(p_story uuid, p_as_of timestamptz) returns text
language plpgsql security definer set search_path = ''
as $$
declare v_story public.daily_stories%rowtype; v_mark timestamptz; v_gen text; v_body jsonb; v_rev integer;
begin
  v_story := private.lock_story_barrier(p_story);
  if v_story.id is null then return 'skipped'; end if;
  if v_story.status <> 'finalized' or v_story.manifest_stale_at is null then return 'not_stale'; end if;
  v_mark := v_story.manifest_stale_at;                                                                -- read under the story lock
  select m.generator_version into v_gen from public.story_manifests m
   where m.story_id = p_story and m.revision = v_story.current_revision;
  if v_gen is null then raise exception 'unknown_generator' using errcode = '22023'; end if;        -- original version only (requirement 6); fail closed
  v_body := private.build_manifest(p_story, v_gen);
  if v_body is null then                                                                               -- nothing left: no playable story
    delete from public.story_manifests m where m.story_id = p_story;
    update public.daily_stories s set status = 'empty', manifest_stale_at = null, locked_until = null, attempts = 0, last_error = null
     where s.id = p_story and s.manifest_stale_at = v_mark;
    if not found then raise exception 'stale_changed' using errcode = 'P0001'; end if;
    return 'empty';
  end if;
  v_rev := v_story.current_revision + 1;
  insert into public.story_manifests (story_id, revision, manifest_version, generator_version, manifest)
  values (p_story, v_rev, (v_body ->> 'manifest_version')::integer, v_gen, private.manifest_document(v_body, v_rev));
  delete from public.story_manifests m where m.story_id = p_story and m.revision < v_rev;              -- superseded revisions purged
  -- compare-and-clear: a deletion after the read would have changed the mark (it cannot while the story row is locked; the guard
  -- keeps that true if a future path ever updates the flag without the lock). On mismatch everything here rolls back.
  update public.daily_stories s set current_revision = v_rev, manifest_stale_at = null, locked_until = null, attempts = 0, last_error = null
   where s.id = p_story and s.manifest_stale_at = v_mark;
  if not found then raise exception 'stale_changed' using errcode = 'P0001'; end if;
  return 'regenerated';
end $$;

create function private.regenerate_stale_stories(p_as_of timestamptz default pg_catalog.clock_timestamp(), p_limit integer default 100) returns jsonb
language plpgsql security definer set search_path = '' set lock_timeout = '2s'
as $$
declare r record; v_res text; v_regen integer := 0; v_empty integer := 0; v_fail integer := 0; v_t0 timestamptz := pg_catalog.clock_timestamp();
begin
  for r in select s.id from public.daily_stories s
            where s.status = 'finalized' and s.manifest_stale_at is not null and (s.locked_until is null or s.locked_until <= p_as_of)
            order by s.manifest_stale_at, s.id limit greatest(1, least(p_limit, 100)) loop
    exit when pg_catalog.clock_timestamp() - v_t0 > interval '10 seconds';   -- time budget (review M3)
    begin
      v_res := private.regenerate_story_core(r.id, p_as_of);
      if v_res = 'regenerated' then v_regen := v_regen + 1; elsif v_res = 'empty' then v_empty := v_empty + 1;
      elsif v_res = 'skipped' then
        update public.daily_stories s set locked_until = p_as_of + interval '30 minutes' where s.id = r.id;
      end if;
    exception
      when lock_not_available then null;                                                            -- busy: retried on the next tick
      when others then
      v_fail := v_fail + 1;
      update public.daily_stories s
         set attempts = s.attempts + 1, last_error = sqlstate,
             locked_until = p_as_of + pg_catalog.make_interval(mins => least(30, (2 ^ least(s.attempts, 5))::integer))
       where s.id = r.id;
    end;
  end loop;
  return pg_catalog.jsonb_build_object('regenerated', v_regen, 'empty', v_empty, 'failed', v_fail);
end $$;

create index daily_stories_stale_idx on public.daily_stories (manifest_stale_at) where status = 'finalized' and manifest_stale_at is not null;

-- ===== stale flag: record the LATEST deletion instant (the compare-and-clear guard needs a changing value) ==================
create or replace function private.daily_posts_mark_stale() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.status = 'deleted' and old.status is distinct from 'deleted' then
    update public.daily_stories s set manifest_stale_at = greatest(coalesce(s.manifest_stale_at, '-infinity'::timestamptz), pg_catalog.clock_timestamp())
     where s.id = new.story_id and s.status in ('finalizing', 'finalized');
  end if;
  return new;
end $$;
create or replace function private.daily_posts_mark_stale_on_delete() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  update public.daily_stories s set manifest_stale_at = greatest(coalesce(s.manifest_stale_at, '-infinity'::timestamptz), pg_catalog.clock_timestamp())
   where s.id = old.story_id and s.status in ('finalizing', 'finalized') and old.status = 'ready';
  return old;
end $$;

-- ===== deletion lock fix (finding 0.2): story row FOR NO KEY UPDATE instead of FOR SHARE ===================================
create or replace function private.delete_post_core(p_uid uuid, p_as_of timestamptz, p_post uuid, p_enforce_deadline boolean)
returns void
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '15s'
as $$
declare
  v_now timestamptz;
  v_post public.daily_posts%rowtype;
  v_win public.member_day_windows%rowtype;
  v_story public.daily_stories%rowtype;
  v_se timestamptz;
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  perform private.lock_active_user(p_uid);                                              -- 1. user (refuses an account being deleted)
  select * into v_post from public.daily_posts d where d.id = p_post and d.user_id = p_uid;
  if not found or v_post.status not in ('ready', 'pending') then raise exception 'not_found' using errcode = 'P0002'; end if;
  perform 1 from public.circles c where c.id = v_post.circle_id and c.deleted_at is null for share;   -- 2. author access ends with the circle
  if not found then raise exception 'not_authorized' using errcode = '42501'; end if;
  -- 3. story: NO KEY UPDATE, because the stale trigger below updates this row (a share lock followed by an update deadlocks
  --    when two deletions meet in one finalized story). Commits still take FOR SHARE and simply wait a few milliseconds.
  select * into v_story from public.daily_stories s where s.id = v_post.story_id for no key update;
  select * into v_win from public.member_day_windows w where w.story_id = v_post.story_id and w.user_id = p_uid for update;   -- 4. member-day
  v_now := coalesce(p_as_of, pg_catalog.clock_timestamp());
  select * into v_post from public.daily_posts d where d.id = p_post for update;
  if v_post.status not in ('ready', 'pending') then raise exception 'not_found' using errcode = 'P0002'; end if;
  if p_enforce_deadline then
    if not exists (select 1 from public.circle_memberships m where m.circle_id = v_post.circle_id and m.user_id = p_uid and m.left_at is null) then
      raise exception 'not_authorized' using errcode = '42501';
    end if;
    if not (v_now < v_win.closes_at) then raise exception 'window_closed' using errcode = 'P0001'; end if;
    if v_post.status = 'ready' and v_post.section is not null then                       -- strict: only while the ORIGINAL section is open
      select e.ends_at into v_se
        from private.section_effective(v_win.active_opens_at, v_win.opens_at, v_win.closes_at, v_story.photo_limit::integer) e where e.k = v_post.section;
      if v_se is null or not (v_now < v_se) then raise exception 'section_closed' using errcode = 'P0001'; end if;
    end if;                                                                              -- abandoning a pending post stays allowed
  end if;
  update public.daily_posts d set status = 'deleted', deleted_at = v_now, slot = null where d.id = p_post;   -- the section stays recorded: it is never reopened
  delete from public.daily_contributions c
   where c.circle_id = v_post.circle_id and c.user_id = p_uid and c.local_date = v_post.local_date
     and not exists (select 1 from public.daily_posts d where d.circle_id = v_post.circle_id and d.user_id = p_uid
                        and d.local_date = v_post.local_date and d.status = 'ready');
end $$;

-- ===== scheduler tick: migration-17 body plus finalization, regeneration and two heartbeat alarms ===========================
create or replace function private.scheduler_tick(p_as_of timestamptz default pg_catalog.clock_timestamp()) returns jsonb
language plpgsql security definer set search_path = '' set statement_timeout = '50s'
as $$
declare v_frozen integer := 0; v_expired integer := 0; v_jobs integer := 0; v_orphans integer := 0; v_ok boolean := true;
        v_note text; v_started timestamptz := pg_catalog.clock_timestamp();
        v_fin jsonb := '{}'::jsonb; v_regen jsonb := '{}'::jsonb;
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
              where s.status in ('open', 'finalized') and s.attempts >= 3) then v_ok := false; end if;   -- repeated failures (the stale mark moves with deletions)
  -- (stories of a deleted circle are never finalized or regenerated: the circle purge cascades them)
  if coalesce((v_fin ->> 'failed')::integer, 0) > 0 or coalesce((v_regen ->> 'failed')::integer, 0) > 0 then
    v_note := pg_catalog.left(coalesce(v_note || ':', '') || 'story_retry', 60);                      -- an error class only, never ids (job_runs.note allows ^[a-z_:]{1,60}$)
  end if;
  insert into public.job_runs (job, started_at, finished_at, ok, note) values ('tick', v_started, pg_catalog.clock_timestamp(), v_ok, v_note);
  return pg_catalog.jsonb_build_object('frozen', v_frozen, 'expired', v_expired, 'jobs', v_jobs, 'orphans', v_orphans, 'cleanup', v_note,
                                       'finalize', v_fin, 'regenerate', v_regen, 'ok', v_ok);
end $$;

-- ===== grants: executable by the owner only (no client role, service_role included) ========================================
revoke all on function
  private.story_target_ms(integer), private.story_group_size(integer), private.story_chapter(timestamp), private.story_chapter_key(timestamp),
  private.story_items_v1(uuid), private.build_manifest_v1(uuid), private.build_manifest(uuid, text), private.manifest_document(jsonb, integer),
  private.lock_story_barrier(uuid), private.finalize_story_core(uuid, timestamptz), private.finalize_due_stories(timestamptz, integer),
  private.regenerate_story_core(uuid, timestamptz), private.regenerate_stale_stories(timestamptz, integer),
  private.daily_posts_mark_stale(), private.daily_posts_mark_stale_on_delete(),
  private.delete_post_core(uuid, timestamptz, uuid, boolean), private.scheduler_tick(timestamptz)
  from public, anon, authenticated, service_role;
