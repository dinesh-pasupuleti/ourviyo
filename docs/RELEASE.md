# Public release (App Store, plus a free Android APK)

Started 14 December 2026. Where this differs from `LAUNCH_CHECKLIST.md` (private beta), this wins. Sideloading and PWA work is stopped; the `ios-sideload` and `pwa-poc` branches are kept.

## Owner decisions (14 December 2026)
1. Publicly downloadable. ~~Registration stays invitation-only.~~ **Superseded 15 December 2026 (owner): registration is open to everyone** with an email code, no prior approval. Circles stay private and are joined only with a circle invitation. The initial production cap is **25 confirmed accounts** (`max_accounts`; owner decision 16 December, was 12); when it is reached the app says registrations are temporarily full. The owner can pause and resume registrations. Rate limits, the 18+ declaration, storage caps and privacy protections are unchanged.
2. App review uses an **isolated demo account** with synthetic data, standard sign-in, server-side limits, expiry and a kill switch.
3. Support, complaints, moderation and privacy requests: **ourviyo@gmail.com**. It is also to become the sign-in email sender (`EMAIL_SETUP.md` section 6).
4. **No EU storefronts** at first. USA and India first.

## Registration is open (changed 15 December)
The earlier invitation-only question no longer applies: anyone may register. The remaining App Store risk is the cap: a reviewer who meets "registrations are temporarily full" is rejected under 2.1, so keep the demo account working (it is not counted against the cap) and **keep a free place while the app is in review**. A cap of 12 is a deliberate, stated limit, not a hidden restriction on who may join; the listing says places are limited.

## How the controls work (migration `20261215090000_release_controls.sql`)
| Control | Setting | Change with `scripts/ops/admin.py <ref> …` |
|---|---|---|
| Who may register | `registration_mode` = `open` (default) or `closed` | `pause registrations`, `resume registrations` |
| Accounts | `max_accounts` = 25 for production at launch (confirmed accounts only; demo and unconfirmed not counted); at the cap the app shows "registrations are temporarily full" | `limits max_accounts 25` |
| All photos | `storage_total_limit_mb` = 900 (Free plan is 1 GB) | `limits storage_total_limit_mb 900` |
| Per account | `storage_user_limit_mb` = 100 | `limits storage_user_limit_mb 100` |

The demo sign-in is ordinary Supabase password sign-in. The database refuses password sessions for every account except the switched-on demo account, so account pre-hijacking protection is unchanged. It expires (30 days by default), is switched off with `demo.py disable <ref>`, is limited by Auth's per-address rate limits, and demo accounts can never share a circle with real ones.

## Owner controls (migration `20261216090000_service_controls.sql`)
All run as `python3 -I scripts/ops/admin.py <ref> <command>` from your computer. There is no admin screen in the app and no client can change a control.

| Command | Effect (enforced by the database) |
|---|---|
| `status` | Storage used against the limit, what is paused, retention, files still waiting to be removed |
| `pause registrations` / `pause uploads` | No new accounts / no new photo files (one already fully uploaded may still finish). Memories stay |
| `maintenance "message"` | Members' requests are refused and the app shows the message, with Sign out and the support address for deletion. No notifications |
| `resume` / `resume registrations` | Uploads on and maintenance off / accept new accounts again (up to the cap) |
| `limits storage_warn_percent 75` | When the app and `status` start warning |
| `retention 90` (or `30`, `180`, `365`, `permanent`) | **Permanent by default.** Setting it deletes nothing and starts a notice period (30 days, never under 14) |
| `purge` | Shows how many photos are past the period and deletes them only after you type the count |
| `audit` | Every setting change, removal, ban and purge |

- Retention deletion never runs by itself. If you set a period, run `purge` when you want the space back (100 photos per run).
- Do not leave maintenance on during a retention notice period: members cannot save photos then.
- Uploads stop at `storage_total_limit_mb` (900 MB), below the Free plan's 1 GB. Each request is checked one at a time, and each started upload holds 2 MiB (its largest possible size) until the files arrive, so racing uploads cannot pass the limit. Files of deleted photos count until they are physically removed.
- With no period set, the only ways to free space are members deleting photos, or removing accounts or circles.
- Members see: pause and space warnings when adding a photo, their own usage in Settings, a warning on Home before deletion, and **Save my photos to this phone** in My photos (their own photos only).
- Files are removed by the `cleanup-storage` function: it must be deployed with its `cleanup_function_url` secret (`docs/OPERATIONS.md`), or deleting frees no space.
- Deleted photos stay in your local backups until those are destroyed.
- **Emergency undo** if every request fails after deploying: run `alter role authenticator reset pgrst.db_pre_request; notify pgrst, 'reload config';` in the dashboard SQL editor.
- The maintenance gate uses PostgREST's pre-request setting. **Check it on development right after deploying** (turn maintenance on, open the app, resume).

## Photo content filtering
**Chosen:** an on-device classifier (MIT-licensed MobileNet, `assets/models/`, 17 MB) runs on the prepared copy before upload. It costs nothing and sends the photo nowhere. A photo judged explicit (porn plus hentai score 0.6 or more) is refused; if the check cannot run, nothing is sent. Names and captions have an offensive-word filter.

| Option | Why not |
|---|---|
| Apple SensitiveContentAnalysis | Works only if the user has turned on Sensitive Content Warning; iOS only |
| Free moderation APIs, cloud vision | Sends private photos to another company; cloud vision needs a billing account |
| Server-side model in an Edge Function | Exceeds the free function's processing limits |

**Limits, stated honestly:** the model is from 2020 and makes mistakes both ways; it does not detect violence or other harms; a modified app could skip it. Reporting, blocking, 24-hour removal, the account cap and the owner's pause switch are the backstop. **It has not been tried with real photos on a phone.**

## Moderation
`python3 -I scripts/ops/admin.py <ref> reports` every day, then `remove <post-id>`, `ban <user-id>`, `resolve <report-id>` (removing and banning ask for confirmation). Nothing alerts you to a new report: set a daily reminder.

## Capacity at 25 accounts (reviewed 16 December 2026; estimates, not measurements of 25 people)
Uploads stop at 900 MB of photos (warning at 75%); each account is capped at 100 MB. A photo shared to two circles is stored twice. The range below uses 61 KB per stored copy (average of the 21 photos on development: 55 KB display + 6 KB thumbnail) and 140 KB (the conservative planning figure). With permanent retention:

| 25 people, each day | Copies a day | Time to 900 MB |
|---|---|---|
| Light: 1 photo, 1 circle | 25 | 9 to 20 months |
| Typical: 2 photos, 1.5 circles | 75 | 3 to 6.5 months |
| Busy: 4 photos, 2 circles | 200 | 5 to 11 weeks |
| Heavy: 6 photos, 3 circles | 450 | 2 to 5 weeks |

| Free-tier limit | Expected at 25 | Verdict |
|---|---|---|
| Supabase storage, 1 GB | See above | **The first limit to bind.** Watch `admin.py <ref> status` weekly |
| Supabase egress, 5 GB a month uncached | About 0.6 to 1.5 GB typical; 2.7 to 6 GB busy (each copy viewed once by 5 or 8 people) | Fine when typical, can be exceeded when busy |
| Supabase database 500 MB; 50,000 monthly users; 500,000 function calls | Far below | Fine |
| Brevo, 300 emails a day | Usually under 30 (sessions persist); a launch day with resends perhaps 75 to 100 | Fine. The allowance is per Brevo account, so development testing shares it |
| Auth, 30 emails an hour (our production setting) | 25 people joining within one hour, with resends, can reach it | **Stagger invitations**, about 10 people an hour. Not raised: it is an abuse control |

Also on the Free plan: no automatic backups, and a project can be paused after 7 days of low activity. Per-account caps add up to 2.5 GB, so the 900 MB total cap is what protects the quota: about nine people at their 100 MB cap fill it. If storage fills, the free options are members deleting photos or setting a retention period (`retention`, then `purge`); Supabase Pro is paid and needs owner approval. Limits were checked against third-party summaries and Brevo's own pages on 16 December; confirm on the vendors' pricing pages before launch.

## Status
| Item | State |
|---|---|
| Report, block, account deletion, terms agreement | Done |
| Photo screening, word filter | Built; **device test pending** |
| Demo circle (7 days of drawn pictures, 4 synthetic people) | Seeded on development; not on production |
| Open registration (migration 34): any address may register; exact cap by trigger; Turnstile CAPTCHA on code requests and password sign-in; same answer for every address when full or paused; invite list archived (not dropped) | **Development only** (15 December): migration applied, Auth hook and test CAPTCHA enabled, pgTAP all files, 8-way race created exactly 2 of 2 places. **Production not deployed (needs owner approval and the checklist in `CAPTCHA_SETUP.md`)** |
| Limits, demo sign-in, hidden-story push fix | **Deployed to development and production** (15 December); 33 database test files pass on development |
| Storage monitoring, pause, maintenance, optional retention | **On development and production**; concurrent upload limit verified with two live connections; live controls test passed (15 of 15); **not tried on a phone** |
| Privacy policy and terms | Rewritten for release; owner to read |
| Support address `ourviyo@gmail.com` | In the app, privacy policy, terms and `website/support.html`; site published |
| Production push | Off; needs `EXPO_ACCESS_TOKEN` and approval |
| Backup and restore | Verified on development, including photo restore; production backed up before deployment (15 December) |
| Device verification | **Not done for this build** |

## Store listing (draft)
- Name: **Ourviyo** (availability unchecked). Subtitle: **Shared memories, opened at 8**
- Category: Social Networking; secondary: Photo & Video. Price: free.
- Availability: all storefronts **except the 27 EU countries**.
- Keywords: `memories,friends,private,photos,circle,journal,daily,story,recap,share`
- Description:
  > Little moments, opened together at 8.
  >
  > Ourviyo is a private photo journal for a few close people. Make a circle, invite your friends, and add a photo or two during your day. Nobody sees anything yet. At 8 the next morning, everyone's moments open together as one gentle, animated story.
  >
  > - Private circles, joined only by invitation from a member
  > - Up to six photos a day, taken at your own pace
  > - A morning highlight story, a collage and a memories archive
  > - Location and camera details removed from photos before upload
  > - No ads, no tracking, no public feed
  >
  > Free to join with your email. Places are limited while Ourviyo is small. For people aged 18 and over.

## App privacy answers
Tracking: **no**. Collected, linked to the user, for app functionality only: email address; name; photos; other user content (captions, circle names, reports); user ID; device ID (push token). No location, contacts, advertising, analytics or diagnostics data.

## Age rating
Answer truthfully: user-generated content **yes**; unrestricted web access, gambling, messaging and mature themes **no**. Set 18+ if a higher rating is offered, matching the terms.

## Review notes
> Ourviyo is free to download and anyone can register with an email code (places are limited; there is a free place during review). For review, use the demo account: on the email screen tap "Sign in with a password". Email: review@demo.example.invalid. Password: [from demo.py]. It is already in a sample circle with a week of memories: open Memories to play a story, the collage and a photo. Report and Block are under each photo. Photos are screened on the device for explicit content before upload. New photos open for others at 8 AM the next day by design. Account deletion is in Settings.

If the reviewer deletes the demo account or someone changes its password, run `demo.py seed` again and update the password.

## Screenshots
Five, from the TestFlight build signed in to the demo account: Home, story player, collage, Memories, add photo. Send the raw screenshots; they are resized to an accepted size.

## Manual actions (the single list)
`<dev>` and `<prod>` are project refs. Type passwords and keys only at the hidden prompts, never into chat.

Production reference, without typing or printing it: `PROD="$(cat ~/OurviyoBackups/.prod-ref)"`.

### A. Development checks
- [x] Controls live test: 15 passed (owner, 15 December)
- [x] Demo circle seeded; backup (9 accounts, 37 tables, 80 photos), restore rehearsal (19,577 rows, rolled back) and photo restore verified
- [x] Core API 61 passed; photos 227 passed with 2 documented skips; controls 15 passed (owner, 15 December)
- [ ] Phone testing of the development APK: `DEVICE_TESTING.md`

### B. Public pages and email
- [x] Website published. **Every push to `main` that changes `website/` publishes it** (Vercel). Support: https://ourviyo-website.vercel.app/support, privacy: https://ourviyo-website.vercel.app/privacy
- [ ] Turn on 2-Step Verification for ourviyo@gmail.com
- [ ] Change the sign-in email sender (`EMAIL_SETUP.md` section 6): add in Brevo, verify, test on development, then production

### C. Production (deployed 15 December, approved by the owner)
- [x] Backup taken first (1 account, 35 tables, 0 photos); migrations 32 and 33 applied
- [x] Surfaces match development; uninvited sign-up refused (invite-only; superseded by open registration, migration 34, development only until approved); owner account intact; 12 accounts, retention permanent; scheduler and functions healthy; notifications off
- [ ] Owner: sign in on a phone with your own account and add one photo (checks the live upload path)
- [ ] `python3 -I scripts/ops/demo.py seed "$PROD"` (keep the password for App Store Connect)

If every request ever fails: `alter role authenticator reset pgrst.db_pre_request; notify pgrst, 'reload config';` in the dashboard SQL editor.

### C2. Open registration on production (NOT done; every step needs your approval)
**The hazard:** CAPTCHA is global in Supabase Auth. The moment it is enabled on production, an installed app that sends no token (every build before 1.2.0) can no longer request a code. Migration 34 also makes registration open the moment it is applied. So the order is: keep sign-up shut, ship the new app, then enable CAPTCHA, then open.

Production today: one account, invitation-only. Existing installs keep working through steps 1 to 5.
1. **Back up** (`backup.py save "$PROD"`) and confirm `admin.py "$PROD" status`.
2. **Pause registrations** (`admin.py "$PROD" pause registrations`) so migration 34 leaves the mode `closed` (it only converts `invite` to `open`). Nobody new can register; existing accounts sign in as before (the hook never runs for them).
3. **Migrations 34, 35 and 36:** `supabase db push --remote="$PROD" --dry-run --skip-vault` (lists all three; 36 only changes the default for new projects, so production still says 12 until step 7), then the push (adds the cap triggers, archive, `registration_status`, the hourly purge of unconfirmed sign-ups; the invite list is archived, not dropped). Hook stays enabled. Verify with `scripts/setup/prod-verify.py "$PROD"`.
4. **Build and test the production APK 1.2.0** against production with the real Turnstile site key. While CAPTCHA is still off on the server, this app works exactly like 1.1.0 (the token is simply ignored). Install it over the old one on your phone (same signing certificate) and sign in with a code. Publish it on the website only after your approval (`D`).
5. **Wait until every tester has updated.** Anyone left on an older build will get "We couldn't confirm you're a person"-style failures from step 6. With at most 25 people, tell them directly.
6. **Enable CAPTCHA:** export the secret (`CAPTCHA_SETUP.md` step 10), `prod-config.py "$PROD"`, read the diff, `--push`. Check on your phone: code request, Resend, sign-out and in.
7. **Open registration:** flip `REGISTRATION_OPEN` in `src/constants/release.ts`, regenerate the legal pages and docs, update `website/index.html` and `support.html` (open wording), rebuild the app if its text changed. While registrations are still paused, set the limit: `admin.py "$PROD" limits max_accounts 25`, and check that `admin.py "$PROD" status` shows `confirmed of 25`, 900 MB total and 100 MB per account. Only then `admin.py "$PROD" resume registrations`. Keep a free place while the app is in review.
8. **Rollback at any point:** `resume`/`pause registrations` for the mode; set `captcha.enabled` to false and `prod-config.py --push` if CAPTCHA misbehaves (old and new apps both work then); the migration itself is undone by `supabase/rollback/20261217090000_open_registration_down.sql`; the emergency undo for the maintenance gate is unchanged.

### D. Android release (only after phone testing and your approval)
The website offers **1.0.0 (2)**: production, no screening model. Candidate: **1.1.0 (4)** at `~/OurviyoBackups/releases/ourviyo-1.1.0-4.apk`, sha256 `1b6b4c8be5556758fdf4f306cec66646020bf90619b9e36f75cd07920e81eb70`, 155737483 bytes, same signing certificate as 1.0.0 (it installs as an update). The first open-registration development build was also 1.1.0 (4). **From version 1.2.0 both the `preview` and `production` profiles auto-increment the shared remote build number, so every build has its own number (development and production candidates alternate); still identify files by sha256.** The production candidate for open registration is 1.2.0, built only in step 4 of C2.

1. `python3 -I scripts/setup/check-release-apk.py <file>` must pass (it refuses a development build). If app code changed during testing, build again and check the new file.
2. `gh release create android-v1.1.0-4 <file> --title "Ourviyo 1.1.0 (4) for Android"`
3. Update `website/release.json` (version, build, releaseDate, sizeBytes, sha256, url) and push: that publishes it.

### E. Apple and TestFlight (enrolment blocked; Apple Support contacted)
1. Finish enrolment (US$99 a year; your legal name is shown).
2. App Store Connect: accept agreements, declare trader status, create the app for `com.ourviyo.app`.
3. `npx eas-cli@latest build -p ios --profile production`: sign in with Apple; accept the certificate, profile and push key.
4. `npx eas-cli@latest submit -p ios --latest` (TestFlight only). Add testers; repeat `DEVICE_TESTING.md` on an iPhone.
5. Screenshots, listing, privacy answers, age rating, all countries except the EU, review notes, **manual release**.

### F. Submission (needs your separate approval)
Submit for Review. After approval and release: `demo.py disable "$PROD"`.

### Every day while public
`admin.py "$PROD" reports` and `status`; take a backup weekly.
