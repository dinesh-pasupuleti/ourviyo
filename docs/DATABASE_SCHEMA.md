# Ourviyo: Database Schema (PROPOSED, NOT APPLIED)

No Supabase project or migration exists yet. This is a design for Phase 1, derived from the approved decisions in `docs/PRD.md` and the architecture in `docs/ARCHITECTURE.md`. Everything is **[Delegated]** unless it restates an approved decision. Table names and columns may be refined during Phase 1 without product approval, provided approved behavior is preserved.

## Tables

### Configuration and identity
| Table | Key columns | Notes |
|---|---|---|
| `app_config` (single row) | `max_circle_members` (20), `max_circles_per_user` (5), `photo_limit_options` ({1,4,6}), `default_photo_limit` (4), `reveal_local_time` (08:00), reminder window (06:00-24:00) and lead (30 min), `pending_upload_ttl_minutes` (30), plus **Defaults**: `caption_max_chars` (100), `signed_url_ttl_seconds` (300, D14 unresolved), `stale_notification_hours` (12) | Read through a function. `max_story_photos()` is derived: `max_circle_members x max(photo_limit_options)` (120). |
| `profiles` | `id` (= auth.users.id), `display_name`, `avatar_path`, `timezone` (validated IANA), `timezone_changed_at`, `created_at` | Created on sign-up. Reads through the limited contributor view (below). |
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
| `daily_stories` | `id`, `circle_id`, `local_date`, `status` (`open`, `finalizing`, `finalized`, `empty`), `photo_limit` (frozen), `freeze_at`, `finalize_after` (F), `locked_until`, `attempts`, `finalized_at`, `current_revision` | Unique (circle_id, local_date). |
| `member_day_windows` | `story_id`, `user_id`, `tz` (snapshot), `opens_at`, `closes_at` | PK (story_id, user_id). Frozen; created at freeze for every eligible member. Lock target for submission operations. |
| `story_member_reveals` | `story_id`, `user_id`, `reveal_at`, `notify_claimed_at`, `notified_at`, `attempts` | PK (story_id, user_id). `reveal_at` = first local 08:00 at or after F. |
| `capture_reminders` | `story_id`, `user_id`, `k`, `send_at`, `status`, `claimed_at`, `sent_at`, `attempts` | PK (story_id, user_id, k). N rows per member and date for limit N, created at freeze. |
| `story_manifests` | `story_id`, `revision`, `manifest_version`, `generator_version`, `manifest` (jsonb), `created_at` | Only the current revision is kept. Superseded revisions are purged after the swap. References IDs only. |

### Submissions
| Table | Key columns | Notes |
|---|---|---|
| `daily_posts` | `id`, `circle_id`, `user_id`, `story_id`, `local_date`, `slot`, `status` (`pending`, `ready`, `deleted`), `request_id`, `replaces_post_id`, `caption`, `captured_at`, `captured_at_source` (`client`, `server`), `width`, `height`, `display_path`, `thumb_path`, `created_at`, `committed_at`, `expires_at` (pending), `deleted_at` | **One independent record per circle** per shared photo. Unique (user_id, request_id). Partial unique (circle_id, user_id, local_date, slot) where `status in ('pending','ready') and slot is not null`. A replacement is a new `pending` row with `slot` null that takes the old slot atomically at commit. |
| `daily_contributions` | `circle_id`, `user_id`, `local_date` | Presence means at least one `ready` post. Maintained at commit and delete. Holds no counts, times or captions (D6). |

### Deletion and operations
| Table | Key columns | Notes |
|---|---|---|
| `storage_cleanup_queue` | `bucket`, `path`, `attempts`, `next_attempt_at` | Service-role processed. Idempotent. |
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
| `is_story_viewable(viewer, story_id)` | The single viewing predicate: current membership, date >= current period's `first_eligible_date`, story `finalized` and non-empty, reveal row with `reveal_at <= now()`. Used by RLS and Storage policies. |
| `can_see_contributor(viewer, user)` | Contributor profile visibility (self, or a contributor to a viewable story). |

RPCs (no client DML on core tables): `create_circle`, `redeem_invite`, `leave_circle`, `remove_member`, `transfer_ownership`, `set_photo_limit`, `cancel_pending_limit`, `begin_submission`, `commit_submission`, `remove_submission` (before the deadline), `delete_contribution` (any time), `delete_circle`, `request_account_deletion`, `set_timezone`.

## Locking and concurrency
Lock order is **user (profile row) -> circle row -> member-day window row**.
- Membership caps (20 and 5): lock user then circle, `ensure_frozen`, count current periods, insert.
- Submissions, replacements and removals: lock the member-day row; capacity counts `ready` plus unexpired `pending` rows.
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
| `daily_posts` | author: own non-deleted rows, at any time, even after leaving; others: `ready` rows where `is_story_viewable` | RPCs only |
| `daily_contributions` | current members, for dates >= their current `first_eligible_date` | triggers and RPCs only |
| `story_manifests` | `is_story_viewable` and the current revision | service role only |
| `notification_prefs`, `push_tokens` | owner | owner |
| queues, `deletion_jobs`, `job_runs` | none | service role only |

## Storage policy matrix (bucket `photos`, private, no public access)
Path: `{circle_id}/{local_date}/{user_id}/{post_id}/{display|thumb}.webp`. The path is a convention; policies join the post row and never trust the path alone.
| Operation | Rule |
|---|---|
| INSERT | Path user is the caller; matching `pending` post; window open (server clock); current membership; bucket size and MIME limits |
| UPDATE | Same as INSERT, only while the post is `pending` |
| SELECT (list, download, createSignedUrl) | Author for own non-deleted posts at any time; others when the post is `ready` and `is_story_viewable` |
| DELETE | Service role only |
Required tests: direct Storage REST calls (list, download, createSignedUrl) by another member before reveal, by a late joiner, by a rejoiner for gap dates, by a former or removed member, and after the post is deleted.

## Lifecycle
- **Post deletion:** `deleted` (access ends), cleanup queued, new manifest revision generated, superseded revision purged. Other circles' records and objects are untouched.
- **Leaving or removal:** close the period (`left_at`). Photos stay. New access stops at once; the former member can still list and delete their own contributions.
- **Account deletion:** refused while the user owns circles; then contributions deleted in every circle, objects cleaned, manifests regenerated, sessions revoked, profile and auth user removed. Retryable (`deletion_jobs`). Legal retention is D13.
- **Circle deletion:** requires confirmation; marked deleted (access ends), then content, memberships, invitations, manifests, reminders and objects purged by a retryable workflow.
- **Retention:** none automatic (D5). Storage only grows.
- **Scheduled jobs** (freeze, finalize, reminders, highlight-ready, sweeps) are idempotent, leased and retried.
