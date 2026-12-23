# Production rollout: comment replies and comment / reply notifications

Status: **executed on 2026-12-23** (all stages, owner-approved; the switch is on). Kept as the rollback reference; the stages below are what was done. Design: `docs/ARCHITECTURE.md` ("Comment replies and notifications").

Order matters: database first, then the Edge Function, then the apps, then (separately) the switch. Each stage is safe to stop at.

## Stage 0: preflight (read-only)
- `git status` clean on `main`; `npm run typecheck`, `npx expo lint --no-cache`, `node --test tests/*.test.ts` pass.
- pgTAP on **development** (owner runs `scripts/test-db.sh <file>`): `550`, `020`, `300`, `310`, `320`, `380`, `390`, `400`, `410`, `420`, `430`, `470`, `340`, `210`.
- Take the usual backup of production (`docs/RELEASE.md`, backups folder) and note the time.
- Dry run (done 2026-12-23, production unchanged): `supabase db push --remote=<prod> --dry-run` lists exactly two migrations, `20261226090000_comment_replies_and_notifications.sql` and `20261226100000_social_target_is_thread.sql`. Read-only preflight: 23 comments, one body check constraint and two claim/delivery kind constraints exist (the migration replaces them), notifications are enabled, 9 accounts opted in to push. The new column does not exist yet.

## Stage 1: production migrations
Apply: `supabase db push --remote=<prod> --yes` (after a fresh dry run shows the same two files). Additive; the old function signatures are unchanged, so the live apps keep working. The switch column defaults to false and both new preference columns default to false, so nothing changes for anyone.
Verify (read-only `db query`): `comment_notifications_enabled` is false; the 23 comments are unchanged and `parent_id`/`deleted_at` are null; new functions are `security definer`, owned by `postgres`, `search_path` empty; the function privilege audit (020 logic) holds: `public.add_photo_reply`, `list_photo_threads`, `list_comment_replies`, `social_notifications_available`, `set_social_notification_prefs` executable by `authenticated` only; `notify_claim_targets` by `service_role` only. Confirm the next scheduler tick row in `job_runs` is ok and capture reminders / highlight claims still happen (the tick note stays empty).
**Rollback:** only while the switch has never been on. Run `supabase/rollback/20261226100000_social_target_is_thread.sql`, then `supabase/rollback/20261226090000_comment_replies_and_notifications.sql` (reverse order, in one session by the owner). It deletes replies, tombstones, outbox rows, counters and the new preferences; every top-level comment and every existing setting is kept. If replies already exist and must be kept, do not roll back: turn the switch off instead (the code is harmless).

## Stage 2: Edge Function `send-notifications`
Deploy the function from the release commit (`supabase functions deploy send-notifications --remote=<prod> --use-api --yes`). It is backward compatible with the stage 1 database and with the old one: it only asks for social targets when a comment or reply claim exists, and none can exist while the switch is off. Verify: a tick runs, `notify_status()` heartbeat green, capture/highlight notifications still go out.
**Rollback:** redeploy the previous version (`git checkout edd1089 -- supabase/functions/send-notifications`, deploy, then restore the working tree). The previous function drops unknown kinds, which cannot exist with the switch off.

## Stage 3: apps (OTA and web), and the privacy policy
Release with the guarded tool, one at a time: `node scripts/release/run.mjs android` (OTA, production channel) then `node scripts/release/run.mjs pwa`. **They also carry commit `c5dc348`** (licenses page, corrected notices), which is not yet live, and the new settings/ask UI, which stays hidden while the server switch is off (`social_notifications_available` is false) and shows the new thread sheet immediately (top-level comments look as before; replies appear once people write them). The Android native channel `comments` is created from JavaScript, so no APK build is needed. The service worker version becomes 3.
Privacy policy: the updated text (dated 23 December 2026) is in the app and in `docs/PRIVACY.md`/`website/privacy.html`. **Pushing `website/` to `main` publishes it immediately**, so push that commit together with this stage, not before.
Verify on a real Android phone and an iPhone Home Screen app: open comments, post a reply, expand a thread, delete, report; existing comments still show; Settings has no social switches yet.
**Rollback:** OTA: publish the previous commit's bundle to the production channel (`edd1089` content) with the same guarded flow, or `eas update:rollback`/republish; web: redeploy the previous build recorded by `build-info.json` (`scripts/pwa/deploy.mjs` guards apply). The database stays as it is (additive). Privacy: revert `website/privacy.html` and push.

## Stage 4: enable the switch (separate approval)
Pre-checks: stages 1 to 3 verified for at least a day; two real test accounts (opted in to push) agree to the test.
Enable: `update public.app_config set comment_notifications_enabled = true;` (owner runs it in the SQL editor; not a migration). Nobody is notified until they choose a category: the Home card and Settings now appear and ask once.
Verify: account A turns comments on; account B comments on A's photo; A gets "New comment" 30 to 90 seconds later, tapping opens the photo and thread; B replying to A's comment notifies A as "New reply"; replying to somebody else's comment does not notify the photo owner; a block placed between them stops it; capture reminder and highlight notifications still arrive and their daily count (`notification_daily_counts`) is unaffected; `social_notification_counts` increments.
**Rollback (instant, no deploy):** `update public.app_config set comment_notifications_enabled = false;`. Queued items are never sent (the claim, due check and recheck all require the switch; items older than 12 hours are skipped). To pause everything including reminders there is the existing `notifications_enabled` kill switch (do not use it for this alone).

## Follow-up release: exact target (2026-12-23, usability fix)
Migration `20261226110000_notification_exact_target.sql` (rollback in `supabase/rollback/`), Edge Function, OTA and web. Order: migration, Edge Function (works with the old and the new database), apps. Rollback: the rollback script (restores the previous targets function and removes `locate_comment`; older apps never call it), redeploy the previous function, publish the previous bundle. Notifications sent before the release keep working (they open the thread).

## Not part of this rollout
No APK build, no new infrastructure, no new scheduled job and no paid service. The unresolved decisions in the PRD stay unresolved.
