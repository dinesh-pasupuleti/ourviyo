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
| **Viewing eligibility** (`is_story_viewable`) | Current membership, plus story date >= the **current** period's `first_eligible_date`, plus the story is `finalized` with a non-empty current revision, plus the viewer has a reveal row with `reveal_at <= now()`. The one predicate used for manifests, photos, thumbnails, captions, signed URLs and contributor profiles. |
| **Ownership-based management** | An author may list and delete their own contributions at any time, including after leaving the circle. This grants no access to others' content. A circle's creator manages the limit, invitations, removal, ownership transfer and circle deletion. |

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
- Zones are validated IANA names (checked against `pg_timezone_names`). The device zone is auto-detected (Expo localization API or `Intl`; verify against SDK 58 docs before use) and saved with safeguards: a change cooldown, an audit row (`timezone_changes`), and effect only from the next unfrozen date.
- Frozen windows never change. A member's next window opens at `max(local midnight in the new zone, previous closes_at)`, so windows never overlap or repeat. A long eastward-then-westward jump can leave a rare gap; accepted for MVP.
- A spoofed far-west zone could delay a circle's story. Accepted at this scale and mitigated by the cooldown and audit row.
- Required tests: spring-forward and fall-back dates, midnight-gap zones, UTC+14 and UTC-12, the London/Los Angeles coincidence, travel.

### Finalization [Delegated]
- At `now() >= finalize_after`, a worker claims the story with a lease (`open -> finalizing`) and builds the manifest. No photos: status `empty`, nothing generated. Otherwise revision 1 is committed and status becomes `finalized`.
- Late finalization delays reveal and notification; it never reveals early (fail closed).

## 5. Submission pipeline

### Client [Delegated]
- Camera (D4) or gallery. Compress **once on the device**: a `display` image (about 1080 px long edge, WebP, target about 120-200 KB subject to testing) and a `thumb` (about 320 px). Re-encoding must drop EXIF and GPS (**verify on real devices; fail the test if metadata remains**). The original is never uploaded.
- Optional caption, at most 100 characters **[Default]**.
- The user selects destination circles. The client submits to each circle independently (one RPC sequence per circle, no cross-circle transaction), reuses the compressed output, and reports partial success clearly.

### Server: pending and atomic commit [Delegated]
1. `begin_submission(circle_id, request_id, replaces_post_id?)` locks the member-day row, runs `ensure_frozen`, derives the story date and window **server-side**, checks capacity (`ready` posts plus unexpired `pending` posts against the frozen limit), and inserts a `pending` post with a new `post_id`, slot and expiry. It returns the object paths. `request_id` is unique per user, so retries are idempotent.
2. The client uploads `display` and `thumb` to the unique path `{circle_id}/{local_date}/{user_id}/{post_id}/{display|thumb}.webp`. Overwrite is allowed only while the post is `pending` (upload retry). The Storage INSERT policy requires a matching pending row, an open window and current membership.
3. `commit_submission(post_id, width, height, captured_at, caption)` verifies both objects exist and `now() < closes_at`, then in one transaction marks the post `ready`. For a replacement it marks the old post `deleted` (replaced) and gives the new post the old slot. Late commits are rejected with a friendly error. There is no grace period.
- A failed or abandoned replacement leaves the previous photo untouched. Expired `pending` posts and their objects are cleaned up (section 10).
- Paths are immutable after commit, so cache keys are stable and there is no overwrite race.

### Capture metadata [Delegated]
- `captured_at` is a client-reported instant. It is accepted only if it falls inside the member's window and is not in the future. Otherwise (missing, old or invalid, such as an old gallery image) the **server commit time, clamped into the window**, is used. `captured_at_source` records `client` or `server`. Legitimate gallery selections are never rejected for timestamps.
- `captured_at` is used for chapter placement and ordering only, never for authorization, deadlines or reveal.

## 6. Access control

### Storage (bucket `photos`, private, no public access)
| Operation | Rule |
|---|---|
| INSERT | Author is the path user; a matching `pending` post exists for the path; window open; current membership. Size and MIME limits at the bucket. |
| UPDATE (overwrite) | Same as INSERT, only while the post is `pending`. |
| SELECT (list, download, createSignedUrl) | Author, for their own non-deleted posts, at any time (including former members). Anyone else: `is_story_viewable` for the post's story and the post is `ready`. Covers `display` and `thumb`. |
| DELETE | Service role only (cleanup jobs). Users delete through RPCs, so an object can never vanish under a `ready` row. |

### Tables, manifests and D6 [Approved + Delegated]
- `daily_posts` (caption included): author sees their own rows at any time; others only if `is_story_viewable`. There is no client DML; RPCs only.
- `story_manifests`: readable only if `is_story_viewable` and the row is the current revision.
- **Who has contributed (D6):** members read `daily_contributions`, which holds only (circle, user, date) and no counts, times, captions or paths. Readable by current members for dates >= their `first_eligible_date`. Maintained by commit and delete.
- **Contributor attribution (D15):** the limited profile view (name and avatar only) is readable for the viewer themself, and for any user who contributed to a story the viewer can currently view, including former members. Nothing else from a profile is exposed. An avatar bucket, if built, follows the same rule (Phase 2/3 detail).
- Signed URLs: issued by the client with its own JWT (`createSignedUrls`), so Storage RLS is the single enforcement point. Short-lived, **TTL 300 s [Default]**, requested per scene window rather than all at once, re-signed on expiry, never logged. The TTL only has to cover starting the fetch.
- Required tests: another member calling Storage REST (list, download, createSignedUrl) before reveal; a late joiner; a rejoiner during the gap; a former member; a removed member after revocation.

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
- A deletion marks the post `deleted` (access revoked immediately) and queues storage cleanup and regeneration. The generator builds a new revision. Each chapter's layout depends only on that chapter's photos, so only the affected chapter changes. The new revision becomes current atomically and **superseded revisions are purged**, so no outdated manifest can serve a deleted photo. Authorization applies to every revision row regardless.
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
- **Lock order: user (profile row), then circle row, then member-day row.** This prevents deadlock.
- `create_circle` and `redeem_invite`: lock the user, then the circle, `ensure_frozen`, count current memberships (user < 5, circle < 20), insert the period, set `first_eligible_date`. Invite use is one conditional update (`used_count < max_uses`, not revoked, not expired). Rate-limited attempts are recorded.
- `set_photo_limit`: locks the circle, `ensure_frozen`, upserts the pending limit for the next unfrozen date. A pending change can be cancelled or replaced **[Default]**.
- `leave_circle` and `remove_member`: close the period (`left_at`). The creator cannot leave without `transfer_ownership` (immediate, to a current member **[Delegated]**) or confirmed `delete_circle`.
- Submission operations lock the member-day row. Notification and finalization workers use leases and `for update skip locked`.
- Concurrency tests: joins at 19 to 20 members, a user's sixth circle, a limit change racing a freeze, concurrent replace and remove, double redemption.

## 10. Deletion and cleanup [Approved + Delegated]
All deletion paths are idempotent, retryable, queue-driven and run by service-role jobs. Buckets are private, so an orphan is never publicly reachable.
- **Post:** RPC sets `deleted` (access revoked), enqueues object cleanup and regeneration. Other circles' records and objects are independent and untouched.
- **Failed uploads and orphans:** expired `pending` posts, unreferenced objects and half-uploaded variants are swept regularly.
- **Account:** `request_account_deletion` is refused until the user has transferred or deleted every circle they own (the flow offers both; solo-owned circles can be deleted with confirmation). Workflow states: requested, sessions revoked, contributions deleted in every circle, objects cleaned, manifests regenerated, profile and auth user removed. Legal retention details are D13.
- **Circle:** needs explicit confirmation. The circle is marked deleted (access ends at once), then content, memberships, invitations, manifests, reminders and objects are removed in a retryable workflow.
- If the owner cannot complete account deletion in-app, an operator-run procedure is the beta fallback.

## 11. Scheduler and notifications

### Scheduler [Delegated, subject to verification]
- Preferred: one-minute `pg_cron` SQL tick **[Unverified]** (fall back to 5 minutes if unsupported or too costly). The tick runs under an advisory lock so ticks cannot overlap and performs indexed "what is due" queries. It calls an Edge Function (through `pg_net`) **only when there is work**, to avoid unnecessary invocations.
- Work: freeze due dates; finalize due stories; send due notifications; sweep pending uploads and deletion queues; write a heartbeat (`job_runs`) with an alert if ticks stop.
- Idempotency: unique keys, status transitions, leases (`locked_until`), bounded retries with backoff. Reveal access never depends on the scheduler, but finalization does, so an outage delays reveal (fail closed).

### Capture reminders (D11) [Approved + Delegated]
- Materialized at freeze, per member and date: N rows for limit N. The section for reminder k spans equal elapsed time between the local 06:00 instant and local midnight (so DST days shift wall-clock times slightly); `send_at` is 30 minutes before the section end.
- At send time, re-check: current membership, frozen eligibility, notification permission and preferences, quiet hours, and **photos submitted in that circle < k**. Otherwise skip. Reaching the limit therefore stops all later reminders.
- Consolidation: due reminders for the same user within a 15-minute bucket become one notification listing the circles **[Delegated]**.
- A new limit changes reminders only through the next freeze, so no mid-day recalculation is needed.

### Highlight-ready [Approved + Delegated]
- Sent separately, when the story is `finalized` and `now() >= reveal_at`, and only if the viewer is still eligible. Skipped for empty stories. Suppressed if more than 12 hours late **[Default]**.
- Delivery is at-least-once: claim (`notify_claimed_at`), send, mark `notified_at` after the provider accepts, retry with an attempt cap. The client de-duplicates by `story_id` or reminder id. Invalid tokens are removed after provider receipts. No PII or tokens in logs. Verify push provider options (such as collapse or dedupe fields) in Phase 6.

## 12. Privacy limits (documented, not fully preventable)
- Content already downloaded or screenshotted cannot be recalled.
- A signed URL issued before access was revoked stays valid until it expires (TTL **[Default]** 300 s).
- `expo-image` caches photos on disk (Android up to 250 MB per the docs; iOS evicts after a week unread and has no default size cap). The client clears the whole private cache (`Image.clearDiskCache()` and `Image.clearMemoryCache()`) on sign-out and when it detects an access change (a denied request). It cannot clear selectively.
- Manifests are not persisted on the device.
- The server stops issuing new URLs and access immediately on leave, removal, circle deletion or deletion of the content.

## 13. Infrastructure capacity (assumptions, not measurements)
**[Unverified]** until checked against current Supabase documentation: free-tier storage (believed about 1 GB), egress (believed about 5 GB per month), `pg_cron` and `pg_net` availability and minimum interval, Edge Function invocation quotas, project pausing after inactivity, backup availability on the free tier (relevant to permanent retention), built-in email OTP rate limits (the default sender is likely too limited and a custom SMTP provider may be required even for the beta), and EAS build limits. Apple Developer Program and Google Play registration are distribution costs for D12.

Assumptions: two variants per submission; **standard** about 220 KB (200 display + 20 thumb), **lean** about 135 KB (120 + 15); each member downloads every photo of each story once (replays come from the cache); figures are per circle with every member contributing at the stated rate.

| Daily submissions (12 members) | Standard storage/mo | Standard egress/mo | Lean storage/mo | Lean egress/mo |
|---|---|---|---|---|
| 24 (12 x 2) | about 160 MB | about 1.9 GB | about 100 MB | about 1.2 GB |
| 48 (12 x 4) | about 320 MB | about 3.8 GB | about 190 MB | about 2.3 GB |
| 72 (12 x 6) | about 475 MB | about 5.7 GB | about 290 MB | about 3.5 GB |

- Retention is permanent (D5), so storage only grows: a 1 GB quota (unverified) fills in roughly 2-6 months at standard sizes and 3-10 months at lean sizes, depending on the row.
- Because MVP stores an independent object set per selected circle, storage and upload volume scale with the number of circles a photo is shared to, and egress scales with the number of circles a user belongs to.
- Paid infrastructure becomes necessary when storage or egress approaches about 80% of the verified quota, when email OTP volume exceeds the free sender, or when scheduler, Edge Function or database limits bind. Approved limits (20 members, 5 circles, 120 photos), permanent retention and product behavior are **not** reduced to fit the free tier.
- Database size is negligible (a manifest is about 30 KB at 120 photos).

## 14. Project agents and enforcement
Defined in `.claude/agents/`. Only `system-architect` and `security-reviewer` have a hard boundary (a `tools` allowlist of Read, Grep, Glob). The others have Edit/Write and/or Bash; their limits are prompt guidance, **not** a security boundary. Command-level limits belong in permission settings (suggested deny rules are in `CLAUDE.md`).

## 15. Known issues
- `npm audit`: 3 moderate findings, one root cause: `minimatch` 7.0.0-11.0.0 DoS (GHSA-g3hv-75wg-m249) via `expo` -> `@expo/fingerprint`. Build and CLI tooling, not shipped in the app bundle. `npm audit fix --force` would downgrade Expo to SDK 52 and must not be used. Revisit with a normal SDK 58 patch bump (`npx expo install --fix`) after owner approval.
- `app.json` still contains `web.output: "server"` although web is outside the MVP (D12). Cleanup is a follow-up, not part of the documentation change.
- No test runner is installed yet.
