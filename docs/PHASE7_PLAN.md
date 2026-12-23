# Phase 7 plan: hardening and beta distribution (APPROVED 2026-12-13)

Goal: a working, secure, polished beta for at most 12 testers. Notification activation in production, distribution to testers and any purchase each need a separate owner approval.

## Owner decisions (2026-12-13)
- Android first, tested on a physical device with a free EAS APK. Apple Developer membership is decided after Android testing succeeds. No Google Play account for now.
- Minimal privacy policy, terms, photo reporting and member blocking are approved.
- Migration to Supabase publishable and secret API keys is approved.
- A separate free-tier production Supabase project is approved.
- Weekly manual backups of database data and stored photos, with a tested restore.
- An independent security review is required before beta distribution.

## Cycles (commit and push at each boundary)
| Cycle | Work | Exit |
|---|---|---|
| 1 Functional MVP | API key migration, Firebase and FCM v1, Android APK, device verification (`docs/PRE_BETA_MANUAL_TESTING.md`), bug fixes | release-gate rows pass on an Android device |
| 2 Beta readiness | Privacy and terms, report and block, UI/UX and player polish, compatible dependency updates, performance check with 120 photos, independent security review (including `pg_net` exposure, captcha and sign-in rate limits, build-time secret check) | no open Critical or High |
| 3 Beta launch | Production project, migrations, functions, secrets, auth and SMTP, backup and restore rehearsal, final regression, APK and tester onboarding | restore proven; owner approves activation and distribution |

Out of scope: web, analytics, scale work beyond 12 users.

Risks: the Free project pauses after a week of inactivity; Android vendor battery limits can delay reminders; no physical-device behaviour has been verified on Android in any phase.

## Cycle 1 status (2026-12-13)
Done: Edge Functions use the new publishable and secret keys (all three redeployed; notification chain 5/5 and cleanup worker verified live; `sign-images` still needs a signed-in check, step 6); app and scripts read `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY` (legacy name as fallback); builds refuse a secret key in any `EXPO_PUBLIC_*`; `scripts/setup/android-build.sh`. Remaining: the checklist below, then bug fixes.

## Pre-beta review items (deferred to Cycle 2, owner 2026-12-13)
- Eight SDK 58 alignment updates reported by `expo-doctor` (`@expo/ui`, `expo`, `expo-file-system`, `expo-router`, `expo-secure-store`, `expo-status-bar`, `react-native` 0.88.1 to 0.88.2, `react-native-screens`).
- Three moderate `npm audit` findings (`minimatch` through `@expo/fingerprint`); never `npm audit fix --force`.
- EAS Update: `runtimeVersion` follows the app version, so bump the version for any native change before publishing an update (or switch to the `fingerprint` policy). No update may be published without owner approval.
- APK manifest (build 1.0.0 (1), commit `45386e9`): review `allowBackup=true` (confirm only the SecureStore exclusion is needed) and unused library permissions (biometric and fingerprint, launcher badges, install referrer).

Build note: the first preview build failed in `npm ci` because a global `legacy-peer-deps=true` wrote a lockfile without peer dependencies; the project `.npmrc` now pins the default.

## Owner checklist, Cycle 1 (in order)
Steps 1 to 4 are done: the preview APK built on 2026-12-13 (EAS build `47e09b76`, install page on expo.dev, expires 2026-12-27). Device results are pending.

Never paste a key or file content into chat.
1. **New client key.** <https://supabase.com/dashboard/project/_/settings/api-keys> (project `ourviyo-dev`): copy the **publishable** key. In `.env.local` add `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY=<it>` and delete the `..._ANON_KEY` line.
2. **Firebase** (free, Analytics off): <https://console.firebase.google.com> -> new project -> add an Android app with package `com.ourviyo.app` -> download `google-services.json` to `~/Downloads`.
3. **FCM v1 key:** <https://console.firebase.google.com/project/_/settings/serviceaccounts/adminsdk> -> Generate new private key. Upload it at <https://expo.dev> -> project `ourviyo` -> Credentials -> Android -> `com.ourviyo.app` (add the identifier if asked) -> FCM V1 service account key. Delete the downloaded key file.
4. **Build** (repository root; answer **yes** if asked to generate a keystore):
   ```sh
   bash scripts/setup/android-build.sh
   ```
5. **Install** the APK on your Android phone from the link or QR code the build prints (allow installing from that source).
6. **Signed-in backend check** with a **secret** key from the page in step 1 (hidden prompt):
   ```sh
   node --env-file=.env.local scripts/integration/photos-e2e.mjs
   ```
7. **On the phone** (note PASS or FAIL and a screenshot for failures; a second account can be another email of yours):
   - Sign in by email code, set name and time zone; kill the app and reopen (still signed in).
   - Create a circle; join it from the second account (code and `ourviyo://join` link).
   - Share a camera photo and a library photo; check orientation, replace one, delete one; try with the network off.
   - Settings: turn on notifications (system prompt appears only from "Turn on"); set and clear quiet hours.
   - Next morning after 6 AM: open the highlight, play it, open the collage and a photo, open Memories.
   - Large text, dark mode, Android back button on each screen; app switcher shows no photo; sign out.
8. **Push on the phone:** reminders need the kill switch ON in `ourviyo-dev`. Tell Claude when you are ready; it is turned on for a short, agreed window around a reminder time and then off.
9. **After 1 to 8 pass:** on the page in step 1, disable the legacy `anon` and `service_role` keys (reversible there), then tell Claude to re-verify.
