# Private beta launch checklist (target 17 December 2026, at most 12 users)

Public release planning moved to `docs/RELEASE.md` (14 December 2026).

Status: `[x]` done and verified, `[ ]` open. Distribution, any purchase and production notifications each need the owner's approval.

## Blockers before inviting anyone
- [x] Photo reporting and member blocking, enforced by the database (migration 28; pgTAP 340), with in-app actions
- [x] Privacy policy and terms, in the app and in `docs/PRIVACY.md` / `docs/TERMS.md`
- [ ] Owner reads and accepts the privacy policy and terms
- [x] Account deletion in the app (existing; covers the new tables by cascade)
- [x] Independent security review: no Critical or High defect in photo access paths
- [x] Second review of reporting, blocking, sign-up and backup code: no Critical or High; Medium findings fixed (migration 31, restore safeguards)
- [x] Invite-only sign-up hook written (migration 29; pgTAP 350)
- [x] Production project created (Tokyo); 30 migrations, 3 functions, scheduler and Vault URLs in place (14 December)
- [x] Production matches development: RLS, grants, functions, policies, bucket, triggers, scheduler (`scripts/setup/prod-verify.py`); notifications off; functions reject anonymous calls
- [ ] Production Edge secret `EXPO_ACCESS_TOKEN` (needed before notifications) and EAS `production` variables
- [x] Production sign-in settings applied; an uninvited address is refused with a code and with a password
- [x] Code delivery, six digits and password refusal checked with the owner's account (14 December); test password and session removed
- [ ] Tester email addresses added to the allow-list; code delivery checked
- [ ] Restore rehearsed with a development backup, then a first production backup (`scripts/ops/backup.py`)
- [x] APK built against production and checked (build 1.0.0 (2), commit `0b075c2`, update channel `production`)
- [ ] Production APK installed on the owner's phone; smoke tests passed
- [ ] Photo end-to-end suite passed (development)
- [ ] Android device: morning highlight, playback, collage, Memories
- [ ] Android device: report and block between two accounts; second account sees nothing before 8 AM
- [ ] Android device: quiet hours, reminders off, highlights off
- [ ] Before notifications: make the highlight notification skip stories where everything is hidden from the recipient
- [ ] Decision: enable production notifications

- [x] Download page (`website/`) and GitHub release `android-v1.0.0-2` published (14 December)
- [ ] Download page live on Vercel and checked from a phone

## iOS (parallel)
- [x] Simulator build compiles (14 December; not yet run on a simulator or iPhone)
- [ ] Owner decision and purchase: Apple Developer Program
- [ ] APNs key, TestFlight build, review account for Apple, Beta App Review
- [ ] Same device checks as Android

## Accepted for the beta, review before any public release
- The invite-only sign-up answer lets someone test whether a guessed address is on the list
- After a restore, deletions made since the backup must be repeated by hand
- Dependency patch updates reported by `expo-doctor`; three moderate `npm audit` findings in build tooling
- No captcha; sign-in code guessing is limited per IP address only
- Image dimensions are declared by the uploading device
- Reports are reviewed by the developer by query (weekly and on request): `select * from public.photo_reports where resolved_at is null;`

## After launch
Swipe to close the player, auto-hiding controls, consistent dark player buttons.

## Production setup, remaining owner steps
1. Production project, Authentication, Emails, SMTP Settings: the same Brevo settings as development (`docs/EMAIL_SETUP.md` section 3, step 4).
2. Approve applying the sign-in settings: `python3 -I scripts/setup/prod-config.py <ref>` shows the difference, `--push` applies it.
3. Send the production **publishable** key (public; never the secret key).
4. Before notifications are approved: Edge Functions, Secrets, add `EXPO_ACCESS_TOKEN`.

The owner adds their own address, and later the testers', in the SQL editor:

```sql
insert into public.signup_allowlist (email_sha256) values (sha256(convert_to(lower(trim('tester@example.com')), 'UTF8')));
```

## Backup and restore (weekly, owner-run)
```sh
python3 -I scripts/ops/backup.py save <project-ref>          # database, accounts and photos into ~/OurviyoBackups/
python3 -I scripts/ops/backup.py rehearse <backup-dir>       # development backup only; rolled back
python3 -I scripts/ops/backup.py restore <backup-dir> <ref>  # disaster: into a new project set up as above, with no accounts
```
The database password and secret key are typed at hidden prompts. Keep the Mac's disk encrypted (FileVault). People sign in again after a restore; push tokens may be refreshed by opening the app.
