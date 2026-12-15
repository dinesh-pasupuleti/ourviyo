# Physical-device testing (Android, about an hour)

Use the **development** app (build profile `preview`): it uses development data only. Never publish that file.

Write down the step number of anything that goes wrong and take a screenshot.

## Before you start
- The demo email and password printed when you seeded the development demo circle.
- Your own email, and a second email address for a second account.
- On the Mac, in the project folder: `DEV="$(cat supabase/.temp/project-ref)"`
- Registration is open: the second account just signs in with its own email. Dev allows up to 1000 accounts; a quick "full" check is in step 27a.
- The development app uses Cloudflare's test CAPTCHA: a short "Quick check" sheet appears before each code request and passes by itself.

## Install (Samsung)
1. If Ourviyo is already on the phone, uninstall it (your photos are stored online, not in the app).
2. Open the development APK link on the phone and download the file.
3. Tap the file. Allow "Install unknown apps" for the browser when asked.
4. If installation is blocked: Settings, Security and privacy, Auto Blocker, off. **Turn it back on after installing.**

## Sign in
5. Open Ourviyo, tap **Continue with email**, then **Sign in with a password**. Use the demo sign-in. You should see the sample circle.
6. Open **Memories**. Play a story, open the collage, open one photo.
7. Open **Settings**, **Sign out**. Sign in with your own email and the emailed code.

## Add photos (the most important part)
8. Add an ordinary photo with **Take a photo**. It must be accepted. **If you see "We couldn't check this photo", stop and tell Claude.**
9. Add an ordinary photo with **Choose from library**. It must be accepted.
10. Try a beach photo, a close-up of an arm and a face. None should be refused.
11. Type an offensive word as a caption. It should ask you to remove it.

## Two accounts (second account on another phone, or sign out and in)
12. From account two, join your circle with an invitation code.
13. Add a photo from account one. Account two must **not** see it before 8 AM.
14. After 8 AM, account two: open the photo, tap **Report photo**. It disappears for you.
15. In the circle, **Block** the other person, then unblock.
16. On the Mac: `python3 -I scripts/ops/admin.py "$DEV" reports` lists your report.

## Owner controls (run on the Mac, then reopen the app)
Each command starts with `python3 -I scripts/ops/admin.py "$DEV"`.

17. `pause uploads`: adding a photo says uploads are paused; Memories still open.
18. `maintenance "Back soon"` (it asks you to type MAINTENANCE): a full-screen notice appears.
19. `resume`, then tap **Check again**: the app returns.
20. `retention 30` (it asks you to confirm): Home warns about your photos.
21. **My photos**, **Save my photos to this phone**: the pictures appear in Gallery.
22. `retention permanent`: the warning goes. **Do not run `purge`.**

## Settings, errors, appearance
23. **Settings**: storage used is shown; privacy and terms open; **Contact support** opens an email to ourviyo@gmail.com.
24. Turn on airplane mode, try adding a photo and opening Memories: clear messages, no crash.
25. Turn on dark mode and a large font: everything readable, no cut-off buttons.
26. On the second account: **Delete account** and follow the emailed code. It signs out.

## Open registration (run on the Mac, then try on the phone)
27a. `python3 -I scripts/ops/admin.py "$DEV" limits max_accounts 1`: on the email screen a notice says registrations are temporarily full. Request a code for an address that already has an account (it arrives) and for a new address (nothing arrives). **Both must show the same screens and the same wording.** Then `limits max_accounts 1000`.
27b. `pause registrations` shows a similar notice for everyone; `resume registrations` clears it.

## Next morning
27. After 8 AM, the highlight of yesterday's photos is on Home and plays.

## Not part of this pass
Push notifications are switched off. They are tested in a short window that you approve first.

## Later, after phone testing
Install the production app, sign in as yourself, add one photo, check it uploads, then delete it.
