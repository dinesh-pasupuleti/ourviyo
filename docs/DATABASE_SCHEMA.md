# Ourviyo: Database Schema (APPLIED to ourviyo-dev in Phase 1C; production not created)

**Status: implemented by migrations `20261201090000` to `20261201150000` (see `docs/ROADMAP.md`, Phase 1C status). Where the SQL differs from the design below, the SQL is authoritative; the deviations are listed in the roadmap.** Original design note: this was a design for Phase 1C (implementation, after the cloud environment is set up in Phase 1B), derived from the approved decisions in `docs/PRD.md` and the architecture in `docs/ARCHITECTURE.md`. Everything is **[Delegated]** unless it restates an approved decision. Table names and columns may be refined during Phase 1 without product approval, provided approved behavior is preserved.

## Tables

### Configuration and identity
| Table | Key columns | Notes |
|---|---|---|
| `app_config` (single row) | `max_circle_members` (20), `max_circles_per_user` (5), `photo_limit_options` ({1,4,6}), `default_photo_limit` (4), `reveal_local_time` (06:00), reminder window (06:00-24:00) and lead (30 min), `pending_upload_ttl_minutes` (30), plus **Defaults**: `caption_max_chars` (100), `signed_url_ttl_seconds` (300, D14 approved 2026-12-11; the `sign-images` function fixes 300 s), `stale_notification_hours` (12) | Read through a function. `max_story_photos()` is derived: `max_circle_members x max(photo_limit_options)` (120). |
| `profiles` | `id` (= auth.users.id), `display_name`, `avatar_path`, `timezone` (validated IANA), `timezone_changed_at`, `deletion_requested_at`, `created_at` | Created on sign-up. `deletion_requested_at` ends all author-access exceptions. Reads through the limited contributor view (below). |
| `timezone_changes` | `user_id`, `old_tz`, `new_tz`, `changed_at` | Audit and cooldown. |
| `notification_prefs` | `user_id`, `capture_reminders_enabled`, `highlight_ready_enabled`, quiet-hours columns (semantics unresolved, Phase 6) | Owner only. |
| `push_tokens` | `user_id`, `token`, `platform`, `updated_at` | Owner only. Never logged. |

### Circles and membership
| Table | Key columns | Notes |
|---|---|---|
| `circles` | `id`, `name`, `owner_id`, `current_photo_limit`, `frozen_through_date`, `created_at`, `deleted_at` | Soft deleted first, then purged by the deletion workflow. |
| `circle_memberships` | `id`, `circle_id`, `user_id`, `role` (`owner` or `member`), `joined_at`, `first_eligible_date`, `left_at`, `left_reason` (`left`, `removed`) | One row per **membership period**. Partial unique index on (circle_id, user_id) where `left_at is null`. Current membership is the open period. Rejoining adds a new period. |
| `circle_photo_limits` | `circle_id`, `effective_from_date`, `photo_limit` (1/4/6), `set_by`, `created_at` | PK (circle_id, effective_from_date). `photo_limit_for(circle, date)` = latest row with `effective_from_date <= date`. A pending row (date later than `frozen_through_date`) can be replaced or cancelled. |
| `circle_invites` | `id`, `circle_id`, `secret_hash` (link token and code both stored hashed), `created_by` (creator only, **Default**), `expires_at`, `max_uses`, `used_count`, `revoked_at` | Only hashes stored. |
| `invite_attempts` | `user_id`, `attempted_at`, `succeeded` | Brute-force protection for redemption. |

### Story cycle
| Table | Key columns | Notes |
|---|---|---|
| `daily_stories` | `id`, `circle_id`, `local_date`, `status` (`open`, `finalizing`, `finalized`, `empty`), `photo_limit` (frozen), `freeze_at`, `finalize_after` (F), `locked_until`, `attempts`, `finalized_at`, `current_revision`, `manifest_stale_at` (set in the same transaction as any post deletion; cleared by the regeneration swap) | Unique (circle_id, local_date). |
| `member_day_windows` | `story_id`, `user_id`, `tz` (snapshot), `has_window`, `opens_at`, `closes_at`, `active_opens_at` (migration 19: the frozen local active-day start, e.g. 06:00; NULL = legacy whole-day window; check `active_opens_at < closes_at`) | PK (story_id, user_id). Frozen; created at freeze for every eligible member. Check: `has_window` implies `closes_at > opens_at`. A travel-shortened or empty window is stored with `has_window = false` (no submissions, excluded from F, no reminder rows) while the member keeps a reveal row. Snapshots are **per circle**: after a zone change, a user's windows for the same date may differ across circles (approved). Lock target for submission operations. |
| `story_member_reveals` | `story_id`, `user_id`, `reveal_at`, `notify_claimed_at`, `notified_at`, `attempts` | PK (story_id, user_id). `reveal_at` = the circle's ONE shared reveal: first local 06:00 at or after F in the zone that closes last (`private.shared_reveal_at`). |
| `capture_reminders` | `story_id`, `user_id`, `k` (the section index), `send_at`, `status` (`pending`, `claimed`, `sent`, `skipped`), `claimed_at`, `sent_at`, `attempts`, `skip_reason` | PK (story_id, user_id, k). N rows per member and date for limit N, created at freeze. A `claimed` or `sent` row never returns to `pending` (migration 21 claim). |
| `story_manifests` | `story_id`, `revision`, `manifest_version`, `generator_version`, `manifest` (jsonb), `created_at` | Only the current revision is kept. Superseded revisions are purged after the swap. References IDs only. |

### Submissions
| Table | Key columns | Notes |
|---|---|---|
| `daily_posts` | `id`, `circle_id`, `user_id`, `story_id`, `local_date`, `slot`, `status` (`pending`, `ready`, `deleted`, `expired`), `request_id`, `replaces_post_id`, `caption`, `captured_at`, `captured_at_source` (`camera_client` since migration 21, `camera_server` for legacy windows and older rows, `library_exif_offset`, `library_exif_local`; legacy `client`, `server`). `captured_at` and the source are set at `begin_submission` (migration 18) and kept by commit, `width`, `height`, `display_path`, `thumb_path`, `created_at`, `committed_at`, `expires_at` (pending), `deleted_at` | **One independent record per circle** per shared photo. Unique (user_id, request_id): the client uses one request ID **per destination circle**, and a retry must match circle and target (otherwise `idempotency_conflict`). Partial unique (circle_id, user_id, local_date, slot) where `status in ('pending','ready') and slot is not null`. A replacement is a new `pending` row with `slot` null that takes the old slot atomically at commit, so it needs no free slot. Partial unique (`replaces_post_id`) where `status = 'pending'`: at most one pending replacement per target. Expired pending rows are set to `expired` **at request time inside the member-day lock** (not only by the sweeper), which releases both indexes. Capacity for new submissions = `ready` + unexpired `pending` new posts; replacements are not counted. |
| `daily_contributions` | `circle_id`, `user_id`, `local_date` | Presence means at least one `ready` post. Maintained at commit and delete. Holds no counts, times or captions (D6). |

### Deletion and operations
| Table | Key columns | Notes |
|---|---|---|
| `storage_cleanup_queue` | `bucket`, `path`, `attempts`, `next_attempt_at`, `claim_id`, `claimed_until`, `last_error_class`, `dead_at`, `reason` (`post`, `orphan`) | Migration 17. No foreign keys (rows outlive posts, circles and Auth users). Claimed through `claim_cleanup(nonce)` (SKIP LOCKED, at most 50 rows, 5-minute lease, `photos` bucket and the immutable path pattern only); `complete_cleanup` and `fail_cleanup` match the `claim_id`; backoff `min(2^attempts minutes, 60)`; attempts counted at claim; dead after 10 (kept, `dead_at`); `requeue_dead_cleanup` is the operator recovery. All service-role only. |
| `cleanup_nonces` | `nonce_hash` (SHA-256), `issued_at`, `expires_at` | Migration 17. Single-use scheduler nonce, valid 2 minutes, at most one row, no foreign keys, RLS on, no grants. Consumed by `claim_cleanup` in the same transaction that claims the batch. |
| `image_access_rate` | `user_id` (references `profiles`, on delete cascade), `window_start` (minute), `calls` | Migration 16. Atomic per-user counter for `authorize_image_access` (cap 60 per minute). RLS on, no client or service-role grant; touched only by security definer functions. Purged after one day by `cleanup_job_history`. The raise on the 61st call rolls back its own increment, so the counter parks at the cap and the call stays rejected. |
| `deletion_jobs` | `id`, `kind` (`post`, `account`, `circle`), `subject_id`, `status`, `attempts`, `next_attempt_at` | Retryable workflows. |
| `job_runs` | `job`, `started_at`, `finished_at`, `ok` | Heartbeat for scheduler alerts. |

Indexes: `daily_stories(finalize_after) where status = 'open'`; `story_member_reveals(reveal_at) where notified_at is null`; `capture_reminders(send_at) where status = 'pending'`; `daily_posts(circle_id, local_date) where status = 'ready'`; `circle_memberships(user_id) where left_at is null`; unique `circle_invites(secret_hash)`.
Types: generate `database.types.ts` from the schema.

## Functions (`security definer`, fixed `search_path`)
| Function | Purpose |
|---|---|
| `local_date_for(tz, instant)`, `window_for(tz, date)`, `reveal_instant(tz, F)` | DST-safe time helpers using the tz database and the DB clock. |
| `ensure_frozen(circle_id)` | Freezes due dates under the circle lock. Called by the scheduler **and** by every join, limit, submission and window RPC. |
| `photo_limit_for(circle, date)`, `max_story_photos()` | Limit lookup and derived capacity. |
| `is_story_viewable(story_id)` | The single viewing predicate, caller taken from `auth.uid()`: current membership, circle not deleted, date >= current period's `first_eligible_date`, story `finalized` and non-empty, reveal row with `reveal_at <= now()`. Used by RLS and Storage policies. A viewer-parameterized variant exists only in `private` for service-role jobs and is not executable by clients. |
| `can_see_contributor(user)` | Contributor profile visibility for the caller (`auth.uid()`): self, or a contributor to a story the caller can view. No viewer parameter. |
| `is_author_accessible(post)` | The author-access conditions: post not `deleted`, circle `deleted_at is null`, author `deletion_requested_at is null`. Shared by RLS and the management RPCs (no longer by Storage, see migration 16). |
| `authorize_image_access(post_ids, variant)` | Migration 16. Public invoker wrapper (`authenticated` only) over `private.api_authorize_image_access` and `private.authorize_image_access_core(uid, as_of, ids, variant)`. VOLATILE. `variant` is `display` or `thumb`; at most 50 ids (more is `invalid_request`), de-duplicated; returns `(post_id, path)` only for the caller's own `ready` posts whose circle is not deleted and whose account has no deletion request; everything else is skipped silently. Rate limited to 60 calls per user per minute (`rate_limited`, P0001) in `image_access_rate`, purged by `cleanup_job_history`. Called by the `sign-images` Edge Function under the caller's JWT. |

Migration 19 (strict sections): `app_config.active_day_start time default '06:00'` (reminder_window_* deprecated); `member_day_windows.active_opens_at`; `daily_posts.section smallint` (1..6; check `section is null or status <> 'ready' or slot = section`; unique index `daily_posts_section_idx` on (circle_id, user_id, local_date, section) where `status = 'ready'` or a new `pending`); `capture_reminders.skip_reason`. Existing windows: `backfill_strict_windows` converts an unclosed window (story limit 1, 4 or 6) only when it has NO LIVE post (no `ready` or `pending` post for that story and member); deleted and expired rows are allowed and keep `section` and `slot` NULL, so the unique index and the churn cap never see them; non-sent reminders are rebuilt (sent and claimed rows untouched). Functions: `get_submission_options()` now returns `current_section`, `section_starts_at`, `section_ends_at`, `section_available`, `next_section_starts_at`, `section_count`; `get_today_sections()` (authenticated; per section: `state` upcoming, open, used, missed or unavailable; own rows only); `list_my_contributions` returns `section`; `get_submission_state` returns `section` and `section_ends_at`; definer-only `section_bounds`, `section_effective`, `insert_section_reminders`, `capture_reminder_candidates`, `backfill_strict_windows`, `in_quiet_hours` (placeholder). Error codes: `no_open_section`, `section_already_used`, `section_in_progress`, `capture_outside_section`, `section_closed`, `section_attempts_exhausted` (at most five rows of any status per member, circle, date and section). `capture_reminder_candidates` skips rows of ended sections as a side effect and has no claim step; claiming is `claim_section_reminders` (migration 21, below). `section_bounds` and `section_effective` are STABLE and return nothing for a NULL active start; a window whose active start is not before its close is stored with `has_window = false`.

Migration 20 (section expectation; deployed to `ourviyo-dev`; no table changes): `begin_submission(circle, request, replaces?, capture_source='camera', captured_local?, captured_offset_minutes?, p_expected_section smallint?, p_expected_date date?)`; the six-argument public and api functions and the eight-argument core are dropped. The expectations can only reject: error `section_changed` (P0001) when a new post's active section or story date, or an existing row's own section or date, differs; legacy windows and rows ignore them; a section outside 1..6 is `invalid_request` (22023). `get_submission_options()` and `get_today_sections()` gain a last column `server_now timestamptz` (the clock used for that circle's rows, read after the locks); no row means no `server_now` (see `docs/ARCHITECTURE.md` section 5).

Migration 21 (camera capture eligibility; prepared and rehearsed, **not yet deployed**): the `daily_posts.captured_at_source` check gains `camera_client`; `private.begin_submission_core` is replaced with the same signature (public and api wrappers unchanged): in strict windows a `camera` begin requires `captured_local` (plus optional offset), validated like a gallery time against the active section (`capture_time_missing`, `capture_time_invalid`, `capture_time_ambiguous`, `capture_in_future`, `capture_outside_section`), stores that instant with source `camera_client`, and a retry must repeat it; legacy windows are unchanged. New definer-only `private.claim_section_reminders(p_as_of timestamptz, p_limit int default 100)` returning `(reminder_key, user_id, circle_id, story_id, section, send_at, bucket_start)`, no execute grant for any client role including `service_role`, no delivery; Phase 6 delivery must use it, must not mark rows `skipped` because of a success, and must not log keys or user ids (`docs/ARCHITECTURE.md` section 11). Client capture times can be manipulated: eligibility is best effort, not verification.

Migration 18 signatures: `begin_submission(circle, request, replaces?, capture_source='camera', captured_local text?, captured_offset_minutes?)` (`captured_local` is `YYYY-MM-DD[T ]HH:MI:SS[.f]`, up to 6 fractional digits, no zone suffix), `commit_submission(post, width, height, caption?)`, `list_my_contributions(before_date?, limit=30, before_committed?, before_id?)` (cursor values all or none; `circle_name` only for current members), `get_submission_state(request)`; the old overloads were dropped.

RPCs (no client DML on core tables): `create_circle`, `redeem_invite`, `leave_circle`, `remove_member`, `transfer_ownership`, `set_photo_limit`, `cancel_pending_limit`, `begin_submission`, `commit_submission`, `remove_submission` (before the deadline), `delete_contribution` (any time), `delete_circle`, `request_account_deletion`, `set_timezone`, `get_submission_options` (read-only: for each of the caller's circles, the applicable deadline, remaining capacity and `has_window`).

## Function hardening (Phase 1C requirement; mandatory for every application function)
- Revoke from **PUBLIC** as well as `anon`, `authenticated` and `service_role` in the creating migration, then grant execute only to the intended roles. PostgreSQL grants EXECUTE to PUBLIC by default and a schema-scoped default cannot remove it.
- `ensure_function_default_deny` (event trigger, `private.functions_default_deny()`) enforces default-deny in `public` and `private` at creation, including `CREATE OR REPLACE`, and skips extension-owned and managed objects. Migrations still re-grant explicitly.
- Every `security definer` function: owned by `postgres`, fixed empty `search_path`, schema-qualified names, never in `public`. Helpers and service-role-only functions live in the non-exposed `private` schema.
- Client RPCs require `auth.uid() is not null`, derive the actor only from `auth.uid()`, and never accept a user, viewer or time parameter for authorization. Views use `security_invoker`.
- `lock_timeout` and `statement_timeout` set inside RPCs.
- Audited by `supabase/tests/database/020_function_privilege_audit.test.sql` (functions) and `030_table_rls_audit.test.sql` (tables, grants, policies, views); `010_security_baseline.test.sql` proves the event triggers.

## Locking and concurrency
Total lock order, never reversed: **user (profile row) -> circle row -> story row -> member-day window rows** (ascending id within a level). Never take a circle lock after a member-day lock. Circle locks are exclusive for joins, leaves, removals, transfers, limit changes, circle deletion and a due freeze, and shared for submission operations; the mode is chosen up front and never upgraded in place (abort and retry instead). Details and the finalization barrier are in `docs/ARCHITECTURE.md` section 9.
- Membership caps (20 and 5): lock user then circle, `ensure_frozen`, count current periods, insert.
- Submissions, replacements and removals: circle share lock, then the member-day row. Capacity for new submissions counts `ready` plus unexpired `pending` new posts. A replacement is exempt from the capacity check. Commit rechecks membership, circle and account status, window and ownership under the locks.
- Finalization and regeneration lock all member-day rows of the story before reading posts.
- Limit changes: lock the circle, `ensure_frozen`, write the pending row for the next unfrozen date.
- Invite use: single conditional `update ... returning`.
- Workers claim with leases and `for update skip locked`.

## RLS policy matrix (RLS enabled on every table; default deny)
| Table | SELECT | Writes |
|---|---|---|
| `app_config` | authenticated (read through function) | none |
| `profiles` | self; limited contributor view (name, avatar) via `can_see_contributor` | self for display name and avatar; timezone through `set_timezone` |
| `circles` | current members | RPCs only |
| `circle_memberships` | current members of the circle (own history rows for self) | RPCs only |
| `circle_photo_limits` | current members | RPCs only (creator) |
| `circle_invites`, `invite_attempts` | circle creator | RPCs only |
| `daily_stories`, `member_day_windows`, `story_member_reveals`, `capture_reminders` | a member sees their own window and reveal rows; story rows only through `is_story_viewable` | service role and RPCs only |
| `daily_posts` | author: own rows where `is_author_accessible`, even after leaving; others: `ready` rows where `is_story_viewable` | RPCs only |
| `daily_contributions` | current members, for dates >= their current `first_eligible_date` | triggers and RPCs only |
| `story_manifests` | `is_story_viewable`, the current revision, and `manifest_stale_at is null` | service role only |
| `notification_prefs`, `push_tokens` | owner | owner |
| queues, `deletion_jobs`, `job_runs` | none | service role only |
| `image_access_rate` | none | none (definer functions only) |
| `cleanup_nonces` | none | none (definer functions only) |

## Storage policy matrix (bucket `photos`, private, no public access)
Path: `{circle_id}/{local_date}/{user_id}/{post_id}/{display|thumb}.webp`. The path is a convention; the INSERT policy joins the post row and never trusts the path alone, and signing uses the path stored on the post row.
| Operation | Rule |
|---|---|
| INSERT | Path user is the caller; matching `pending` post; window open (server clock); current membership; bucket size and MIME limits |
| UPDATE | **No client policy** (migration 16); uploads never use upsert |
| SELECT (list, download, createSignedUrl) | **No client policy** (migration 16). Reads only through the `sign-images` Edge Function and `authorize_image_access` (own `ready` posts in Phase 4; Phase 5 adds per-viewer reveal) |
| DELETE | Service role only (no client policy) |
Required tests (the owner-run Storage REST suite; pgTAP file 220 proves the policy set): direct Storage REST calls (list, download, createSignedUrl) by another member before reveal, by a late joiner, by a rejoiner for gap dates, by a former or removed member, and after the post is deleted.

## Migrations and testability (Phase 1C requirement)
- All schema, policies, grants, buckets and extensions are **forward-only SQL migrations** in `supabase/migrations`, created with `supabase migration new` and applied to `ourviyo-dev` with `supabase db push`. No dashboard schema changes. Auth and project settings live in `supabase/config.jsonc`.
- Every time-dependent function has a **private variant that takes an explicit instant** (`as_of`); the public function passes `clock_timestamp()`. Tests then cover DST, UTC+14, UTC-12, freeze and finalization timelines without waiting.
- No test-only objects are created in migrations that reach production. Synthetic test data is cleaned up through the account-deletion path and a documented cleanup script.
- How each test type runs is in `docs/DEV_ENVIRONMENT.md` section 5.

## Lifecycle
- **Post deletion:** `deleted` (access ends) and the story marked stale in the same transaction (no manifest is served), cleanup queued, new manifest revision generated, stale flag cleared on the swap, superseded revision purged. Other circles' records and objects are untouched.
- **Leaving or removal:** close the period (`left_at`). Photos stay. New access stops at once; the former member can still list and delete their own contributions.
- **Account deletion:** refused while the user owns circles; then contributions deleted in every circle, objects cleaned, manifests regenerated, sessions revoked, profile and auth user removed. Retryable (`deletion_jobs`). Legal retention is D13.
- **Circle deletion:** requires confirmation; marked deleted (access ends), then content, memberships, invitations, manifests, reminders and objects purged by a retryable workflow.
- **Retention:** none automatic (D5). Storage only grows.
- **Scheduled jobs** (freeze, finalize, reminders, highlight-ready, sweeps) are idempotent, leased and retried.

## Phase 5 additions (migrations 22 and 23, deployed to `ourviyo-dev` 2026-12-12)
**Migration 22 `story_finalization`:** `daily_stories.last_error text` (SQLSTATE of the last failed finalization or regeneration; not granted to clients) and index `daily_stories_stale_idx`. Private, owner-only functions (no grant to any client role, `service_role` included): `story_target_ms`, `story_group_size`, `story_chapter`, `story_chapter_key`, `story_items_v1`, `build_manifest_v1`, `build_manifest` (dispatcher by generator version), `manifest_document` (adds `revision` and `content_hash`), `lock_story_barrier` (circle share, story update, member-day rows and ready posts, all NOWAIT), `finalize_story_core`, `finalize_due_stories`, `regenerate_story_core`, `regenerate_stale_stories`. `scheduler_tick` now finalizes and regenerates (100 stories per tick each, 10-second budget) and raises the heartbeat on overdue finalization or regeneration (15 minutes) and on three consecutive failures; `delete_post_core` locks the story row FOR NO KEY UPDATE (deadlock fix); the stale triggers record the latest deletion instant. Manifest v1 (`manifest_version` 1, `generator_version` text "1"): `story_id`, `circle_id`, `local_date`, `photo_count`, `cover_post_id`, `duration_ms`, `chapters[] {key, title_ms, scenes[] {layout g<k>l<L>, variant 0-3, ms, posts[]}}`, `collage {order[]}`, `revision`, `content_hash`; ids only.
**Migration 23 `story_read_access`:** client RPCs `get_story(p_story)`, `list_memories(p_circle, p_before_date, p_before_story, p_limit)`, `list_memory_months(p_circle)`, `get_highlight_status()` (public SECURITY INVOKER wrappers over private definer `api_*` functions and explicit-user cores); `private.story_visible_posts`, `private.is_author_active`, `private.profiles_mark_author_stories_stale` (an account deletion request marks the author's finalized stories stale); `authorize_image_access_core` also authorizes other members' ready posts when the story is viewable by the caller now; the `posts_read` policy and `can_see_contributor` exclude authors whose deletion was requested.

## Phase 6 additions (migrations 26 and 27; rehearsed, NOT yet deployed)
**Migration 26 `notification_foundation`** (every notification preference is written only through session-checked RPCs `set_push_opt_in`, `set_notification_toggles`, `set_quiet_hours`; no client holds UPDATE on `notification_prefs`; `push_tokens` has no client grant at all; the quiet-hours semantics are resolved: see `docs/OPERATIONS.md`): `app_config.notifications_enabled` (default **false**) and `daily_notification_cap` (default 10); server-only `notification_secrets` (account-tag salt), `push_token_rate`, `push_deliveries` (ticket ledger: hash of the token, no title, body or name), `notification_daily_counts`; `push_tokens.session_id`; `story_member_reveals.notify_status`/`notify_skip_reason`; client RPCs `register_push_token(token, platform)` (needs a live auth session; token moves between accounts; at most 5 per user; 20 new registrations an hour), `unregister_push_token`, `set_quiet_hours(start, end)` (15-minute steps, both or neither), `get_notification_tag()`; the real `in_quiet_hours`; an account deletion request removes every token; retention in the daily cleanup.
**Migration 27 `notification_dispatch`:** server-only `notification_claims` (states claimed, dispatching, sent, skipped, released, lost), `notify_nonces`, `notification_state`; `service_role`-only RPCs `notify_claim`, `notify_recheck`, `notify_complete`, `notify_release`, `notify_receipts_due`, `notify_settle_receipts`, `notify_status`; `scheduler_tick` gains `sweep_notification_claims`, `invoke_notifications` and the notification alarms. Behaviour and guarantees: `docs/OPERATIONS.md` (Notifications) and `docs/PHASE6_PLAN.md` section 21.

## Migration 34 (open registration; development only until approved)
`app_config.registration_mode` is `open` (default) or `closed` (was `invite`/`closed`). `private.before_user_created_hook` refuses with `signup_closed` (paused), `signup_email_required` or `signup_full` (account cap, demo accounts not counted). The old list is kept as `private.signup_allowlist_archive` (digests only, no client access) for rollback and is dropped in a later migration. A trigger on `auth.users` (`auth_users_enforce_cap`, advisory lock) enforces the cap exactly; demo accounts carry `app_metadata.ourviyo_demo` (admin API only). `public.registration_status()` ('open', 'full', 'paused'; global) is callable signed out, so `anon` has USAGE on `private` and nothing else. Circle invitations are unchanged. Rollback: `supabase/rollback/20261217090000_open_registration_down.sql`.

**Migration 35:** only confirmed, non-demo accounts count toward the cap; `auth_users_enforce_cap_on_confirm` enforces it when an address is first confirmed; `private.purge_unconfirmed_signups()` (cron `ourviyo_purge_unconfirmed`, hourly) deletes never-signed-in unconfirmed accounts older than 24 hours.

**Migration 36:** the default of `app_config.max_accounts` is 25. Existing rows are not changed.

## Migrations 32 and 33 (public release; deployed to development and production)
- `app_config`: `registration_mode`, `max_accounts`, `storage_total_limit_mb`, `storage_user_limit_mb`, `storage_warn_percent`, `uploads_paused`, `maintenance_mode`, `maintenance_message`, `retention_days` (null = permanent), `retention_notice_days`, `retention_effective_at`. Readable by signed-in clients, writable by none.
- `private.demo_accounts` (store-review sample accounts) and `private.admin_audit` (owner actions): no client access.
- `public.app_status()` returns the caller's view of the controls; `public.api_gate()` is PostgREST's pre-request and refuses members during maintenance.
- `private.purge_expired_photos(expected_count)`: owner-only retention deletion through the normal photo deletion path.
See `docs/RELEASE.md`.

## Engagement additions (migration `20261223090000`)
`photo_reactions`, `photo_comments`, `comment_reports`, `interaction_counters`, `profanity_terms`, `weekly_rewinds`; all with RLS and no client grants. Functions: `set_photo_reaction`, `get_photo_social`, `list_photo_reactions`, `add_photo_comment`, `list_photo_comments`, `delete_photo_comment`, `report_comment`, `get_circle_streak`, `list_week_rewinds` (public wrappers, `authenticated` only), `get_story` now also resolves a rewind id. Rollback: `supabase/rollback/20261223090000_engagement_features.sql`.
Follow-up `20261223150000`: `private.purge_comment_reports()` (90-day retention, cron `ourviyo_purge_comment_reports`), report snapshots also leave with a photo that stops being ready, rewinds up to 30 moments, writes lock the photo row (`for share`).

## Comment replies and notifications (migrations `20261226090000`, `20261226100000`; development only)
- `photo_comments` adds `parent_id` (self FK, cascade, one level), `reply_to_id` (set null), `reply_to_user_id` (set null), `deleted_at`; `user_id` becomes nullable; check `photo_comments_shape` allows a live comment (author, 1 to 200 characters, trimmed) or a tombstone (`deleted_at`, no author, empty text, top-level only). Triggers: parent check (insert), orphan-tombstone cleanup (after delete of a reply), anonymize roots with others' replies (before delete on `profiles`).
- `social_notifications` (outbox; RLS on, no grants): `kind` (`comment`/`reply`), `recipient_id`, `actor_id`, `post_id`, `story_id`, `comment_id`, `root_id`, `created_at`, `due_at`, `state` (`pending`/`claimed`/`sent`/`skipped`), `skip_reason`, `attempts`, `claim_id`, `sent_at`; unique `(comment_id, recipient_id)`; every foreign key cascades. `social_notification_counts(user_id, local_date, n)` is the separate daily allowance.
- `app_config`: `comment_notifications_enabled` (default **false**), `social_notification_daily_cap` (15), `social_notify_delay_seconds` (30), `social_notify_cooldown_seconds` (120). `notification_prefs`: `comment_notifications_enabled`, `reply_notifications_enabled` (both default **false**), `social_asked_at`. `notification_claims.kind` and `push_deliveries.kind` also accept `comment` and `reply`.
- Client functions (invoker wrappers over `private.api_*`): `add_photo_reply`, `list_photo_threads`, `list_comment_replies`, `social_notifications_available`, `set_social_notification_prefs`; service role: `notify_claim_targets`. Rollback scripts: `supabase/rollback/`. pgTAP: `550_comment_replies_and_notifications`.
- **Travel and notification content (2026-12-28; migrations `20261228090000_timezone_travel_reframe`, `20261228100000_notification_content`):** `private.reframe_member_windows(user, as_of, apply)` (no client or service role; called by `set_timezone_core`) moves a member's unused, still-open frozen windows into the new zone and never shortens a window or touches a finalized story, a photo, a quota or a claimed reveal; `get_schedule_notice()` (authenticated, caller's own rows) lists open windows that still follow another zone with the instant the profile zone's schedule starts; `notify_claim_content(claims)` (service role): counts, target, the actor's name for one item and the circle's name for one circle, with authorization re-checked inside; `web_push_receipts` accepts the `comment` and `reply` kinds and a `clicked` stage. pgTAP: `570_timezone_travel`, `580_notification_content`.

## Mystery photo (migration `20261224090000`)
`mystery_guesses(circle_id, user_id, local_date, story_id, post_id, chosen_user_id, correct_user_id, correct, created_at)`, primary key `(circle_id, user_id, local_date)`; RLS enabled, all client privileges revoked (access only through `get_mystery_photos` / `answer_mystery`). Cascades with the circle and the guesser; foreign keys to the story, post and people are `on delete set null`. Posts are soft-deleted, so the post and author ids stay until the guesser's account is deleted (disclosed in the privacy policy).

`mystery_skips(circle_id, user_id, local_date, created_at)` (migration `20261224150000`), primary key `(circle_id, user_id, local_date)`; RLS enabled, no client privileges; cascades with the circle and the user. Written only by `skip_mystery`.

`story_opens(story_id, user_id, opened_at)` (migration `20261224180000`), primary key `(story_id, user_id)`; RLS enabled, no client privileges; cascades with the story and the user.

## Living Home reads (migration `20261225090000`)
No table. `get_circle_participation(p_circle uuid, p_date date) returns jsonb` and `get_circle_milestones() returns table (circle_id, circle_name, photo_total, created_on)`; authenticated only; cores callable by no client role. See `docs/ARCHITECTURE.md` (Living Home). Rollback: `supabase/rollback/20261225090000_living_home.sql`.

## Profile pictures (migration `20261225150000`)
`profiles.avatar_path` (existing column) is `null` (initials), `builtin:1`…`builtin:20` (bundled avatars, nothing stored) or `<user>/<uuid>.webp` in the private `avatars` bucket (65 536 bytes, `image/webp`). `avatar_uploads(user_id pk, path, created_at)` holds at most one registered pending upload per user; the storage policy `avatars_insert` lets a user insert only that exact path (no select/update/delete policies, so the Storage API cannot read, list, overwrite or delete). RPCs: `begin_avatar_upload`, `set_avatar(kind, value)`, `set_display_name`, `get_avatars(uuid[])` (only people the caller may see: self, a current shared circle, or a contributor to a story the caller can view; never blocked either way or accounts being deleted), `authorize_avatar_access(uuid[])` (used by `sign-images`). Replaced, removed and abandoned files, and a deleted account's file (BEFORE DELETE trigger on `profiles`), go through `storage_cleanup_queue`; `private.is_cleanup_path` accepts the avatar shape. Rollback: `supabase/rollback/20261225150000_profile_avatars.sql`.
