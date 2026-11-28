# Ourviyo: Database Schema (PROPOSED, NOT APPLIED)

No Supabase project or migration exists yet. Everything here is a proposal. Items depending on product decisions are **TBD**.

## Tables
| Table | Key columns | Notes |
|---|---|---|
| `profiles` | id (= auth.users.id), display_name, avatar_path, created_at | Created on sign-up. |
| `circles` | id, name, owner_id, timezone (IANA; model TBD D1), reveal_time (TBD D3), created_at | |
| `circle_members` | circle_id, user_id, role, joined_at, left_at | Current member = `left_at is null`. PK (circle_id, user_id). |
| `circle_invites` | id, circle_id, code_hash, created_by, expires_at, max_uses, used_count, revoked_at | Only the hash is stored. |
| `daily_posts` | id, circle_id, user_id, local_date, storage_path, created_at, deleted_at | Unique (circle_id, user_id, local_date) (replace rules TBD D2). |
| `daily_stories` | id, circle_id, local_date, status, manifest (jsonb), revealed_at | Manifest holds references only, no URLs. |
| `push_tokens` | user_id, token, platform, updated_at | Owner-only access. |

Indexes: (circle_id, local_date) on posts/stories; (user_id) on members and tokens; unique on code_hash.
Types: generate `database.types.ts` from the schema.

## RLS policy matrix (every table has RLS enabled; default deny)
| Table | SELECT | INSERT | UPDATE | DELETE |
|---|---|---|---|---|
| profiles | self; co-members (limited columns) | self (via trigger) | self | via account deletion |
| circles | current members | authenticated (owner = caller) | owner/admin | owner |
| circle_members | current members of the circle | via invite-redeem RPC only | self (leave); admin (remove) | none (soft leave) |
| circle_invites | admins | admins | admins (revoke) | none |
| daily_posts | author always; other current members only when now() >= reveal instant for that local_date | current member, own user_id, valid circle/date | author within rules (TBD D2) | author (soft delete + object removal) |
| daily_stories | current members, after reveal | service role only | service role only | service role only |
| push_tokens | owner | owner | owner | owner |

Helpers: `security definer` functions (`is_current_member(circle_id)`, `reveal_instant(circle_id, local_date)`) with a fixed `search_path`, used by policies to avoid recursion. Reveal instant uses the DB clock and the IANA time zone (DST-safe).

## Storage policy matrix (bucket `photos`, private, no public access)
Path convention: `{circle_id}/{local_date}/{user_id}.jpg` (convention only; never trusted for authorization).
| Operation | Rule |
|---|---|
| INSERT | Current member, path user_id = auth.uid(), allowed MIME/size, matching post row rules |
| SELECT (incl. list, download, createSignedUrl) | Author at any time; other current members only after the reveal instant, verified by joining `circle_members` and `daily_posts` |
| UPDATE | Author within replace rules (TBD D2) |
| DELETE | Author; service role for cleanup |
Required test: another member's direct Storage API call before reveal is denied for list, download and createSignedUrl.

## Lifecycle
- Deletion: delete post row and object, update manifests, run orphan cleanup. Retention TBD (D5).
- Leaving/removal: set `left_at`; access to new signed URLs stops immediately (D15 TBD).
- Account deletion cascade to profile, memberships, posts, objects, tokens (D13 TBD).
- Scheduled jobs (reveal/story generation, reminders) must be idempotent.
