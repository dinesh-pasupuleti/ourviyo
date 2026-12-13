# Private beta launch checklist (target 17 December 2026, at most 12 users)

Status: `[x]` done and verified, `[ ]` open. Distribution, any purchase and production notifications each need the owner's approval.

## Blockers before inviting anyone
- [x] Photo reporting and member blocking, enforced by the database (migration 28; pgTAP 340), with in-app actions
- [x] Privacy policy and terms, in the app and in `docs/PRIVACY.md` / `docs/TERMS.md`
- [ ] Owner reads and accepts the privacy policy and terms
- [x] Account deletion in the app (existing; covers the new tables by cascade)
- [x] Independent security review: no Critical or High defect in photo access paths
- [x] Invite-only sign-up hook written (migration 29; pgTAP 350)
- [ ] Production project created; migrations, functions, scheduler and secrets in place
- [ ] Production sign-in settings: OTP-only hook, invite-only hook, code-only emails, email sender, MFA off; password probe SAFE
- [ ] Tester email addresses added to the allow-list; code delivery checked
- [ ] Backup taken and restore rehearsed; backups older than 35 days destroyed
- [ ] APK built against production (`eas build --profile beta`) and installed on the owner's phone
- [ ] Photo end-to-end suite passed (development)
- [ ] Android device: morning highlight, playback, collage, Memories
- [ ] Android device: report and block between two accounts; second account sees nothing before 8 AM
- [ ] Android device: quiet hours, reminders off, highlights off
- [ ] Decision: enable production notifications

## iOS (parallel)
- [ ] Simulator build compiles
- [ ] Owner decision and purchase: Apple Developer Program
- [ ] APNs key, TestFlight build, review account for Apple, Beta App Review
- [ ] Same device checks as Android

## Accepted for the beta, review before any public release
- Dependency patch updates reported by `expo-doctor`; three moderate `npm audit` findings in build tooling
- No captcha; sign-in code guessing is limited per IP address only
- Image dimensions are declared by the uploading device
- Reports are reviewed by the developer by query (weekly and on request): `select * from public.photo_reports where resolved_at is null;`

## After launch
Swipe to close the player, auto-hiding controls, consistent dark player buttons.
