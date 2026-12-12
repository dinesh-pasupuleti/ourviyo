# Ourviyo: Phase 5 plan, daily highlights, adaptive collages and memories (APPROVED 2026-12-11; in progress)

Revision 1, 2026-12-11. Inputs reviewed: `docs/PRD.md` (D1, D2 as superseded by strict sections, D3, D4, D5, D6, D7, D15, D17, multi-circle sharing, deletion), `docs/ARCHITECTURE.md` (sections 3, 4, 6, 7, 8, 9, 11, 12, 16), `docs/DATABASE_SCHEMA.md`, `docs/DESIGN_SYSTEM.md` (First Light, story constraints), `docs/PHASE4_PLAN.md` (0.13 closure), the 20 deployed migrations, the `sign-images` function and the client in `src/features/photos`. Tags: **[Approved]** restates an owner decision; **[Delegated]** an engineering choice; **[P5-Dn]** needs your answer (section 12); **[Verify]** a fact to prove during the work.

**Unchanged and preserved:** the strict-section submission policy (no change to any submission RPC, section rule or capture rule), the 8 AM per-viewer reveal frozen at freeze time (D1, D3), backend-enforced visibility (D6, D15, D17), the image-read model (no client Storage SELECT; `sign-images` signs only what the database authorizes, fixed 300 s), the cleanup worker, the hardening rules (default-deny, PUBLIC revoked, definer only in `private`, actor only from `auth.uid()`), on-device rendering (no video, no server image processing), and First Light. **No new paid service, no new Edge Function, no new bucket, no new infrastructure.** One optional SDK dependency is proposed (P5-D8).


## 0. Owner approval (2026-12-11): decisions, refinements and binding requirements
This section **supersedes** anything below that disagrees (notably the pacing table in 2.3 and the decision table in section 12, kept as the record of the proposal).

**Decisions.** P5-D1 adaptive duration with these flexible targets: 1 photo 6-8 s; 2-4 photos 10-16 s; 5-12 photos 18-30 s; 13-24 photos 30-45 s; 25-60 photos 45-65 s; 61-120 photos 65-90 s; every available photo appears at least once; comfortable, cinematic pacing with adaptive multi-photo compositions. P5-D2 clock chapters by capture time, independent of sections, empty chapters skipped. P5-D3 captions in single-photo scenes; all captions reachable in the collage and viewer. P5-D4 first available photo is the cover, recomputed deterministically after a deletion. P5-D5 dark player. P5-D6 reduced motion: manual navigation, no autoplay. P5-D7 memory-only caching; clear app-controlled cached content on sign-out, access revocation and relevant manifest changes; no claim of remote erasure. P5-D8 `expo-keep-awake` (only new dependency), active only during foreground playback, released on pause, backgrounding, exit and errors. P5-D9 PostgreSQL generation, on-device rendering. P5-D10 hand-written validation, fail safely. P5-D11 no playable story for empty days, calm empty states, no blank placeholders. P5-D12 app-switcher cover, device verification deferred. P5-D13 pinch zoom deferred. P5-D14 keep the image-access limits, prove a legitimate 120-photo story, collage, preload and replay are not throttled (batched, de-duplicated). P5-D15 device frame-rate, memory and manual testing deferred to the pre-beta pass; automated performance-related tests and both bundles stay mandatory; nothing claimed. P5-D16 D14 resolved at 300 s (PRD updated).

**Experience.** The highlight is the primary differentiating feature: a beautifully edited cinematic memory, not a slideshow. The UI/UX designer and mobile engineer define one visual language in First Light for the morning reveal, chapter introductions, editorial compositions, restrained transitions, attribution, progress and controls, the collage, the viewer and the monthly archive. Avoid repetitive animation, clutter, blank tiles, excessive cropping and fast transitions. The specification is `docs/STORY_DESIGN.md` (stage 5.3).

**Binding engineering requirements (owner list 1-15).** Preserve strict-section, time-zone, membership, reveal and deletion rules; race-safe deterministic finalization; nothing of others (photos, captions, covers, manifests) before the viewer's reveal; membership-period history rules; no stale manifest published when a deletion happens during regeneration; original generator version for historical regeneration, unaffected chapters preserved where possible; revision changes during playback handled safely; 1-120 photos, partial participation, empty days; bounded preloading, memory management, batched signing; expired signed URLs refreshed only through current authorization; Storage architecture unchanged; independent review of the Phase 4 client retry, clock-correction and attempt-limit changes; commit-versus-finalization and commit-versus-circle-deletion races verified; positive and negative Storage tests before and after reveal, after removal, account deletion and contribution deletion; determinism and regeneration tested across all layout sizes and generator versions.

**Authorized:** routine Phase 5 code and docs; `npx expo install expo-keep-awake`; forward-only migrations rehearsed with rollback and deployed to `ourviyo-dev` after verification; automated tests; independent reviews; commits and pushes of verified milestones. **Ask first:** material product decisions, unresolved security issues, destructive operations, other dependencies, paid services, anything outside scope, Phase 6. Never: production changes, hosted Auth changes, Docker, purchases.

### 0.1 Pacing and composition rules that implement P5-D1 [Delegated]
- **Target total** T(n), piecewise linear through (1, 7.0 s), (2, 10.5), (4, 15.0), (5, 19.0), (12, 28.0), (13, 31.0), (24, 42.0), (25, 46.0), (60, 62.0), (61, 66.0), (120, 86.0): inside every approved band.
- **Photos per scene** g: 1 for n of 1-4; 2 for 5-12; 3 for 13-24; 4 for 25-60; 5 for 61-90; 6 for 91-120. Each chapter of m photos becomes ceil(m/g) scenes whose sizes differ by at most one (larger first), so every photo appears exactly once and no tile is ever empty.
- **Chapter introductions:** an introduction card per non-empty chapter, 1.2 s for 5-12 photos and 1.5 s from 13; stories of 1-4 photos show the chapter name over the first scene (no card), so they are not padded.
- **Scene time:** the budget T minus the cards is shared by weight (2 + photos in the scene), each scene clamped to 2.8-8.0 s and rounded down to 100 ms (the 2.8 s floor only binds for a single photo inside a 5-12 photo story); a 1-photo story is one 7.0 s scene. Larger compositions stay longer; nothing flashes by. Every size from 1 to 120 is checked against the approved bands by pgTAP 280 in two distributions.
- **Layout id** `g<k>l<L>`: k photos, L of them landscape (width > height; square counts as portrait), 27 ids in total. Each scene also carries `variant` = (chapter number + scene index within the chapter) mod 4, so a deletion in another chapter never changes it, so the client can rotate between equivalent editorial templates and avoid repetition. Templates and slot shapes live in the client registry, are frozen once shipped, and place landscapes in landscape slots and portraits in portrait slots in chronological order (limits cropping).
- **Manifest v1** adds `duration_ms` and, per scene, `variant`; `content_hash` covers the body without `revision`, so a regenerated revision with unchanged content keeps its hash.

### 0.2 Finding while planning migration 22: latent deadlock in deletions of a finalized story
`delete_post_core` (migration 19) locks the story row `FOR SHARE`; the stale trigger then UPDATEs that row. Two deletions in the same finalized story (two members, or a member and the account-deletion worker) would each hold the share lock and wait for the other: a deadlock (one request fails with 40P01). Unreachable today because no story is ever finalized; Phase 5 makes it reachable. **Fix in migration 22:** `delete_post_core` takes the story row `FOR NO KEY UPDATE` (same position in the approved lock order; deletions in one story serialize for a few milliseconds and briefly wait behind commits). The finalizer does **not** touch posts (expiry stays with the existing sweeper), so it can never wait on a post row held by a deletion. Covered by a new concurrency scenario.

## 1. Starting point

**Already deployed (Phase 1C to 4) and reused as is:** `daily_stories` (`open`, `finalizing`, `finalized`, `empty`; `finalize_after` = F; `current_revision`; `manifest_stale_at`; `locked_until`; `attempts`), `member_day_windows` (frozen zone snapshot per circle), `story_member_reveals` (`reveal_at` = first local 08:00 at or after F, per member snapshot zone), `story_manifests` (RLS: servable only when viewable, current revision and not stale), `private.story_viewable(viewer, story, as_of)` and `is_story_viewable`, `can_see_contributor` and `get_contributor_profiles()`, the stale triggers on post deletion and cascade (fail closed), `daily_contributions` (who contributed, nothing else), the per-minute `scheduler_tick`, and `authorize_image_access` (own posts only today).

**Missing (Phase 5 builds it):** nothing finalizes a story yet (every story stays `open`; the 11 stories on `ourviyo-dev` are photo-less and will become `empty`), no manifest generator, no regeneration, no read API for stories or memories, other members' photos cannot be signed, and no client story, collage, viewer or memories screens.

**Mandatory gates carried forward:** from Phase 1C, the finalization barrier (commit racing finalization at the deadline, commit racing circle deletion) and manifest regeneration, including "clear `manifest_stale_at` only if no deletion happened after the builder read the posts"; from Phase 4, positive Storage access for another member after reveal, and the independent re-review of commit 9d58b54.

## 2. Backend design

### 2.1 Finalization and reveal [Delegated, implements D1/D3/D7]
- **Due:** `status = 'open' and finalize_after <= now()` (F is the latest frozen `closes_at` among real windows, so every member's last section has closed; removed members' frozen windows still count, as approved).
- **Worker:** `private.finalize_due_stories(p_as_of, p_limit = 20)` called by `scheduler_tick`. For each due story, in its own subtransaction (a failure in one never blocks another): lock in the approved order **circle (share) -> story (update) -> all member-day rows of the story in ascending user id**, recheck status and time under the locks, then read the `ready` posts. This is the Phase 1C finalization barrier: an in-flight commit finishes first, and a commit that waited past its section end fails its own post-lock clock check, so no committed photo is missed and none lands after finalization.
- **Outcome:** no ready posts: `status = 'empty'` (no manifest, never listed, D3 "no photos means no story"). Otherwise: manifest revision 1 inserted, `current_revision = 1`, `status = 'finalized'`, `finalized_at`. Leftover `pending` posts are left to the existing request-time expiry and sweeper (their sections are closed, so they can never commit); the finalizer never locks post rows (section 0.2).
- **Failure:** `attempts + 1`, `locked_until = now + min(2^attempts, 30) minutes`, error class (never ids) in the heartbeat note. Fail closed: a story that cannot finalize stays unrevealed.
- **Reveal needs no job.** Viewing eligibility is already `finalized and reveal_at <= now()` per viewer, evaluated at request time, so each member's 8 AM (in their frozen zone) opens access by itself, also when finalization ran late (it never reveals early). The 8 AM push is Phase 6.
- **Overdue alarm:** the heartbeat turns red when an open story is more than 15 minutes past F or a stale story has waited more than 15 minutes.
- **Why not a request-time `ensure_finalized`:** F is usually hours before the earliest 8 AM, so the one-minute tick has ample slack; adding writes to read paths would add lock traffic for no visible gain. Revisit only if an outage is observed.

### 2.2 Manifest v1: deterministic and versioned [Delegated]
```
{ "manifest_version": 1, "generator_version": "1",
  "story_id", "circle_id", "local_date", "revision", "photo_count", "cover_post_id",
  "chapters": [ { "key": "morning" | "afternoon" | "evening" | "night", "title_ms",
                  "scenes": [ { "layout": "g3l1", "variant": 2, "ms": 3200, "posts": ["<post id>", ...] } ] } ],
  "duration_ms", "collage": { "order": ["<post id>", ...] },
  "revision", "content_hash": "<sha256 of the canonical body without revision and content_hash>" }
```
- **IDs only:** no URLs, paths, names or captions (they are fetched with authorization at read time, so a later deletion or authorization change is honoured).
- **Determinism:** built in SQL from rows only (no clock, no randomness), ordered by the stable tie-breakers `(chapter, chapter-local time, captured_at, user_id, section, post id)`; local times in the contributor's frozen zone (`member_day_windows.tz`). `content_hash` (SHA-256 of the canonical jsonb text) proves byte-identical output in tests and lets clients detect a changed revision.
- **Versioning:** `manifest_version` is the JSON shape; `generator_version` the algorithm. Generators are never deleted (`private.build_manifest_v1`, later `_v2`); **regeneration reuses the story's original `generator_version`**, so a deletion in an old story changes only its chapter even after the algorithm evolves (D7 "unaffected chapters preserved"). Clients render any `manifest_version` they know and fall back to the collage otherwise (D7).
- **Where it runs [P5-D9]:** a `private` SQL function inside the finalization transaction, **instead of** the TypeScript Edge Function the architecture sketched. Reasons: the barrier, the read and the swap are one transaction (no lease, no second round trip, no service credential, no `pg_net` call, no invocation cost), and the stale-timestamp race in section 2.4 disappears by construction. Cost: layout selection is written in PL/pgSQL (small, table-driven) and its constants must match the client registry, which a shared fixture test enforces.

### 2.3 Chapters, sequencing and adaptive layouts [Approved D7 + Delegated]
- **Chapters [P5-D2]:** by the photo's capture time in the contributor's frozen local zone: morning 05:00-12:00, afternoon 12:00-17:00, evening 17:00-21:00, night 21:00-05:00 (unchanged Delegated boundaries). Under strict sections nothing is captured from 00:00 to 06:00, so the night wrap-around matters only for legacy rows. Empty chapters are skipped (D7). Chronological within a chapter; contributors in different zones are placed by their own local time (documented presentation choice).
- **Pacing [P5-D1]:** the generator chooses a group size g from the story's total count n, so duration stays near the target while every photo is shown:

| n (story) | photos per scene | scene time | typical total |
|---|---|---|---|
| 1 | 1 | 6.0 s | about 8 s with the title card |
| 2 to 12 | 1 | 3.5 s | 9 to 45 s |
| 13 to 30 | 2 (openers of each chapter single) | 3.2 s | 25 to 50 s |
| 31 to 60 | 3 to 4 | 3.0 s | 35 to 55 s |
| 61 to 120 | 4 to 6 | 3.0 s | 45 to 70 s |

  Chapter title cards 1.4 s each. A chapter's photos are split into ceil(m/g) groups whose sizes differ by at most one (so no 1-photo leftover after a 6, and **never an empty tile**). Each scene depends only on its own chapter's photos and the story-wide g, so a deletion changes only its chapter unless it moves n across a pacing threshold (then all chapters re-pace; acceptable and rare, documented).
- **Layout id:** `g<k>.<orientation signature>` (k = 1 to 6 photos; signature from stored `width`/`height`: `l` landscape, `p` portrait or square, e.g. `g3.lpp`). The registry maps each id to normalized rectangles; **every id has exactly k rectangles** (the D7 "no blank or placeholder" rule is structural). Ids are added, never removed or changed. Unknown id: the client lays the scene out with the generic grid for k; unknown manifest version: collage.
- **Cover:** the first photo in story order [P5-D4].
- **Capacity:** 1 to 120 photos (20 members x 6). The 120-photo manifest is about 12 KB.

### 2.4 Regeneration after deletion [Approved D5/D7 + Delegated]
- Deleting a post (author, account deletion, circle-deletion cascade) already sets `manifest_stale_at` in the same transaction; while it is set no manifest is served (RLS), and the client shows the collage of the remaining photos with "Updating".
- `private.regenerate_stale_stories(p_as_of, p_limit = 100)` in the tick: same lock barrier; capture `manifest_stale_at` under the story row lock; rebuild with the story's `generator_version`; no ready posts left: `status = 'empty'` and the manifest row deleted (story disappears from memories; a notification already sent is not recalled, Phase 6). Otherwise insert `revision + 1`, set `current_revision`, **delete superseded revisions**, and clear `manifest_stale_at` **only if it still equals the captured value** (the Phase 1C review requirement; with the story row locked it always does, and the compare stays as a guard against future code paths).
- Typical latency: under one minute. Circle deletion cascades stories and manifests (unchanged).

### 2.5 Read API (public SECURITY INVOKER wrappers over `private` definer cores; `authenticated` only; actor from `auth.uid()`; no viewer, user or time parameter)
| RPC | Returns | Rule |
|---|---|---|
| `get_story(p_story uuid)` | story meta (circle name, local date, revision, `updating` flag), the manifest (null while stale), the **ready** posts (id, user id, width, height, caption, chapter, order), contributor names and avatars | `story_viewable(auth.uid(), story, now)`; otherwise one uniform `not_available` (no existence oracle) |
| `list_memories(p_circle uuid default null, p_before date default null, p_limit int default 30)` | viewable stories, newest first: story id, circle, date, photo count, contributor count, cover post id, the viewer's `reveal_at`, `is_new` (revealed less than 24 h ago) | same predicate, so D17 (from the current period's `first_eligible_date`), D15 (former members see nothing of others) and empty stories are excluded by construction; keyset `(local_date, story id)`; limit 1 to 50 |
| `list_memory_months(p_circle uuid default null)` | months with a count of playable highlights | for date navigation without scanning |
| `get_highlight_status()` | per current circle: the latest story the viewer will or can see: `ready` (story id), `arriving` (the viewer's own `reveal_at`, contributors from `daily_contributions`), or nothing | no photo counts or content before reveal (D6) |

Existing RLS on `daily_stories`, `daily_posts` and `story_manifests` stays as a second line of defence; the client uses only these RPCs.

### 2.6 Image authorization after reveal
`authorize_image_access(post_ids, variant)` gains one branch: a `ready` post of another member is authorized iff `story_viewable(auth.uid(), post.story_id, now)`. Everything else is unchanged: own retained posts, 50 ids per call, de-duplication, silent skip, rate limit, server-derived paths, `sign-images` unchanged (no redeploy). Not authorized: pending, expired or deleted posts, stories before the viewer's reveal, stories before the viewer's first eligible date, former and removed members (others' posts), deleted circles, viewers whose account deletion was requested. Residual (documented, unchanged): a URL issued before a revocation lives at most 300 s; cached images on a device cannot be erased remotely.

### 2.7 Scheduler
`scheduler_tick` (replaced from its migration-17 body, re-granted, same advisory lock and statement timeout) gains, after freezing and before cleanup: `finalize_due_stories` then `regenerate_stale_stories`, each bounded to 100 stories per tick, and two heartbeat checks (finalization overdue, regeneration overdue). SQL only: **no new `pg_net` call, no new Vault secret, no new cron job, no Edge Function invocation.** The accepted `pg_net` exposure is unchanged.

### 2.8 Migrations (forward-only, chronological, each reviewed, rehearsed in a rolled-back request, then pushed by the agreed workflow)
| # | File | Content |
|---|---|---|
| 22 | `2026121209xxxx_story_finalization` | `build_manifest_v1`, layout and pacing tables (private, immutable data), `finalize_story_core(story, as_of)`, `finalize_due_stories`, `regenerate_story_core`, `regenerate_stale_stories`, tick update and heartbeat, `content_hash`; no client grants; pgTAP 280 to 300 first |
| 23 | `2026121210xxxx_story_read_access` | `get_story`, `list_memories`, `list_memory_months`, `get_highlight_status` (wrappers plus cores), the `authorize_image_access` branch, 020 allow-list entries; pgTAP 310 to 320 |
Types regenerated after each. If review finds a needed fix after apply, it is a new migration.

## 3. Privacy and authorization matrix (enforced by the database; the UI only reflects it)
| Viewer, relative to a story | Before the viewer's reveal | After reveal |
|---|---|---|
| Current member, eligible for that date | own photos only; who contributed (no counts); "arrives at 8:00" | full story, collage, all ready photos, captions, contributor names |
| Joined after that date froze, or rejoined (D17) | nothing | nothing |
| Former or removed member (D15) | own photos (manage, delete) | own photos only; never the story or others' photos |
| Circle deleted | nothing (authors included) | nothing |
| Viewer requested account deletion | nothing | nothing |
| Post deleted (any reason) | gone at once | gone at once; story stale (collage only) until regenerated |
| Story `empty`, or not finalized (late finalization) | nothing | nothing until finalized (never early) |

## 4. Client design (all colours, spacing, type and motion from First Light tokens; feature code in `src/features/story/`; only `api.ts` calls Supabase)
### 4.1 Structure and validation
- `api.ts` (the four RPCs; images through the existing signed-URL cache), `manifest.ts` (types plus **hand-written type guards**, no validation library [P5-D10]: every field checked, ids are UUIDs, every scene's post ids exist in the returned post list, layout ids parsed; anything unexpected drops to the collage), `layouts.ts` (registry: id to rectangles; generic grid fallback), `timeline.ts` (pure: scene start times, chapter boundaries, seek, previous, next, replay), `preload.ts` (pure: which ids to sign and load at a given position). All pure modules unit-tested with `node:test`, including a shared fixture that the pgTAP generator tests also use, so server and client agree on layout ids and rectangle counts.
- Routes (thin): `story/[storyId]` (full-screen player, modal), `story/[storyId]/collage`, `story/[storyId]/photo/[postId]` (viewer), `memories` (archive). Route params are validated as UUIDs; a bad or unauthorized id shows "Not available".

### 4.2 Full-screen cinematic player (D7)
- **Clock:** one Reanimated shared value holds elapsed ms and runs on the UI thread (`withTiming` to the end of the current scene); scene changes are detected with one animated reaction per boundary. Pause cancels the animation and keeps the position; resume continues with the remaining time. Transform and opacity only; no blur.
- **Scenes:** chapter title cards (morning, afternoon, evening, night; the "dawn" wash from First Light), then scenes from the registry. Singles get a slow 1.00 to 1.05 scale; multi-photo scenes enter with a short staggered fade and settle. Contributor name on every photo; the caption under single-photo scenes (plain text, up to three lines) [P5-D3]; multi-photo scenes show names only (captions in the collage and viewer).
- **Controls:** tap right or left for next or previous scene, press and hold to pause, a visible pause and play button, swipe down or Close to exit, a segmented progress bar per chapter, an end card with Replay and "Browse photos" (collage). All controls labelled, at least 48 dp.
- **Loading:** a scene starts only when its images are decoded; otherwise the clock holds with a calm "Loading" state (thumb shown, never blank). An image that cannot be fetched or decoded (Phase 4 noted a modified client could upload bad bytes) is dropped from its scene on that device and the scene is re-laid out with the generic grid; a scene with no usable image is skipped.
- **Screen stays on** while playing (P5-D8); off when paused or closed.
- **Appearance [P5-D5]:** the player always uses a dark "story canvas" (First Light dark ink and text, new tokens `storyCanvas`, `storyText`, `storyScrim`, contrast-tested) in both system themes; everything else follows the system theme.

### 4.3 Collage, fullscreen viewer and memories
- **Collage:** virtualized grid of thumbnails (recycled cells, only visible rows mounted), grouped by chapter, contributor and caption on long-press or in the viewer, "Play story" and "Updating" banner while stale. It is also the fallback for unsupported manifests.
- **Viewer:** horizontally paged full-screen photos (display variant), contributor name and avatar, chapter, caption, swipe down to close; adjacent page preloaded. No save or share action (external sharing is a non-goal). Pinch zoom deferred [P5-D13].
- **Memories:** reverse-chronological list grouped by month, a circle filter, a month jump list from `list_memory_months` (no calendar dependency), cover thumbnail, date, contributors; only playable highlights (D7). Pagination by keyset.
- **Home:** per circle, a highlight card when one is `ready` ("Yesterday in Family" with Play, "New" for 24 h) or `arriving` ("Arrives at 8:00 AM" with contributor avatars). Nothing is shown for empty days [P5-D11]. The status refreshes on focus and at the viewer's `reveal_at`.
- **App-switcher privacy cover** on the player, collage and viewer screens [P5-D12].

### 4.4 Preloading, caching, memory and performance [Delegated]
- **Signing:** all thumbs at open (at most 3 calls for 120 photos); display URLs for the next scenes in batches of up to 50 (a 300 s URL covers a full story; re-signed through the existing cache when stale). About 6 `sign-images` calls for a 120-photo story, inside the 60 calls per minute limit.
- **Downloading:** only the current and next two scenes ahead (so leaving early costs little egress); an `ImageRef` from `Image.loadAsync` with a stable `cacheKey` of post id plus variant **[Verify]** so a re-signed URL does not re-download within the session.
- **Cache policy [P5-D7]:** keep the Phase 4 rule: **memory cache only** for private photos (nothing written to disk; cleared on sign-out), so a deletion is not left behind on the device. Replays in the same session are free; a new session downloads again.
- **Memory:** mount only the current and next scene; images are decoded at view size (`allowDownscaling`, Android `decodeFormat: 'rgb'` fallback on low-memory devices **[Verify]**); release `ImageRef`s two scenes behind. Target budget (to confirm on devices): under 150 MB app memory and no dropped frames in transitions with the 120-photo fixture.
- **Measured without devices now:** a synthetic 120-photo fixture story (generated test images on `ourviyo-dev`, synthetic accounts only) profiled in Expo Go on the owner's iPhone only if convenient; **the formal frame-rate and memory budgets on a low-end Android and an older iPhone move to the pre-beta device pass** [P5-D15].

### 4.5 Accessibility, reduced motion, light and dark
- Reduced motion (the app's existing `useReducedMotion` hook, live updates): no scale, stagger or slides; 120 ms fades or cuts; **no autoplay** (manual stepping with Play available), as the design system specifies [P5-D6].
- Screen readers: scene summaries ("Morning: photos by Asha and Ben"), photo labels ("Photo by Asha, morning", caption read after), progress announced per chapter, autoplay paused while a screen reader focuses a control, all controls labelled; dynamic type in collage, viewer and memories.
- Contrast tests extended to the story canvas tokens in both themes.

## 5. Edge cases (each has a test)
Empty day (`empty`, nothing shown); partial participation (only available photos, empty chapters skipped); a single photo (one intentional full-screen scene); maximum capacity (120 photos, 20 contributors, pacing 4 to 6 per scene); a contributor deleted mid-playback (next `get_story` returns `updating`; the open session keeps playing what it has for at most the URL lifetime, documented); viewer leaves or is removed mid-playback (new requests denied, cache cleared on the next denied request); late joiner and rejoiner gaps; travel and DST (fall-back repeated hour ordered by instant; cross-zone contributors; viewer's reveal in the frozen zone); legacy (pre-section) rows; late finalization after 8 AM (visible once finalized); two ticks racing (one revision); finalize racing account or circle deletion; regeneration to empty; manifest from a newer server version (collage).

## 6. Security reviews and gates
1. `security-reviewer` on migration 22 before apply (definer functions, lock order, barrier, no client grants, heartbeat notes free of ids).
2. `security-reviewer` on migration 23 before apply (read RPCs, uniform errors, D6/D15/D17 matrix, the `authorize_image_access` branch, allow-list).
3. Client review at the end (validation at the boundary, no URLs or captions logged, memory-only cache, privacy cover, route params), **including the outstanding re-review of commit 9d58b54**.
Audits 010, 020, 030 and 040 must stay green; 040 must show the `pg_net` exposure unchanged.

## 7. Infrastructure cost and free-tier capacity (no purchase in this phase)
- **Storage:** unchanged (no new objects). **Database:** about 12 KB per 120-photo manifest, one story row per circle per day; well under 1 MB a month for the beta (33 MB used of 500 MB today).
- **Edge Function invocations:** about 2 to 6 signing calls per story view; 12 users x 3 circles x 1.5 views a day is about 10,000 a month of the 500,000 quota.
- **Egress (the binding one):** each view downloads the photos it shows (memory-only cache). With the measured 52 KB per photo (display plus thumb):

| Scenario | Photos per circle per day | Egress per month (measured size / 140 KB Lean objective) |
|---|---|---|
| A: 1 circle of 12, 2 photos each, 1.5 views a day | 24 | 0.7 / 1.8 GB |
| B: 2 circles of 6, 3 photos each | 18 | 0.5 / 1.4 GB |
| C: 3 circles of 12, 4 photos each shared to all | 48 | 4.0 / 10.9 GB |

  Free plan: 5 GB uncached plus 5 GB cached egress (whether signed downloads count as cached is still unverified). Heavy use (C) can exceed it. Controls: the weekly usage report gains an egress reminder (dashboard figure), a warning at 70 percent, and the lever is P5-D7 (a disk cache roughly halves repeat-view egress) before any paid plan; nothing is purchased automatically.

## 8. Tests
- **pgTAP (explicit `as_of` instants, rolled back):** 280 finalization (due rule, barrier with pending and committed posts at F, `empty`, leftover pending expired, backoff, overdue heartbeat, idempotent re-run); 290 generator (determinism and `content_hash` for 1, 2, 5, 12, 13, 30, 31, 60, 61, 120 photos; orientation signatures; group balancing; no empty tile; chapter boundaries at 05:00, 12:00, 17:00, 21:00; fall-back repeated hour; zones UTC+14 and UTC-12; cross-zone contributors; legacy rows); 300 regeneration (only the affected chapter changes; pacing threshold crossing; to empty; superseded revisions purged; stale never served; compare-and-clear); 310 read RPCs and 320 image access (the section 3 matrix, uniform errors, limits, no client grant on workers); 020 allow-list; all existing 1182 assertions stay green.
- **Concurrency (`scripts/concurrency/run.py`, new scenarios, each run at least 3 times):** commit racing finalization at F; commit racing circle deletion; delete racing regeneration; two finalizers; account deletion during finalization; leave racing `get_story` and signing.
- **Owner-run:** Storage probe and photos E2E extended with a synthetic story finalized and revealed by shifting only that synthetic story's `finalize_after` and `reveal_at` into the past through the existing guarded service SQL, then: another member can list nothing, cannot download directly, but receives signed URLs through `sign-images` after reveal and not before; late joiner, rejoiner, former and removed member denied; deletion makes the story `updating`, then regenerated without the photo; physical cleanup verified as today.
- **Unit (Node):** manifest guards (malformed, unknown version, missing posts), layout registry (every id has k rectangles inside the unit square, no overlap), pacing and timeline math (seek, previous at a chapter start, replay, pause bookkeeping), preload planner, memories pagination, highlight status mapping, reduced-motion timing table.
- **Device:** added to `docs/PRE_BETA_MANUAL_TESTING.md` (playback, gestures, VoiceOver and TalkBack, reduced motion, dark and light, 120-photo budgets), deferred with the rest per your 2026-12-11 decision.

## 9. Staged delivery and estimate (about 18 to 24 working days after approval)
| Stage | Work | Days | Exit |
|---|---|---|---|
| 5.0 | Your decisions (section 12) | owner | |
| 5.1 | Migration 22: finalization, generator v1, regeneration, tick; pgTAP 280 to 300; review; deploy to `ourviyo-dev` | 4 to 5 | stories finalize on dev; live regression green |
| 5.2 | Migration 23: read RPCs, image access branch; pgTAP 310 to 320; concurrency scenarios; owner-run suites extended | 3 to 4 | **5a gate:** owner-run positive-access suite and barrier scenarios pass |
| 5.3 | Client foundation: API, guards, registry, timeline, preload, unit tests | 2 to 3 | pure modules tested |
| 5.4 | Collage, viewer, memories, Home highlight card, privacy cover | 3 to 4 | usable without animation (also the fallback) |
| 5.5 | Story player: clock, scenes, transitions, controls, reduced motion, story canvas, accessibility, keep-awake | 4 to 5 | plays the 1, 12, 48 and 120-photo fixtures in Expo Go |
| 5.6 | Performance pass, client security review (incl. 9d58b54), docs, closure | 2 to 3 | **5b gate** (automated and owner-run); device budgets deferred |

## 10. Dependencies
None required. Reanimated 4.7.1, Gesture Handler, `expo-image`, Safe Area and Expo Router are installed. Optional: `expo-keep-awake ~58.0.4` (SDK 58 bundled version, already present transitively, included in Expo Go), installed with `npx expo install` only if you approve P5-D8. No validation library (P5-D10).

## 11. Out of scope
Push notifications and the highlight-ready message (Phase 6); notification deep links (Phase 6); saving, exporting or sharing photos or stories outside the app, music and recaps (non-goals); avatars upload; Android and iPhone device testing (deferred pre-beta pass).

## 12. Decisions for you (recommendations first)
| # | Decision | Recommendation | Trade-offs |
|---|---|---|---|
| P5-D1 | Story length and pacing (the about-60 s target is only a Default) | Approve the adaptive table in 2.3: one photo about 8 s, at most about 70 s at 120 photos, every photo shown | Longer stories show more detail but tire viewers; a hard 60 s cap at 120 photos would need 6-photo scenes earlier |
| P5-D2 | Chapters | Keep clock chapters (morning, afternoon, evening, night; 05/12/17/21) by the contributor's local time | Chapters equal to sections would match the capture rule but give 1, 4 or 6 chapters depending on the limit and break the approved four names |
| P5-D3 | Captions in the animated story | Under single-photo scenes only; always in the collage and viewer | Captions on multi-photo scenes crowd small tiles and slow reading |
| P5-D4 | Cover photo | First photo in story order | No "best photo" heuristic (no server image analysis); deterministic and explainable |
| P5-D5 | Player appearance | Always the dark story canvas; the rest follows the system theme | A cream canvas in light mode feels more "journal" but makes photos look washed out and doubles contrast testing |
| P5-D6 | Reduced motion | No autoplay, cuts or 120 ms fades, manual stepping with Play available (design system) | Autoplay with static scenes is an alternative; the current spec is the more conservative accessibility reading |
| P5-D7 | Image cache | Keep memory-only (Phase 4 privacy rule) and monitor egress; revisit at 70 percent | A disk cache keyed by post id would cut repeat egress and allow quick replays, but deleted photos could remain on devices until the whole cache is cleared (no selective eviction) |
| P5-D8 | Keep the screen on during playback | Install `expo-keep-awake` (SDK module, already present transitively) | Without it iOS can dim or lock mid-story with short auto-lock settings |
| P5-D9 | Manifest generator location | SQL in Postgres inside the finalization transaction (changes the Delegated "TypeScript Edge Function" sketch) | Simpler, cheaper and race-free; the layout constants live in SQL and TypeScript, guarded by a shared fixture test |
| P5-D10 | Manifest validation | Hand-written type guards (no `zod`) | A library is shorter to write but adds a dependency for one small schema |
| P5-D11 | Empty days and "new" state | Show nothing for empty days; "New" for 24 h after the viewer's reveal, no server-side seen tracking | A "nobody shared yesterday" card nudges participation but reads as a placeholder; per-user seen state needs a new table and writes |
| P5-D12 | App-switcher privacy cover on photo screens | Yes (opaque First Light cover while the app is inactive) | Small effort; best effort on iOS snapshot timing **[Verify]**; Android `FLAG_SECURE` would also block screenshots and is not proposed |
| P5-D13 | Pinch zoom in the viewer | Defer | Zoom is expected by users but adds gesture complexity; display images are only 1080 x 1440 |
| P5-D14 | Image access limits (50 ids, 60 calls per minute) | Keep; measure during the performance pass | Raising them helps fast memories scrolling but loosens abuse protection |
| P5-D15 | Phase 5b exit criterion "frame-rate and memory budgets on a low-end Android and an older iPhone" | Move it to the pre-beta device pass, consistent with your 2026-12-11 deferral; Phase 5 engineering closes on automated and owner-run suites | Performance problems found late may need rework; mitigated by keeping the player within the budgets in 4.4 by design |
| P5-D16 | D14 (signed-URL TTL) register entry | Close it formally at the 300 s server-fixed value already approved in Phase 4 | None; documentation consistency only |

Informational (Delegated, no answer needed unless you object): regeneration keeps the story's original generator version; no request-time finalization; story routes use the opaque story id (notification deep links follow in Phase 6).

**Nothing in this plan is implemented. On approval, work starts at stage 5.1; every hosted change (migration push) follows the existing reviewed workflow and your approval rules.**

## 13. Implementation record
### 13.1 Migration 22 review (independent security review, 2026-12-11): no Critical or High
Fixed before deployment: **M1** the barrier also share-locks the story's ready posts NOWAIT, so a deletion outside the story lock (an operator-run worker, an Auth user deleted directly) can never be published in a manifest; **M2** posts of authors whose account deletion was requested are excluded from generation, `get_story`, memories and signing at once; **M3** both batches stop after a 10-second time budget and wait at most 2 s for a lock (bounded at 100 stories); **Low 1** a missing original revision fails closed (`unknown_generator`) instead of using v1; **Low 2** an alarm on 3 or more consecutive failures (the stale mark moves with every deletion, so age alone could hide a stuck story); **Low 3** `lock_timeout` on the batch workers; **Low 4** `daily_stories.last_error` keeps the SQLSTATE only (no ids; not granted to clients); success resets attempts; **Low 6** this document now matches the implemented manifest shape; **Low 7** the tick test holds the tick lock and asserts the steps. **Accepted and documented:** **Low 5** the private cores accept any as-of instant (owner-only; tests and the concurrency runner rely on it; it can never reveal early because reveal times are frozen); **Low 8** chapter assignment depends on the server's tz database, so a future tzdata change could alter chapters of a later regeneration; the two generator helpers stay SECURITY DEFINER (harmless, owner-only). The function-level `statement_timeout` of the tick does not re-arm the timer of the calling cron statement; the time budget is the real bound.

### 13.2 Migration 23 review (independent, 2026-12-11): no Critical or High
Fixed before deployment: **M1** the older RLS paths (`posts_read`, `can_see_contributor`) exclude authors whose deletion was requested, and a trigger on `profiles` marks their finalized stories stale at the moment of the request (so no manifest listing them is served and the tick rebuilds without them); **L1** `get_story` withholds a manifest that disagrees with the visible photos and refuses a story with no visible photo; **L2** `contributor_ids` exclude deleting authors; **L4** `list_memories` and `list_memory_months` use a cheap indexed check and aggregate after the page limit; **L6** a circle may show both yesterday's ready highlight and today's arriving one. Accepted: **L3** function-level `statement_timeout` does not re-arm the calling statement (the `authenticated` role's own 8 s limit applies; read from the hosted role configuration on 2026-12-12: `statement_timeout=8s`); **L5** failed calls roll back their own rate counter (no real gain for an abuser: they return nothing).
### 13.3 Deployment record (`ourviyo-dev` only)
Migrations 22 and 23 applied 2026-12-11/12 after rehearsal and review; migration 24 (batch bookkeeping, client review L11) applied 2026-12-12 after rehearsal. 23 of 23 synchronized; live regression 1302 combined + 29 (010); advisors unchanged; the scheduled tick finalizes photo-less stories as empty and stays green. No hosted Auth, Storage policy or Edge Function change; no new secret; no production resource touched.
### 13.4 Client review (independent, 2026-12-12): no Critical or Security High; one accessibility High
**H1** manual mode was decided before the screen-reader and reduce-motion answers arrived (the player always auto-played): the player now waits for the platform's screen-reader answer and uses Reanimated's synchronous reduced-motion value together with the live app hook. **M3** removed photos are now detected before "updating" (a deletion always marks the story stale), so the app-controlled caches are cleared as P5-D7 requires. **M4** signed URLs are refreshed every 30 s through the server's current authorization and the last known URL keeps an image already on screen mounted until the refresh arrives. **M5** the clock is re-armed from the explicit seek target instead of reading the shared value back. **L1** responses are sequenced; **L2** Retry clears failed-image bookkeeping; **L3** paging cursor kept in refs; **L4** Jump to month no longer includes the 1st of the next month; **L5** the highlight refresh never runs faster than every 15 s; **L9** a failed prefetch is not counted as loaded; **L10** repeated post ids are dropped; **L11** (migration 24); **L6** the `release` list is documented as advisory because expo-image can only clear its whole memory cache. **Accepted or deferred:** **L12** (no known path produces a manifest that disagrees with the visible photos); the memories screen and Home cards have no privacy cover (P5-D12 scope is the player, collage and viewer; an owner decision if wanted); on Android the app-switcher cover likely arrives after the recents thumbnail is taken (device verification deferred); whether `expo-image` or the platform HTTP stack writes bytes to disk under `cachePolicy="memory"` must be checked on a device (pre-beta pass).
### 13.5 Known deviations from `docs/STORY_DESIGN.md` (tracked as deferred UI polish for Phase 7, owner decision 2026-12-12)
Swipe-down-to-close and chrome auto-hide are not implemented (a Close button and Android back remain; the chrome never overlaps photos); the in-player buttons use the system theme's variants rather than `Colors.dark`; the player uses prefetch by URL (no custom `cacheKey`) so a refreshed URL downloads an image again once per 270 s of viewing.

### 13.6 Privacy cover scope (owner request 2026-12-12)
The app-switcher cover (P5-D12, best effort; device verification deferred) now covers every screen that can show private photo content: the player, collage and viewer (their own `PrivacyCover`), and, through one shared `PrivacyShield` wrapper at route level, **Home** (highlight covers and Today thumbnails), **Memories**, **My photos** and the **add-photo** preview. Opaque themed surface with the mark, no text, hidden from accessibility, shown the moment the app leaves the foreground. A static test (`tests/privacy-shield.test.ts`) fails if one of these routes loses its wrapper. The dev-only photo spike screen is not covered (it does not exist in release builds).
