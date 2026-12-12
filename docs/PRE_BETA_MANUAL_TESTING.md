# Ourviyo: consolidated manual testing and review register (before any beta tester)

Single list of what has been verified by hand, what is **deferred**, and which reviews are still open. Owner approval (2026-12-04): the remaining comprehensive physical iPhone and Android testing is **deferred until all core development phases are implemented**. A deferred item is **not passed**; nothing below marked Deferred or Not tested may be described as verified.

## A. Manual testing completed by the owner (physical iPhone, Expo Go)
| Scope | When / policy | Result |
|---|---|---|
| Phase 2: sign-in by email code, session restore, sign-out, profile and time zone, theming | Phase 2 | Passed (owner-reported) |
| Phase 3: all 10 functional areas (OTP, session, circles, invitations, joining, member permissions, settings, ownership transfer, deletion) | Phase 3 | Passed (owner-reported) |
| Phase 4: system camera and gallery selection; HEIC to WebP spike (one 2268x4032 sample: WebP, 51.7 KB, correct orientation, no metadata, exact capture instant) | Phase 4 | Passed (one sample) |
| Phase 4: main photo functions under the **previous flexible-slot policy** | Before strict sections | Features looked good; dark-mode caption bug found (fixed since). **Does not verify strict sections or the fix** |

## B. Deferred (NOT tested; required before beta)
### B1. iPhone, Phase 4 under strict sections and camera rules
All of `docs/PHASE4_IPHONE_TEST_PLAN.md`: section S (S.1 to S.21, including S.18 to S.18c camera at a boundary and offline/clock-change refusal), sections 1 to 6, and in particular:
- dark-mode caption fix and appearance changes (S.3); Large Text; VoiceOver; reduced motion;
- whether the iPhone camera supplies a capture timestamp (and offset); behaviour when it does not;
- background and foreground across a boundary; multi-circle with different sections; the attempt cap (S.21);
- remaining spike cases: portrait and landscape, large 48 MP or panorama (memory), old photo and screenshot, camera denial and Settings;
- app switcher snapshot showing photos (no privacy overlay exists); signed images disappear after sign-out and account deletion.
### B2. Android (entirely untested on hardware; deferred since Phase 2)
All sign-in, circle and photo flows; picker result recovery after process death; camera EXIF without an offset tag; merged manifest permissions (blocked list) and a library pick on API 33+ and older; WebP output; TalkBack; low-end performance.
### B3. Phase 5 (when built)
Story playback, collage, memories, reveal timing; 120-photo performance on a low-end Android and an older iPhone (see the Phase 5 plan).
### B4. Phase 6 and 7 (when built)
Notifications, permissions, quiet hours, deep links; store builds, TestFlight and Play internal track.

## C. Automated verification (current, not a substitute for B)
Database 1182/1182 (live), mobile unit 282/282, concurrency 32/32, owner-run: Storage probe 86 passed / 0 failed / 1 skip, API 61/61, photos E2E **227 passed / 0 failed / 2 skips** (2026-12-04). Both mobile bundles compile.
**Documented skips (cannot be built within a run because a section lasts hours; covered by pgTAP, not by Storage REST):** (1) probe: an upload after a pending post expires; (2) E2E: `section_closed` for a replacement after the original section ended; (3) E2E: `remove_submission` after the section ended (and `delete_contribution` still working without reopening it).

## D. Open independent review items
| # | Item | Note |
|---|---|---|
| R1 | Camera: refusal when the device clock changes while the camera is open (added after the last re-check) | Tested, not re-reviewed |
| R2 | Same-id retry after an unknown begin; attempt-cap failure kind, message and screen (commit 9d58b54) | Tested, not re-reviewed |
| R3 | Owner-run harness changes since the last review (zone-less fixtures, shared log fetching, cache-proof verification) | Verified by the owner's passing runs; not separately reviewed |
**Proposed:** close R1 to R3 in the first Phase 5 review gate.

## E. Release gates still open (not testing, but required before beta)
D13 compliance deliverables (privacy policy, terms, reporting, blocking, retention including `auth.audit_log_entries` and flow-state after account deletion); abuse prevention and captcha; build-time secret-key check; Expo Go developer gear absent in release builds; `pg_net` exposure reassessment before real users; accepted leaked-password-protection advisor (paid feature; passwordless app); production project, backups and Storage export; app-switcher privacy overlay decision; direct physical-deletion proof (S3-level) is not available to us.
