# Ourviyo: operations runbook (short)

Facts only; commands that need a secret are run by the owner in their own terminal. Never paste keys, URLs or project references into Git, logs or chats.

## Storage cleanup (migration 17)
**How it works.** Deleted, expired and orphaned photo paths wait in `storage_cleanup_queue`. Every minute `scheduler_tick` calls `invoke_cleanup()`, but only when due rows exist. It reads the Vault secret `cleanup_function_url` and posts a single-use nonce (2 minutes, hash stored) to the `cleanup-storage` Edge Function, which consumes the nonce, claims at most 50 rows and removes them one path per Storage API call.

**One-time setup (owner, after the function is deployed).** Create the Vault secret named `cleanup_function_url` with the deployed function's https URL (hidden prompt or dashboard Vault UI; never in a migration or in Git). Deploy `cleanup-storage` with JWT verification off (`supabase/config.jsonc` already says so) and `sign-images` with it on. Until the secret exists the tick records the note `cleanup:url_missing` and the heartbeat turns red once a row is 30 minutes old.

**Reading the heartbeat.** `job_runs` rows with `job = 'tick'` carry `ok` and a `note` (an error class, never a value): `cleanup:url_missing`, `cleanup:vault_unreadable`, `cleanup:nonce_outstanding` (a request is in flight or its nonce has not expired yet), `cleanup:http_failed`, `cleanup:invoked`. The tick is not ok when any cleanup row is dead, a due row is older than 30 minutes, or a deletion job is stuck.

**Status.** As `service_role` call `public.get_cleanup_status()`: counts of due, leased and dead rows and the age in seconds of the oldest due row.

**Dead rows.** A row is dead after 10 attempts (`last_error_class` says why: `storage_error`, `timeout`, `storage_exception`, `invalid_path`, `attempts_exhausted`). Dead rows are kept and never retried automatically. Inspect them with the service role (`select id, last_error_class, attempts, dead_at from storage_cleanup_queue where dead_at is not null`; paths are private data, do not paste them anywhere). After fixing the cause call `public.requeue_dead_cleanup(array[<ids>])` (service role only; resets attempts and makes them due now). An `invalid_path` row will simply die again: delete it by hand if it is junk.

**Orphans.** Every tenth minute the tick queues objects in `photos` older than 3 hours that belong to no pending or ready post (at most 100 per run, 100 per sweep (the sweep runs every tenth minute)). A rising count of `reason = 'orphan'` rows means uploads are being abandoned or a commit rolled back after upload; investigate before raising any cap.

**Known limits.** pg_net's request queue is readable by client roles on this platform (`docs/DEV_ENVIRONMENT.md` section 9), so the function URL and the nonce sit there briefly. The nonce is single-use and only starts one cleanup pass; the URL is not an authorization secret. A crash after an object is removed but before the row is acknowledged repeats harmlessly (a missing object counts as success).

## Erasure obligation for dead-letter rows
A dead row belonging to a deleted account or deleted contribution means a photo file still exists after the user asked for deletion. Treat requeuing (`requeue_dead_cleanup`) and confirming removal as an erasure obligation with a deadline of 30 days; the heartbeat stays red until dead rows are cleared.

## Known behavior of the cleanup function
It acknowledges each row immediately after removing its object. A request that is cut off part-way leaves only the rows it had not reached leased (reclaimed after 5 minutes); each claim counts an attempt, so repeated cut-offs can dead-letter rows and turn the heartbeat red: requeue them. It returns `{"ok":true}` only; counts are in the function log.

## Weekly usage report
Run `node scripts/ops/usage-report.mjs` once a week (read-only, no key; uses the signed-in Supabase CLI). It prints photo bytes against the verified 1 GB Free-plan storage quota, object and post counts, pending and orphan candidates, cleanup-queue health (due, dead-letter, oldest due), database size against 500 MB, 7-day growth, and capacity scenarios for 12 and 15 users at 50% and 100% utilization with 1 to 3 circles per photo. Egress (5 GB), cached egress (5 GB) and Edge Function invocations (500,000 per month) are not available through SQL: read them on the dashboard Usage page. **At 70% of storage: stop adding testers and present options to the owner. Nothing is deleted or purchased automatically; retained memories are never auto-deleted to save cost.**

## Behavior note: removing a member with an in-flight upload
Removing a member (or a member leaving) does not instantly clean their pending post. They cannot upload or commit afterwards (the object policy requires current membership; commit is refused), nobody else can read the object, and it is collected when the pending post expires (30 minutes) or by the orphan sweep. Accepted.

## Story finalization and regeneration (migration 22)
`scheduler_tick` finalizes due stories (after the last member's window closes) and regenerates stale ones (after a photo deletion or an author's account deletion request). **Heartbeat notes:** a failed story shows only the class `story_retry` in `job_runs.note`; the SQLSTATE is in `daily_stories.last_error`, attempts in `daily_stories.attempts`, the backoff in `locked_until` (as the database owner). The tick turns red when an open story is more than 15 minutes past its finalization time, a stale story has waited more than 15 minutes, or a story has failed three times in a row. A story that cannot finalize or regenerate stays unrevealed or unserved (fail closed); fix the cause (read `last_error`) and the next tick retries after the backoff; clearing `locked_until` retries at once. A circle that is being deleted is skipped.

## Notifications (migrations 26 and 27, Phase 6)
**Kill switch.** `app_config.notifications_enabled` is **false by default**. While it is false nothing is claimed and the dispatcher is not triggered. It is turned on only by a reviewed migration once the Edge Function, the Vault secret `notify_function_url` and the function secret `EXPO_ACCESS_TOKEN` exist (`docs/PHASE6_SETUP.md`). To stop all notifications at once, a reviewed one-line migration sets it back to false. The function itself refuses to run without `EXPO_ACCESS_TOKEN`: nothing is claimed or sent.

**How it works.** Every minute `scheduler_tick` asks `notify_work_due` (a cheap existence check that mirrors the claim filters) and, only when work exists, posts a single-use nonce (separate table and header from cleanup) to `send-notifications`. The function claims logical notifications (highlights first, then section reminders consolidated per person), rechecks each one immediately before sending, sends to the Expo Push Service, records tickets, and settles receipts about 15 minutes later.

**Guarantees.** At most one logical notification claim per item; tokens are handed out once per claim (state `dispatching`); a claim is released for retry only when Expo provably accepted nothing (HTTP 429 or 5xx with an errors body and no tickets): never for a timeout or an unreadable answer. Reminders retry at most twice and never after their section ended; highlights at most five claims and never after the 12 hour cutoff. A claim handed out but never settled for 10 minutes is closed as `lost` (never retried, its budget slot is kept). Daily cap: 10 logical notifications per person per local day; reminders may use 9 so a highlight always fits.

**Heartbeat notes (`job_runs.note`, classes only).** `notify_url_missing`, `notify_vault_unreadable`, `notify_nonce_outstanding`, `notify_http_failed`, `notify_invoke_failed`, `notify_overdue` (work was due for 5 minutes without any dispatch), `notify_lost_or_late` (a claim was lost or a receipt is 45 minutes late). **Status.** As `service_role`: `public.notify_status()` returns counts only (open and stuck claims, receipts pending and late, seconds since the last dispatch, token count).

**Quiet hours and lateness.** Optional, off by default, evaluated in the member's own day zone. Capture reminders are **dropped** (never deferred) when their send time or the current time falls inside the window, and when they are more than 35 minutes late (a dispatcher outage, or notifications switched on later): the tick drops them every minute, with no dispatcher call needed, so no backlog is ever delivered. Highlight-ready waits and is sent when the window ends, still within the 12 hour cutoff.

**Tokens.** A token belongs to the account and the auth session that registered it. It is used only while that session exists (sign-out, remote revocation or account switch stops it immediately) and only if the device re-registered within the last 14 days (the app re-registers on every foreground); registering the same device token from another account moves it. An account deletion request removes every token at once. The daily cleanup also removes tokens with no live session and tokens idle for 90 days. Receipts and not-registered answers invalidate a token only for the same account, only for a token last registered before that send was dispatched, and only the call that settled the receipt can do it (a replay deletes nothing).

**Known limits (documented, accepted for the beta).**
- A notification already accepted by Expo or queued by Apple or Google cannot be recalled: if someone leaves a circle, turns a preference off, signs out, or revokes a session after the send, that one notification may still appear. Its text is neutral (no names, circle names, counts or photos), and opening it re-checks access on the server.
- Between the final recheck and Expo accepting the request there is a window of a few seconds in which a change is not honoured.
- Signing out while offline cannot unregister the token. The old account stops receiving as soon as its session ends on the server, or the next account registers the same device (the token moves). Until then a neutral notification can appear on that device.
- A lock-screen notification can be seen by anyone holding the phone. That is why content is neutral.
- Receipts are advisory: an `ok` receipt means the push service accepted it, not that the device showed it. The device may be in doze, offline or have notifications blocked.
- Expo's push service has no availability guarantee: delivery can be late. Reminders carry a lifetime (ttl) that ends with their section, so a late reminder is never shown after its section closed.
- The account tag in a payload protects tap routing and the foreground handler only; the operating system shows a notification before any app code runs.
- iPhone push is built but unverified until the Apple Developer Program is bought (Phase 7).
- Anyone who knows another person's Expo push token string can register it for their own account and take it over (the design that lets a device change hands). Tokens are never shown to other users, logged, or returned by any client call; the effect is limited to neutral notifications being redirected.
- Every payload carries a stable per-account tag and, for a single highlight, the story id; Expo, Apple and Google can see these (they are not personal data, but they are linkable identifiers).
- When a reminder's token or eligibility is only transiently missing at the final recheck, the reminder goes back to pending untouched and is considered again; when its section is over or quiet hours apply, it is closed.
