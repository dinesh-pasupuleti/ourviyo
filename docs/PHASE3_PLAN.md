# Ourviyo: Phase 3 plan, friend circles, invitations, membership and circle settings (PROPOSAL, NOT APPROVED, nothing implemented; revised 2026-12-01)

Written 2026-12-01. Product decisions (D8 circle rules, D9 invitations, D15, D17) are unchanged; **[Default]** and **[Needs decision]** items are called out. No photo upload, story player or notifications here (Phases 4 to 6).

## 1. What already exists (Phase 1C backend, deployed and tested)
RPCs: `create_circle(name, photo_limit?)`, `create_invite(circle, ttl_hours=168, max_uses=10)` (returns the 20-character code once; only its hash is stored), `revoke_invite`, `redeem_invite(code)` (returns a status: `ok`, `invalid`, `rate_limited`, `already_member`, `circle_full`, `circle_limit`), `leave_circle`, `remove_member`, `transfer_ownership`, `set_photo_limit` (takes effect from the next unfrozen date; returns that date), `cancel_pending_limit`, `delete_circle(circle, confirm_name)`, `request_account_deletion`. Readable by members through RLS: `circles`, `circle_memberships` (current members' rows plus your own history), `circle_photo_limits` (including a pending change), `circle_invites` (owner only, no hash). Caps: 20 members per circle, 5 circles per user, limits 1, 4 or 6. Concurrency, races and authorization are covered by 449 database assertions and 11 concurrency scenarios.

## 2. Backend gaps found (migration 9, needs your approval; same rehearsal and review workflow as before)
1. **Member names.** Profiles are self-only by design, so members cannot see each other's names. Add `get_circle_members(circle)`: security definer in `private`, caller from `auth.uid()`, current members only, returns `user_id, display_name, avatar_path, role, joined_at` (never email, time zone or deletion state). **[Needs decision: members see each other's names inside a circle; this is required for any circle UI and consistent with D15 attribution.]**
2. **Rename circle.** No RPC exists: add `rename_circle(circle, name)` (owner only, 1 to 60 characters, same name rules as display names, locks user then circle).
3. **Onboarding gate (accepted risk from Phase 2).** `create_circle` and `redeem_invite` must require `profiles.onboarded_at is not null` (the 18+ declaration), enforced in the database. Existing tests create circles for un-onboarded fixtures, so their fixtures get an onboarding step; no assertion is weakened.
4. Nothing else is needed on the server: lists and counts come from the existing tables; photo limit and pending change from `circle_photo_limits`.

## 3. Screens and flows (First Light, existing components)
Navigation stays a Stack for now; the tab bar arrives in Phase 4 with the camera.
1. **Home = My circles.** List of circle cards (name, member count, your role, photo limit); empty state keeps the current explanation with two buttons: **Create a circle** and **Join with a code**. No fake data.
2. **Create circle.** Name (1 to 60), photo limit chooser (1, 4 or 6, default 4) with one-line explanation; on success go to the circle. Friendly message at 5 circles ("You're in 5 circles, the maximum").
3. **Join with a code.** Code field with grouping (`XXXXX-XXXXX-XXXXX-XXXXX`), paste friendly, forgiving of case and separators (server normalizes). One generic failure message for any dead code (never reveals whether a code existed), rate-limit message with the retry time, and clear messages for full circle (20), your circle cap (5) and already a member. A failed attempt count is shown only when close to the lockout.
4. **Circle detail.** Members with initials avatars and role (owner marked), your own state, owner actions. Reaches the invite sheet and circle settings.
5. **Invite sheet (owner).** Choose how long it works (1 day, 7 days **[Default]**, 30 days) and how many people may use it (1, 5, 10 **[Default]**), create, and show the code **once** with Share (the system share sheet; includes Copy, so no clipboard package is needed). Below it: active invites (created, expiry, used of max, revoked state) with Revoke. Wording explains that anyone with the code can join until it expires or is used up.
6. **Member management.** Owner: remove a member (confirmation; wording explains they keep their own past photos until they delete them, but lose access to everyone else's, per D15/D17). Any member: leave circle (confirmation; owner must transfer first, with a clear message). Owner: transfer ownership (pick a current member, type-to-confirm or two-step confirmation).
7. **Circle settings (owner).** Rename; photo limit with the exact effective date shown ("applies from Tue 3 Dec; days already started keep their limit") and Cancel pending change; **Delete circle** with typing the exact circle name (access ends immediately for everyone; removal runs in the background).
8. **Account deletion entry** in Settings calls `request_account_deletion`; if you own circles the app explains you must transfer or delete them first. **[Needs decision: ship the entry now or hold it until the D13 privacy and deletion wording is final (Phase 7 gate).]**
9. **Joining by link.** Deep link `ourviyo://join?code=...` opens Join with the code pre-filled (never auto-redeems). Custom-scheme links are not tappable in many chat apps, so the primary path remains copy and paste; real tappable links need a domain (Phase 7).

## 4. Architecture
`src/features/circles/` with `api.ts` (the only Supabase calls), `types.ts` (from the generated types), `errors.ts` (RPC error and status mapping), pure helpers (code formatting and normalization, status mapping, invite option tables, limit-effective-date text) with unit tests, hooks, and components. Routes stay thin under `src/app/(app)/circles/`. No new dependencies are planned (Share is core React Native; deep links use `expo-linking`, already installed). Data loading with small hooks and explicit refresh after each mutation; no caching library.

## 5. Testing
- **SQL (pgTAP):** migration 9 (member list authorization and column set, rename rules, onboarding gate on both entry points, former members and strangers see nothing); the full existing suite must stay green.
- **AUTO (Node):** code formatting and normalization, redemption status mapping, invite option and date text, limit effective-date wording, error mapping.
- **API (owner-run script, extended):** two real users create, invite, redeem, list members (names visible only to members), rename, change and cancel a limit, remove, leave, transfer, delete; a stranger and a removed member see nothing; invite rate limit; cap messages.
- **Concurrency:** existing scenarios re-run after migration 9.
- **DEVICE:** iOS and Android checklist (empty state, create, join with a pasted code, share sheet, every confirmation dialog, offline, dark mode, large text, screen readers).

## 6. Sequence and effort (about 8 to 10 working days)
| Step | Work | Days |
|---|---|---|
| 3.0 | Your decisions (section 7) | owner |
| 3.1 | Migration 9 with tests-first rehearsal, security review, deploy, types | 1.5 |
| 3.2 | Circles data layer, helpers, unit tests | 1.5 |
| 3.3 | My circles, Create, Join (and deep link) | 1.5 |
| 3.4 | Circle detail, members, invite sheet | 2 |
| 3.5 | Settings: rename, photo limit, delete; leave, remove, transfer | 1.5 |
| 3.6 | Integration script extension, device testing, docs, review, commit | 1.5 |

## 7. Decisions needed from you
1. Members see each other's display names inside a circle (needed; confirm).
2. Invite defaults: 7 days and 10 uses, and the option lists (1, 7, 30 days; 1, 5, 10 uses).
3. Owner powers: confirm the owner can remove members and transfer ownership with no consent step from the new owner (current backend behaviour); and that a removed member may rejoin with a new invite.
4. Whether to ship the account-deletion entry now or hold it for D13.
5. Wording tone for destructive actions (leave, remove, transfer, delete).
6. Approve migration 9 (member list, rename, onboarding gate).

## 8. Acceptance criteria
A new member can create a circle, share an invite, and a second real account can join it with the code; both see the member list with names; the owner can rename, change and cancel the photo limit (with the correct effective date), remove a member, transfer ownership; a member can leave; the owner can delete the circle with name confirmation; strangers, removed and former members see nothing; every failure has a clear message with no account or code enumeration; un-onboarded accounts cannot create or join (database-enforced); all database tests (existing plus migration 9), concurrency scenarios, unit tests, lint and typecheck pass; owner-run API integration passes with synthetic accounts cleaned up; iOS and Android device checklists executed and recorded honestly; documentation updated; clean pushed tree.

## 9. Deferred
Photos, camera, upload and story player (Phases 4 and 5); push notifications and reminders (6); circle avatars or covers, activity feeds, notification of joins, tappable universal invite links, captcha and abuse limits, legal documents and store requirements (7).

## 10. The six decisions, with recommendations
1. **Members see each other's display names inside a circle.** *Recommend: yes.* It is required for any circle UI and matches D15 attribution. Exposure is limited to current members of that circle and to `user_id`, `display_name`, `avatar_path`, `role`, `joined_at`: never email, time zone, onboarding or deletion state. A removed or former member loses the list immediately.
2. **Invite defaults.** *Recommend: 7 days and 10 uses as defaults, with choices of 1, 7 or 30 days and 1, 5 or 10 uses.* Short-lived, small-use invites limit leakage of a shared code; the backend already bounds ttl (1 to 720 hours) and uses (1 to 20) and rate-limits redemption (5 failures per 10 minutes per user). The code is shown once and only its hash is stored.
3. **Owner powers.** *Recommend: keep the current backend behaviour:* the owner can remove members and transfer ownership immediately to a current member, with strong confirmation dialogs and clear wording; a removed member can rejoin only with a newer invite (the database already refuses an invite issued before their removal). Consent-based transfer adds a pending state and notification (Phase 6) for little beta value.
4. **Account-deletion entry.** *Recommend: hold the screen until D13 wording is final (Phase 7), but ship the plumbing check now:* Settings shows a non-actionable explanation that deletion will be available before the beta opens to others, and the owner can already be deleted by the operator procedure. Backend workers are tested and ready.
5. **Wording for destructive actions.** *Recommend:* plain, calm, specific consequences. Leave: "You'll stop seeing this circle's days. Photos you shared stay until you delete them." Remove: "<Name> will lose access to this circle's photos. Photos they shared stay unless they delete them." Transfer: "<Name> becomes the owner. You become a member." Delete: "This circle and its photos will be removed for everyone. This can't be undone. Type the circle's name to confirm." I will draft all strings for your review before implementing.
6. **Migration 9 approval.** *Recommend: approve the scope in section 11.*

## 11. Migration 9 scope (all items follow the per-migration workflow: tests first, rollback-only rehearsal, independent security review, dry run, apply to `ourviyo-dev` only, regenerate types, full regression)
1. `private.get_circle_members` and public wrapper `get_circle_members(circle)`: definer, `auth.uid()` only, current members only, fixed column set, locks nothing (read-only).
2. `rename_circle(circle, name)`: owner only, name rules like display names (1 to 60, no control or bidirectional-override characters), lock order user then circle, refuses a deleted circle.
3. **Onboarding gate:** `create_circle` and `redeem_invite` require `profiles.onboarded_at is not null` (existing fixtures gain an onboarding step; no assertion weakened). Closes the accepted Phase 2 gap (the 18+ declaration becomes database-enforced for circle entry).
4. **Password hardening (security, see `docs/AUTH_PASSWORD_PATH.md`):** a `BEFORE INSERT OR UPDATE OF encrypted_password` trigger on `auth.users` that blanks passwords, so password credentials cannot exist and pre-hijacking is impossible. **This is the mandatory gate before anyone but the owner is invited, so it should be deployed first, as its own early step (3.1a), before the UI work.** The owner-run integration script switches to password-free sessions (magic-link code via admin `generateLink` and `verifyOtp`) and is re-run.
5. Allow-list additions in the 020 audit for the new functions only; no change to existing grants.

## 12. Security requirements for Phase 3
Caller identity only from `auth.uid()`; no client-supplied user for authorization (target ids only after an owner check); every new function: owner `postgres`, empty `search_path`, PUBLIC and `anon` revoked, explicit grant to `authenticated`, lock timeouts; no table writes by clients; no enumeration (a dead invite code gives one generic answer, existing behaviour preserved in the UI); member list never leaks to strangers, removed or former members; invite codes never logged, shown once, never stored on the device beyond the screen; share text contains only the code and app name; confirmations for every destructive action; deep link `ourviyo://join?code=` pre-fills only and never auto-redeems; error messages contain no emails or codes; all existing 449 database assertions, 11 concurrency scenarios, 41 unit tests and the integration script stay green; an independent `security-reviewer` pass on migration 9 and on the circle API layer before deployment.

## 13. Revised implementation sequence (about 9 to 11 working days)
| Step | Work | Days |
|---|---|---|
| 3.0 | Your decisions and approval of this plan | owner |
| 3.1a | **Password hardening trigger** (tests, rehearsal, review, deploy) plus password-free integration script; owner runs the probe/verification; this unlocks inviting others | 1 |
| 3.1b | Migration 9 remainder: member list, rename, onboarding gate; deploy; types | 1.5 |
| 3.2 | Circles data layer, pure helpers, unit tests | 1.5 |
| 3.3 | My circles, Create, Join (and deep link) | 1.5 |
| 3.4 | Circle detail, members, invite sheet | 2 |
| 3.5 | Settings: rename, photo limit, delete; leave, remove, transfer | 1.5 |
| 3.6 | Integration script extension, iOS device checklist, docs, review, commit | 1.5 |
Android device testing stays a deferred pre-beta release gate (owner decision 2026-12-01).

## 14. Approved decisions and expanded scope (owner authorization 2026-12-02; supersedes sections 7, 10 and 11 where they differ)
- **Visibility:** current members see display name, avatar path (no upload feature), role and join date of the current period only; never email, time zone, preferences or auth data.
- **Invitations:** defaults 7 days and 10 uses; options 1, 7, 30 days and 1, 5, 10 uses; codes and shareable links (deep link only prefills, never redeems; Expo Go link behaviour is not claimed; manual code entry is the working fallback); secrets shown once, never logged or persisted.
- **Ownership transfer requires recipient acceptance** (request, accept, decline, cancel; owner stays responsible until acceptance). **Proposed expiry: 7 days** (matches the invitation default; short enough that stale requests cannot linger, long enough for a friend to open the app; a bounded value is required so abandoned requests cannot block a circle). In-app discovery only, no push. The existing immediate `transfer_ownership` RPC must not remain a consent bypass: **revoke its client grant (keep the private implementation for the acceptance step)** in the migration that adds the lifecycle.
- **Account deletion is built now** (not a placeholder): explanation, owner prerequisite (a pending transfer does not count; the user can transfer or delete circles), explicit confirmation, request, session revocation, retryable idempotent workers, honest status. Review finding: `request_account_deletion` and the workers exist and are tested, but **nothing executes `private.process_deletion_jobs` automatically** (the tick is deliberately unscheduled), and **no worker removes Storage objects** (the cleanup queue has no consumer). Therefore the stage must schedule the tick (a reviewed migration using `cron.schedule`, plus a verified self-expiring probe) and must record that Storage-object removal needs the Phase 4 Edge Function worker before any upload ships (no objects can exist yet, so nothing is left behind today). Completion is reported only after the Auth user is actually removed. Auth-account removal runs inside the database worker (`delete from auth.users`, already tested), so no privileged key reaches the app. Recent-authentication: the session was created by a code within the access-token lifetime check or the request is refused until a fresh code is verified (design in the stage review).
- **Destructive actions:** confirmation for leaving, removing, revoking an invitation, transferring, accepting ownership, deleting a circle and deleting an account; permanent deletions are visually distinct; no typed confirmation unless the security or UX review requires it (the earlier proposal to type the circle name is replaced by a two-step confirmation; the existing backend still requires the name, which the app supplies after confirmation, to prevent accidental API use).
- **Limits unchanged:** 20 members including the owner, 5 circles per user, photo limits 1, 4, 6 (default 4), changes effective from the next unfrozen date.

### Migration split (each independently tested first, rehearsed, security-reviewed, dry-run verified, applied to `ourviyo-dev` only)
| # | Content | Status |
|---|---|---|
| 9 | OTP-only hook function (Stage 3A) | **deployed 2026-12-02**; hook enablement awaiting approval |
| 10 | `get_circle_members`, `rename_circle`, onboarding and 18+ gate on `create_circle` and `redeem_invite` | next |
| 11 | Ownership-transfer lifecycle: `ownership_transfer_requests` table (RLS, partial unique index for one active request per circle, 7-day expiry, status), request, accept, decline, cancel RPCs, invalidation on removal, leave, circle or account deletion, revoke client grant on immediate transfer | planned |
| 12 | Account-deletion support: scheduled worker tick, status read RPC, recent-authentication check, completion reporting | planned |

### Order of work
3A hook (done; approval needed to enable) -> 3B migrations 10 to 12 with tests -> 3C data layer -> 3D to 3G screens -> integration scripts, iPhone multi-account test plan -> final report. Android stays a deferred pre-beta gate; Android bundle compilation continues.

## 15. Backend status (2026-12-02): migrations 9 to 12 DEPLOYED to ourviyo-dev; hook ENABLED
- **Migration 9** OTP-only hook function (live) and the hook is **enabled** (2 config entries; diff clean). Live verification by the owner is still pending: password probe, an iPhone code sign-in with restart, and `run.mjs` (`docs/AUTH_PASSWORD_PATH.md`). No external tester until they pass.
- **Migration 10** member list (no enumeration, deleting members hidden in the function and the table policy), owner-only rename, onboarding/18+ gate on `create_circle` and `redeem_invite`, stronger name rules (profiles and circles). **Migration 11** ownership transfer with recipient acceptance (7-day expiry, invalidation triggers, immediate transfer dropped). **Migration 12** account deletion: fail-closed recent authentication (session younger than 15 minutes), owner prerequisite (a pending transfer does not count; `circles.owner_id` also checked), status RPC, worker removes owned soft-deleted circles before the Auth user, the per-minute tick is scheduled (first run verified), a stuck job turns the heartbeat red, RLS helpers refuse a still-valid token of an account being deleted, resolved transfer requests pruned after 30 days.
- **Independent security reviews:** migrations 10 and 11 (no blockers; recipient-onboarding fix applied, plus the review notes: deleting members hidden from the table policy, stronger name rule, existing data checked, no re-freeze needed because freezing never reads the owner role) and migration 12 with the migration-10 fixes (no blockers; three should-fix items applied: still-valid tokens lose read access, scheduler lock and statement timeouts, owner check reads `circles.owner_id`; canonical session-id pattern).
- **Tests:** database **633 of 633** live (604 combined + 29 test 010), advisors unchanged (the documented leaked-password warning only). Rehearsal history: the earlier 561 predated the corrections and is superseded by the final 604.
- **Recorded limitations:** deleting from SQL skips GoTrue's admin delete, so `auth.audit_log_entries` (email, IP) and `auth.flow_state` may retain rows after account deletion (retention to be documented and, if required by D13, handled with the Admin API); avatar objects (`profiles.avatar_path`) must be covered by the Phase 4 Storage cleanup consumer; the cleanup queue has no consumer until Phase 4 (no photo objects can exist yet).
- **Still to do in this phase:** the mobile screens and data layer for circles, invitations, settings, transfer and account deletion; integration-script and concurrency extensions; the iPhone multi-account test plan; final report.

