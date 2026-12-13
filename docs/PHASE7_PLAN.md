# Phase 7 plan: hardening and beta distribution (PROPOSAL, not approved)

Goal: a safe, working beta for at most 12 testers. Android first, because it can be distributed free as an EAS internal APK; iPhone follows the Apple decision.

## Decisions needed from you
| # | Decision | Recommendation |
|---|---|---|
| 7-D1 | **Apple Developer Program** (about 99 USD a year, a purchase) for iPhone builds, push and TestFlight | Decide after the Android pass; join only if iPhone testers are confirmed |
| 7-D2 | **D13 compliance** (unresolved): privacy policy and terms URL, report and block, retention, age-gate adequacy | Minimum for the beta: a short policy and terms page, report-a-photo and block-a-member. Needs your approval and ideally an adviser; nothing is assumed |
| 7-D3 | **Production project** (second free Supabase project) | Create it at stage 4, not before |
| 7-D4 | **Backups** (the Free plan has none) | Weekly manual database dump and Storage export run by you |
| 7-D5 | **Distribution** | Android: EAS internal APK link. Skip the Play account (25 USD) unless testers need Play |

## Stages
| Stage | Work | Who | Exit |
|---|---|---|---|
| 1 | **Android device pass** on a preview APK (`docs/PHASE6_SETUP.md` B, `docs/PRE_BETA_MANUAL_TESTING.md`); fix what it finds. First, because no Android device has run the app in any phase | you, then Claude | release-gate rows pass |
| 2 | **Mandatory key migration** to publishable and secret keys (app, Edge Functions, owner scripts); build-time check that no secret key reaches `EXPO_PUBLIC_*` | Claude; you create the keys | all suites pass on new keys |
| 3 | **Safety and abuse**: items approved under 7-D2, captcha and rate limits on sign-in, the `pg_net` exposure review, outstanding independent security review (auth, RLS, Storage, functions, notifications) | Claude | no open Critical or High |
| 4 | **Production environment**: new project, migrations pushed from the repository, functions, Vault and secrets, auth and SMTP config, scheduler check, backup runbook, then notification activation by migration | Claude prepares; you run secret steps | clean advisors, smoke test passes |
| 5 | **Polish**: swipe down to close the player, auto-hiding playback controls, consistent dark player controls, pending Expo patch updates (`npx expo install --fix`), performance check with 120 photos | Claude | typecheck, lint, tests, bundles |
| 6 | **Distribute**: Android APK to testers; iPhone via TestFlight if 7-D1 is approved (APNs key, device pass, push check) | both | testers can sign up, share and watch |

Out of scope: web, analytics, scale work beyond 12 users.

Risks: the Free project pauses after a week of inactivity; Android vendor battery limits can delay reminders; iPhone behaviour after Phase 3 has not been verified on a device.
