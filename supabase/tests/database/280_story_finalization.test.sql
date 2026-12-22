-- Migration 22: story finalization, deterministic manifest generation v1, regeneration, the deletion lock fix and the tick.
-- Every instant is explicit. Posts for layout tests are inserted directly as ready rows (the submission path is covered by
-- 140-270); the finalizer and generator only read rows. Synthetic data, rolled back. Lock contention (busy barrier, commit
-- versus finalization, deletion during regeneration) is covered by scripts/concurrency (needs several sessions).
begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
-- The development database runs the real scheduler every minute. A tick takes this lock and skips if it is held, so wait
-- for any live run and keep the lock: this file's ticks are then never skipped, and no live heartbeat lands between them.
do $lock$ begin perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('ourviyo_scheduler_tick')); end $lock$;

select plan(84);

update public.app_config set max_circle_members = 20, max_circles_per_user = 5, active_day_start = '06:00';
select pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('ourviyo_scheduler_tick'));   -- the live tick must not race this file's tick call (it skips harmlessly)

create function pg_temp.zf_u(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000280' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.zf_k(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000281' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.zf_try(p_sql text) returns text language plpgsql as $f$
declare r text;
begin execute p_sql into r; return coalesce(r, 'null'); exception when others then if sqlstate in ('57014', '40P01', '40001') then raise; end if; return 'ERR ' || sqlstate || ' ' || sqlerrm; end $f$;

-- users: 1..40 UTC, 41 Kolkata, 42 New York
insert into auth.users (id, email, raw_user_meta_data)
  select pg_temp.zf_u(g), 'zf-' || g || '@example.invalid',
         json_build_object('timezone', case when g = 41 then 'Asia/Kolkata' when g = 42 then 'America/New_York' else 'UTC' end)::jsonb
    from generate_series(1, 42) g;
update public.profiles set onboarded_at = now(), age_confirmed_at = now() where onboarded_at is null;

create function pg_temp.zf_circle(p_n int, p_date date, p_at timestamptz, p_users int[], p_limit int default 4) returns void language plpgsql as $f$
declare u int;
begin
  insert into public.circles (id, name, owner_id, current_photo_limit, frozen_through_date) values (pg_temp.zf_k(p_n), 'zf' || p_n, pg_temp.zf_u(p_users[1]), p_limit, p_date - 1);
  insert into public.circle_photo_limits (circle_id, effective_from_date, photo_limit, set_by) values (pg_temp.zf_k(p_n), p_date - 1, p_limit, pg_temp.zf_u(p_users[1]));
  foreach u in array p_users loop
    insert into public.circle_memberships (circle_id, user_id, role, first_eligible_date)
      values (pg_temp.zf_k(p_n), pg_temp.zf_u(u), case when u = p_users[1] then 'owner' else 'member' end, p_date);
  end loop;
  perform private.ensure_frozen_as_of(pg_temp.zf_k(p_n), p_at);
end $f$;
create function pg_temp.zf_story(p_circle int) returns uuid language sql stable as $$
  select id from public.daily_stories where circle_id = pg_temp.zf_k(p_circle) order by local_date limit 1 $$;
-- a ready post inserted directly (captured and committed at p_at)
create function pg_temp.zf_post(p_circle int, p_user int, p_at timestamptz, p_slot int, p_w int default 1080, p_h int default 1440, p_caption text default null)
returns uuid language plpgsql as $f$
declare v_id uuid := gen_random_uuid(); v_s public.daily_stories%rowtype;
begin
  select * into v_s from public.daily_stories where id = pg_temp.zf_story(p_circle);
  insert into public.daily_posts (id, circle_id, user_id, story_id, local_date, slot, section, status, request_id, caption, captured_at, captured_at_source,
                                  width, height, display_path, thumb_path, committed_at)
  values (v_id, v_s.circle_id, pg_temp.zf_u(p_user), v_s.id, v_s.local_date, p_slot, p_slot, 'ready', gen_random_uuid(), p_caption, p_at, 'camera_client',
          p_w, p_h, v_s.circle_id || '/' || v_s.local_date || '/' || pg_temp.zf_u(p_user) || '/' || v_id || '/display.webp',
          v_s.circle_id || '/' || v_s.local_date || '/' || pg_temp.zf_u(p_user) || '/' || v_id || '/thumb.webp', p_at);
  return v_id;
end $f$;
create function pg_temp.zf_m(p_story uuid) returns jsonb language sql stable as $$
  select m.manifest from public.story_manifests m join public.daily_stories s on s.id = m.story_id and s.current_revision = m.revision where m.story_id = p_story $$;
create function pg_temp.zf_posts(m jsonb) returns text language sql immutable as $$
  select string_agg(p, ',' order by c.o, sc.o, pp.o) from jsonb_array_elements(m -> 'chapters') with ordinality c(v, o)
   cross join lateral jsonb_array_elements(c.v -> 'scenes') with ordinality sc(v, o)
   cross join lateral jsonb_array_elements_text(sc.v -> 'posts') with ordinality pp(p, o) $$;
create function pg_temp.zf_strip(ch jsonb) returns jsonb language sql immutable as $$   -- a chapter without timings
  select jsonb_set(ch - 'title_ms', '{scenes}', (select jsonb_agg(s - 'ms' order by o) from jsonb_array_elements(ch -> 'scenes') with ordinality x(s, o))) $$;

-- Fill the 20-member circle 3 with n ready posts. mode 'spread': capture times spread 06:00-23:00 UTC (all four chapters);
-- 'one': all in the morning; 'same': identical capture instants (tie-break by user id). Every third photo is landscape.
create function pg_temp.zf_fill(n int, mode text) returns void language plpgsql as $f$
declare i int; t timestamptz;
begin
  delete from public.daily_posts where story_id = pg_temp.zf_story(3);
  for i in 0 .. n - 1 loop
    t := case mode when 'spread' then timestamptz '2026-06-15 06:00:00+00' + (interval '17 hours' * i) / n
                   when 'one' then timestamptz '2026-06-15 06:00:00+00' + (interval '5 hours' * i) / n
                   else timestamptz '2026-06-15 13:00:00+00' end;
    perform pg_temp.zf_post(3, 11 + (i % 20), t, 1 + i / 20, case when i % 3 = 0 then 1440 else 1080 end, case when i % 3 = 0 then 1080 else 1440 end);
  end loop;
end $f$;
-- every size 1..120 in one distribution: the failures, or 'all ok'
create function pg_temp.zf_all(mode text) returns text language plpgsql as $f$
declare n int; r text; acc text := null;
begin
  for n in 1 .. 120 loop
    perform pg_temp.zf_fill(n, mode);
    r := pg_temp.zf_check(n);
    if r <> 'ok' then acc := coalesce(acc || ' | ', '') || r; end if;
  end loop;
  return coalesce(acc, 'all ok');
end $f$;
-- Structural and pacing checks of a manifest body for n photos; 'ok' or the first problem found.
create function pg_temp.zf_check(n int) returns text language plpgsql as $f$
declare m jsonb; g int := private.story_group_size(n); v_lo int; v_hi int; v_bad text; dur int;
begin
  m := private.build_manifest_v1(pg_temp.zf_story(3));
  if m is null then return n || ': null manifest'; end if;
  if (m ->> 'photo_count')::int <> n then return n || ': photo_count'; end if;
  -- every ready post exactly once in the scenes and in the collage
  if (select count(*) from jsonb_array_elements(m -> 'chapters') c, jsonb_array_elements(c -> 'scenes') s, jsonb_array_elements_text(s -> 'posts') p) <> n
     or (select count(distinct p) from jsonb_array_elements(m -> 'chapters') c, jsonb_array_elements(c -> 'scenes') s, jsonb_array_elements_text(s -> 'posts') p) <> n
     or exists (select 1 from public.daily_posts d where d.story_id = pg_temp.zf_story(3) and d.status = 'ready'
                  and not exists (select 1 from jsonb_array_elements(m -> 'chapters') c, jsonb_array_elements(c -> 'scenes') s, jsonb_array_elements_text(s -> 'posts') p where p = d.id::text))
  then return n || ': posts not exactly once'; end if;
  if jsonb_array_length(m -> 'collage' -> 'order') <> n or (m -> 'collage' -> 'order' ->> 0) <> (m ->> 'cover_post_id') then return n || ': collage or cover'; end if;
  -- every scene: 1..g photos, layout id matches its photos, sizes in a chapter differ by at most one, timings in range
  select string_agg(problem, ';') into v_bad from (
    select 'k' as problem from jsonb_array_elements(m -> 'chapters') c, jsonb_array_elements(c -> 'scenes') s
     where jsonb_array_length(s -> 'posts') not between 1 and g
        or s ->> 'layout' <> 'g' || jsonb_array_length(s -> 'posts') || 'l'
             || (select count(*) from jsonb_array_elements_text(s -> 'posts') p join public.daily_posts d on d.id = p::uuid where d.width > d.height)
        or (s ->> 'ms')::int not between case when n = 1 then 6000 else 2800 end and 8000
        or (s ->> 'variant')::int not between 0 and 3
    union all
    select 'balance' from jsonb_array_elements(m -> 'chapters') c
     where (select max(jsonb_array_length(s -> 'posts')) - min(jsonb_array_length(s -> 'posts')) from jsonb_array_elements(c -> 'scenes') s) > 1) z;
  if v_bad is not null then return n || ': scene ' || v_bad; end if;
  dur := (select sum((c ->> 'title_ms')::int + (select sum((s ->> 'ms')::int) from jsonb_array_elements(c -> 'scenes') s)) from jsonb_array_elements(m -> 'chapters') c);
  if dur <> (m ->> 'duration_ms')::int then return n || ': duration_ms'; end if;
  select x.lo, x.hi into v_lo, v_hi from (values (1, 1, 6000, 8000), (2, 4, 10000, 16000), (5, 12, 18000, 30000), (13, 24, 30000, 45000), (25, 60, 45000, 65000), (61, 120, 65000, 90000)) x(a, b, lo, hi)
   where n between x.a and x.b;
  if dur not between v_lo and v_hi then return n || ': duration ' || dur || ' outside ' || v_lo || '-' || v_hi; end if;
  if m <> private.build_manifest_v1(pg_temp.zf_story(3)) then return n || ': not deterministic'; end if;
  return 'ok';
end $f$;

select pg_temp.zf_circle(1, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[1, 2, 3, 4]);          -- small story
select pg_temp.zf_circle(2, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[5, 6]);                -- empty story
select pg_temp.zf_circle(3, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30], 6);   -- 20 x 6
select pg_temp.zf_circle(4, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[41, 7]);               -- Kolkata and UTC
select pg_temp.zf_circle(5, date '2026-11-01', timestamptz '2026-11-01 04:00:00+00', array[42]);                 -- New York fall-back day
select pg_temp.zf_circle(6, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[8, 9]);               -- deleted circle
select pg_temp.zf_circle(7, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[31, 32, 33]);         -- regeneration failure isolation

-- ===== helpers ==================================================================================================================
select is(array[private.story_target_ms(0), private.story_target_ms(1), private.story_target_ms(2), private.story_target_ms(4), private.story_target_ms(12),
                private.story_target_ms(24), private.story_target_ms(60), private.story_target_ms(120), private.story_target_ms(500)],
          array[0, 7000, 10500, 15000, 28000, 42000, 62000, 86000, 86000], '1 target duration at the anchors (approved P5-D1 bands)');
select is(array[private.story_group_size(1), private.story_group_size(4), private.story_group_size(5), private.story_group_size(12), private.story_group_size(13),
                private.story_group_size(24), private.story_group_size(25), private.story_group_size(60), private.story_group_size(61), private.story_group_size(90),
                private.story_group_size(91), private.story_group_size(120)],
          array[1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6], '2 photos per scene by story size');
select is(array[private.story_chapter('2026-06-15 04:59:59'), private.story_chapter('2026-06-15 05:00'), private.story_chapter('2026-06-15 11:59:59.999999'),
                private.story_chapter('2026-06-15 12:00'), private.story_chapter('2026-06-15 16:59:59'), private.story_chapter('2026-06-15 17:00'),
                private.story_chapter('2026-06-15 20:59:59'), private.story_chapter('2026-06-15 21:00'), private.story_chapter('2026-06-15 23:59:59')]::int[],
          array[4, 1, 1, 2, 2, 3, 3, 4, 4], '3 chapter boundaries 05:00, 12:00, 17:00, 21:00 (half-open)');
select ok(private.story_chapter_key('2026-06-15 23:00') < private.story_chapter_key('2026-06-15 02:00')
          and private.story_chapter_key('2026-06-15 21:00') < private.story_chapter_key('2026-06-15 23:00'), '4 the night chapter orders by wrap-around from 21:00');

-- ===== finalization =================================================================================================================
select is((select status from public.daily_stories where id = pg_temp.zf_story(1)), 'open', '5 a frozen story starts open');
select is((select to_char(finalize_after at time zone 'UTC', 'MM-DD HH24:MI') from public.daily_stories where id = pg_temp.zf_story(1)), '06-16 00:00', '6 F is the latest window close');
select pg_temp.zf_post(1, 1, timestamptz '2026-06-15 07:00:00+00', 1);
select pg_temp.zf_post(1, 2, timestamptz '2026-06-15 13:00:00+00', 2, 1440, 1080, 'Lunch');
select pg_temp.zf_post(1, 3, timestamptz '2026-06-15 18:00:00+00', 3);
select is(private.finalize_story_core(pg_temp.zf_story(1), timestamptz '2026-06-15 23:59:59.999999+00'), 'not_due', '7 one microsecond before F: not due, nothing changes');
select is((select status || '/' || current_revision from public.daily_stories where id = pg_temp.zf_story(1)), 'open/0', '8 still open');
-- a pending post at F is never included and never touched by the finalizer
insert into public.daily_posts (circle_id, user_id, story_id, local_date, slot, section, status, request_id, display_path, thumb_path, expires_at)
select s.circle_id, pg_temp.zf_u(4), s.id, s.local_date, 4, 4, 'pending', gen_random_uuid(), 'zf/pending/display.webp', 'zf/pending/thumb.webp', timestamptz '2026-06-16 00:00:00+00'
  from public.daily_stories s where s.id = pg_temp.zf_story(1);
select is(private.finalize_story_core(pg_temp.zf_story(1), timestamptz '2026-06-16 00:00:00+00'), 'finalized', '9 at F: finalized');
select is((select status || '/' || current_revision || '/' || (finalized_at = timestamptz '2026-06-16 00:00:00+00') || '/' || (manifest_stale_at is null)
             from public.daily_stories where id = pg_temp.zf_story(1)), 'finalized/1/true/true', '10 status finalized, revision 1, finalized_at, not stale');
select is((select count(*) from public.story_manifests where story_id = pg_temp.zf_story(1)), 1::bigint, '11 exactly one manifest row');
select is((select status from public.daily_posts where user_id = pg_temp.zf_u(4) and story_id = pg_temp.zf_story(1)), 'pending', '12 the pending post is left alone (never locked by the finalizer)');
select is((select (manifest ->> 'photo_count') || '/' || (manifest ->> 'manifest_version') || '/' || (manifest ->> 'generator_version') || '/' || (manifest ->> 'revision')
             || '/' || generator_version || '/' || manifest_version from public.story_manifests where story_id = pg_temp.zf_story(1)),
          '3/1/1/1/1/1', '13 manifest: 3 photos, manifest v1, generator 1, revision 1 (columns agree)');
select is((select string_agg(c ->> 'key', ',' order by o) from jsonb_array_elements(pg_temp.zf_m(pg_temp.zf_story(1)) -> 'chapters') with ordinality x(c, o)),
          'morning,afternoon,evening', '14 chapters in order; the empty night chapter is skipped');
select is(pg_temp.zf_posts(pg_temp.zf_m(pg_temp.zf_story(1))),
          (select string_agg(id::text, ',' order by captured_at) from public.daily_posts where story_id = pg_temp.zf_story(1) and status = 'ready'),
          '15 chronological order, every ready post once, the pending one absent');
select is(pg_temp.zf_m(pg_temp.zf_story(1)) ->> 'cover_post_id',
          (select id::text from public.daily_posts where story_id = pg_temp.zf_story(1) and user_id = pg_temp.zf_u(1)), '16 the cover is the first photo');
select is((select string_agg((s ->> 'layout') || ':' || (s ->> 'ms') || ':' || (c ->> 'title_ms'), ',' order by o, so)
             from jsonb_array_elements(pg_temp.zf_m(pg_temp.zf_story(1)) -> 'chapters') with ordinality x(c, o), jsonb_array_elements(c -> 'scenes') with ordinality y(s, so)),
          'g1l0:4200:0,g1l1:4200:0,g1l0:4200:0', '17 three single scenes (one landscape), 4.2 s each, no chapter cards for 3 photos');
select is((pg_temp.zf_m(pg_temp.zf_story(1)) ->> 'duration_ms')::int, 12600, '18 duration 12.6 s, inside the 2-4 photo band (10-16 s)');
select ok(not (pg_temp.zf_m(pg_temp.zf_story(1)) ?| array['caption', 'display_path', 'thumb_path', 'display_name', 'url'])
          and pg_temp.zf_m(pg_temp.zf_story(1))::text not like '%Lunch%' and pg_temp.zf_m(pg_temp.zf_story(1))::text not like '%.webp%',
          '19 ids only: no caption, path, name or URL in the manifest');
select is(pg_temp.zf_m(pg_temp.zf_story(1)) ->> 'content_hash',
          encode(sha256(convert_to((pg_temp.zf_m(pg_temp.zf_story(1)) - 'revision' - 'content_hash')::text, 'UTF8')), 'hex'),
          '20 content_hash is the SHA-256 of the body without the revision');
select is(private.build_manifest_v1(pg_temp.zf_story(1)), pg_temp.zf_m(pg_temp.zf_story(1)) - 'revision' - 'content_hash', '21 rebuilding gives the identical body (deterministic)');
select is(private.finalize_story_core(pg_temp.zf_story(1), timestamptz '2026-06-16 01:00:00+00'), 'not_due', '22 finalizing again is a no-op');
select is((select count(*) from public.story_manifests where story_id = pg_temp.zf_story(1)), 1::bigint, '23 still one manifest row');

-- viewing follows the shared reveal (the first 06:00 at or after F in the zone that closes last: here UTC, 06-16 06:00)
select is(private.story_viewable(pg_temp.zf_u(2), pg_temp.zf_story(1), timestamptz '2026-06-16 05:59:59.999999+00'), false, '24 not viewable one microsecond before the shared reveal');
select is(private.story_viewable(pg_temp.zf_u(2), pg_temp.zf_story(1), timestamptz '2026-06-16 06:00:00+00'), true, '25 viewable at the reveal');
select is(private.story_viewable(pg_temp.zf_u(5), pg_temp.zf_story(1), timestamptz '2026-06-16 09:00:00+00'), false, '26 a non-member never');

-- empty story (the other fixture stories are parked so the batch only sees stories 1 and 2)
update public.daily_stories set locked_until = timestamptz '2100-01-01 00:00:00+00' where id in (pg_temp.zf_story(3), pg_temp.zf_story(4), pg_temp.zf_story(5), pg_temp.zf_story(6), pg_temp.zf_story(7));
select is(private.finalize_due_stories(timestamptz '2026-06-16 00:00:00+00', 100) ->> 'failed', '0', '27 the due batch runs without failures');
select is((select status || '/' || current_revision from public.daily_stories where id = pg_temp.zf_story(2)), 'empty/0', '28 a story with no photo becomes empty');
select is((select count(*) from public.story_manifests where story_id = pg_temp.zf_story(2)), 0::bigint, '29 and has no manifest');
update public.daily_stories set locked_until = null where id in (pg_temp.zf_story(3), pg_temp.zf_story(4), pg_temp.zf_story(5), pg_temp.zf_story(6), pg_temp.zf_story(7));
select is(private.story_viewable(pg_temp.zf_u(5), pg_temp.zf_story(2), timestamptz '2026-06-17 09:00:00+00'), false, '30 and is never viewable (no playable story for empty days)');

-- deleted circle: skipped, backed off, nothing written
update public.circles set deleted_at = timestamptz '2026-06-15 12:00:00+00' where id = pg_temp.zf_k(6);
update public.daily_stories set status = 'open' where id = pg_temp.zf_story(6);
select is(private.finalize_story_core(pg_temp.zf_story(6), timestamptz '2026-06-16 01:00:00+00'), 'skipped', '31 a story of a deleted circle is skipped');
select ok((select status = 'open' and locked_until is null from public.daily_stories where id = pg_temp.zf_story(6)), '32 and stays unfinalized (fail closed)');

-- cross-zone ordering: Kolkata 07:00 local (01:30Z) and UTC 06:30 local (06:30Z): both morning, ordered by LOCAL time
select pg_temp.zf_post(4, 41, timestamptz '2026-06-15 01:30:00+00', 1);
select pg_temp.zf_post(4, 7, timestamptz '2026-06-15 06:30:00+00', 1);
select is((select string_agg(d.user_id::text, ',' order by p.o) from jsonb_array_elements_text(private.build_manifest_v1(pg_temp.zf_story(4)) -> 'collage' -> 'order') with ordinality p(id, o)
             join public.daily_posts d on d.id = p.id::uuid), pg_temp.zf_u(7) || ',' || pg_temp.zf_u(41),
          '33 contributors in different zones are ordered by their own local time (06:30 UTC before 07:00 Kolkata)');
-- fall-back day in New York: the repeated 01:30 is ordered by the instant (legacy-style rows; strict sections never take 00-06)
select pg_temp.zf_post(5, 42, timestamptz '2026-11-01 06:30:00+00', 1);   -- 01:30 EST (second occurrence)
select pg_temp.zf_post(5, 42, timestamptz '2026-11-01 05:30:00+00', 2);   -- 01:30 EDT (first occurrence)
select is((select string_agg(to_char(d.captured_at at time zone 'UTC', 'HH24:MI'), ',' order by p.o)
             from jsonb_array_elements_text(private.build_manifest_v1(pg_temp.zf_story(5)) -> 'collage' -> 'order') with ordinality p(id, o)
             join public.daily_posts d on d.id = p.id::uuid), '05:30,06:30', '34 the repeated hour on fall-back day is ordered by the instant');
select is((private.build_manifest_v1(pg_temp.zf_story(5)) -> 'chapters' -> 0 ->> 'key'), 'night', '35 an early-morning photo belongs to its date''s night chapter');

-- ===== every supported size, two distributions =========================================================================================
select is(pg_temp.zf_all('spread'), 'all ok',
          '36 sizes 1-120, photos spread over four chapters: every photo once, layouts match, balanced scenes, timings, approved duration bands, deterministic');
select is(pg_temp.zf_all('one'), 'all ok',
          '37 sizes 1-120, all photos in one chapter: same checks');
select pg_temp.zf_fill(120, 'spread');
select ok((select max(jsonb_array_length(s -> 'posts')) = 6 and min(jsonb_array_length(s -> 'posts')) >= 4 from jsonb_array_elements(private.build_manifest_v1(pg_temp.zf_story(3)) -> 'chapters') c,
             jsonb_array_elements(c -> 'scenes') s), '38 120 photos over four chapters: rich compositions of 4 to 6 photos, never more than 6');
select ok((private.build_manifest_v1(pg_temp.zf_story(3)) ->> 'duration_ms')::int between 85000 and 86000, '39 120 photos: about 86 s (band 65-90 s)');
select pg_temp.zf_fill(12, 'same');
select is((select string_agg(d.user_id::text, ',' order by p.o) from jsonb_array_elements_text(private.build_manifest_v1(pg_temp.zf_story(3)) -> 'collage' -> 'order') with ordinality p(id, o)
             join public.daily_posts d on d.id = p.id::uuid),
          (select string_agg(pg_temp.zf_u(u)::text, ',' order by pg_temp.zf_u(u)) from generate_series(11, 22) u), '40 identical capture instants: ordered by user id');
select pg_temp.zf_fill(1, 'spread');
select is((select (s ->> 'layout') || ':' || (s ->> 'ms') || ':' || (c ->> 'title_ms') from jsonb_array_elements(private.build_manifest_v1(pg_temp.zf_story(3)) -> 'chapters') c,
             jsonb_array_elements(c -> 'scenes') s), 'g1l1:7000:0', '41 one photo: one intentional 7 s scene, no card');

-- ===== finalization of the 20 x 6 circle and regeneration ==========================================================================
select pg_temp.zf_fill(48, 'spread');
select is(private.finalize_story_core(pg_temp.zf_story(3), timestamptz '2026-06-16 00:00:00+00'), 'finalized', '42 a 48-photo story finalizes');
create temp table zf_rev1 as select pg_temp.zf_m(pg_temp.zf_story(3)) as m;
-- delete one evening photo through the real deletion path (privacy deletion, no deadline)
create temp table zf_victim as
  select p.id::uuid as id from jsonb_array_elements((select m from zf_rev1) -> 'chapters') c, jsonb_array_elements(c -> 'scenes') s, jsonb_array_elements_text(s -> 'posts') p(id)
   where c ->> 'key' = 'evening' limit 1;
select is(pg_temp.zf_try(format('select private.delete_post_core(%L, %L, %L, false)::text',
            (select user_id from public.daily_posts where id = (select id from zf_victim)), timestamptz '2026-06-16 09:00:00+00', (select id from zf_victim))), '',
          '43 the author deletes a photo of the finalized story');
select ok((select manifest_stale_at is not null from public.daily_stories where id = pg_temp.zf_story(3)), '44 the story is stale in the same transaction');
select is(private.story_viewable(pg_temp.zf_u(11), pg_temp.zf_story(3), timestamptz '2026-06-16 09:00:00+00')
          and not exists (select 1 from public.daily_stories s where s.id = pg_temp.zf_story(3) and s.manifest_stale_at is null), true,
          '45 the story stays viewable (collage of the remaining photos) but no manifest is servable while stale');
select is(private.regenerate_story_core(pg_temp.zf_story(3), timestamptz '2026-06-16 09:01:00+00'), 'regenerated', '46 regeneration');
select is((select current_revision || '/' || (manifest_stale_at is null) || '/' || status from public.daily_stories where id = pg_temp.zf_story(3)), '2/true/finalized',
          '47 revision 2 is current and the stale flag is cleared');
select is((select string_agg(revision::text, ',') from public.story_manifests where story_id = pg_temp.zf_story(3)), '2', '48 the superseded revision is purged');
select ok(position((select id::text from zf_victim) in pg_temp.zf_m(pg_temp.zf_story(3))::text) = 0, '49 the deleted photo is absent from the new revision');
select is((pg_temp.zf_m(pg_temp.zf_story(3)) ->> 'photo_count')::int, 47, '50 47 photos remain');
select is((select string_agg(pg_temp.zf_strip(a.c)::text, '|' order by a.o) from jsonb_array_elements((select m from zf_rev1) -> 'chapters') with ordinality a(c, o) where a.c ->> 'key' <> 'evening'),
          (select string_agg(pg_temp.zf_strip(b.c)::text, '|' order by b.o) from jsonb_array_elements(pg_temp.zf_m(pg_temp.zf_story(3)) -> 'chapters') with ordinality b(c, o) where b.c ->> 'key' <> 'evening'),
          '51 unaffected chapters keep their composition: same photos, scenes, layouts and variants (timings rescale with the total)');
select isnt((select pg_temp.zf_strip(c) from jsonb_array_elements((select m from zf_rev1) -> 'chapters') c where c ->> 'key' = 'evening'),
            (select pg_temp.zf_strip(c) from jsonb_array_elements(pg_temp.zf_m(pg_temp.zf_story(3)) -> 'chapters') c where c ->> 'key' = 'evening'),
            '52 only the affected chapter changes');
select is(pg_temp.zf_m(pg_temp.zf_story(3)) ->> 'generator_version', '1', '53 the regenerated revision keeps the original generator version');
select is(private.regenerate_story_core(pg_temp.zf_story(3), timestamptz '2026-06-16 09:02:00+00'), 'not_stale', '54 a second regeneration is a no-op');

-- deleting the cover recomputes the cover deterministically
select is(pg_temp.zf_try(format('select private.delete_post_core(%L, %L, %L, false)::text',
            (select user_id from public.daily_posts where id = (pg_temp.zf_m(pg_temp.zf_story(3)) ->> 'cover_post_id')::uuid),
            timestamptz '2026-06-16 09:03:00+00', pg_temp.zf_m(pg_temp.zf_story(3)) ->> 'cover_post_id')), '', '55 the cover photo is deleted');
select is(private.regenerate_story_core(pg_temp.zf_story(3), timestamptz '2026-06-16 09:04:00+00'), 'regenerated', '56 regenerated');
select is(pg_temp.zf_m(pg_temp.zf_story(3)) ->> 'cover_post_id', pg_temp.zf_m(pg_temp.zf_story(3)) -> 'collage' -> 'order' ->> 0, '57 the new cover is the first remaining photo');

-- the stale flag records the LATEST deletion (compare-and-clear needs a changing value)
update public.daily_stories set manifest_stale_at = timestamptz '2000-01-01 00:00:00+00' where id = pg_temp.zf_story(3);
select pg_temp.zf_try(format('select private.delete_post_core(%L, %L, %L, false)::text',
            (select user_id from public.daily_posts where id = (pg_temp.zf_m(pg_temp.zf_story(3)) ->> 'cover_post_id')::uuid),
            timestamptz '2026-06-16 09:05:00+00', pg_temp.zf_m(pg_temp.zf_story(3)) ->> 'cover_post_id'));
select ok((select manifest_stale_at > timestamptz '2000-01-01 00:00:00+00' from public.daily_stories where id = pg_temp.zf_story(3)), '58 a later deletion moves the stale mark forward');
update public.daily_stories set manifest_stale_at = null where id = pg_temp.zf_story(3);

-- historical generator version is honoured: an unknown original version fails closed (it is never silently rebuilt with v1)
select pg_temp.zf_post(7, 31, timestamptz '2026-06-15 07:00:00+00', 1);
select pg_temp.zf_post(7, 32, timestamptz '2026-06-15 08:00:00+00', 1);
select private.finalize_story_core(pg_temp.zf_story(7), timestamptz '2026-06-16 00:00:00+00');
update public.story_manifests set generator_version = '9' where story_id = pg_temp.zf_story(7);
select pg_temp.zf_try(format('select private.delete_post_core(%L, %L, %L, false)::text', pg_temp.zf_u(32), timestamptz '2026-06-16 09:00:00+00',
            (select id from public.daily_posts where user_id = pg_temp.zf_u(32) and story_id = pg_temp.zf_story(7))));
select is(pg_temp.zf_try(format('select private.regenerate_story_core(%L, %L)', pg_temp.zf_story(7), timestamptz '2026-06-16 09:01:00+00')),
          'ERR 22023 unknown_generator', '59 regeneration uses the stored generator version (unknown version: refused)');
-- failure isolation in the batch: story 7 fails and backs off, story 1 (made stale) regenerates
select pg_temp.zf_try(format('select private.delete_post_core(%L, %L, %L, false)::text', pg_temp.zf_u(3), timestamptz '2026-06-16 09:00:00+00',
            (select id from public.daily_posts where user_id = pg_temp.zf_u(3) and story_id = pg_temp.zf_story(1))));
select is((select r ->> 'regenerated' || '/' || (r ->> 'failed') from (select private.regenerate_stale_stories(timestamptz '2026-06-16 09:10:00+00', 100) r) z), '1/1',
          '60 one failing story never blocks another');
select ok((select manifest_stale_at is not null and attempts = 1 and locked_until > timestamptz '2026-06-16 09:10:00+00' and last_error = '22023' from public.daily_stories where id = pg_temp.zf_story(7)),
          '61 the failed story stays stale (no manifest served), counts an attempt, records only the error class and backs off');
select is((select current_revision || '/' || (manifest_stale_at is null) from public.daily_stories where id = pg_temp.zf_story(1)), '2/true', '62 the other story regenerated');

-- regeneration to empty: no playable story remains
select pg_temp.zf_try(format('select private.delete_post_core(%L, %L, %L, false)::text', u.id, timestamptz '2026-06-16 10:00:00+00', d.id))
  from public.daily_posts d join public.profiles u on u.id = d.user_id where d.story_id = pg_temp.zf_story(1) and d.status = 'ready';
select is(private.regenerate_story_core(pg_temp.zf_story(1), timestamptz '2026-06-16 10:01:00+00'), 'empty', '63 all photos deleted: the story becomes empty');
select is((select status || '/' || (select count(*) from public.story_manifests where story_id = pg_temp.zf_story(1))::text from public.daily_stories where id = pg_temp.zf_story(1)),
          'empty/0', '64 no manifest remains');
select is(private.story_viewable(pg_temp.zf_u(2), pg_temp.zf_story(1), timestamptz '2026-06-16 10:02:00+00'), false, '65 and nothing is viewable');

-- ===== deletion lock fix, tick and privileges ==========================================================================================
select ok(pg_get_functiondef('private.delete_post_core(uuid, timestamptz, uuid, boolean)'::regprocedure) ~ 'for no key update'
          and pg_get_functiondef('private.delete_post_core(uuid, timestamptz, uuid, boolean)'::regprocedure) !~ 's\.id = v_post\.story_id for share',
          '66 delete_post_core locks the story row FOR NO KEY UPDATE (no share-then-update deadlock)');
select ok(pg_get_functiondef('private.lock_story_barrier(uuid)'::regprocedure) ~* 'for share nowait'
          and pg_get_functiondef('private.lock_story_barrier(uuid)'::regprocedure) ~* 'for update nowait.*for update nowait', '67 the barrier never waits (NOWAIT at every level)');
select ok((select r ? 'finalize' and r ? 'regenerate' and not (r ? 'skipped') from (select private.scheduler_tick(timestamptz '2026-06-16 10:05:00+00') r) z),
          '68 the tick runs finalization and regeneration (this file holds the tick lock, so the live tick cannot interfere)');
select is((select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'private' and p.proname in ('story_target_ms', 'story_group_size', 'story_chapter', 'story_chapter_key', 'story_items_v1', 'build_manifest_v1',
                                                           'build_manifest', 'manifest_document', 'lock_story_barrier', 'finalize_story_core', 'finalize_due_stories',
                                                           'regenerate_story_core', 'regenerate_stale_stories', 'delete_post_core', 'scheduler_tick')
              and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute')
                   or has_function_privilege('service_role', p.oid, 'execute'))), 0::bigint,
          '69 no client role (service_role included) can execute any finalization, generator or worker function');
select is((select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'private' and p.proname in ('build_manifest_v1', 'story_items_v1', 'finalize_story_core', 'regenerate_story_core', 'lock_story_barrier')
              and not (p.prosecdef and pg_get_userbyid(p.proowner) = 'postgres' and exists (select 1 from unnest(coalesce(p.proconfig, '{}'::text[])) c where c in ('search_path=""', 'search_path=')))), 0::bigint,
          '70 definer functions are owned by postgres with an empty search_path');
select is((select count(*) from public.story_manifests m join public.daily_stories s on s.id = m.story_id where s.current_revision <> m.revision), 0::bigint,
          '71 no superseded revision exists anywhere');
select is((select count(*) from public.daily_stories where status = 'finalizing'), 0::bigint, '72 the transient finalizing state is never left behind');

-- ===== review fixes =====================================================================================================================
-- an author whose account deletion was requested is excluded from generation at once (review M2)
select pg_temp.zf_fill(6, 'spread');
update public.profiles set deletion_requested_at = timestamptz '2026-06-16 11:00:00+00' where id = pg_temp.zf_u(11);
select is((private.build_manifest_v1(pg_temp.zf_story(3)) ->> 'photo_count')::int, 5, '73 a photo whose author requested account deletion is not generated into a manifest');
update public.profiles set deletion_requested_at = null where id = pg_temp.zf_u(11);
-- a missing current manifest row fails closed instead of silently using generator v1 (review Low 1)
select pg_temp.zf_post(4, 7, timestamptz '2026-06-15 09:00:00+00', 2);
select private.finalize_story_core(pg_temp.zf_story(4), timestamptz '2026-06-16 00:00:00+00');
delete from public.story_manifests where story_id = pg_temp.zf_story(4);
update public.daily_stories set manifest_stale_at = timestamptz '2026-06-16 12:00:00+00' where id = pg_temp.zf_story(4);
select is(pg_temp.zf_try(format('select private.regenerate_story_core(%L, %L)', pg_temp.zf_story(4), timestamptz '2026-06-16 12:01:00+00')),
          'ERR 22023 unknown_generator', '74 regeneration without the original revision refuses (never guesses the generator)');
-- the barrier also covers the story's ready posts (review M1)
select ok(pg_get_functiondef('private.lock_story_barrier(uuid)'::regprocedure) ~* 'daily_posts.*for share nowait', '75 the barrier share-locks the ready posts, NOWAIT');
select ok(pg_get_functiondef('private.finalize_due_stories(timestamptz,integer)'::regprocedure) ~ 'interval ''10 seconds'''
          and pg_get_functiondef('private.regenerate_stale_stories(timestamptz,integer)'::regprocedure) ~ 'interval ''10 seconds''', '76 both batches stop after a 10-second time budget');
-- a successful regeneration resets the failure counters
update public.story_manifests set generator_version = '1' where story_id = pg_temp.zf_story(7);
select private.regenerate_story_core(pg_temp.zf_story(7), timestamptz '2026-06-16 12:10:00+00');
select is((select attempts || '/' || coalesce(last_error, 'none') from public.daily_stories where id = pg_temp.zf_story(7)), '0/none', '77 success clears attempts and the error class');
-- a failing story must never break the heartbeat insert (job_runs.note only allows ^[a-z_:]{1,60}$)
update public.story_manifests set generator_version = '9' where story_id = pg_temp.zf_story(7);
update public.daily_stories set manifest_stale_at = timestamptz '2026-06-16 12:20:00+00', locked_until = null where id = pg_temp.zf_story(7);
select is((select (r ->> 'ok') || '/' || coalesce(r ->> 'cleanup', 'null') from (select private.scheduler_tick(timestamptz '2026-06-16 12:30:00+00') r) z) ~ 'story_retry', true,
          '78 a failed story is reported as the class story_retry and the tick still records its heartbeat');


-- ===== batch-level behaviour (QA review) ================================================================================================
-- finalization failure isolation, backoff, the skipped branch and the heartbeat, through the real batch and tick
select pg_temp.zf_circle(8, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[34]);     -- will fail to finalize
select pg_temp.zf_circle(9, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[35]);     -- finalizes normally
select pg_temp.zf_circle(10, date '2026-06-15', timestamptz '2026-06-15 00:00:00+00', array[36]);    -- deleted circle: skipped
select pg_temp.zf_post(8, 34, timestamptz '2026-06-15 08:00:00+00', 1);
select pg_temp.zf_post(9, 35, timestamptz '2026-06-15 08:00:00+00', 1);
select pg_temp.zf_post(10, 36, timestamptz '2026-06-15 08:00:00+00', 1);
update public.circles set deleted_at = timestamptz '2026-06-15 12:00:00+00' where id = pg_temp.zf_k(10);
-- park every other open fixture story so the batch only sees these three
update public.daily_stories set locked_until = timestamptz '2100-01-01 00:00:00+00' where status = 'open' and id not in (pg_temp.zf_story(8), pg_temp.zf_story(9), pg_temp.zf_story(10));
-- make story 8's generation fail: a ready post whose author has no profile row cannot exist, so break the generator input instead
do $d$ begin execute format('alter table public.daily_stories add constraint zf_break check (id <> %L or status <> ''finalized'') not valid', pg_temp.zf_story(8)); end $d$;
select is((select (r ->> 'finalized') || '/' || (r ->> 'failed') from (select private.finalize_due_stories(timestamptz '2026-06-16 00:00:00+00', 100) r) z), '1/1',
          '79 a failing story never blocks another in the finalization batch');
alter table public.daily_stories drop constraint zf_break;
select ok((select attempts = 1 and last_error = '23514' and locked_until > timestamptz '2026-06-16 00:00:00+00' and status = 'open' from public.daily_stories where id = pg_temp.zf_story(8)),
          '80 the failed story stays open (nothing revealed), counts an attempt, records only the error class and backs off');
select is((select status from public.daily_stories where id = pg_temp.zf_story(9)), 'finalized', '81 the other story finalized');
select ok((select status = 'open' and locked_until = timestamptz '2026-06-16 00:30:00+00' from public.daily_stories where id = pg_temp.zf_story(10)),
          '82 the batch skips a story of a deleted circle and backs it off 30 minutes (the purge cascades it)');
-- the tick reports the failure class only, and records its heartbeat; 3 failures flip the heartbeat
update public.daily_stories set locked_until = null, attempts = 2 where id = pg_temp.zf_story(8);
do $d$ begin execute format('alter table public.daily_stories add constraint zf_break2 check (id <> %L or status <> ''finalized'') not valid', pg_temp.zf_story(8)); end $d$;
select ok((select (r ->> 'ok')::boolean = false and (r ->> 'cleanup') ~ 'story_retry' from (select private.scheduler_tick(timestamptz '2026-06-16 02:00:00+00') r) z),
          '83 three failures in a row turn the tick not ok and the note is the class story_retry');
alter table public.daily_stories drop constraint zf_break2;
select ok((select count(*) from public.job_runs where job = 'tick' and note ~ 'story_retry' and not ok and note ~ '^[a-z_:]{1,60}$' and started_at >= now() - interval '1 minute') >= 1, '84 the heartbeat rows with that note were written (class only, not ok)');

select * from finish();
rollback;
