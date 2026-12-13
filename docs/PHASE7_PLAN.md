# Phase 7 plan: hardening and beta distribution (APPROVED 2026-12-13)

Goal: a working, secure, polished beta for at most 12 testers. Notification activation in production, distribution to testers and any purchase each need a separate owner approval.

## Owner decisions (2026-12-13)
- Android first, tested on a physical device with a free EAS APK. Apple Developer membership is decided after Android testing succeeds. No Google Play account for now.
- Minimal privacy policy, terms, photo reporting and member blocking are approved.
- Migration to Supabase publishable and secret API keys is approved.
- A separate free-tier production Supabase project is approved.
- Weekly manual backups of database data and stored photos, with a tested restore.
- An independent security review is required before beta distribution.

## Cycles (commit and push at each boundary)
| Cycle | Work | Exit |
|---|---|---|
| 1 Functional MVP | API key migration, Firebase and FCM v1, Android APK, device verification (`docs/PRE_BETA_MANUAL_TESTING.md`), bug fixes | release-gate rows pass on an Android device |
| 2 Beta readiness | Privacy and terms, report and block, UI/UX and player polish, compatible dependency updates, performance check with 120 photos, independent security review (including `pg_net` exposure, captcha and sign-in rate limits, build-time secret check) | no open Critical or High |
| 3 Beta launch | Production project, migrations, functions, secrets, auth and SMTP, backup and restore rehearsal, final regression, APK and tester onboarding | restore proven; owner approves activation and distribution |

Out of scope: web, analytics, scale work beyond 12 users.

Risks: the Free project pauses after a week of inactivity; Android vendor battery limits can delay reminders; no physical-device behaviour has been verified on Android in any phase.
