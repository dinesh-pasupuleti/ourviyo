# Ourviyo: consolidated pre-beta manual testing checklist (all phases)

**Owner decision (2026-12-11):** the remaining comprehensive physical iPhone and Android testing is **deferred until all core development phases are implemented**, then run as one pre-beta pass. This file is the single list of what that pass must cover. It is updated at the end of every phase.

**Rules.** Nothing here is marked passed unless the owner ran it on a physical device and reported the result. "Owner-reported" means exactly that: the agent did not execute it. "Deferred" means not run, and not claimed. Automated suites (pgTAP, unit, API, Storage REST, E2E, concurrency) are recorded in `docs/PHASE2_TESTING.md` and the phase plans, not here.

**No real user other than the owner may be invited until every row marked "release gate" below is done** (plus the non-testing release gates at the end).

## 1. Status by phase

| Phase | Area | Platform | Status | Source |
|---|---|---|---|---|
| 2 | OTP sign-in, onboarding, time-zone picker, 18+ declaration, Home, Settings, corrected UI copy, sign-out confirmation | iPhone (Expo Go) | **Completed, owner-reported 2026-12-01** | `docs/PHASE2_TESTING.md` |
| 2 | OTP email delivery to the owner's address and additional providers | Email | **Completed, owner-reported 2026-12-01** | `docs/EMAIL_SETUP.md` |
| 2 | OTP-only hardening (password path closed) | iPhone + API | **Completed** (probe SAFE twice, API assertions, iPhone checks) | `docs/AUTH_PASSWORD_PATH.md` |
| 3 | The 10 functional areas: OTP sign-in, session restoration, circle creation, invitations, joining, member permissions, circle settings, ownership transfer, deletion flows (circle and account) | iPhone (Expo Go) | **Completed, owner-reported 2026-12-02** | `docs/PHASE2_TESTING.md`, `docs/PHASE3_IPHONE_TEST_PLAN.md` |
| 3 | Production deep link `ourviyo://join?code=...` (Expo Go cannot prove it) | Development or release build | **Deferred** | `docs/PHASE3_IPHONE_TEST_PLAN.md` step 14 |
| 4 | Spike case A: HEIC library photo to real WebP bytes, Lean sizes, orientation, no metadata, exact capture instant | iPhone (Expo Go) | **Completed, owner-verified 2026-12-02** (one sample) | `docs/PHASE4_IPHONE_SPIKE.md` |
| 4 | System camera and gallery selection open and return a photo | iPhone (Expo Go) | **Completed, owner-reported 2026-12-02** (under the superseded flexible-slot policy) | `docs/PHASE4_PLAN.md` 0.3 |
| 4 | Spike cases B to F: landscape, 48 MP or panorama, old photo, screenshot, camera, camera permission denied; native memory with large inputs | iPhone | **Deferred** | `docs/PHASE4_IPHONE_SPIKE.md` |
| 4 | Full section-policy checklist (S.1 to S.21 and sections 1 to 6): sections, boundaries, camera capture time, offline, replace, remove, delete, multi-circle, dark mode, Large Text, VoiceOver, app switcher, release-build absence of the dev spike screen | iPhone | **Deferred** (owner decision 2026-12-11) | `docs/PHASE4_IPHONE_TEST_PLAN.md` |
| 5 | Story playback, collage, fullscreen viewer, memories, reduced motion, frame-rate and memory budgets with 120 photos | iPhone and low-end Android | **Not built yet** (rows are added when Phase 5 is approved) | |
| 6 | Reminders, highlight-ready push, deep links from notifications | iPhone and Android | **Not built yet** | |

## 2. Deferred items to run in the pre-beta pass

### iPhone (physical device; a development build where Expo Go is not enough)
1. **Release gate.** `docs/PHASE4_IPHONE_TEST_PLAN.md` in full (section S first). It must be re-read against the then-current build, because later phases change Home and navigation.
2. Spike cases B to F (`docs/PHASE4_IPHONE_SPIKE.md`), including the 48 MP case without a crash.
3. VoiceOver pass over every screen built so far (labels, order, announcements of send results and errors); Large Text (largest accessibility size) with nothing clipped; dark and light mode switching while screens are open; Reduce Motion on.
4. App-switcher preview: record whether a photo is visible (open item; Phase 5 proposes a privacy cover on photo screens).
5. Sign-out leaves no photo on screen or in the image caches; the photo-library check that the app saves no copy with location data.
6. Production deep links (join links; later notification links) in a development or release build.
7. Release build: the Expo developer-menu gear and the dev-only Photo spike screen are absent.

### Android (no Android device has been used in any phase; nothing is claimed)
1. **Release gate.** Every iPhone item above, repeated on Android (a recent phone and, for Phase 5 performance, a low-end one).
2. Auth: OTP sign-in, session restore after the app is killed, secure storage chunking.
3. Photos: `getPendingResultAsync()` recovery after the system kills the activity during the camera or picker; a recovered camera result without a consistent timestamp is refused.
4. Permissions: the merged manifest has no `RECORD_AUDIO`, `READ_MEDIA_VIDEO`, `READ_MEDIA_AUDIO`, `READ_EXTERNAL_STORAGE` or `WRITE_EXTERNAL_STORAGE` (`android.blockedPermissions`, applies only to a development or release build, not Expo Go); library pick works on API 33+ and on an older API with no storage permission.
5. Temp-file cleanup: the cache sub-directory names used by the startup sweep (`ImageManipulator`, `ImagePicker`) are correct on Android.
6. WebP output bytes, sizes, orientation and metadata on a real Android camera photo.
7. Time-zone detection returning a non-IANA string such as `GMT+1`, and a zone change without restarting the app.
8. TalkBack pass; font scale; dark mode; back-button behaviour on every screen and sheet.

### Both platforms
- Two-account scenarios from Phase 3 and Phase 4 run once more on the final build (one phone per account is easiest).
- Offline and flaky-network behaviour for sign-in, joining, sending and (Phase 5) story loading.
- Battery and heat during a long session with the Today screen open (boundary timers) and, in Phase 5, repeated story playback.

## 3. Non-testing release gates (tracked here so nothing is lost; owned by Phase 7 unless stated)
D13 compliance (privacy policy, terms, report and block, retention including `auth.audit_log_entries` and `flow_state`), captcha and abuse limits, build-time check that no secret key is in `EXPO_PUBLIC_*`, the mandatory `pg_net` exposure review, production project, backups (database and a separate Storage export), distribution accounts, and the outstanding independent review items listed in `docs/PHASE4_PLAN.md` section 0.13.

## 4. How to record results
For each row: date, device and OS version, build type (Expo Go, development, release), who ran it, PASS or FAIL, and a note or screenshot for every failure. Record them in `docs/PHASE2_TESTING.md` under a "Pre-beta device pass" heading and update the status column above.
