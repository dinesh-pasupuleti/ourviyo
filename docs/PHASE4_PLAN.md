# Ourviyo: Phase 4 plan, daily photo capture and submission (PROPOSAL for owner approval; nothing implemented, nothing deployed)

Revision 2, 2026-12-02. Product decisions D4 (photos), D5 (retention), D6 (pre-reveal visibility), D8 (limits) and D17 (history) are unchanged and preserved; no Phase 4 choice below overrides them. Tags: **[Decision n]** needs your answer (section 10), **[Verify]** a fact to prove in the first device spike, **[Approval]** a dependency, hosted change or cost. **Out of scope:** highlight story, manifests, finalization and viewing other members' photos (Phase 5); push notifications (Phase 6); Android device testing (deferred pre-beta gate).

## 0. Revision 3 (2026-12-02): APPROVED decisions, corrections and the authoritative migration order
This section **supersedes** anything below that disagrees (notably section 10, which kept the options for history, and the "WebP only" assumptions). Authorization: owner message "Phase 4 Implementation Authorization".

**Approved decisions.** 1 system camera and library via `expo-image-picker` only (no `expo-camera`), one photo at a time. 2 automated Edge Function cleanup, mandatory before real photos. 3 **Lean** profile: display fits 1080 x 1440 (WebP 0.65, about 120 KB), thumb longest edge 360 px (WebP 0.60, about 20 KB), never upscale, adaptive reduction, targets are objectives not guarantees, validated on the iPhone. 4 **server-controlled signing now** (fixed 300 s, caller authorized from current database state, contribution ids not paths, no client-chosen lifetime) **plus removal of every client Storage SELECT path so signing cannot be bypassed**. 5 optional plain-text captions, 100 Unicode characters, same counting on client and server. 6 WebP preferred, JPEG only if the iPhone spike fails, verified from bytes not extensions. 7 **gallery photos must be taken today, per destination circle's frozen member-day window; old, future, missing or ambiguous capture times are rejected, never clamped** (PRD D4 updated). 8 permission strings fixed (camera and photos as approved; no microphone).
**Dependencies installed (verified against the SDK 58 bundled list):** `expo-image-picker ~58.0.10`, `expo-image-manipulator ~58.0.16`. `expo-file-system ~58.0.15` is already present transitively; it is added as a direct dependency only if the spike shows it is needed (reason documented first). No `expo-camera`.

**Authoritative access model (Decision 4).** The `photos` bucket keeps **INSERT-only** client policies (pending, own path, window open) and gets **no client SELECT, UPDATE or DELETE policy**. Consequences: no direct download, no listing, no `createSignedUrl`/`createSignedUrls` by clients. Reads happen only in the `sign-images` Edge Function: (1) the gateway verifies the JWT; (2) the function calls `public.authorize_image_access(post_ids, variant)` **with the caller's own JWT**, so the database derives `auth.uid()`; that function checks the account, the contribution's owner, retained-contribution rules (former members may still view and manage their own), circle and account deletion state, rate limit and request size, and returns server-derived paths; (3) only then does the function use its service credential, solely for `createSignedUrls(paths, 300)` on those returned paths. Race: a revocation between steps 2 and 3 can still yield a URL valid for at most 300 s; documented, not claimed as instantly revocable. Open risk to prove empirically (owner-run Storage REST test): that Storage uploads work with INSERT-only policies; if `RETURNING` needs a SELECT policy the fallback is a narrowly scoped SELECT on the author's own *pending* paths only, with a security review. Phase 5 extends `authorize_image_access` with finalized-story and per-viewer reveal rules; no other-member viewing is built now.

**Authoritative migration order (forward-only, none rewritten; each independently testable, reviewed, rehearsed, then applied in this order):**
| # | File (chronological) | Content |
|---|---|---|
| 15 | `20261203090000_capture_eligibility` | `capture_source`; strict library validation (inside the circle's frozen window, not future, offset or frozen-zone resolution, DST fold and gap rejection); removes the clamp; camera uses the server receive time; new `captured_at_source` values; caption counted in Unicode characters; new error codes; pgTAP including midnight, DST, travel, per-circle differences and direct-API declared old timestamps |
| 16 | `20261203100000_image_access` | drops client SELECT paths on `photos`; `authorize_image_access` plus wrapper; per-user rate-limit table and function; explicit grants and audit allow-list; pgTAP; Storage policy audit update |
| 17 | `20261203110000_cleanup_consumer` | queue claim columns (`claim_id`, `claimed_until`, `last_error_class`, `dead_at`); single-use nonce table; service-role-only `claim_cleanup_batch`, `complete_cleanup(claim_id, ids)`, `fail_cleanup(claim_id, id, class)` fenced by the active claim; `issue_cleanup_nonce` and the tick's `net.http_post`; orphan reconciliation sweep (objects with no live post, older than a grace period); heartbeat monitoring (queue age, dead rows, orphans); operator recovery functions; pgTAP |
| 18 | `20261203120000_jpeg_fallback` | **only if the iPhone spike fails**: JPEG MIME, `p_format`, extension-aware paths and policies, tests |
Order rationale: 15 is self-contained SQL and unblocks the client; 16 depends on nothing but must exist before any real photo; 17 depends on the queue (existing) and on 16's lockdown only through tests; 18 is conditional and last because it modifies paths and policies that 16 finalizes. (The earlier plan listed JPEG as migration 14 before cleanup, which did not reflect dependencies.)

**pg_net reassessment (2026-12-02, live read-only).** Unchanged from `docs/DEV_ENVIRONMENT.md` section 9: schema `net` has USAGE for `anon`, `authenticated`, `service_role` and `postgres`; `net.http_request_queue` and `net._http_response` are owned by `supabase_admin`, have **no RLS** and grant all privileges to PUBLIC; the 12 `net` functions (including `http_post`) are executable by `anon` and `authenticated`, not security definer. `postgres` is not the owner and cannot revoke them, so they cannot be restricted here. The schema is not exposed through the REST API (verified by the existing probes; a Data API reachability check is added to the owner-run suite because this session was not permitted to load your key file). **Design consequence:** nothing reusable may sit in a queued header. The scheduler authenticates with a **single-use nonce valid for 2 minutes**, stored only as a SHA-256 hash in a private table and consumed by the function through a service-role-only RPC. A nonce read from the queue can only start one harmless cleanup pass (it grants no read, delete-by-path or signing ability); it is never a service key; rotation is automatic; the function URL (which contains the project reference) lives in Vault, never in Git; logs carry counts and error classes only. If the platform ever adds queue exposure through an API, stop and revisit.

**Other approvals applied:** Edge Functions `cleanup-storage` (JWT verification off, nonce-authenticated) and `sign-images` (JWT verification on); only `ourviyo-dev`; no Auth, SMTP or other hosted configuration change. Known unrelated finding: `npm audit` now lists a new critical advisory for `cross-spawn` 7.0.0 to 7.0.6 (Windows-only command injection, transitive dev tooling), present in the unchanged lockfile before this phase's installs; macOS only here; `audit fix --force` is still forbidden.

### 0.1 Architect review incorporated (2026-12-02): binding corrections to section 0
1. **Order changed.** The iPhone spike (stage 4A) runs **before** migration 15, because both 15 and the conditional JPEG change touch the public `begin_submission` signature; if the spike fails, `p_format` goes into 15 itself so the public RPC changes once. Migrations 16 (image access) and 17 (cleanup) do not depend on the spike and proceed first. Real photos stay disabled until 16, 17 and both Edge Functions are deployed and verified.
2. **15 mechanics:** explicitly `drop function` the old `begin_submission`/`commit_submission` overloads (and their `private.api_*` and `_core` versions) so PostgREST never sees two overloads; update the audit allow-list (it uses `regprocedure` casts); rebuild the `captured_at_source` check (keep `client` and `server` for existing rows, add `camera_server`, `library_exif_offset`, `library_exif_local`); re-apply grants after every `create`.
3. **Capture validation happens in `begin_submission`** (fails before any upload); the validated `captured_at` and source are stored on the pending row and the capture parameter is **removed from commit**. The `request_id` idempotency check also compares the capture fields. Camera: server time read under the locks. Library parameters: `p_captured_local timestamp` (no zone, never `timestamptz`, because PostgREST would read it in UTC) plus nullable `p_captured_offset_minutes` (range +-840, multiples of 15). With an offset the instant is local minus offset. Without one, resolve in `member_day_windows.tz` (the frozen zone) by computing offsets near c-3h and c+3h, keeping only candidates that convert back to the same local time: 0 = DST gap (reject), 2 = fold (reject), 1 = accept; never rely on `AT TIME ZONE` alone. Window test on instants: `opens_at <= t < closes_at` and `t <= now() + skew`. **Documented limits:** a zone-less time from someone who travelled before their new zone froze resolves wrongly by the zone difference (offset is always preferred); `capture_source = camera` is client-declared and skips library checks (ARCHITECTURE section 5 says so).
4. **16 mechanics:** `authorize_image_access` is `VOLATILE`, `authenticated` only (no `service_role`), accepts only `display`/`thumb`, caps and de-duplicates ids, **authorizes `status = 'ready'` only** (never pending or expired), silently skips unauthorized ids, and uses an atomic upsert rate limit that counts rejected calls; the rate table references `profiles on delete cascade` and is purged by `cleanup_job_history`. The Edge Function signs only paths matching the expected pattern. Upload does **not** use upsert: a 409 on retry counts as success (commit verifies both objects exist); drop `photos_update` and `can_read_photo`. If the owner-run Storage test shows INSERT needs RETURNING visibility, the fallback is a SELECT policy reusing `can_write_photo(name)` (own path, pending, unexpired, window open) with the documented downside that a pending object's signed URL can outlive the post; decision then goes to the owner. Removed and left members are treated alike (own retained contributions viewable and deletable).
5. **17 mechanics:** base `scheduler_tick` on migration 12's body (statement timeout, `needs_attention`); re-grant after replace; service-only RPCs get `public` invoker wrappers granted to `service_role` only, each with an audit entry; the nonce is consumed **and** the batch claimed in one RPC (atomic delete-returning on the hash), at most one outstanding nonce, issued only when due rows exist; `complete`/`fail` match `claim_id`; lease longer than the function's wall-clock limit; missing object = success; no response bodies or Vault values in `net._http_response`; queue age and dead rows drive the heartbeat (clients can truncate the `net` queue, so an aged queue must raise the alarm); orphan sweep treats `pending` and `ready` posts as live, grace longer than pending expiry plus upload time; accepted risk recorded for an object written to the backend whose database row was rolled back. Verify on dev: that `storage.objects.owner` has no foreign key that would block account deletion.
6. **Caption:** code points on both sides; newlines allowed; spaces-only trim (matches `btrim`).

### 0.2 Deployment status (2026-12-02, `ourviyo-dev` only)
- **Applied (reviewed, rehearsed in rolled-back requests first):** migration 16 `20261203100000_image_access` and migration 17 `20261203110000_cleanup_consumer`; history 16 of 16 synchronized; live regression **705 of 705 combined + 29 standalone (010) = 734**; only `photos_insert` remains as a Storage policy; advisors unchanged (leaked-password WARN only).
- **Deployed:** Edge Function `sign-images` (JWT verification on) and `cleanup-storage` (JWT verification off, single-use nonce) via `--use-api` (no Docker). Unauthenticated probes: sign-images 401 (POST and GET), cleanup-storage 405 (GET) and 401 for missing, malformed and unknown nonces.
- **Vault:** `cleanup_function_url` created (not a credential; the project reference never enters Git).
- **Proven live end to end:** a synthetic queue row for a nonexistent object was processed by the scheduled tick (nonce issued, pg_net call, claim, removal treated as success, per-row acknowledgement) within 40 seconds; queue 0, dead 0, nonces 0, heartbeat green. **Still unproven:** deletion of a real object (needs the owner-run Storage probe) and real concurrent claims (scenario to be added to the concurrency runner).
- **Still not deployed:** migration 15 (capture eligibility; waits for the iPhone spike) and, if needed, migration 18 (JPEG fallback).
- **Independent reviews:** migration 16 and `sign-images`: no critical/high, fixes L1 and L4 applied; migration 17 and `cleanup-storage`: no critical/high, fixes M1, M2, L3, L6 applied, L4/L5 documented in `docs/OPERATIONS.md`. Accepted residuals: signed URLs issued under the old read policy cannot be revoked (dev only; production must never run migrations 6 to 15 without 16); `verify_jwt` accepts the public anon JWT for `sign-images` (database authorization still decides; cost is invocation quota only).

## 1. What already exists (deployed, tested; Phase 4 builds on it)
- **Submission RPCs:** `get_submission_options`, `begin_submission` (pending post, request-time expiry 30 minutes, idempotent per `request_id`, capacity, replacement without a free slot, returns immutable paths `{circle}/{date}/{user}/{post}/display.webp` and `thumb.webp`), `commit_submission` (rechecks membership, window, expiry and that both objects exist; deadline read after the locks, no grace), `remove_submission` (before the deadline), `delete_contribution` (any time).
- **Private `photos` bucket:** 1 MiB object limit, `image/webp` only, no client DELETE. Storage policies: write only to the author's own matching pending path, unexpired, window open, current member; read for the author's own live posts, and for other members only ready posts of a finalized, revealed story. 52 SQL-level policy assertions exist.
- **Captions:** server limit comes from `app_config.caption_max_chars` (default 100; column allows up to 500).
- **Cleanup queue:** every removed, replaced, deleted or expired post enqueues both object paths in `storage_cleanup_queue` (columns `bucket, path, attempts, next_attempt_at`; unique per path). **No consumer exists.**
- **Scheduler:** `scheduler_tick` runs every minute (pg_cron), heartbeat rows in `job_runs`; Vault, pg_cron and pg_net are installed; Phase 1B ran a temporary pg_net probe; Phase 4 introduces the first permanent application HTTP integration (see section 7 and the pg_net reassessment).

## 2. Exact dependencies and SDK 58 compatibility
Project: `expo ~58.1.0`, `react-native 0.88.1`, `expo-image ~58.0.19` (already installed). Versions below are the ones SDK 58's bundled-versions list pins and `npx expo install` would select (checked against `node_modules/expo/bundledNativeModules.json` and the v58 docs). All three SDK libraries are listed as included in Expo Go, so Expo Go on your iPhone can test them; no development build is needed unless a later spike shows otherwise.

| Package | Exact range | Use | Needed? |
|---|---|---|---|
| `expo-image-picker` | `~58.0.10` | **both** the system camera (`launchCameraAsync`) **and** the photo library (`launchImageLibraryAsync`) | **Yes** |
| `expo-image-manipulator` | `~58.0.16` | resize, orientation, WebP/JPEG encode, EXIF drop (context API: `ImageManipulator.manipulate(...)`, `renderAsync`, `saveAsync`; the old `manipulateAsync` is deprecated and will not be used) | **Yes** |
| `expo-camera` | `~58.0.14` | custom in-app viewfinder (`CameraView`) | **No (recommended against, [Decision 1])** |
| `expo-file-system` | `~58.0.15` | only if reading file bytes through `fetch(uri)` proves unreliable | **Only if the spike requires it** |

Config plugin (no native folders are edited by hand, CNG as per AGENTS.md): `expo-image-picker` with a custom `photosPermission` and `cameraPermission` string and `microphonePermission: false` (this blocks the Android `RECORD_AUDIO` permission; we never record audio). Per the v58 docs: launching the image library needs **no runtime permission** (the system picker returns only the photos the user selects), the camera always needs permission, and on Android the system can kill the activity after the picker returns, so the app must call `getPendingResultAsync()` on launch (implemented; verified later on the Android gate). Installation only with `npx expo install` after your approval.

## 3. User experience (proposed; all colors, spacing and type from First Light tokens, dark mode, large text, reduced motion, VoiceOver labels)
**Entry.** Home gains a "Today" card per account: "Add a photo" plus a one-line status ("2 of 4 photos left today in Family"). Tapping opens a sheet: **Take a photo** (system camera) and **Choose from library**.
**Capture / pick.** Camera permission is requested only when the user taps "Take a photo", with an honest rationale string; denial shows a calm explanation and a button to open Settings. Library selection needs no permission and shows only what the user picks (more private). One photo at a time (the daily limit is small; multi-select adds partial-failure complexity for no beta value).
**Preview.** Full-width photo, back button ("Retake" or "Choose another"), optional caption field with live counter (limit read from the server value, default 100), primary button "Choose circles". The photo is processed in the background while the user types (a spinner only if processing is still running when they continue).
**Destination picker.** A list of every circle the user belongs to: name, member count, and for each: remaining capacity ("3 of 4 left"), and the deadline in the user's local time ("Reveals tomorrow 8:00 AM; photos can be added until then"). Nothing is preselected (the choice is explicit, as the product requires). Circles with no open window, a full day, or a deleting state are shown disabled with the reason. A full circle that still allows **replacement** shows "Replace one of your photos". Primary button: "Send to 2 circles".
**Sending.** A progress sheet lists one row per circle with its own state: Preparing, Uploading, Sent, Couldn't send (reason in plain words, with Retry). Partial success is explicit ("Sent to Family. Couldn't send to Friends: tap to retry"); the user may leave the screen only after a confirm if uploads are still running.
**My photos today.** Per circle: grid of my thumbnails (slot order), the remaining count and the deadline; each photo opens a viewer with Replace, Remove (before the deadline) and Delete (any time, permanent-deletion styling and wording, confirmation, one circle at a time so independence is visible). Other members' photos are never shown.
**Errors in plain words:** "The deadline for Family has passed", "This upload took too long, try again", "You're offline; we'll keep your photo until you reconnect or leave this screen".

## 4. Image processing, compression and metadata removal (once per photo, on device)
Pipeline: pick/capture, then decode with downsampling (`maxWidth/maxHeight` load options, so a 12 to 48 MP original is never fully in memory), apply orientation, resize with no upscaling, encode, then verify the bytes, then upload. Two outputs per photo: `display` and `thumb`. The original is never uploaded and never leaves the device.

| Profile | display box | quality | typical display + thumb | notes |
|---|---|---|---|---|
| **Lean (recommended)** | fits 1080 x 1440 | WebP 0.65 | about 120 KB + 20 KB | sharp on phones, good for story playback |
| Standard | fits 1080 x 1440 | WebP 0.75 | about 200 KB + 30 KB | |
| High | fits 1440 x 1920 | WebP 0.80 | about 350 KB + 50 KB | fastest to fill storage |

thumb for all profiles: longest edge 360 px, quality 0.60. Adaptive guard: if display exceeds 300 KB, re-encode at quality 0.55, then 0.45; hard ceiling 900 KB (bucket limit is 1 MiB); a photo that cannot meet the ceiling is refused with a clear message.
**Metadata:** (1) the picker is called with `exif: false` for camera shots; for library picks `exif: true` is requested **only** to read the original capture date, which is then used for `p_captured_at` (the server clamps it into the window) and discarded in memory, never logged or uploaded; (2) re-encoding through the manipulator creates a new file; (3) a **byte-level checker** (pure module, unit-tested) scans every output for `Exif` markers (JPEG APP1), the WebP `EXIF` and `XMP ` chunks, and GPS tags, and **refuses to upload if any is found**; (4) the checker is run in the device spike on real iPhone output as a hard gate. Residual risk recorded: the server cannot verify bytes; a modified client could upload non-WebP data under a WebP label, which only breaks that user's own photo for others, so the Phase 5 renderer must tolerate undecodable images.

## 5. WebP compatibility and JPEG fallback
**Fact (docs, v58):** `SaveFormat.WEBP` is listed for Android and iOS. **[Verify]** that iOS really produces WebP: the spike saves a real HEIC photo as WebP and checks the first 12 bytes are `RIFF....WEBP` and that `expo-image` renders it. (The check is on bytes, not on the file extension, because a library can write JPEG data into a `.webp` name.)
**If WebP works:** no migration; Phase 4 ships as designed.
**If iOS cannot write WebP (fallback, [Decision 6]):** migration 14 (section 8): bucket allows `image/jpeg` as well, `begin_submission` gets a `p_format` argument (`'webp'` default, `'jpeg'`), paths end `.webp` or `.jpg` accordingly, the Storage policies and `commit_submission` accept either, existing tests stay green and new tests cover JPEG. The client probes once per install (try WebP, check magic bytes, else JPEG) so Android keeps WebP. JPEG costs about 25 to 35 percent more storage at equal quality; the Lean profile compensates (JPEG q0.70).

## 6. Storage capacity, 12 beta users
Assumptions: 12 users, 4 photos per user per day (the maximum), each photo stored once **per destination circle** (D: independent per-circle records), 1 GB Free-plan storage **[Verify in the dashboard; plan limits can change]**, photos kept permanently (D5), thumbnails included.

| Profile | per copy | circles per photo | copies/day | MB/day | days to fill 1 GB (full use) | days at 50 percent use |
|---|---|---|---|---|---|---|
| Lean | 140 KB | 1 | 48 | 6.7 | 149 | 298 |
| Lean | 140 KB | 2 | 96 | 13.4 | 74 | 149 |
| Lean | 140 KB | 3 | 144 | 20.2 | 50 | 99 |
| Standard | 230 KB | 2 | 96 | 22.1 | 45 | 90 |
| High | 400 KB | 2 | 96 | 38.4 | 26 | 52 |

A realistic beta (2 circles, about half the photos) lasts **roughly 5 months on Lean, 3 months on Standard, 7 weeks on High**. Egress and database size are negligible at this scale. Controls: weekly usage check (owner-run read-only query script, no migration), warning at 70 percent (about the point to pause adding testers), and any upgrade needs your explicit approval; nothing is purchased by this plan.

## 7. Storage cleanup Edge Function (mandatory before any photo ships)
**Why an Edge Function:** deleting rows from `storage.objects` with SQL leaves the files behind (Supabase blocks it without an override), so deletion must go through the Storage API, which needs a service credential; that credential may only exist inside Edge Function secrets (CLAUDE.md).
**Design.**
1. **Trigger:** the existing one-minute `scheduler_tick` calls a private function `private.invoke_cleanup()` when due queue rows exist. It reads two Vault secrets (the function URL, because the project reference must never be committed, and a random 32-byte **purpose-limited scheduler token**) and issues one `net.http_post` with only that token in a header. **No service or secret key ever appears in a header.**
2. **Authentication:** the function is deployed with JWT verification off and instead requires `x-scheduler-token`, compared in constant time with a secret of the same value; POST only; request body ignored; fixed batch cap (50 rows) and a 20-second time budget.
3. **Claim:** it calls three private database functions, executable only by the service role and added to the privilege audit allow-list: `claim_cleanup_batch(n)` (selects due rows with `for update skip locked`, sets a 5-minute lease `claimed_until`), `complete_cleanup(ids)` (deletes the rows), `fail_cleanup(id, error_class)` (increments attempts, schedules the retry). The function cannot choose paths: it only deletes what the queue returned.
4. **Delete:** one Storage API remove call per bucket batch. A missing object counts as success (**idempotent**). A crash after the remove but before `complete` just repeats harmlessly on the next lease.
5. **Retries:** exponential back-off `min(2^attempts minutes, 60 minutes)`, up to 10 attempts, then the row is marked dead (`dead_at`) and kept for the owner to inspect, never silently dropped. The heartbeat marks "not ok" when any row is dead or the oldest due row is older than 30 minutes.
6. **Logging:** counts and error classes only; never paths, tokens or URLs.
7. **Also covers:** account deletion (the worker already queues the user's photo paths; the end-to-end test proves objects disappear) and, if avatars arrive later, their paths.
**Alternative if you prefer no Edge Function [Decision 2]:** an owner-run script (`scripts/cleanup-storage.mjs`, hidden prompt for the service key, same claim/complete functions) run manually or weekly. Zero hosted components, but deletion (including "delete my account") is then only as prompt as you are, which is weak for a privacy promise. Recommended only as a stop-gap for a very small private test.

## 8. Proposed database migrations (reviewed CLI migrations only; each with pgTAP tests first; none applied until you approve)
| # | Name | Content | When |
|---|---|---|---|
| 13 | `cleanup_consumer` | queue columns `claimed_until`, `last_error_class`, `dead_at`; the three service-role-only functions above with explicit grants and the audit allow-list; `private.invoke_cleanup()`; `scheduler_tick` calls it and reports dead/oldest-due in the heartbeat; pg_net exposure note (no client-callable SQL builder, header carries only the scheduler token). Vault secrets are created by you at hidden prompts, not in a migration. | always |
| 14 | `jpeg_fallback` | bucket `image/jpeg` added; `begin_submission(... p_format)`; extension-aware path function; Storage policy and `commit_submission` accept either extension | **only if** the iOS WebP spike fails |
No other schema change is expected (captions, limits, windows, replace and delete exist). The generated types are regenerated after each migration.

## 9. Signed URLs, interruptions, replacement and partial failure
**Signed URLs [Decision 4].** Phase 4 shows only **my own** photos. Options: (A) client calls `createSignedUrls` with its own JWT, 300 s lifetime: authorization is Storage RLS, but the lifetime is chosen by the client and cannot be enforced by the server (a modified client could ask for a day). (B) an Edge Function signs with a server-fixed 60 to 300 s lifetime after its own check: strongest, costs another function and a round trip. (C) no URL at all: `expo-image` loads the authenticated object endpoint with the user's `Authorization` header; nothing shareable exists, but the on-device disk cache holds the images (cleared on sign-out) and **[Verify]** header support and caching behavior. **Recommendation:** A for Phase 4 (own photos only, low risk, simplest), documented residual risk, URLs held in memory only, never logged; **B before Phase 5**, when other members' photos appear.
**Interruption.** Per-circle state machine `idle, processing, begun, uploading, committing, done, failed(reason)`. Processed files live in the cache directory. A retry reuses the **same `request_id`** (idempotent `begin_submission` returns the same post and paths), re-uploads (upsert allowed only to the author's own pending path) and commits again. If the app is killed, the in-memory outbox is lost; the pending post expires after 30 minutes and its objects are queued for deletion; the user simply re-sends. A persistent outbox is rejected for the beta (extra storage of private photos on device, little value for 12 users). A late commit after expiry or the deadline is refused by the server and shown as such (server clock only, no grace).
**Replacement.** A new post is begun (capacity rule allows it at the limit) and uploaded to **new** paths; the old photo stays visible until the commit succeeds; on success the old objects are queued for cleanup; on any failure the old photo is untouched (backend guarantee, tested).
**Partial failure.** One independent request per circle, never a cross-circle transaction; results reported per row; failed circles retry individually; deleting in one circle never affects another.

## 10. The eight decisions
### Decision 1: capture approach and dependencies
- **Options:** (a) `expo-image-picker` for camera and library plus `expo-image-manipulator` (2 packages); (b) add `expo-camera` for an in-app viewfinder (3 packages); (c) library only.
- **Recommendation: (a).** The system camera is reliable, needs one fewer native module, lets the OS handle orientation, HDR and permissions, and is enough for the beta. Add `expo-camera` later only if you want a custom, BeReal-style viewfinder.
- **Security:** (a) smallest permission surface: library needs no permission, camera is just-in-time, no microphone; (b) adds continuous camera access in app code.
- **Cost:** none either way (open-source SDK modules).
- **Trade-offs:** (a) less UI control (no overlays, no front/back flash styling); (b) 2 to 3 more days and more device-specific bugs.
### Decision 2: cleanup consumer
- **Options:** (a) Edge Function driven by the existing tick (section 7); (b) owner-run script; (c) defer (not allowed to ship photos; would only permit a closed no-photo test).
- **Recommendation: (a).** Genuine, timely deletion is part of the privacy promise; the design is bounded, idempotent and uses a token that can do nothing else.
- **Security:** (a) introduces the first service-role-holding component and the first `pg_net` call; mitigated by token-only header, claim-only database functions, no path control, no logging of sensitive values; independent `security-reviewer` pass before deploy. (b) the key sits on your laptop only at a hidden prompt.
- **Cost:** Free plan covers Edge Function invocations and pg_net at this volume (one call per minute only when work is due). No purchase.
- **Trade-offs:** (a) hosted changes you must approve (function deploy, 3 secrets, Vault entries); (b) manual and easy to forget.
### Decision 3: storage plan and quality profile
- **Options:** Lean, Standard or High profile (section 4 and 6); weekly usage check.
- **Recommendation: Lean**, 70 percent warning, no purchase without your approval.
- **Security:** none (smaller files do not change access control).
- **Cost:** Lean about 13 MB/day for the realistic beta, about 5 months in 1 GB; higher profiles shorten that to 3 months or 7 weeks. Paid storage is outside current approvals.
- **Trade-offs:** Lean is a little softer on large displays; story playback is full-screen on a phone, where it is fine **[Verify on device]**.
### Decision 4: signed URLs (D14)
- **Options:** A client-signed 300 s, B Edge Function signing, C authenticated fetch with no URL (section 9).
- **Recommendation:** A now (own photos only), B before Phase 5.
- **Security:** A has a non-enforceable lifetime (low risk for own photos, higher for others' photos); B and C are stronger.
- **Cost:** none.
- **Trade-offs:** A is the least code; B adds a function and latency; C needs caching verification.
### Decision 5: captions
- **Options:** keep 100 characters; raise toward 500 (table limit); disable.
- **Recommendation:** 100, shown on the preview and in My photos today, optional.
- **Security:** captions are user text shown to friends only after reveal; always rendered as plain text, never as markup or links; length checked on client and server.
- **Cost:** none. **Trade-offs:** short captions keep the story layout predictable (Phase 5).
### Decision 6: WebP, with JPEG fallback
- **Options:** (a) WebP only; (b) WebP with approved JPEG fallback migration 14 if iOS cannot write WebP; (c) JPEG everywhere.
- **Recommendation: (b).** Smallest storage when it works; the fallback is pre-approved so a failed spike does not stall you.
- **Security:** a second MIME type widens the bucket allow-list slightly; policies and tests cover both; the byte checker covers both.
- **Cost:** JPEG would add 25 to 35 percent storage on iOS only if the fallback triggers. **Trade-offs:** one extra migration and tests, about 1 to 2 days, only if needed.
### Decision 7: gallery photos
- **Options:** (a) allow any library photo, with capture time clamped into the window by the server (current backend rule); (b) only photos taken today; (c) camera only.
- **Recommendation: (a),** matching "share what happened today" loosely and the already-built backend; the circle sees only the submitted day.
- **Security:** old photos may contain information the user no longer remembers; EXIF and GPS are always stripped and verified. **Cost:** none.
- **Trade-offs:** (b) needs trustworthy capture time (EXIF can be absent or edited) and frustrates users; (c) removes the library flow.
### Decision 8: permission wording
- **Options:** my draft below, or your wording. Camera: "Ourviyo uses the camera so you can take photos to share with your circles." Photos: "Ourviyo accesses the photos you choose so you can share them with your circles." Microphone: not requested.
- **Recommendation:** the draft (honest, specific, short).
- **Security/Cost:** none; store reviewers read these strings. **Trade-offs:** fixed in the native build, so changing them later needs a new build.

## 11. Security requirements (checklist)
Upload paths come only from `begin_submission`; no client-supplied user, membership or time is trusted; no EXIF/GPS leaves the device (byte checker and device test); no photo, path, URL or token in logs; signed URLs never stored; `anon` and `authenticated` still cannot delete objects; the cleanup function is the only service-role holder, authenticates a scheduler token, cannot choose paths and cannot be driven by clients; new functions revoke PUBLIC/anon/authenticated/service_role then grant only intended roles with audit allow-list updates; independent `security-reviewer` pass on the submission layer, the function and the Storage-API tests before deployment.

## 12. Testing and acceptance criteria (G = mandatory gate)
- **Unit (Node):** sizing and budget math, adaptive quality, request id per circle, per-circle state machine and retry, deadline and capacity wording, caption rules, **EXIF/WebP/JPEG byte checker including real device output (G)**.
- **SQL (pgTAP):** all 633 stay green; migration 13 (and 14 if needed) tests first: claim lease and skip-locked behavior, retry back-off, dead rows, grants and audit allow-list, token never in logs, scheduler heartbeat.
- **Real Storage REST, owner-run (G):** author begin, upload, commit and read own; **other member before reveal denied for list, download and createSignedUrl (G)**; late joiner; rejoiner; former and removed member; author after circle deletion and after account deletion request; upload outside the window, after expiry, to another user's path, overwrite after commit, client DELETE, wrong MIME and over-size all denied; replacement keeps the old photo on failure; cross-circle independence. Positive access for other members is a Phase 5 gate (no finalized story can exist yet).
- **Cleanup end to end (G):** synthetic objects removed through the hosted function; idempotent re-run; forced failure shows back-off and dead row; account deletion removes the user's objects.
- **Concurrency:** existing 12 scenarios re-run, plus parallel per-circle submissions of one photo.
- **iPhone (manual, G):** camera and library flows (grant, deny, revoke in Settings), WebP bytes and size on device, multi-circle send with one circle failing, offline mid-upload then retry, deadline passed, replace, remove, delete, dark mode, large text, VoiceOver. **Android stays a deferred pre-beta gate and is recorded as not tested.**
- **Acceptance:** all above pass; lint, typecheck, unit tests and both bundles pass; docs updated; no unresolved security-review blocker; clean pushed tree; no hosted change applied without a recorded approval.

## 13. Sequence and effort (about 10 to 13 working days from approval)
| Step | Work | Days |
|---|---|---|
| 4.0 | Your decisions and approvals | owner |
| 4.1 | iPhone spike: install the two packages, WebP bytes, EXIF checker, upload bytes with the existing client, signed URL | 1 |
| 4.2 | (only if needed) migration 14 JPEG fallback with tests | 1 |
| 4.3 | Cleanup consumer: migration 13 tests and review, function, secrets (you, hidden prompts), deploy, end-to-end proof | 2 to 3 |
| 4.4 | Processing and submission engine (pure modules and API layer) with unit tests | 2 |
| 4.5 | Screens: sheet, preview and caption, destination picker, progress, My photos today, replace, remove, delete | 3 |
| 4.6 | Storage REST tests (G), concurrency additions, iPhone plan and run, docs, security review, commit | 2 to 3 |

## 14. Deferred
Highlight story, manifests, finalization and viewing others' photos (5); reminders and notifications (6); Android device testing, D13 deliverables, captcha and abuse limits, production project, build-time secret-key check, store submission (7).
