# Ourviyo: Architecture

Product decisions live in `docs/PRD.md` (Decisions Register). This document specifies how they are implemented. Tags: **[Approved]** restates an owner decision; **[Delegated]** is an engineering decision; **[Default]** is an unapproved product default; **[Unverified]** is an infrastructure assumption to confirm before relying on it. Nothing is implemented yet.

## 1. Principles
- The client is untrusted. Postgres RLS, private Storage, `security definer` RPCs and Edge Functions enforce membership, eligibility and reveal. The UI only reflects what the server allows.
- Server time decides everything: deadlines, freeze, reveal and access use the database clock. Client-reported timestamps are presentation metadata only.
- Simple and low cost: beta of at most 12 users (circle cap 20, 5 circles per user), on-device rendering, no server video, no cross-circle deduplication, no distributed infrastructure.
- Fail closed: if finalization or authorization is incomplete, nothing is revealed.

## 2. Client layout (target; nothing created in `src/` yet)
```
src/
  app/                  routes only: (auth), (app)/(tabs), circle/[id], story/[circleId]/[date], join/[code]
  features/             auth, circles, daily-photo, story, memories, notifications
                        each: components/, hooks/, api.ts, types.ts
  lib/                  supabase client, env validation, time helpers
  components/ui/        design-system primitives
  providers/            session, query client
supabase/               migrations/, functions/, config
```
- Only `api.ts` files call Supabase. Screens -> hooks -> `api.ts`. Session in `expo-secure-store`. The client holds only the URL and anon key.
- External data (API, deep links, push payloads, manifests) is validated at the boundary. A validation library is deferred and needs approval before Phase 5 (manifests).
- Dependencies are added only with approval, via `npx expo install`, in the phase that needs them.

## 3. Eligibility concepts [Approved + Delegated]
Four separate concepts. Never conflate them.

| Concept | Rule |
|---|---|
| **Current membership** | An open membership period (`left_at is null`) in a circle that is not deleted. |
| **Contribution eligibility** | Current membership, plus a frozen window for that story date, plus `now() >= opens_at and now() < closes_at` (server clock), plus remaining capacity in that circle. Evaluated per circle. |
| **Viewing eligibility** (`is_story_viewable(story_id)`, which reads the caller from `auth.uid()` and never accepts a viewer ID) | Current membership, plus story date >= the **current** period's `first_eligible_date`, plus the story is `finalized` with a non-empty current revision, plus the viewer has a reveal row with `reveal_at <= now()`. The one predicate used for manifests, photos, thumbnails, captions, signed URLs and contributor profiles. |
| **Ownership-based management** | An author may list and delete their own contributions at any time, including after leaving the circle. This grants no access to others' content, and it **ends immediately when the circle is deleted or the author's account deletion is requested** (it never bypasses either workflow). A circle's creator manages the limit, invitations, removal, ownership transfer and circle deletion. |

Rejoining creates a new membership period with a new `first_eligible_date`. Only the current period counts, so neither earlier periods nor absence gaps are restored (a conservative reading of D17: **[Delegated]**).

## 4. Time model and story cycle

### Story date, windows and freeze [Approved + Delegated]
- A story date D is a calendar-date label. Each member's window for D runs from their local midnight starting D to their local midnight ending D. Window instants are computed with the tz database, so 23h and 25h days and nonexistent local midnights are handled. They are stored as instants (`opens_at`, `closes_at`).
- **Freeze.** When the first current member's local date reaches D, `ensure_frozen` freezes D for the circle in one transaction:
  - creates the `daily_stories` row (status `open`);
  - creates a `member_day_windows` row per current member, with a time zone snapshot;
  - snapshots the photo limit (`photo_limit_for(circle, D)`);
  - computes `finalize_after = F = max(closes_at)`;
  - creates a `story_member_reveals` row per member (`reveal_at` = first local 08:00 at or after F, in that member's snapshot zone);
  - creates the member's capture reminder rows (section 11).
- Dates freeze in order. A new circle freezes the creator's current local date immediately.
- **Request-time enforcement.** `ensure_frozen(circle_id)` runs under the circle lock at the start of every RPC that joins, changes the limit, begins or commits a submission, or lists windows, and again after a membership change. The scheduler calls the same function. A delayed scheduler therefore cannot let a join, limit change or submission cross the freeze boundary.
- A joiner's `first_eligible_date` is the next unfrozen date at join time. A limit change takes effect on the next unfrozen date, so it never touches a started date.
- A member who never submits still holds the frozen F. A removed member's frozen windows stay in F (at most one delayed story); their access is gone.
- Maximum reveal delay is the morning of D+2 (the approved extra day for far-east members). A member's 8 AM can coincide with F exactly (for example London and Los Angeles); reveal is then gated on finalization, not on a fixed time.

### Time zones, DST and travel [Delegated]
- Zones are validated IANA names (checked against `pg_timezone_names`). The device zone comes from `expo-localization`: `getCalendars()[0].timeZone` (verified against SDK 58 docs; the package is installed in Phase 2 with approval). **The value can be a non-IANA string such as `GMT+1`, or `null` on web, and on Android it can change without an app restart** (re-read it when the app returns to the foreground).
- **Validation and fallback [Delegated]:** the server rejects any value not in `pg_timezone_names`. When detection returns an invalid or null value, the client keeps the last valid zone and asks the user to pick one from a list; an invalid zone is never saved. A change is saved with safeguards: a cooldown, an audit row (`timezone_changes`), and effect only from each circle's next unfrozen date.
- Frozen windows never change. A member's next window opens at `max(local midnight in the new zone, previous closes_at)` and closes at the local midnight that ends that date, so windows never overlap or repeat.
- **Shortened and nonexistent windows [Delegated].** Travel or DST can shorten a window or make it empty (`opens_at >= closes_at`, for example after a long eastward jump). An empty window is stored with `has_window = false`: the member cannot submit for that date, it contributes nothing to F (F is computed from real windows only), and it creates no reminder rows. The member still gets a reveal row, so viewing eligibility is unaffected, and the date is neither retried nor extended. A nonexistent local midnight or 06:00 (DST at those hours) resolves to the next valid instant via the tz database. A long eastward-then-westward jump can leave a rare gap; accepted for MVP.
- **Reminders in shortened windows [Delegated; refined by migration 19].** Reminder instants are `effective section end - lead` (`private.section_effective`, frozen zone and window).  Earlier text: reminder instants came from the 06:00-24:00 section math in the frozen zone. A reminder whose `send_at` falls before `opens_at` or at or after `closes_at` is dropped, not rescheduled. The "fewer than k photos" rule is unchanged.
- **Cross-circle zone differences [Approved].** Each circle freezes its own windows and zone snapshots independently, and a zone change applies from each circle's next unfrozen date. After a change, a user's deadlines for the same story date can therefore differ across circles. This is accepted: updates are never delayed to synchronize circles, and there is no per-user zone timeline. The app shows the applicable deadline and remaining capacity per destination circle (`get_submission_options`), and each circle's submission is validated independently. Reminders already use each circle's own frozen instants, and consolidation works on instants, so it is unaffected.

### Finalization [Delegated]
- At `now() >= finalize_after`, a worker claims the story with a lease (`open -> finalizing`) and builds the manifest. No photos: status `empty`, nothing generated. Otherwise revision 1 is committed and status becomes `finalized`.
- Late finalization delays reveal and notification; it never reveals early (fail closed).

## 5. Submission pipeline

### Client [Delegated]
- Camera (D4) or gallery. Compress **once on the device**: a `display` image (about 1080 px long edge, WebP, target about 120-200 KB subject to testing) and a `thumb` (longest edge 360 px; Lean profile, approved 2026-12-02). Re-encoding must drop EXIF and GPS (**verify on real devices; fail the test if metadata remains**). The original is never uploaded.
- Optional plain-text caption, at most 100 Unicode characters (code points), counted the same way on client and server; newlines allowed, only spaces trimmed (approved 2026-12-02, Phase 4 decision 5).
- The user selects destination circles. The client submits to each circle independently (one RPC sequence per circle, no cross-circle transaction), reuses the compressed output, and reports partial success clearly. The picker shows each circle's applicable deadline (in the user's local time) and remaining capacity from the read-only `get_submission_options` RPC, because deadlines can differ across circles after a zone change.

### Server: pending and atomic commit [Delegated]
1. `begin_submission(circle_id, request_id, replaces_post_id?, capture_source = 'camera', captured_local?, captured_offset_minutes?)` (migration 18) takes the locks in section 9, runs `ensure_frozen`, derives the story date and window **server-side**, and first marks any expired `pending` posts of this member-day `expired` (**request-time, not only by the sweeper, so an expired pending can never hold a slot**). Then:
   - **New submission:** capacity is checked against the frozen limit as `ready` posts plus unexpired `pending` *new* posts. A `pending` post is inserted with a new `post_id`, slot and expiry.
   - **Replacement:** the target must be the caller's own `ready` post in the same circle and open window. **A replacement needs no free slot**, so it succeeds even when the member is at the daily limit: it inherits the target's slot at commit, and the net count never changes. Only **one unexpired `pending` replacement per target** may exist (unique index); a second concurrent request is refused with a clear "replacement in progress" error unless it repeats the same `request_id`.
   - **Idempotency:** `request_id` is unique per user and **must be unique per destination-circle submission** (the client generates one UUID per circle). A retry with the same `request_id`, circle and target returns the existing row. The same `request_id` with a different circle or target is refused (`idempotency_conflict`), never silently mapped to another circle's record.
   - It returns the object paths.
2. The client uploads `display` and `thumb` to the unique path `{circle_id}/{local_date}/{user_id}/{post_id}/{display|thumb}.webp`. There is **no overwrite and no upsert**: clients have no Storage UPDATE policy, so a retry that meets an existing object (409) counts as success and `commit_submission` verifies both objects exist. The Storage INSERT policy requires a matching pending row, an open window and current membership.
3. `commit_submission(post_id, width, height, caption?)` (no client time since migration 18; the capture time and source stored by `begin_submission` are kept) takes the section 9 locks and then **rechecks everything under them** (never trusting state read at `begin`): the caller owns the post and it is still `pending` and unexpired; the caller is a **current member**; the circle is **not deleted** and the caller's account is not being deleted; the frozen window exists (`has_window`), the story is still `open`, and `clock_timestamp() < closes_at` evaluated *after* the locks are held; both objects exist. Only then, in one transaction, it marks the post `ready`. For a replacement it also re-verifies the target is still `ready`, marks it `deleted` (replaced) and gives the new post the old slot; if the target is gone the commit is refused (`replacement_target_gone`) instead of silently adding a photo. Late commits are rejected with a friendly error. There is no grace period. A repeated commit of an already `ready` post with the same parameters succeeds as a no-op.
- A failed, expired or abandoned replacement leaves the previous photo untouched. Expired `pending` posts are marked at request time (above) and their objects are removed by the sweeper (section 10).
- Paths are immutable after commit, so cache keys are stable and there is no overwrite race.

### Strict time sections (migration 19; owner-approved, supersedes parts of D2, D4 and D11) [Approved]
- **Active day and sections.** A member's active day is local `active_day_start` (default 06:00, `app_config`) to local midnight, frozen per window as `member_day_windows.active_opens_at`. It is split into **N equal elapsed-time sections**, N = the story's frozen `photo_limit` (1, 4 or 6). N = 4 on a normal day: 06:00-10:30, 10:30-15:00, 15:00-19:30, 19:30-24:00. Nothing can be submitted from 00:00 to 06:00 (`no_open_section`). `set_photo_limit` never changes a started date, so N cannot change mid-day.
- **One live contribution per member, circle and section.** A new pending post gets `slot = section = k`; a replacement pending post gets `slot = null` and the target's section; on commit the new post takes `slot = section` after the target is deleted. `daily_posts.section` is never nulled on delete, so a deleted post does not reopen its section after the section closed. A missed section expires permanently: no catch-up, borrowing, carry-over or early submission. Unique index `daily_posts_section_idx` on (circle, user, date, section) where the post is `ready` or a new `pending`.
- **Arithmetic.** `private.section_bounds(open, close, n)` works in integer microseconds with floor division on the instants (`b(j) = open + floor(len_us * j / n)`), never on an interval, so DST days (17 or 19 hours) divide into equal elapsed quarters. The effective interval of section k is `[greatest(b(k-1), opens_at), least(b(k), closes_at))` and exists only if start < end (travel-shortened windows: sections that ended before `opens_at` never open; the section containing `opens_at` opens at `opens_at`). The active section is found by containment (half-open), never by flooring.
- **Rules.** Camera captures use the server clock read under the locks. A gallery photo must be captured inside the ACTIVE destination section (`capture_outside_section`, never clamped) and not more than 2 minutes in the future (`capture_in_future`). Replacement and removal work only while the ORIGINAL section is open (`section_closed`); abandoning a pending post stays allowed; `delete_contribution` (privacy) works any time. Commit requires the post's own section to still be open (`section_closed`, even if the upload started earlier). A pending post expires at `least(now + 30 min, section end)`. The idempotency lookup runs BEFORE the section checks, so a retry after a boundary returns the original row.
- **Churn bound.** At most five rows (any status) per member, circle, date and section: the sixth begin in that section is refused with `section_attempts_exhausted` (an idempotent retry of an existing request never reaches this check).
- **Error codes.** New: `no_open_section`, `section_already_used`, `section_in_progress`, `capture_outside_section`, `section_closed`, `section_attempts_exhausted`. At the very end of the LAST section: commit is `section_closed`; remove_submission is `window_closed` (the whole-day window check runs before the section check); a replacement begin is `no_open_section` (the next day starts in the quiet period). Legacy codes (`daily_limit_reached`, `capture_outside_window`) remain for legacy windows. A frozen window whose active start is not before its close is stored as an empty window (`has_window = false`), never as a legacy NULL window; `section_bounds` and `section_effective` are STABLE and return no rows for a NULL active start.
- **Legacy windows.** A window with `active_opens_at` NULL keeps the old whole-day rules on the old code path. Migration 19 converts only windows that are not yet closed, have NO LIVE post (no `ready` and no `pending` post) for that (story, member) and whose story limit is 1, 4 or 6; deleted and expired rows are allowed and stay untouched (their section and slot are NULL, so they never collide with the unique index or the churn cap), while a window with a ready or pending post stays legacy; nothing is deleted or rewritten (`private.backfill_strict_windows`, idempotent).
- **Read model.** `get_submission_options` (current section, its window, availability, next opening, section count), `get_today_sections` (one row per section today for each of the caller's circles: upcoming, open, used, missed, unavailable; own rows only), `list_my_contributions` (adds `section`), `get_submission_state` (adds `section`, `section_ends_at`).
- **Assumptions pending owner confirmation:** (a) after `remove_submission` a member may submit again in the same still-open section (one live contribution at a time); (b) a reminder is suppressed by the CURRENT state (removing the contribution makes the section reminder-eligible again while time remains); (c) a travel-truncated section is submittable from `opens_at`.

### Capture metadata [Delegated]
- **Implemented by migration 18 (Phase 4, decision 7); the earlier "clamp into the window" rule is gone.** `begin_submission` validates the capture **before** any pending row or slot exists; a rejected call creates and changes nothing. `capture_source` is `camera` or `library` (else `invalid_capture_source`).
  - **camera:** the capture time is the server clock read under the locks; any declared timestamp or offset is ignored. Stored source `camera_server`.
  - **library:** exactly one shape is accepted. (a) `captured_local` (**text**, never `timestamp` or `timestamptz`: a typed parameter would let PostgREST and Postgres accept keywords such as `now`, silently drop a zone suffix, or read the value in UTC; the server accepts only `YYYY-MM-DD[T ]HH:MI:SS[.f]` with up to 6 fractional digits and no zone suffix, anything else is `capture_time_invalid`) plus `captured_offset_minutes` (-840 to +840, multiple of 15): instant = local minus offset, source `library_exif_offset`. (b) `captured_local` without an offset: resolved in the window's **frozen** zone (`member_day_windows.tz`); the zone's offsets are sampled hourly across +-16 h and only candidates that convert back to the same local time count: none = DST gap, two = fold, both refused as `capture_time_ambiguous`; one is accepted, source `library_exif_local`. (c) neither: `capture_time_missing`. Out-of-range or non-finite values: `capture_time_invalid`.
  - **window test on instants** (per destination circle, because each call is one circle): `opens_at <= t < closes_at`, else `capture_outside_window` (old or before the window, or at or after the close); and `t <= now + 2 minutes`, else `capture_in_future`.
  - Idempotency (`request_id`) also compares the source and, for library, the resolved instant; a retry with different capture inputs is `idempotency_conflict`. A camera retry is not re-timed.
  - **Documented limits:** client times and `capture_source = camera` are client-declared and not tamper-proof, so this is best-effort eligibility, not authenticity proof; a zone-less time from someone who travelled before their new zone froze resolves by the old frozen zone (an offset is always preferred and exact). `captured_at_source` values: `camera_server`, `library_exif_offset`, `library_exif_local` (`client` and `server` remain valid for rows from before migration 18).
  - **Read RPCs added:** `list_my_contributions(before_date, limit, before_committed, before_id)` (the caller's own ready posts, any day, keyset by `(local_date, committed_at, id)`; the three cursor values go together or not at all; the circle name is returned only while the caller is a current member, with `can_remove`/`can_replace` computed by the same deadline rules as `remove_submission`/replacement) and `get_submission_state(request_id)` (own post by request id, to reconcile an ambiguous response without creating a duplicate).
- `captured_at` is used for chapter placement and ordering only, never for authorization, deadlines or reveal.

## 6. Access control

> **Phase 4 image-read model (2026-12-02).** Clients have **no direct Storage SELECT** on the `photos` bucket (no download, list or client-side signing; this closes the arbitrary-lifetime signed-URL bypass). Reads go through the `sign-images` Edge Function, which authenticates the caller, asks the database (under the caller's own JWT) which contribution ids that caller may view, derives the paths itself and signs with a fixed 300 s lifetime. In Phase 4 only the author's own contributions are authorized; Phase 5 extends the same database authorization function for per-viewer reveal. Issued URLs cannot be revoked and stay valid for up to 300 s; downloaded or cached images cannot be remotely erased.

### Storage (bucket `photos`, private, no public access)
| Operation | Rule |
|---|---|
| INSERT | Author is the path user; a matching `pending` post exists for the path; window open; current membership. Size and MIME limits at the bucket. |
| UPDATE (overwrite) | **No client policy** (dropped in migration 16). Uploads never use upsert. |
| SELECT (list, download, createSignedUrl) | **No client policy** (dropped in migration 16, together with `private.can_read_photo`). Reads happen only through the `sign-images` Edge Function, which calls `public.authorize_image_access(post_ids, variant)` under the caller's JWT: only the caller's own `ready` posts whose circle is not deleted and whose account has no deletion request (former and removed members keep their own retained posts), at most 50 ids per call, 60 calls per user per minute (`rate_limited`), paths derived by the database. Phase 5 extends the function with per-viewer reveal rules. |
| DELETE | Service role only (cleanup jobs). Users delete through RPCs, so an object can never vanish under a `ready` row. |

### Tables, manifests and D6 [Approved + Delegated]
- `daily_posts` (caption included): the author sees their own non-deleted rows while the **author-access conditions** hold (circle not deleted, author's account deletion not requested); others only if `is_story_viewable`. There is no client DML; RPCs only.
- `story_manifests`: readable only if `is_story_viewable`, the row is the current revision, **and the story is not stale** (`daily_stories.manifest_stale_at is null`). A post deletion sets `manifest_stale_at` in the same transaction, so an outdated manifest is never served while regeneration is pending (fail closed); clients fall back to the collage built from the remaining `ready` posts.
- **Who has contributed (D6):** members read `daily_contributions`, which holds only (circle, user, date) and no counts, times, captions or paths. Readable by current members for dates >= their `first_eligible_date`. Maintained by commit and delete.
- **Contributor attribution (D15):** the limited profile view (name and avatar only) is readable for the viewer themself, and for any user who contributed to a story the viewer can currently view, including former members. Nothing else from a profile is exposed. An avatar bucket, if built, follows the same rule (Phase 2/3 detail).
- Signed URLs: issued **only** by the `sign-images` Edge Function (approved 2026-12-02), never by the client: the function authorizes through the database as the caller, then signs only the returned, pattern-checked paths with the service credential for a fixed **300 s** (not client-chosen). Requested per scene window rather than all at once, re-signed on expiry, never logged. The TTL only has to cover starting the fetch. A revocation between authorization and signing can still yield a URL valid for at most 300 s.
- Required tests (owner-run Storage REST suite; the pgTAP suite proves the policy set and `authorize_image_access`): another member calling Storage REST (list, download, createSignedUrl) before reveal; a late joiner; a rejoiner during the gap; a former member; a removed member after revocation; an author after the circle is deleted; an author after account deletion is requested; a deleted post's manifest while regeneration is pending.

### Function and grant hardening [Delegated; Phase 1C requirement; mandatory for every application function]
**Why PUBLIC matters.** PostgreSQL grants `EXECUTE` on every new function to **PUBLIC** (every role, including `anon` and `authenticated`) unless that is revoked, and a schema-scoped default privilege cannot remove it (Supabase's hardening guide states the same). Revoking from `anon`, `authenticated` and `service_role` alone therefore leaves a new function callable by them through PUBLIC. Only a revoke from PUBLIC closes it. The guide's global `alter default privileges ... revoke execute on functions from public` is **not used**, because it would also strip PUBLIC execute from extension and helper functions in other schemas (pgTAP, `pg_net`, `pg_cron`).

**The policy, for every function or procedure in `public` or `private`:**
1. In the migration that creates it, run `revoke all on function <signature> from public, anon, authenticated, service_role;` and then `grant execute ... to <only the intended roles>;`. Never rely on defaults.
2. **Backstop:** the `ensure_function_default_deny` event trigger revokes execute from PUBLIC and the Data API roles the instant a function is created in `public` or `private` (never for extension-owned or Supabase-managed objects). It also fires on `CREATE OR REPLACE FUNCTION`, so a migration that replaces a function must re-grant in the same migration.
3. `security definer` only when needed. Then: owned by `postgres`, **fixed empty `search_path`**, schema-qualified names, caller validated with `auth.uid() is not null`, the acting user taken only from `auth.uid()`, never a caller-supplied user, viewer, circle-owner or time value. **No `security definer` function in the exposed `public` schema**; helpers live in the non-exposed `private` schema, and a role that needs one in a policy gets `usage` on `private` and `execute` on that function only.
4. Trigger and event-trigger functions are executable by nobody but the owner.
5. Managed schemas (`auth`, `storage`, `realtime`, `vault`, `extensions`, `graphql`, `cron`, `net`) and extension-owned functions are never altered by these rules.
6. **Automated audit** (`supabase/tests/database/020_function_privilege_audit.test.sql`): fails if any application function is executable by PUBLIC; if a Data API role can execute a function that is not on the reviewed allow-list; if a `security definer` function is not owned by `postgres` with an empty `search_path`; or if one exists in `public`. `010_security_baseline.test.sql` proves the trigger behavior, including that extension functions keep their defaults.
7. Views use `security_invoker`; RPCs set `lock_timeout` and `statement_timeout` so a stuck lock fails fast. Internal helpers live in the non-exposed `private` schema; only client RPCs are exposed in `public`.
8. **Author-access conditions** (single definition, shared by RLS, Storage and RPCs): the post is not `deleted`, its circle has `deleted_at is null`, and the author's profile has `deletion_requested_at is null`.

**Automatic RLS trigger review [Delegated].** `ensure_rls` calls `private.rls_auto_enable()`: schema restriction to `public` and `private` only; extension-owned tables skipped; identifiers come from `object_identity`, which PostgreSQL schema-qualifies and quotes (the baseline test creates names with spaces, quotes and a semicolon); fixed empty `search_path` with qualified catalog calls; `security definer` owned by `postgres`; executable by nobody else; **fails closed** (if RLS cannot be enabled the `CREATE TABLE` fails). It covers `CREATE TABLE`, `CREATE TABLE AS`, `SELECT INTO`, partitioned tables and partitions; temporary tables and other schemas are untouched. It does not cover views or a later `DISABLE ROW LEVEL SECURITY`, so `030_table_rls_audit.test.sql` audits every table, every grant and every view. **Explicit `enable row level security` and explicit grants remain mandatory in every application table migration**; the trigger is a safety net, not a substitute.

### Supabase-managed schema exposure: reviewed exceptions [Delegated; accepted development risk; evidence in `docs/DEV_ENVIRONMENT.md` section 9]
Supabase's own objects (`cron`, `net`, `vault`, `auth`, `storage`, `realtime`, `extensions`) are never altered by Ourviyo rules, and `supabase_admin` ownership is never overridden. Where a platform default exposes something to `anon` or `authenticated`, it is accepted **only as an exact, named, tested exception**, never as a blanket exemption:
- The pg_net 0.20.4 install script grants `USAGE` on schema `net` and `ALL` on its tables and sequences to **PUBLIC**, with **no RLS and no policies**; Supabase's managed trigger also grants `USAGE` on `net` to `anon` and `authenticated`. So `anon` and `authenticated` can read, write and truncate `net.http_request_queue` and `net._http_response`, and execute the 12 `net` functions (PUBLIC default), by SQL. This cannot be changed by the migration role (`supabase_admin` owns the objects).
- `cron`: the tables carry PUBLIC privileges with RLS limiting rows to the current user, but `anon` and `authenticated` have no `USAGE` on `cron`, so nothing there is reachable. `vault` and `private` are unreachable.
- **Not exposed through any API:** the Data API exposes only `public` and `graphql_public`; `pg_graphql` is not installed, so GraphQL is inert (the platform stub returns "pg_graphql extension is not enabled."). Installing `pg_graphql` requires a new exposure review.
- **Compensating controls (required):** no client-callable function builds SQL from caller input (a client role can only use `net` through SQL it can run); pg_net headers carry only a **single-use nonce valid for 2 minutes** (stored as a SHA-256 hash, consumed once by the function through a service-role-only RPC; it grants no read, delete or signing ability), never a service or secret key and never a reusable token, because queued headers are readable by every role with `net` usage; responses stored in `net._http_response` must hold nothing sensitive; no secret appears in a `cron.job` command or a pg_net body; `api.schemas` stays `public` and `graphql_public` and the API search path stays `public, extensions`.
- `040_platform_schema_exposure.test.sql` pins the exact exposure (schema privileges, the 12 function signatures per role, every table privilege per role and table, no column grants, the sequences, GraphQL inert) and fails on any difference, including after a platform or extension upgrade.
- **Reassess before any real-user beta** (owner decision, 2026-11-30). Application objects are unaffected: every Ourviyo table, function and view stays default-deny (010, 020, 030).

## 7. Story manifest and layouts

### Contents [Delegated]
- One manifest per (circle, story date): `manifest_version`, `generator_version`, `content_revision`, `story_id`, `local_date`, `photo_count`, `cover_post_id`, `chapters[]` (each with `scenes[]`: `layout_id`, `duration_ms`, slots with `post_id`, `user_id`, normalized `rect`), and a `collage` section for the interactive archive layout. IDs only: no URLs, paths or names.
- Chapters (local time of the contributor's frozen window zone): **morning 05:00-12:00, afternoon 12:00-17:00, evening 17:00-21:00, night 21:00-05:00**. An early-morning photo stays on its actual local calendar date; it falls in that date's night chapter.
- Ordering is a pure function with stable tie-breakers: `(chapter, chapter-local time, captured_at instant, user_id, slot, post_id)`. The **night chapter orders by wrap-around from 21:00**, so 21:00-23:59 precedes 00:00-04:59 **[Delegated]**; this means a 02:00 photo appears after a 23:00 photo in the same chapter, a presentation choice. The instant tie-break resolves the repeated hour on fall-back day. Chapters reflect each contributor's local day, not UTC chronology.
- Local times are computed in SQL, not in JavaScript, so runtimes cannot drift. Same input yields a byte-identical manifest.

### Adaptive layouts [Approved + Delegated]
- Layouts use only available photos. No blank, black or placeholder tiles. Empty chapters are skipped. Density, sizes, transitions and duration adapt from 1 to 120 photos. Target duration about 60 s **[Default]**, packing more photos per scene (and shortening dwell) as counts grow. Detailed layouts and animation choices are delegated to the UI/UX designer and mobile engineer in Phase 5.
- Extensibility: a **layout registry** keyed by `layout_id` plus `generator_version`. Layout IDs are never removed. Old manifests keep rendering by their stored IDs, and an unsupported version or layout falls back to the collage, which needs only the photo list.
- The generator is a TypeScript pure function in an Edge Function, invoked only when finalization or regeneration is due **[Delegated]**.
- Capacity: `max_story_photos() = max_circle_members x max(photo_limit options)`, currently 20 x 6 = **120**. If either configuration rises, revalidate the playback budget.

### Deletion and regeneration [Approved + Delegated]
- A deletion marks the post `deleted` (access revoked immediately) and, **in the same transaction**, sets the story's `manifest_stale_at`, then queues storage cleanup and regeneration. While stale, no manifest is served (fail closed) and clients show the collage from the remaining `ready` posts. The generator builds a new revision. Each chapter's layout depends only on that chapter's photos, so only the affected chapter changes. The new revision becomes current atomically and **superseded revisions are purged**, so no outdated manifest can serve a deleted photo. Authorization applies to every revision row regardless.
- If no photos remain, the story becomes `empty`: not playable, not listed. A highlight-ready notification already sent is not recalled.

## 8. Playback, performance and accessibility [Delegated]
- A single shared progress clock (one Reanimated shared value) drives the story; pause freezes it. Animate transform and opacity only.
- Mount only the current and next scene. Eagerly load thumbs; load `display` for the next one or two scenes only. Cap simultaneously visible images (about 4-6). No blur or glass effects in the story. Test Android `decodeFormat: 'rgb'` as a low-end fallback.
- `expo-image` (installed) caches to disk and memory. Use a **stable cache key** (`post_id` plus variant), not the signed URL.
- Reduced motion: replace pans, zooms and crossfades with cuts or simple fades, and do not autoplay by default (manual stepping). Verify the Reanimated reduced-motion API against SDK 58 docs before implementation.
- Screen reader: scene summaries ("Morning: photos by A and B"), labelled controls, 44 pt targets, autoplay always pausable.
- Performance acceptance is tested on a low-end Android device and an older iPhone with the 120-photo case; budgets are set from measurements, not assumed.

## 9. Membership operations and concurrency [Approved + Delegated]
- Limits live in `app_config` (20 members, 5 circles, photo limits 1/4/6, default 4), read through a function; they apply to future operations.
- **Total lock order, never reversed: user (profile row) -> circle row -> story row -> member-day rows.** An operation may skip levels but must never acquire an earlier level while holding a later one. In particular, **never take a circle lock after a member-day lock**. Multiple rows at one level are locked in ascending id order.
- Lock modes: circle **exclusive** for create, join, leave, removal, transfer, limit changes, circle deletion and a due `ensure_frozen`; circle **share** (`for share`) for submission operations, so they run concurrently with each other but not with the exclusive operations. The mode is chosen with an unlocked "is a freeze due" check; if a freeze becomes due after a share lock was taken, the RPC aborts and retries with the exclusive lock (**never upgrades in place**).
- **Finalization barrier:** finalization and regeneration take circle share, the story row, then all member-day rows of the story (ascending user id) before reading posts. Any in-flight commit finishes first; a commit that waited past the deadline fails its post-lock `clock_timestamp() < closes_at` check. No committed photo is missed and none lands after finalization.
- `create_circle` and `redeem_invite`: lock the user, then the circle, `ensure_frozen`, count current memberships (user < 5, circle < 20), insert the period, set `first_eligible_date`. Invite use is one conditional update (`used_count < max_uses`, not revoked, not expired). Rate-limited attempts are recorded.
- `set_photo_limit`: locks the circle, `ensure_frozen`, upserts the pending limit for the next unfrozen date. A pending change can be cancelled or replaced **[Default]**.
- `leave_circle` and `remove_member`: close the period (`left_at`). The creator cannot leave without `transfer_ownership` (immediate, to a current member **[Delegated]**) or confirmed `delete_circle`.
- Submission operations take the circle share lock and then the member-day row (see the order above). Notification workers use leases and `for update skip locked`.
- Concurrency tests: joins at 19 to 20 members, a user's sixth circle, a limit change racing a freeze, concurrent replace and remove, double redemption, concurrent replacements of one photo, commit racing finalization at the deadline, commit racing circle deletion, and a lock-order check (no deadlock under interleavings).

## 10. Deletion and cleanup [Approved + Delegated]
All deletion paths are idempotent, retryable, queue-driven and run by service-role jobs. Buckets are private, so an orphan is never publicly reachable.
- **Post:** RPC sets `deleted` (access revoked), enqueues object cleanup and regeneration. Other circles' records and objects are independent and untouched.
- **Failed uploads and orphans:** expired `pending` posts, unreferenced objects and half-uploaded variants are swept regularly.
- **Account:** `request_account_deletion` is refused until the user has transferred or deleted every circle they own (the flow offers both; solo-owned circles can be deleted with confirmation). On request, `deletion_requested_at` is set, which **immediately ends every author-access exception**. Workflow states: requested, sessions revoked, contributions deleted in every circle, objects cleaned, manifests regenerated, profile and auth user removed. Legal retention details are D13.
- **Circle:** needs explicit confirmation. The circle is marked deleted (access ends at once for everyone, including authors), then content, memberships, invitations, manifests, reminders and objects are removed in a retryable workflow.
- If the owner cannot complete account deletion in-app, an operator-run procedure is the beta fallback.

## 11. Scheduler and notifications

### Scheduler [Delegated, subject to verification]
- Preferred: a one-minute `pg_cron` SQL tick. **Verified:** the official docs show an every-minute schedule (`'* * * * *'`) invoking an Edge Function through `pg_net`, sub-minute schedules on Postgres 15.1.1.61 or later, and a recommendation of at most 8 concurrent jobs, each under 10 minutes. **Verified 2026-12-01 on the Free plan:** `pg_cron` is enabled by migration and runs a one-minute job at a 60-second cadence (see `docs/DEV_ENVIRONMENT.md` section 9). Fall back to 5 minutes only if the interval is unsupported. The tick runs under an advisory lock so ticks cannot overlap and performs indexed "what is due" queries. It calls an Edge Function (through `pg_net`) **only when there is work**, to avoid unnecessary invocations. The request carries only a **single-use nonce** (2-minute validity, hash stored in a private table, consumed by the function through a service-role-only RPC; Phase 4 migration 17), never a reusable token; it never carries a service or secret key, because queued pg_net headers sit in a table that client roles can reach by platform default (see section 6).
- Work: freeze due dates; finalize due stories; send due notifications; sweep pending uploads and deletion queues; write a heartbeat (`job_runs`) with an alert if ticks stop; and a daily **job-history cleanup** that deletes `cron.job_run_details` rows older than 7 days **[Delegated]**. Every run is recorded there (1,440 rows a day at one-minute scheduling); the default retention is unverified, so the cleanup is mandatory.
- Idempotency: unique keys, status transitions, leases (`locked_until`), bounded retries with backoff. Reveal access never depends on the scheduler, but finalization does, so an outage delays reveal (fail closed).

### Capture reminders (D11) [Approved + Delegated]
- Materialized at freeze, per member and date: one row per EXISTING section k (migration 19: the strict sections, equal elapsed time between the frozen local 06:00 instant and local midnight, so DST days shift wall-clock times slightly); `send_at` is 30 minutes before the effective section end and is kept only if it lies inside the section and in the future. The primary key (story, user, k) is the per-section idempotency key; `private.capture_reminder_candidates(as_of)` (definer only, no client grant, no delivery) returns the due rows per user and 15-minute bucket with keys `capture:story:user:k` and marks rows whose section ended as skipped. Quiet hours stay UNRESOLVED: a placeholder never suppresses anything. **Phase 6 delivery contract:** `capture_reminder_candidates` has a skip side effect (rows of ended sections become `skipped`, for every user) and NO claim step. The delivery job must claim rows atomically (`update ... set status = 'claimed' ... returning`) before sending, mark them `sent` after the provider accepts, and must not log keys or user ids. Cleanup note: an object uploaded for a post that expired before the commit is not referenced by any pending or ready post, so the orphan reconciler of the cleanup consumer queues it after the 3-hour grace period (tested).
- At send time, re-check: current membership, frozen eligibility, notification permission and preferences, quiet hours, and **photos submitted in that circle < k**. Otherwise skip. Reaching the limit therefore stops all later reminders.
- Consolidation: due reminders for the same user within a 15-minute bucket become one notification listing the circles **[Delegated]**.
- A new limit changes reminders only through the next freeze, so no mid-day recalculation is needed.
- Reminder rows exist only for real windows (`has_window`), and reminders outside `[opens_at, closes_at)` are dropped (section 4).

### Highlight-ready [Approved + Delegated]
- Sent separately, when the story is `finalized` and `now() >= reveal_at`, and only if the viewer is still eligible. Skipped for empty stories. Suppressed if more than 12 hours late **[Default]**; the Expo push `ttl` is set to the same window so the provider also drops undelivered messages.
- Delivery is at-least-once: claim (`notify_claimed_at`), send, mark `notified_at` after the provider accepts, retry with an attempt cap. The client de-duplicates by `story_id` or reminder id. Invalid tokens are removed after provider receipts. No PII or tokens in logs. Expo push facts (verified): 600 notifications per second per project, up to 100 messages per request, receipts best checked about 15 minutes after sending, no SLA, a `ttl` field, and `DeviceNotRegistered` errors that mean the token must be removed. I did not see a collapse or dedupe field in the part of the message format reviewed; confirm in Phase 6.

## 11b. `private` schema access (decided in Phase 1C migration 3)
Client RPCs must live in `public` (the only schema the Data API exposes) as thin SECURITY INVOKER wrappers; the logic is SECURITY DEFINER in `private`. An invoker wrapper can call it only if `authenticated` has USAGE on `private` and EXECUTE on that exact function. This is granted narrowly: no table privilege and no CREATE in `private`, `anon` never, and every executable function is pinned by `supabase/tests/database/020_function_privilege_audit.test.sql` (allow-list) and `030` (schema usage). Functions taking a user or a time (`*_core`, `story_viewable`, workers, the tick) are executable by no client role. Replacing a function with `create or replace` re-fires the default-deny trigger, so the migration must re-grant.

## 12. Privacy limits (documented, not fully preventable)
- Content already downloaded or screenshotted cannot be recalled.
- A signed URL issued before access was revoked stays valid until it expires (TTL **[Default]** 300 s).
- `expo-image` caches photos on disk (Android up to 250 MB per the docs; iOS evicts after a week unread and has no default size cap). The client clears the whole private cache (`Image.clearDiskCache()` and `Image.clearMemoryCache()`) on sign-out and when it detects an access change (a denied request). It cannot clear selectively.
- Manifests are not persisted on the device.
- The server stops issuing new URLs and access immediately on leave, removal, circle deletion or deletion of the content.

## 13. Infrastructure: verified facts and remaining uncertainties
**Environment decision [Approved, cloud-first]:** development uses a dedicated Supabase Free project named `ourviyo-dev` with **synthetic data only**. Migrations, code and tests live in GitHub. A separate production project is created before real beta users are invited, subject to plan allowances and explicit approval; production is never used for experiments. No project or paid resource exists yet. Hosting, backups and operating cost are evaluated before real beta users. Setup, workflow and agent restrictions are in `docs/DEV_ENVIRONMENT.md`.

### Verified (official docs, checked 2026-11-28)
| Topic | Finding |
|---|---|
| Free-plan quotas | 500 MB database, 1 GB file storage, 5 GB uncached egress and **a separate 5 GB cached egress**, 50 MB maximum upload, 50,000 monthly active users, 500,000 Edge Function invocations |
| Egress accounting | Cached egress is CDN cache hits. Uncached and cached quotas are independent. Egress counts Database, Auth, Storage and Functions together. |
| Exceeding the free quota | Notification and a grace period, then Fair Use restrictions, which can include pausing |
| Inactivity | **Free projects are paused after 1 week of inactivity** |
| Backups | **None on the free plan.** Pro has daily backups kept 7 days, with point-in-time recovery as an add-on. The docs advise free projects to export with `supabase db dump`. **Database backups never include Storage objects**, so the database and Storage need separate backups. |
| Scheduler | See section 11 (every-minute schedule is documented; one uncertainty remains) |
| Edge Functions | 256 MB memory, 2 s CPU time, 150 s wall clock on free. Manifest generation is far below these. |
| Email OTP | The built-in sender **delivers only to project team addresses, at 2 messages per hour, and is not for production, so a custom SMTP provider is required even for the beta.** The free plan includes custom SMTP. After custom SMTP is configured the starting limit is 30 messages per hour (adjustable), and an OTP resend has a 60 second per-user window. |
| Storage | Private buckets with RLS-based access control are included on free. `createSignedUrls(paths[], expiresIn)` signs a batch. **Image Transformations are not on free**, which is why derivatives are made on the device. |
| Connections | **Free-plan direct database connections are IPv6-only**; the shared pooler (session and transaction modes) is IPv4. The development Mac has no IPv6, so the CLI uses the session pooler. |
| Roles and keys | Project-scoped roles exist only on Team and Enterprise, so on Free any member or access token reaches every project in the organization (use a dedicated organization). New **publishable** (`sb_publishable_...`) and **secret** (`sb_secret_...`) API keys replace the legacy `anon` and `service_role` keys, which are being deprecated in early 2027. Two active free projects are allowed per owner or admin. |
| Data API grants and RLS | On existing projects new `public` objects can receive automatic grants to `anon`, `authenticated` and `service_role`; revoking them is documented (`alter default privileges ... revoke`). Automatic RLS is the documented `ensure_rls` event trigger, can be created on an existing project, and applies only to tables created afterward. Ourviyo does both in a reviewed migration and still enables RLS and grants explicitly per table. |
| Observed on `ourviyo-dev` | New `public` tables already receive no `select/insert/update/delete` for the Data API roles (only `MAINTAIN`, `REFERENCES`, `TRIGGER`, `TRUNCATE`), no `ensure_rls` trigger exists, `pg_cron` and `pg_net` are not installed (Vault is), and the Data API roles run with 8 s statement and lock timeouts. The CLI refuses hosted mutations (including pgTAP) in agent mode without human consent. |
| Local stack | Optional and on demand. It needs a Docker-compatible runtime (OrbStack recommended on macOS). Evaluated in Phase 1A, then uninstalled; not currently installed (`docs/DEV_ENVIRONMENT.md` section 6). |
| Expo | `expo-localization` time zone caveats (section 4) and push service limits (section 11) |

### Remaining uncertainties [Unverified]
- ~~Whether `pg_cron` is restricted on the Free plan~~ **resolved 2026-12-01: it is not**; it was enabled by migration on the Free `ourviyo-dev` project and ran a one-minute job (see `docs/DEV_ENVIRONMENT.md` section 9).
- Whether signed-URL downloads count as cached (CDN) egress. The estimates below assume uncached.
- ~~The default retention of `cron.job_run_details`~~ **resolved 2026-12-01: there is no automatic pruning**; 663 rows accumulated in about eleven hours at one run per minute (1,440 rows a day), so the daily cleanup in section 11 is mandatory.
- Whether the Expo push message format has a collapse or dedupe field.
- `supabase test db --remote` **needs a container runtime** (verified 2026-11-30), so pgTAP runs through `psql` and `prove` instead (`docs/DEV_ENVIRONMENT.md` section 9). Whether `supabase db diff --remote` needs one is still unverified (it builds a shadow database, so it very likely does).
- Free-plan pooler connection limits.
- EAS build limits, and Apple Developer and Google Play fees (D12).
- Pro-plan storage quota (only its egress and backup features were verified).

### Backup and retention requirements [Delegated]
- Retention is permanent (D5) and the free plan has no backups, so before real beta data exists there must be (1) a scheduled off-site database export (`supabase db dump`) and (2) a **separate** off-site export of Storage objects. The mechanism is chosen in Phase 7 at the latest, and earlier if real users arrive sooner. The alternative is a paid plan with backups, which still needs the separate Storage export.
- The 1-week pause must be considered for the beta: a paused project stops serving and scheduling.

### Capacity estimate (assumptions, not measurements)
At most 12 beta users. `S` is stored submission sets per day (users x photos per day x circles each photo is shared to). Each set is two objects, about 220 KB (**standard**: 200 KB display plus 20 KB thumb) or about 135 KB (**lean**). Every other circle member downloads each photo once; replays come from the device cache. Egress is assumed uncached.

| Scenario | S/day | Storage/mo (std / lean) | Egress/mo (std / lean) | Months to 1 GB (std / lean) |
|---|---|---|---|---|
| A: 2 photos/day, 1 circle of 12 | 24 | 158 / 97 MB | 1.7 / 1.1 GB | 6.3 / 10 |
| B: 3 photos/day, shared to 2 circles of 6 | 72 | 475 / 292 MB | 2.4 / 1.5 GB | 2.1 / 3.4 |
| C: 4 photos/day (default limit), 3 circles of 12 | 144 | 950 / 583 MB | 10.5 / 6.4 GB | 1.1 / 1.7 |
| D: approved ceiling (6 photos, 5 circles) | 360 | 2.4 / 1.5 GB | 26 / 16 GB | 0.4 / 0.7 |

- **Permanent retention:** storage only grows. At light to moderate use (A, B) the 1 GB quota fills in roughly 2 to 10 months.
- **Multi-circle sharing:** MVP stores an independent object set per selected circle (no deduplication), so storage and upload volume scale with the number of circles a photo is shared to, and egress scales with circle sizes.
- **Heavy sharing (C, D)** exceeds the 5 GB egress quota.
- **Database and Edge Functions** stay far below quota (a manifest is about 30 KB at 120 photos). Scheduler invocations are mostly SQL-only.
- **When paid infrastructure becomes necessary:** when storage or egress approaches about 80% of the verified quota; before real beta users if the pause or missing backups are unacceptable (Pro adds daily backups, no pausing, and a much larger egress quota; the billing example shows a $25 base price); or when email, scheduler, function or database limits bind.
- Approved limits (20 members, 5 circles, 120 photos), permanent retention and product behavior are **not** reduced to fit the free tier. Cheaper levers that change no approved behavior are lean derivatives and warning users who share to many circles.

## 14. Project agents and enforcement
Defined in `.claude/agents/`. Only `system-architect` and `security-reviewer` have a hard boundary (a `tools` allowlist of Read, Grep, Glob). The others have Edit/Write and/or Bash; their limits are prompt guidance, **not** a security boundary. Command-level limits belong in permission settings (suggested deny rules are in `CLAUDE.md`).

## 15. Known issues
- `npm audit`: 3 moderate findings, one root cause: `minimatch` 7.0.0-11.0.0 DoS (GHSA-g3hv-75wg-m249) via `expo` -> `@expo/fingerprint`. Build and CLI tooling, not shipped in the app bundle. `npm audit fix --force` would downgrade Expo to SDK 52 and must not be used. Revisit with a normal SDK 58 patch bump (`npx expo install --fix`) after owner approval.
- `app.json` still contains `web.output: "server"` although web is outside the MVP (D12). Cleanup is a follow-up, not part of the documentation change.
- Typecheck and lint are clean: the web-only template files were removed and ESLint was configured in the Phase 1A baseline commit (`4b2e329`).
- No test runner is installed yet.

## 16. Environments and test strategy [Approved + Delegated]
- **The GitHub repository is public.** Nothing sensitive may be committed or printed in CI logs, and the project reference and URL are kept out of the repository. Security rests on RLS, grants and keys, never on the design being unknown. Whether to keep it public is an owner decision.
- **Cloud-first.** `ourviyo-dev` (Supabase Free, synthetic data) is where migrations, policies, the scheduler and tests run. Production is a separate project created later with explicit approval. See `docs/DEV_ENVIRONMENT.md` for setup, the migration workflow and agent restrictions.
- **Schema changes only through reviewed migrations** in `supabase/migrations`, applied with the Supabase CLI. No dashboard schema edits; Auth and project settings are kept in `supabase/config.jsonc`.
- **Secrets:** the database password, access tokens and secret keys never enter Git, logs or the agent's environment. The client holds only the project URL and the publishable key.
- **Tests keep every acceptance criterion** (database, RLS, Storage, concurrency, DST, hardening) and run as mapped in `docs/DEV_ENVIRONMENT.md` section 5: pgTAP in rolled-back transactions through `supabase test db --remote`; Storage and outcome-race tests through the public APIs with Node's built-in `fetch` and `node:test`; time logic through private explicit-instant function variants; every remote test guarded by an allow-listed project reference and synthetic data.
- **Limits stated, not skipped:** controlled lock-interleaving tests need a multi-connection database client (a driver or `psql`, owner approval in Phase 1C), and empty-database migration replay and drift detection need a throwaway database, which is the local stack on demand or CI.
- **Signed-URL lifetime (Phase 1C review, resolved 2026-12-02 by migration 16).** A client calling `createSignedUrls` would choose the TTL itself, so clients have no Storage SELECT at all and the `sign-images` Edge Function signs with a fixed 300 s. Residual: a URL issued before a revocation stays valid for up to 300 s. **Open, to prove with the owner-run Storage REST test:** the Storage API's `INSERT ... RETURNING` needs SELECT visibility of the new row; the dev rehearsal showed that an INSERT-only policy set refuses `RETURNING <column>` (it accepts a constant). If real uploads fail for that reason, the fallback is a SELECT policy reusing `can_write_photo(name)` (own pending, unexpired, window open), with the downside that a pending object's signed URL could outlive the post; the owner decides.
- **Manifest regeneration (Phase 5 requirement).** `manifest_stale_at` is set by post deletion (update or cascade). The regeneration swap must clear it only if no deletion happened after the builder read the posts (compare the stale timestamp captured at build start under the story lock).
