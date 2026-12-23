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
| 5 | Story playback, collage, fullscreen viewer, memories, Home highlight cards, reduced motion, VoiceOver and TalkBack, privacy cover (player, collage, viewer, Home, Memories, My photos, add-photo), keep-awake, frame-rate and memory budgets with 120 photos | iPhone and low-end Android | **Engineering complete 2026-12-12 (all owner-run suites passed); every device check DEFERRED, not run** (owner decision P5-D15); list in section 2 below | `docs/PHASE5_PLAN.md` 13.8, `docs/STORY_DESIGN.md` |
| 6 | Reminders, highlight-ready push, deep links from notifications, notification permission flow, push-token lifecycle, quiet hours | iPhone and Android (a development build, not Expo Go) | **Engineering closed 2026-12-13 (owner chain E2E 51/0); NOT device-tested (Android in Phase 7 cycle 1; iPhone after the Apple decision)** | `docs/PHASE6_PLAN.md`, `docs/PHASE6_SETUP.md` |

## 2. Deferred items to run in the pre-beta pass

### iPhone (physical device; a development build where Expo Go is not enough)
1. **Release gate.** `docs/PHASE4_IPHONE_TEST_PLAN.md` in full (section S first). It must be re-read against the then-current build, because later phases change Home and navigation.
2. Spike cases B to F (`docs/PHASE4_IPHONE_SPIKE.md`), including the 48 MP case without a crash.
3. VoiceOver pass over every screen built so far (labels, order, announcements of send results and errors); Large Text (largest accessibility size) with nothing clipped; dark and light mode switching while screens are open; Reduce Motion on.
4. App-switcher preview: with the privacy cover built (player, collage, viewer, Home, Memories, My photos, add-photo), open the app switcher on each of those screens and record whether any photo is visible in the snapshot, on iPhone and on Android (the Android recents thumbnail is the likely weak spot).
5. Sign-out leaves no photo on screen or in the image caches; the photo-library check that the app saves no copy with location data.
6. Production deep links (join links; later notification links) in a development or release build.
6b. **Phase 5 caching check**: after playing stories, inspect the app's cache directories in a development build and confirm no photo bytes were written to disk (memory-only caching, P5-D7); confirm the player pauses and covers on app switch; confirm Android's recents thumbnail does not show a photo.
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

### Phase 5 highlights (iPhone and Android; nothing below has been run on a device)
1. **Playback look and feel**: the cinematic player at 1, 4, 12, 48 and 120 photos (use a synthetic circle): chapter cards (dawn, sun, afterglow, ring), scene variety (no repeated move), staggered tiles, name chips and captions, no blank tile, no cropped single photo, pacing against the bands in `docs/PRD.md` D7.
2. **Controls**: tap left third (previous) and right two thirds (next), press-and-hold 280 ms pauses, pause/play button, close, end card (Replay, Browse photos, Close). **Known deviation to review:** swipe-down-to-close and chrome auto-hide are not implemented (a Close button and Android back remain).
3. **Reduced motion and screen readers**: with Reduce Motion on, the player starts paused in manual mode, shows cuts or 120 ms fades, no push or stagger; with VoiceOver or TalkBack on it starts paused, each step announces ("Morning: photos by Asha and Ben"), increment and decrement move next and previous.
4. **Light and dark system themes**: the player is always dark; the collage, viewer, memories and Home cards follow the system theme; Large Text in all of them.
5. **Performance and memory (the P5-D15 budgets are NOT yet measured)**: frame rate in transitions and tile entries with the 120-photo story on a low-end Android and an older iPhone; memory while playing and after replay; no growth after repeated plays; the Android `decodeFormat: 'rgb'` fallback if memory is tight; thermal behaviour in a long session.
6. **Image loading**: thumbnails appear first, display images crossfade in; leaving mid-story stops downloads; flaky network shows "Loading", then the stall state with Retry after 10 s; airplane mode mid-story.
7. **Privacy**: the app-switcher cover appears on the player, collage and viewer (iOS snapshot timing is best effort); after sign-out no photo remains in any cache; a deleted photo disappears on the next refresh and playback does not continue with it.
8. **Keep awake**: the screen stays on only while playing in the foreground and is released on pause, backgrounding, end and close (check with a short auto-lock setting).
9. **Revision during playback**: delete a photo from another phone while a story plays; the player resumes or falls back to the collage with the Updating banner.
10. **Home and memories**: "arrives at 6:00 AM" in the viewer's own time zone, flipping to ready at the reveal without reopening; the New pill for 24 hours; empty days show nothing; the archive's month headers, circle filter, Jump to month, paging.
11. **Reveal timing across zones**: two members in different zones open the highlight together at the circle-wide 6 AM (each sees it in their own time zone); travel and DST days.

### Both platforms
- Two-account scenarios from Phase 3 and Phase 4 run once more on the final build (one phone per account is easiest).
- Offline and flaky-network behaviour for sign-in, joining, sending and (Phase 5) story loading.
- Battery and heat during a long session with the Today screen open (boundary timers) and, in Phase 5, repeated story playback.

## 3. Non-testing release gates (tracked here so nothing is lost; owned by Phase 7 unless stated)
**MANDATORY pre-beta task (owner, 2026-12-12): migrate from the legacy API keys to the publishable and secret API keys.** The Supabase dashboard states the legacy `anon` and `service_role` keys will be retired in early 2027. Not done now. When done: the app's `EXPO_PUBLIC_*` variable and `.env.example` naming, the Edge Functions' key usage (`sign-images`, `cleanup-storage`), every owner-run script that prompts for the privileged key (`story-e2e.mjs`, `photos-e2e.mjs`, `storage-probe.mjs`, `run.mjs`: their preflights already accept a non-JWT key), the Auth-hook and webhook settings, the build-time check that no secret key reaches `EXPO_PUBLIC_*`, the key-rotation runbook, and a full regression afterwards (all owner-run suites). Plan it for Phase 7 and finish it before any real tester is invited. **Status 2026-12-13:** code and functions migrated (Phase 7 cycle 1); the legacy keys are not yet disabled (checklist step 9 in `docs/PHASE7_PLAN.md`).
D13 compliance (privacy policy, terms, report and block, retention including `auth.audit_log_entries` and `flow_state`), captcha and abuse limits, build-time check that no secret key is in `EXPO_PUBLIC_*`, the mandatory `pg_net` exposure review, production project, backups (database and a separate Storage export), distribution accounts, and the outstanding independent review items listed in `docs/PHASE4_PLAN.md` section 0.13.

## 4. How to record results
For each row: date, device and OS version, build type (Expo Go, development, release), who ran it, PASS or FAIL, and a note or screenshot for every failure. Record them in `docs/PHASE2_TESTING.md` under a "Pre-beta device pass" heading and update the status column above.


## Phase 6 device checklist (pre-beta; none of this has been run on a device)
Android (preview APK, after `docs/PHASE6_SETUP.md`), then iPhone in Phase 7:
- A cold-start tap on a reminder and on a highlight, signed in and signed out; confirm one navigation only (the launch response may be reported by both the launch lookup and the listener).
- A warm tap while on onboarding or the retry screen (it should wait, then open).
- A notification for account A tapped while account B is signed in: ignored.
- No banner, sound or badge while the app is open; the visible list refreshes.
- Android 13 and newer: the system prompt appears only from "Turn on" (Home card or Settings); both channels exist in system settings with private lock-screen content; denied twice leads to "Open phone settings". Android 12 and older: OS permission is auto-granted; confirm the Home ask card still appears after the first share, nothing is delivered before "Turn on", and delivery starts after it.
- Sign out online: no further delivery. Sign out in airplane mode, then sign in as another account: the device token moves, the first account stops receiving.
- Account deletion request stops delivery at once.
- Quiet hours: a reminder inside the window is not delivered afterwards (no backlog); a highlight arrives when the window ends.
- Android Expo Go: no error or warning; Settings shows "not available here".
- `getExpoPushTokenAsync` works with the committed project id in the preview APK; the `GOOGLE_SERVICES_JSON` file secret is picked up; EAS selects the `preview` environment.
- Doze and battery optimisation on a vendor phone: reminder delivery near the end of a section.
- iPhone (Phase 7): SecureStore access options, APNs credentials, permission flow, foreground behaviour.
