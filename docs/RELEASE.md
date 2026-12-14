# Public release (App Store, plus a free Android APK)

Started 14 December 2026. Where this differs from `LAUNCH_CHECKLIST.md` (private beta), this wins. Sideloading and PWA work is stopped; the `ios-sideload` and `pwa-poc` branches are kept.

## Owner decisions (14 December 2026)
1. Publicly downloadable; **registration stays invitation-only** to control growth and cost.
2. App review uses an **isolated demo account** with synthetic data, standard sign-in, server-side limits, expiry and a kill switch.
3. Support, complaints, moderation and privacy requests: **ourviyo@gmail.com**. It is also to become the sign-in email sender (`EMAIL_SETUP.md` section 6).
4. **No EU storefronts** at first. USA and India first.

## Is an invitation-only public app allowed?
Apple's guidelines (read 14 December) do not mention invitation-only registration and no rule found forbids it. The risks are practical: a reviewer who cannot get in is rejected under 2.1, so the demo account must work; 3.2.2(v) forbids "arbitrarily" restricting who may use an app, so the listing and first screen say membership is by invitation and how to ask; and Apple's introduction says apps for family and friends only do not belong on the store. Unlisted distribution (link only) is the fallback if review objects.

## How the controls work (migration `20261215090000_release_controls.sql`)
| Control | Setting | Change with `scripts/ops/admin.py <ref> …` |
|---|---|---|
| Who may register | `registration_mode` = `invite` or `closed` | `invite <email>`, `pause registrations`, `resume` |
| Accounts | `max_accounts` = 12 (demo accounts not counted) | `limits max_accounts 20` |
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
| `resume` / `resume registrations` | Uploads on and maintenance off / accept invited people again |
| `limits storage_warn_percent 75` | When the app and `status` start warning |
| `retention 90` (or `30`, `180`, `365`, `permanent`) | **Permanent by default.** Setting it deletes nothing and starts a notice period (30 days, never under 14) |
| `purge` | Shows how many photos are past the period and deletes them only after you type the count |
| `audit` | Every setting change, removal, ban, invitation and purge |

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

**Limits, stated honestly:** the model is from 2020 and makes mistakes both ways; it does not detect violence or other harms; a modified app could skip it. Reporting, blocking, 24-hour removal and invitation-only membership are the backstop. **It has not been tried with real photos on a phone.**

## Moderation
`python3 -I scripts/ops/admin.py <ref> reports` every day, then `remove <post-id>`, `ban <user-id>`, `resolve <report-id>` (removing and banning ask for confirmation). Nothing alerts you to a new report: set a daily reminder.

## Capacity
A display photo targets about 120 KB plus a thumbnail, so 900 MB holds roughly 6,000 photos: about 20 people posting 3 a day for 100 days. Watch `admin.py <ref> status`. Each account is capped at 100 MB, so nine heavy users could fill the service. The Free plan has no automatic backups.

## Status
| Item | State |
|---|---|
| Report, block, account deletion, terms agreement | Done |
| Photo screening, word filter | Built; **device test pending** |
| Demo circle (7 days of drawn pictures, 4 synthetic people) | Built and rehearsed; not seeded anywhere |
| Limits, demo sign-in, hidden-story push fix | **On development** (14 December); 33 database test files pass; not on production |
| Storage monitoring, pause, maintenance, optional retention | **On development**; concurrent upload limit verified with two live connections; live API test (A1) pending; **not tried on a phone** |
| Privacy policy and terms | Rewritten for release; owner to read |
| Support address `ourviyo@gmail.com` | In the app, privacy policy, terms and `website/support.html`; **the site still has to be published** |
| Production push | Off; needs `EXPO_ACCESS_TOKEN` and approval |
| Backup and restore | **Not verified**: needs your database password and secret key |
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
  > - Private circles, joined only by invitation
  > - Up to six photos a day, taken at your own pace
  > - A morning highlight story, a collage and a memories archive
  > - Location and camera details removed from photos before upload
  > - No ads, no tracking, no public feed
  >
  > Membership is by invitation while Ourviyo is small. For people aged 18 and over.

## App privacy answers
Tracking: **no**. Collected, linked to the user, for app functionality only: email address; name; photos; other user content (captions, circle names, reports); user ID; device ID (push token). No location, contacts, advertising, analytics or diagnostics data.

## Age rating
Answer truthfully: user-generated content **yes**; unrestricted web access, gambling, messaging and mature themes **no**. Set 18+ if a higher rating is offered, matching the terms.

## Review notes
> Ourviyo is free to download; new accounts need an invitation. For review, use the demo account: on the email screen tap "Sign in with a password". Email: review@demo.example.invalid. Password: [from demo.py]. It is already in a sample circle with a week of memories: open Memories to play a story, the collage and a photo. Report and Block are under each photo. Photos are screened on the device for explicit content before upload. New photos open for others at 8 AM the next day by design. Account deletion is in Settings.

If the reviewer deletes the demo account or someone changes its password, run `demo.py seed` again and update the password.

## Screenshots
Five, from the TestFlight build signed in to the demo account: Home, story player, collage, Memories, add photo. Send the raw screenshots; they are resized to an accepted size.

## Manual actions (the single list)
`<dev>` and `<prod>` are project refs. Type passwords and keys only at the hidden prompts, never into chat.

### A. Development checks (no approval needed; about 45 minutes)
1. New controls, live: `node --env-file=.env.local scripts/integration/controls-e2e.mjs` (development secret key).
2. Regression, live: the same way, `run.mjs`, `password-probe.mjs`, `photos-e2e.mjs`, `story-e2e.mjs`, `notify-e2e.mjs`.
3. Sample data: `python3 -I scripts/ops/demo.py seed <dev>`; keep the printed password. Sign in with it in the development app.
4. Backup and restore: `python3 -I scripts/ops/backup.py save <dev>`, then `python3 -I scripts/ops/backup.py rehearse <folder it printed>`. Pass: `DATABASE OK` and `PHOTOS OK` (step 3 supplies the photos). The rehearsal rolls back.

### B. Public pages and email
5. Publish the `website/` folder (Vercel). Open `/support` and `/privacy` on a phone. These two addresses go into App Store Connect.
6. Turn on 2-Step Verification for ourviyo@gmail.com.
7. Change the sign-in email sender (`EMAIL_SETUP.md` section 6): add in Brevo, verify, test on development, then production.

### C. Production (needs your approval first)
8. `python3 -I scripts/ops/backup.py save <prod>` before anything changes.
9. `supabase db push --remote=<prod> --dry-run` (expect migrations 32 and 33, plus any not yet applied), then without `--dry-run`. Claude can run this step once you approve it.
10. `python3 -I scripts/setup/prod-verify.py <prod>` (surfaces match development) and `python3 -I scripts/setup/prod-signin-check.py <prod> <publishable key>` (strangers refused).
11. `python3 -I scripts/ops/admin.py <prod> status`: expect 12 accounts, permanent retention, nothing paused. Change with `limits max_accounts <n>`.
12. `python3 -I scripts/ops/demo.py seed <prod>`; keep the password for App Store Connect. Demo accounts do not count toward the 12.
13. `python3 -I scripts/ops/admin.py <prod> invite <email>` for each person (your own account counts toward the 12).
14. Notifications, only if you want them at launch: add the `EXPO_ACCESS_TOKEN` function secret, then enable.

### D. Phone testing (after C)
15. Install the Android APK from the latest EAS build. Test: sign-in; add a photo; an explicit test image is refused; report and block between two accounts; pause uploads and maintenance, then resume; Save my photos; delete a throwaway account.

### E. Apple and TestFlight
16. Enrol at https://developer.apple.com/programs/enroll/ (US$99 a year; your legal name is shown).
17. App Store Connect: accept agreements, declare trader status, create the app for `com.ourviyo.app`.
18. `npx eas-cli@latest build -p ios --profile production`: sign in with Apple; accept the certificate, profile and push key.
19. `npx eas-cli@latest submit -p ios --latest` (uploads to TestFlight only). Add testers; repeat step 15 on an iPhone.
20. Screenshots (from the demo account), listing, privacy answers, age rating, all countries except the EU, review notes, **manual release**.

### F. Submission (needs your separate approval)
21. Submit for Review. After approval and release: `demo.py disable <prod>`.

### Every day while public
`admin.py <prod> reports` and `admin.py <prod> status`; take a backup weekly.
