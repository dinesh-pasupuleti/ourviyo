# Go live: the one checklist

Everything that still needs the owner, in order. Background and reasons are in `RELEASE.md`; this file is what to do.

**Feature freeze from 16 December 2026** until launch: only fixes for something that fails a check below.

Type passwords, keys and secrets only at hidden prompts or into the vendor's web form. In the project folder, once per terminal:
```sh
PROD="$(cat ~/OurviyoBackups/.prod-ref)"
```

## Part 1. Any time before launch day
- [ ] **1. Device tests.** `DEVICE_TESTING.md`: about 35 minutes, plus a look the next morning after 8.
- [ ] **2. Read the privacy policy and terms that will go live:** `git show release/1.2.0:docs/PRIVACY.md` and `git show release/1.2.0:docs/TERMS.md`.
- [ ] **3. Production SMTP.** Supabase dashboard, **production** project, Authentication, Emails, SMTP Settings. Host `smtp-relay.brevo.com`, port `587` and the login are already there. Paste a working Brevo SMTP key as the password (the one that fixed development, or a new one) and save. It is proved by the sign-in in step 8.
- [ ] **4. Turnstile secret to hand.** Production uses the same `Ourviyo` widget as development (same hostname). The site key is already in the production build. Check that the widget's secret key is in your password manager; you paste it in step 10. Nothing to create.
- [ ] **5. Notifications (optional, not needed to launch).** Production already has the function, its URL and the scheduler. It lacks only your approval and, if not set yet, the secret: dashboard, production, Edge Functions, Secrets, `EXPO_ACCESS_TOKEN` (an Expo access token). See "Turning notifications on" below.

## Part 2. Launch day
Start only when you have decided to launch. Do the steps in one sitting. **You** = your terminal or phone. **Claude** = say "go on" and Claude does it; that message is the approval for that step.

- [ ] **6. You: back up and pause.**
  ```sh
  python3 -I scripts/ops/backup.py save "$PROD"
  python3 -I scripts/ops/admin.py "$PROD" pause registrations
  python3 -I scripts/ops/admin.py "$PROD" status
  ```
  Continue only if the backup printed `SAVED` and status shows registrations paused. **Pause before step 7:** migration 34 opens registration on a project that is not paused.
- [ ] **7. Claude (approval: production migrations):** dry run, which must list exactly migrations 34, 35 and 36; apply them; run `prod-verify.py`; confirm registrations are still paused.
- [ ] **8. You: smoke-test the production APK on your phone**, installed over your current Ourviyo. Sign in with a code (this proves step 3) and add one photo. CAPTCHA is still off on the server here, so a problem at this point affects nobody.
- [ ] **9. Claude (approval: publish the APK and website):** run `check-release-apk.py` on the file, create the GitHub release, merge `release/1.2.0`, point `website/release.json` at the file and push. This puts the Turnstile disclosure online **before** CAPTCHA is switched on.
- [ ] **10. You: switch CAPTCHA on.** Older app versions cannot request a code after this; step 9 is where they update from.
  ```sh
  read -rs SUPABASE_AUTH_CAPTCHA_SECRET; export SUPABASE_AUTH_CAPTCHA_SECRET   # paste the secret, Enter
  python3 -I scripts/setup/prod-config.py "$PROD"          # the only changes must be under auth.captcha
  python3 -I scripts/setup/prod-config.py "$PROD" --push
  unset SUPABASE_AUTH_CAPTCHA_SECRET
  ```
  Then on the phone: sign out, sign in with a code. The "Quick check" appears and the code arrives.
- [ ] **11. You: set the limit, then open.**
  ```sh
  python3 -I scripts/ops/admin.py "$PROD" limits max_accounts 25
  python3 -I scripts/ops/admin.py "$PROD" status           # confirmed of 25, 900 MB, 100 MB
  python3 -I scripts/ops/admin.py "$PROD" resume registrations
  ```
- [ ] **12. You: register one new address** from a phone. Then invite people about 10 an hour (the project sends at most 30 emails an hour).

## If something goes wrong
Mildest first. Stop at the first one that fixes it.

| Problem | Do this |
|---|---|
| Unwanted sign-ups, or anything you want time to look at | `admin.py "$PROD" pause registrations` |
| Photos misbehave | `admin.py "$PROD" pause uploads` |
| Everything misbehaves | `admin.py "$PROD" maintenance "Back soon"`; undo with `admin.py "$PROD" resume` |
| Every request fails, including yours | Dashboard SQL editor: `alter role authenticator reset pgrst.db_pre_request; notify pgrst, 'reload config';` |
| CAPTCHA blocks real people | Set `auth.captcha.enabled` to `false` in `supabase/config.jsonc`, then `prod-config.py "$PROD" --push`. No new app needed |
| The new APK is bad | Revert the `website/release.json` commit and push: the page offers the previous file again. With CAPTCHA on, also do the row above, or the previous app cannot sign in |
| Open registration must be undone | Pause first. Run `supabase/rollback/20261217090000_open_registration_down.sql`, then the `migration repair` command in its header. Rehearsed on development 16 December |
| Data is lost or damaged | Restore the step 6 backup, below |

**Restoring the step 6 backup.** It was taken before migrations 34 to 36, so it fits the *old* schema. Create a new project, apply migrations only up to `20261216090000`, run `backup.py restore <folder> <new-ref>`, pause registrations, then apply 34 to 36. A backup taken after step 7 restores into a fully migrated project as usual. Accounts and photos deleted since a backup come back and must be deleted again.

## Turning notifications on (separate decision, after launch is stable)
1. You: confirm `EXPO_ACCESS_TOKEN` exists in production's Edge Function secrets, and that the Android FCM V1 key is listed under the app's credentials on expo.dev.
2. Claude, after you approve: a reviewed migration containing only `update public.app_config set notifications_enabled = true where true;`, applied to development first for the device test, then production.
3. To stop them: the same migration with `false`.

`prod-verify.py` asserts that notifications are off; expect that one check to fail once they are deliberately on.

## iPhone, when Apple approves the enrolment
1. You: pay and finish enrolment (US$99 a year), accept the agreements in App Store Connect, create the app for `com.ourviyo.app`.
2. You: `npx eas-cli@latest build -p ios --profile production` from the release commit, signing in with Apple and accepting the certificate, profile and push key.
3. You: `npx eas-cli@latest submit -p ios --latest` (TestFlight only), then repeat `DEVICE_TESTING.md` on an iPhone.
4. You: `python3 -I scripts/ops/demo.py seed "$PROD"` for the reviewer's account.
5. Listing text, privacy answers, age rating and review notes are drafted in `RELEASE.md`. Submitting for review needs your separate approval.
