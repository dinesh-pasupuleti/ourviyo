# Essential device tests before launch: 3 checks, about 10 minutes

Only what has no evidence yet or was changed recently. Chosen 16 December from the test records, the development database and the code history.

**Not repeated:** CAPTCHA and code sign-in (passed on Android 16 December), and everything covered by the automated and live suites (access rules, the account cap and its races, photo and story backends, owner controls, backup and restore).

Use the development app 1.2.0 (6): [download](https://expo.dev/artifacts/eas/rlEn0utIHGSYnSzA0aFvTN4w86U4OK3QaEzsaP5F6nI.apk), sha256 `627ad07252f307b8ae2f7f1c62b1877b8a46a88991e32c50cc00b5563310747e`. Never publish this file.

- [ ] **1. New account, then delete it** (4 min). Sign out. Register an email address that has never used Ourviyo: check, code, name, time zone, 18+. You reach Home. Then **Settings, Delete account**: check, code, you are signed out.
  *Why: nobody has registered since the cap triggers were added, and both flows were changed for CAPTCHA.*
- [ ] **2. Take one photo and add it** (3 min). Sign in as yourself, open or create a circle, **Take a photo**, add it. It is accepted. If you see "We couldn't check this photo", stop and tell Claude.
  *Why: no photo has been stored since 14 December, and on-device photo screening has no recorded run on a phone.*
- [ ] **3. Play one story** (2 min). Sign out, **Sign in with a password** as the development demo account, open **Memories**, play a day to the end and open one photo. (Lost the password? `python3 -I scripts/ops/demo.py seed "$(cat supabase/.temp/project-ref)"` prints a new one.) Skip this if you have already watched a story play on the Android app since 14 December.
  *Why: the backend is tested, the player changed on 14 December and has no recorded run on a phone. Seeded stories mean no waiting until 8 AM.*

If one fails, send Claude the number and a screenshot. Never codes, passwords or keys. If all pass, go on to `GO_LIVE.md`.
