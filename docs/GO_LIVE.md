# Go live: the one checklist

Everything that still needs the owner, in order. Background and reasons are in `RELEASE.md`; this file is what to do.

**Feature freeze from 16 December 2026** until launch: only fixes for something that fails a check below.

Type passwords, keys and secrets only at hidden prompts or into the vendor's web form. In the project folder, once per terminal:
```sh
PROD="$(cat ~/OurviyoBackups/.prod-ref)"
```

**The production APK:** 1.2.0 (7), commit `2620714`, at `~/OurviyoBackups/releases/ourviyo-1.2.0-7.apk` ([EAS copy](https://expo.dev/artifacts/eas/oqS-XKSl0G3XqduTwk36en_MuavQ01RdBMYEiP5Z47Q.apk)), 156,521,036 bytes, sha256 `190efd3eda1fcbb774a2364a7b8e1ad6445cfeacb88aa744953a44711ef540a5`. Verified 16 December: production backend, real Turnstile configuration, open-registration disclosure, no privileged key, same signing certificate as the published 1.0.0 (2). **Do not rebuild it unless a test fails.** The release branch is also saved as `~/OurviyoBackups/releases/release-1.2.0-branch.bundle`.

## Part 1. Any time before launch day
- [ ] **1. Device tests.** `DEVICE_TESTING.md`: three checks, about 10 minutes. No overnight wait.
- [ ] **2. Read the privacy policy and terms that will go live:** `git show release/1.2.0:docs/PRIVACY.md` and `git show release/1.2.0:docs/TERMS.md`.
- [ ] **3. Production SMTP: nothing to do now.** Production has its own Brevo key, `ourviyo-prod` (active, last used 14 December). **Do not regenerate or replace it.** It is verified by the code sign-in in step 8.
- [ ] **4. Turnstile secret to hand.** Production uses the same `Ourviyo` widget as development (same hostname). The site key is already in the production build. Check that the secret key of that widget ([Cloudflare Turnstile](https://dash.cloudflare.com/?to=/:account/turnstile)) is in your password manager; you paste it in step 10. Nothing to create.

Notifications are not needed to launch: see "Turning notifications on" below.

## Part 2. Launch day
Start only when you have decided to launch. Do the steps in one sitting. **You** = your terminal or phone. **Claude** = say "go on" and Claude does it; that message is the approval for that step.

- [ ] **6. You: back up and pause.**
  ```sh
  # backup.py asks for: session pooler host (dashboard, Connect), database password, secret key
  # https://supabase.com/dashboard/project/_/settings/database  https://supabase.com/dashboard/project/_/settings/api-keys
  python3 -I scripts/ops/backup.py save "$PROD"
  python3 -I scripts/ops/admin.py "$PROD" pause registrations
  python3 -I scripts/ops/admin.py "$PROD" status
  ```
  Continue only if the backup printed `SAVED` and status shows registrations paused. **Pause before step 7:** migration 34 opens registration on a project that is not paused.
- [ ] **7. Claude (approval: production migrations):** dry run, which must list exactly migrations 34, 35 and 36; apply them; run `prod-verify.py`; confirm registrations are still paused.
- [ ] **8. You: smoke-test the production APK on your phone**, (the file above). **If your phone has the development app from the device tests, uninstall it first;** otherwise install over your current Ourviyo. Two checks: **authentication** (sign in with a code, which also verifies production SMTP. Only if the app says the code could not be sent **and** the production Auth log shows `535 Authentication failed`, create a new Brevo key and save it in [SMTP settings](https://supabase.com/dashboard/project/_/auth/smtp); any other failure is not a key problem, so tell Claude first) and **photo upload** (add one photo; keep it for step 13). CAPTCHA is still off on the server here, so a problem at this point affects nobody.
- [ ] **9. Claude (approval: publish the APK and website):** run `check-release-apk.py` on the file, create the GitHub release, merge `release/1.2.0`, and push. (`website/release.json` for 1.2.0 (7) is already committed on that branch, so the GitHub release must exist before the merge is pushed.) This puts the Turnstile disclosure online **before** CAPTCHA is switched on.
- [ ] **10. You: switch CAPTCHA on.** Older app versions cannot request a code after this; step 9 is where they update from.
  ```sh
  read -rs SUPABASE_AUTH_CAPTCHA_SECRET; export SUPABASE_AUTH_CAPTCHA_SECRET   # paste the secret, Enter
  python3 -I scripts/setup/prod-config.py "$PROD"          # only auth.captcha may say update/local_only; SMTP lines marked remote_only are expected and stay as they are
  python3 -I scripts/setup/prod-config.py "$PROD" --push
  unset SUPABASE_AUTH_CAPTCHA_SECRET
  ```
  Smoke test **CAPTCHA** on the phone: sign out, sign in with a code. The "Quick check" appears and the code arrives.
- [ ] **11. You: set the limit, then open.**
  ```sh
  python3 -I scripts/ops/admin.py "$PROD" limits max_accounts 25
  python3 -I scripts/ops/admin.py "$PROD" status           # confirmed of 25, 900 MB, 100 MB
  python3 -I scripts/ops/admin.py "$PROD" resume registrations
  ```
- [ ] **12. You: smoke test new account registration**: register one new address from a phone. If it works, invite people about 10 an hour (the project sends at most 30 emails an hour).
- [ ] **13. You, next morning after 8: smoke test story access.** Open the app and play the story made from the photo in step 8. Stories open at 8 by design, so this follows launch; if it does not appear, `admin.py "$PROD" pause registrations` and tell Claude.

## If something goes wrong
Mildest first. Stop at the first one that fixes it.

| Problem | Do this |
|---|---|
| Unwanted sign-ups, or anything you want time to look at | `admin.py "$PROD" pause registrations` |
| Photos misbehave | `admin.py "$PROD" pause uploads` |
| Everything misbehaves | `admin.py "$PROD" maintenance "Back soon"`; undo with `admin.py "$PROD" resume` |
| Every request fails, including yours | Dashboard SQL editor: `alter role authenticator reset pgrst.db_pre_request; notify pgrst, 'reload config';` |
| CAPTCHA blocks real people | Switch CAPTCHA off in [Attack Protection](https://supabase.com/dashboard/project/_/auth/protection) (production project). No new app needed |
| The new APK is bad | Revert the `website/release.json` commit and push: the page offers the previous file again. With CAPTCHA on, also do the row above, or the previous app cannot sign in |
| Open registration must be undone | Pause first. Run `supabase/rollback/20261217090000_open_registration_down.sql`, then the `migration repair` command in its header. Rehearsed on development 16 December |
| Data is lost or damaged | Restore the step 6 backup, below |

**Restoring the step 6 backup.** It was taken before migrations 34 to 36, so it fits the *old* schema. Create a new project, apply migrations only up to `20261216090000`, run `backup.py restore <folder> <new-ref>`, pause registrations, then apply 34 to 36. A backup taken after step 7 restores into a fully migrated project as usual. Accounts and photos deleted since a backup come back and must be deleted again.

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
