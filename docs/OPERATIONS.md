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
