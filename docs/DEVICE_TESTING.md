# Essential device tests before launch: about 35 minutes, plus one look the next morning

Only what could block a launch and cannot be tested without a phone. Everything else is covered by the automated suites.

**Already passed (owner, 16 December, Android):** real CAPTCHA and email-code sign-in.

**Use the development app**, 1.2.0 (6): [download](https://expo.dev/artifacts/eas/rlEn0utIHGSYnSzA0aFvTN4w86U4OK3QaEzsaP5F6nI.apk), sha256 `627ad07252f307b8ae2f7f1c62b1877b8a46a88991e32c50cc00b5563310747e`. It talks to development data only. Never publish this file.

You need: your usual account, a second email address you can read, and on the Mac `DEV="$(cat supabase/.temp/project-ref)"`; `admin` below is `python3 -I scripts/ops/admin.py "$DEV"`.

## Today
**New person**
- [ ] 1. Sign out. Register the second address: check, code, name, time zone, 18+ confirmation. You reach an empty Home.

**Circle and photos** (highest risk: the photo screening model has never run on a phone)
- [ ] 2. As the new account, create a circle and make an invitation.
- [ ] 3. **Take a photo** and add it. It is accepted. If you see "We couldn't check this photo", stop and tell Claude.
- [ ] 4. **Choose from library** and add one. It is accepted.
- [ ] 5. Sign in as your usual account and join with the invitation code. **You see none of the photos from steps 3 and 4.**
- [ ] 6. Add one photo to that circle from this account.

**Registration full** (the privacy promise)
- [ ] 7. Mac: `admin limits max_accounts 1`. On the phone, signed out: a "temporarily full" notice shows. An address with an account still gets a code and signs in.
- [ ] 8. Ask for a code for an address with no account: **same screens and wording as step 7**, no code arrives, `admin status` shows no new account.
- [ ] 9. Mac: `admin limits max_accounts 12`.

## Next morning, after 8
- [ ] 10. The story is on Home and plays, with the other person's photos. Memories lists the day.
- [ ] 11. Open one of their photos, **Report photo**: it disappears for you. Mac: `admin reports` lists it.
- [ ] 12. **Block** the other person in the circle, then unblock.
- [ ] 13. Delete one of your own photos: it is gone from the story on both accounts.
- [ ] 14. On the second account, **Settings, Delete account**: check, code, and you are signed out.

## Reporting a problem
Send Claude the step number and a screenshot. Never codes, passwords or keys.

## Deliberately left out
Dark mode, large text, retention, storage-full, bans and maintenance mode: automated or low risk, fine to try after launch. Notifications: separate approval (`GO_LIVE.md`). iPhone: after Apple enrolment.
