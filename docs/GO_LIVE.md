# Go live: the one checklist

Everything that still needs the owner, in order. Background and reasons are in `RELEASE.md`; this file is what to do.

**Feature freeze from 16 December 2026** until launch: only fixes for something that fails a check below.

Type passwords, keys and secrets only at hidden prompts or into the vendor's web form. In the project folder, once per terminal:
```sh
PROD="$(cat ~/OurviyoBackups/.prod-ref)"
```

**Launched 16 December 2026.** Build 9 is published, the website serves it and public registration is open (25 confirmed accounts, notifications off). Remaining: step 9. The 1.0.0 (2) APK was withdrawn from GitHub Releases on 16 December (copy kept in `~/OurviyoBackups/releases/`).

**The Android production APK is ready: Ourviyo 1.2.0, build 9.** Built 16 December from `release/1.2.0` at `e292db6`. File: `~/OurviyoBackups/releases/ourviyo-1.2.0-9.apk`, 156,523,148 bytes, sha256 `0c0077731c710fd1e2849fafe268a8c6eddd3539c3b95ac8892fb82496feeb2c`.

Verified on that file: production backend and no development backend, real Turnstile key, no secrets, not debuggable, signed with the same key as the app already published (installs as an update), no password button on the login screen, and on-device photo screening runs and accepts an ordinary photo. Development device tests on build 8 all passed on 16 December and are not repeated.

**Never distribute 1.2.0 (7) or 1.1.0 (4):** photo uploads are broken in both.

## Launch, in order
Three approvals: **A** production deployment, **B** publication, **C** opening registration. **You** = your terminal or phone. **Claude** = Claude does it once you have given that approval.

### A. Production deployment (nothing public changes)
- [x] **1. You: back up and pause.** Done 16 December.
  ```sh
  # backup.py asks for: session pooler host (dashboard, Connect), database password, secret key
  # https://supabase.com/dashboard/project/_/settings/database  https://supabase.com/dashboard/project/_/settings/api-keys
  python3 -I scripts/ops/backup.py save "$PROD"
  python3 -I scripts/ops/admin.py "$PROD" pause registrations
  python3 -I scripts/ops/admin.py "$PROD" status
  ```
  Continue only if the backup printed `SAVED` and status shows registrations paused. **Pause before step 2:** migration 34 opens registration on a project that is not paused.
- [x] **2. Claude: migrations.** Done 16 December, verified with `prod-verify.py`. Dry run, which must list exactly migrations 34, 35 and 36; apply them; run `prod-verify.py`; confirm registrations are still paused and notifications still off.
- [x] **3. You: set the limit to 25 confirmed accounts.** Registrations stay paused.
  ```sh
  python3 -I scripts/ops/admin.py "$PROD" limits max_accounts 25
  python3 -I scripts/ops/admin.py "$PROD" status           # confirmed of 25, registrations paused
  ```
- [x] **4. You: switch CAPTCHA on.** The secret is the one of the existing `Ourviyo` widget in [Cloudflare Turnstile](https://dash.cloudflare.com/?to=/:account/turnstile). From now until step 6 the old 1.0.0 app cannot request a code; people already signed in are unaffected.
  ```sh
  read -rs SUPABASE_AUTH_CAPTCHA_SECRET; export SUPABASE_AUTH_CAPTCHA_SECRET   # paste the secret, Enter
  python3 -I scripts/setup/prod-config.py "$PROD"          # only auth.captcha may say update/local_only; SMTP lines marked remote_only are expected
  python3 -I scripts/setup/prod-config.py "$PROD" --push
  unset SUPABASE_AUTH_CAPTCHA_SECRET
  ```
- [x] **5. You: verify on your phone, before anything is published.** Uninstall the development app, install build 9, then:
  1. sign in with the email you already use on production. The "Quick check" appears (**CAPTCHA**) and the code arrives (**OTP**, which also proves the existing `ourviyo-prod` SMTP key);
  2. add one photo (**photo upload**). Keep it for step 9.

  If either fails, stop and tell Claude; nothing is public yet. Do not create a new Brevo key unless the production Auth log shows `535 Authentication failed`.

### B. Publication
- [x] **6. Claude:** create the GitHub release `android-v1.2.0-9` with the verified file; set `releaseDate` to the day of publication; merge `release/1.2.0` into `main` and push, which publishes the website, privacy policy and terms; then download the APK through the live website button and confirm its sha256, version, build and signature match the above.

### C. Open registration
- [x] **7. You: open.**
  ```sh
  python3 -I scripts/ops/admin.py "$PROD" resume registrations
  python3 -I scripts/ops/admin.py "$PROD" status
  ```
- [x] **8. You: register one new address** (passed 16 December, owner-reported) from the published app. If it works, invite people about 10 an hour (the project sends at most 30 emails an hour).
- [ ] **9. You, next morning after 8:** play the story made from the photo in step 5. If it does not appear, `admin.py "$PROD" pause registrations` and tell Claude.
- [x] **10. Claude, on your separate yes:** delete the old 1.0.0 APK from GitHub Releases. It stays downloadable by direct link otherwise, and it has no photo screening. Done last because until then it is the rollback file.

## If something goes wrong
Mildest first. Stop at the first one that fixes it.

| Problem | Do this |
|---|---|
| Unwanted sign-ups, or anything you want time to look at | `admin.py "$PROD" pause registrations` |
| Photos misbehave | `admin.py "$PROD" pause uploads` |
| Everything misbehaves | `admin.py "$PROD" maintenance "Back soon"`; undo with `admin.py "$PROD" resume` |
| Every request fails, including yours | Dashboard SQL editor: `alter role authenticator reset pgrst.db_pre_request; notify pgrst, 'reload config';` |
| CAPTCHA blocks real people | Switch CAPTCHA off in [Attack Protection](https://supabase.com/dashboard/project/_/auth/protection) (production project). No new app needed |
| The new APK is bad | Set `"published": false` in `website/release.json` and push: the page stops offering the download. Older APKs are not offered as a fallback (1.0.0 has no photo screening; 1.1.0 and 1.2.0 (7) cannot upload photos). Fix forward with a new build |
| Open registration must be undone | Pause first. Run `supabase/rollback/20261217090000_open_registration_down.sql`, then the `migration repair` command in its header. Rehearsed on development 16 December |
| Data is lost or damaged | Restore the step 1 backup, below |

**Restoring the step 1 backup.** It was taken before migrations 34 to 36, so it fits the *old* schema. Create a new project, apply migrations only up to `20261216090000`, run `backup.py restore <folder> <new-ref>`, pause registrations, then apply 34 to 36. A backup taken after step 2 restores into a fully migrated project as usual. Accounts and photos deleted since a backup come back and must be deleted again.

## Turning notifications on (separate decision, after launch is stable)
1. You: confirm `EXPO_ACCESS_TOKEN` exists in production's Edge Function secrets, and that the Android FCM V1 key is listed under the app's credentials on expo.dev.
2. Claude, after you approve: a reviewed migration containing only `update public.app_config set notifications_enabled = true where true;`, applied to development first for the device test, then production.
3. To stop them: the same migration with `false`.

`prod-verify.py` asserts that notifications are off; expect that one check to fail once they are deliberately on.

## After launch: give development its own Turnstile widget
Production and development currently share one widget and secret. Keep this widget for production, because its site key is compiled into the released app (moving production to a new widget would stop every installed app from signing in). After launch: create a second widget, move development to it, then rotate the secret of the original widget and push the new secret to production.

## iPhone, when Apple approves the enrolment
1. You: pay and finish enrolment (US$99 a year), accept the agreements in App Store Connect, create the app for `com.ourviyo.app`.
2. You: `npx eas-cli@latest build -p ios --profile production` from the release commit, signing in with Apple and accepting the certificate, profile and push key.
3. You: `npx eas-cli@latest submit -p ios --latest` (TestFlight only), then repeat `DEVICE_TESTING.md` on an iPhone.
4. You: `python3 -I scripts/ops/demo.py seed "$PROD"` for the reviewer's account.
5. Listing text, privacy answers, age rating and review notes are drafted in `RELEASE.md`. Submitting for review needs your separate approval.
