# Physical-device testing: development build 1.2.0 (5), about 90 minutes

This is the one checklist for everything not yet tried on a phone. Use the **development** app (build profile `preview`): it talks to development data only and uses the **real** Cloudflare Turnstile keys. Never publish its file.

**The build:** version 1.2.0, build number 6, commit `d976b35` (16 December 2026). It replaces build 5, which showed "You're offline" for a server-side email failure. Identify it by checksum, never by name.
- Download: https://expo.dev/artifacts/eas/rlEn0utIHGSYnSzA0aFvTN4w86U4OK3QaEzsaP5F6nI.apk
- Size 156,521,144 bytes; sha256 `627ad07252f307b8ae2f7f1c62b1877b8a46a88991e32c50cc00b5563310747e` (check with `shasum -a 256` on the Mac before copying it to the phone).
- **Before step 5 the sign-in email sender must work** (`docs/EMAIL_SETUP.md` section 8: the stored Brevo SMTP key is rejected, so no code can be sent until you generate a new key and save it in the Supabase dashboard).

Write down the step number of anything that goes wrong and take a screenshot. Mark each step Pass, Fail or Skipped.

## Before you start
- Mac, in the project folder: `DEV="$(cat supabase/.temp/project-ref)"`. Every `admin` command below is `python3 -I scripts/ops/admin.py "$DEV" ...` (it asks for the database password at a hidden prompt).
- The demo email and password printed when you seeded the development demo circle.
- Your own email address, and a **second email address** you can read (for a brand-new account).
- A second phone or a second sign-in on the same phone for the two-account steps.
- Development has 12 places; five real accounts exist. Check with `admin status` (it shows `confirmed of 12`).

## A. Install (Samsung)
1. Uninstall any earlier Ourviyo (your photos are stored online, not in the app).
2. Open the download link on the phone, tap the file, allow "Install unknown apps" for the browser when asked.
3. If installation is blocked: Settings, Security and privacy, Auto Blocker, off. **Turn it back on afterwards.**
4. Open the app. The first screen says circles are joined only by invitation (it no longer says membership is by invitation).

## B. Real CAPTCHA and sign-in
5. **Continue with email**, enter **your own address that already has an account**, **Send code**. A "Quick check" sheet appears (it may finish by itself in a second or two, or ask you to tick a box). Then the code screen. Pass: a code arrives within a minute or two.
6. Enter the code. You reach Home. **Settings, Sign out.**
7. **Returning-user login again** with the same address: the check appears again (every request needs a fresh one), a new code arrives, sign in works.
8. On the code screen, wait for the timer, tap **Resend code**: the check appears again, a new code arrives, and only the newest code works.
9. **Sign in with a password** (demo account): the check appears, you see the sample circle. Sign out.
10. Airplane mode, then **Send code**: a clear "check your connection" message, no crash. Turn airplane mode off.
11. Cancel the check sheet (Cancel, or the back button): you see "The check was cancelled", not a crash.

## C. New registration (the second email address)
12. **Continue with email**, enter the **second address**, send, pass the check, enter the code. You reach onboarding (name, time zone, **18+ confirmation required**). Finish it.
13. Home shows no circles and a friendly empty state. On the Mac, `admin status`: confirmed accounts went up by one.
14. Sign out and in again with this address: it goes straight to Home (no second onboarding).

## D. Registration full and paused (same answer for everyone)
15. Mac: `admin limits max_accounts 1`. On the phone sign out, open **Continue with email**: a notice says registrations are temporarily full.
16. Request a code for an address **that has an account**: a code arrives and signing in works.
17. Request a code for a **new address you can read**: the same screens and the same wording as step 16 appear, and **no code arrives and no account is created** (`admin status` unchanged). **Both cases must look identical to the person asking.**
18. Mac: `admin limits max_accounts 12`, then `admin pause registrations`: the notice changes to "paused". Steps 16 and 17 behave the same way. Then `admin resume registrations`; the notice disappears.

## E. Circles and invitations
19. As the new account: **Create a circle**, choose a photo limit, open **Invite** and create an invitation.
20. As the other account (your main one): **Join with a code**. Try a wrong code (clear message), then the right one.
21. Try an expired or revoked invitation (revoke one in the app, then use it): refused with a clear message.

## F. Photos and stories (the most important part)
22. Add an ordinary photo with **Take a photo**: accepted. **If you see "We couldn't check this photo", stop and tell Claude.**
23. Add one with **Choose from library**: accepted.
24. Try a beach photo, a close-up of an arm and a face: none refused.
25. Type an offensive word as a caption: it asks you to remove it.
26. Share one photo to **two circles**, and one to only one circle.
27. From the other account: it must **not** see anything before 8 AM local time.
28. **Next morning, after 8 AM:** the highlight story is on Home and plays; open the collage; open one photo; **Memories** lists the day.
29. Delete one of your photos: it disappears for everyone and the story regenerates.

## G. Moderation and safety
30. After 8 AM, on the other account open a photo, **Report photo**: it disappears for you.
31. In a circle, **Block** the other person, then unblock.
32. Mac: `admin reports` lists your report; `admin remove <post-id>` (confirm the prompt) removes it; `admin resolve <report-id>`.
33. Mac: `admin ban <user-id>` for the second account (confirm), then try to sign in with it: refused. `admin unban <user-id>`.

## H. Owner controls, storage and retention (run on the Mac, then reopen the app)
34. `admin pause uploads`: adding a photo says uploads are paused; Memories still open.
35. `admin maintenance "Back soon"` (type MAINTENANCE): a full-screen notice appears. `admin resume`, tap **Check again**: the app returns.
36. `admin limits storage_user_limit_mb 1`, add a photo: it says your space is full. Then `admin limits storage_user_limit_mb 100`.
37. `admin retention 30` (confirm): Home warns about your photos. **My photos, Save my photos to this phone**: pictures appear in Gallery. `admin retention permanent`. **Do not run `purge`.**

## I. Settings, errors, appearance, account deletion
38. **Settings**: storage used is shown; privacy and terms open (they say invitation-only until open registration is deployed; that is expected); **Contact support** opens an email to ourviyo@gmail.com.
39. Airplane mode, then try adding a photo and opening Memories: clear messages, no crash.
40. Dark mode and a large font: everything readable, no cut-off buttons.
41. On the **new** account: **Delete account**. The check appears, a code arrives, enter it: the account closes and you are signed out. `admin status` shows the account gone after a few minutes.

## J. Notifications (do NOT start until you have approved a notification window)
Production and development notifications are off (`app_config.notifications_enabled` is false, and the Expo access token secret is not set). Skip this part until you approve a short window and say so; then Claude will prepare it, and you will test: opting in on the phone, the capture reminder, the morning highlight notification, quiet hours, each toggle off, and sign-out stopping delivery.

## K. Confirm and report
42. After the whole pass, on the Mac: `admin status` shows 12 places, registrations open, uploads on, maintenance off, retention permanent.
43. Send Claude the list of step numbers that failed, with screenshots. Do not send codes, passwords or keys.

## Not part of this pass
Apple (TestFlight, iPhone) testing is blocked on enrolment (`docs/RELEASE.md` E). Production is not deployed, and the website still offers the old APK.
