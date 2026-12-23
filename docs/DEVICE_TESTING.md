# Essential device tests before launch: 3 checks, about 10 minutes

**Completed: all passed on development build 8, 16 December 2026 (owner-reported), including account creation and deletion, photo upload and story playback. Do not repeat.**

Only what has no evidence yet or was changed recently. Chosen 16 December from the test records, the development database and the code history.

**Not repeated:** CAPTCHA and code sign-in (passed on Android 16 December), and everything covered by the automated and live suites (access rules, the account cap and its races, photo and story backends, owner controls, backup and restore).

Use the development app 1.2.0 (8): [download](https://expo.dev/artifacts/eas/pTFi5YwoVNmEBp4tJFQUvGHPWeeabip_8wfz4E2_cls.apk), sha256 `77d9cb1441937d2fd5ea61f29aac3bfe4ac1682cf0e5791f680e13dcb23069c0`. It installs over the older one. Builds 6 and 7 cannot upload photos. Never publish this file. **Do check 2 first**: the production rebuild is waiting for it.

- [x] **1. New account, then delete it** (4 min). Sign out. Register an email address that has never used Ourviyo: check, code, name, time zone, 18+. You reach Home. Then **Settings, Delete account**: check, code, you are signed out.
  *Why: nobody has registered since the cap triggers were added, and both flows were changed for CAPTCHA.*
- [x] **2. Take one photo and add it** (3 min). Sign in as yourself, open or create a circle, **Take a photo**, add it. It is accepted. If you see "We couldn't check this photo", stop and tell Claude.
  *Why: no photo has been stored since 14 December, and on-device photo screening failed on a phone in build 6 and is fixed in build 8, not yet confirmed on a phone.*
- [x] **3. Play one story** (2 min). Sign out, enter `review@demo.example.invalid` on the email screen (a password field appears; in build 8, tap **Sign in with a password** instead), sign in, open **Memories**, play a day to the end and open one photo. (Lost the password? `python3 -I scripts/ops/demo.py seed "$(cat supabase/.temp/project-ref)"` prints a new one.) Skip this if you have already watched a story play on the Android app since 14 December.
  *Why: the backend is tested, the player changed on 14 December and has no recorded run on a phone. Seeded stories mean no waiting until 6 AM.*

If one fails, send Claude the number and a screenshot. Never codes, passwords or keys. If all pass, go on to `GO_LIVE.md`.
