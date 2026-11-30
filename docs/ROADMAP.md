# Ourviyo: Roadmap

Development is **cloud-first** (see `docs/DEV_ENVIRONMENT.md`): a dedicated Supabase Free project `ourviyo-dev` with synthetic data only, and a separate production project before real beta users. Only **Phase 0 and Phase 1A** are complete. Each later phase needs its own approval. Every phase ends with `npm run lint`, `npm run typecheck` and relevant tests, plus owner sign-off. Dependencies are installed only with approval, at the phase that needs them (Expo packages with `npx expo install`). Product decisions are in `docs/PRD.md`.

| Phase | Scope | Exit criteria |
|---|---|---|
| 0 Foundations (complete) | CLAUDE.md, 6 agents, docs, `.gitignore`, `.env.example`, `typecheck` script | Docs reviewed and consistent |
| 1A Development tooling and baseline (complete) | Documentation hardening and verified infrastructure facts (`bbe82af`); web-only template cleanup, ESLint, Supabase CLI and config (`4b2e329`); local stack evaluated and then retired from the daily workflow | Typecheck and lint clean; no migrations, backend functions, client dependencies or hosted resources |
| 1B Cloud development environment setup | Owner creates `ourviyo-dev` (Free) following `docs/DEV_ENVIRONMENT.md`; link through the IPv4 pooler; environment variable and permission-rule setup; project-reference guard for tests; verification of the scheduler (`pg_cron`, `pg_net`), remote pgTAP and connectivity; an infrastructure-only migration for extensions. **No product tables or backend functions.** | Project linked; scheduler and remote pgTAP verified or limitations recorded; advisors baseline recorded; no secrets in Git or logs |
| 1C Database migrations, security and backend implementation | Migrations, RLS, Storage policies, `app_config`, time helpers (with explicit-instant variants), `ensure_frozen`, membership periods, `is_story_viewable`, deletion and job tables, hardened functions, submission and membership RPCs, generated types, test harnesses | The acceptance tests below pass against `ourviyo-dev`; tests that need local infrastructure or CI run there and are reported, never skipped |
| 2 App shell and auth | Replace template screens, Supabase client, email OTP with custom SMTP, secure session, auth gate, time zone detection and `set_timezone`, age-gate mechanism (from D13), publishable-key variable naming | Sign in/out on iOS and Android dev builds |
| 3 Circles | Create, invite (link and code), join, leave, remove, ownership transfer, photo-limit setting, circle deletion workflow | Two accounts share a circle; caps (20, 5) hold under concurrent operations |
| 4 Daily photo | Camera and gallery, single on-device compression and thumbnail, caption, multi-circle destination picker, begin and commit upload, replace and remove, cleanup jobs, contribution RPCs | Direct Storage denial tests pass; deadline and DST tests pass; partial multi-circle success works; metadata stripped on real devices |
| 5a Reveal and manifest | Freeze and finalization jobs, manifest generator and revisions, per-viewer reveal, signed-URL path, collage and memories archive, deletion regeneration | Next-morning reveal correct across zones; deletion regenerates only the affected chapter; determinism fixtures pass |
| 5b Animated story | Reanimated player, chapters, adaptive layouts (designed by the UI/UX designer and mobile engineer), reduced motion, low-end performance | Frame-rate and memory budgets met on a low-end Android and older iPhone with 120 photos |
| 6 Notifications | Push tokens, preferences, dynamic capture reminders (D11), highlight-ready push, consolidation, deep links, quiet hours (once defined) | Reminders and pushes correct on both platforms; duplicates and stale sends handled |
| 7 Production environment, hardening and beta distribution | Separate production project (explicit approval; plan allowances), CI-driven migration deploys, backups and Storage export, security review, performance, compliance items (D13), account deletion end-to-end, EAS build, TestFlight and Play internal track | Beta ready for at most 12 testers |

5a/5b is a **proposed** split of the original Phase 5 and is scope-neutral.

## Phase 1B detail (not started; needs explicit approval)
**Environment [Approved]:** Supabase Cloud Free, project `ourviyo-dev`, synthetic data only, everything in GitHub, a separate production project before real users, no experiments on production data. No paid resource is created.

**Owner actions** (the agent never holds the database password, an access token or a secret key): create the account and organization, create the project and choose the region (Singapore, `ap-southeast-1`, is approved), store the database password in a password manager, run `supabase login` and `supabase link`, and add the recommended permission rules. Step-by-step guidance and the safe migration workflow are in `docs/DEV_ENVIRONMENT.md`.

**Agent work after the project exists:** the project-reference test guard, the extension migration (`pg_cron`, `pg_net`, Vault) after review, and the verification tasks in `docs/DEV_ENVIRONMENT.md` section 7: a one-minute no-op scheduler job, a remote pgTAP smoke test, pooler connectivity, usage and egress observation, and the advisors baseline.

**Verified in Phase 1A (2026-11-28; details in `docs/ARCHITECTURE.md` section 13):** free-tier quotas (500 MB database, 1 GB storage, separate 5 GB uncached and 5 GB cached egress), 1-week inactivity pause, no free-tier backups and no Storage objects in database backups, custom SMTP required for email OTP, one-minute `pg_cron` schedules documented, Edge Function limits, batch signed URLs, no Image Transformations on free, Free-plan direct connections IPv6-only (this Mac needs the IPv4 session pooler), project-scoped roles only on Team and Enterprise, publishable and secret API keys, `expo-localization` and Expo push facts.

**Still to confirm:** whether `pg_cron` is plan-restricted, cached-versus-uncached treatment of signed-URL downloads, `cron.job_run_details` default retention, whether `supabase test db --remote` and `db diff --remote` need a container runtime, and the free-plan connection limits.

**Status (2026-11-28):** login works; the read-only baseline, migration history and advisors are recorded and the project is clean (`docs/DEV_ENVIRONMENT.md` section 9). Pending, with the owner's approval: remote pgTAP smoke test, applying the two infrastructure migrations, and the scheduler probe. The link is recorded in the repository folder; commands still pass an explicit `--remote=<ref>`. Both migrations were reviewed and changed to run as `postgres`; a rolled-back probe (`supabase/verification/migration_role_probe.sql`) is the first step of the execution plan in `docs/DEV_ENVIRONMENT.md` section 9.

## Phase 1C detail (not started; needs explicit approval after 1B)
**Work:** migrations for the tables in `docs/DATABASE_SCHEMA.md`; RLS and Storage policies; helper and `ensure_frozen` functions; the minimal membership and submission RPCs needed to test policies; time-dependent functions with private explicit-instant variants so tests do not wait on the clock; generated types; the test harnesses in `docs/DEV_ENVIRONMENT.md` section 5.

**Acceptance tests:**
- Non-members read nothing (tables, manifests, Storage).
- Before reveal, other members are denied for list, download and createSignedUrl; the author is not.
- Members can see who contributed, and nothing else.
- Late joiner, rejoiner (gap dates), former and removed members behave per D15/D17.
- Time helpers across DST, midnight-gap zones, UTC+14 and UTC-12; the London/Los Angeles coincidence.
- `ensure_frozen` holds when the scheduler is idle (join, limit change and submission cannot cross the boundary).
- Concurrency: joins at 19 to 20 members, a user's sixth circle, limit change racing a freeze.

**Additional Phase 1C requirements and tests (architecture review findings; engineering refinements, no product change):**
1. Lock order user -> circle -> story -> member-day is never reversed. Test interleavings for deadlock, including submission versus join, limit change, circle deletion and finalization.
2. **Replacement at the limit:** an atomic replacement succeeds when the member already has the maximum photos, and the count stays unchanged.
3. **One pending replacement per photo:** two concurrent replacements of the same photo are refused (second gets "replacement in progress"); a repeated identical request returns the same row.
4. **Idempotency per destination circle:** one request ID per circle; the same ID reused for another circle or target returns `idempotency_conflict`; retries do not duplicate.
5. **Expired pending cannot block slots:** an expired pending post is released at request time (no sweeper needed) for both slot and replacement indexes, and its late commit is refused.
6. **Commit rechecks:** commit after the caller left or was removed, after the circle was deleted, after account deletion was requested, after the window closed (server clock, checked after locks), against a post owned by another user, and with a vanished replacement target are all refused.
7. **Finalization barrier:** a commit racing finalization at the deadline either lands in the manifest or is refused; none is lost or admitted late.
8. **No stale manifest:** deleting a post marks the manifest stale in the same transaction, no manifest is served until regeneration completes, and the deleted photo is unreachable in the interim; regeneration failure stays fail closed.
9. **Function hardening:** execute revoked from **PUBLIC** and the Data API roles and granted explicitly (a function with only the API roles revoked must still be refused to `anon` through PUBLIC), the function default-deny trigger including `CREATE OR REPLACE`, extension functions undisturbed, fixed empty `search_path` (shadowing attack test), `security definer` only outside `public`, actor only from `auth.uid()`, no caller-supplied viewer ID. Automated by `020_function_privilege_audit`, `030_table_rls_audit` and `010_security_baseline` (pgTAP).
10. **Author exceptions end with deletion:** after circle deletion or account-deletion request, authors cannot list, download or sign their own photos; the deletion workflows themselves still complete.
11. **Travel and DST windows:** eastward and westward jumps, shortened windows, empty windows (`has_window = false`), nonexistent local midnight or 06:00, reminder pruning outside the window, F unaffected by empty windows, and no overlap or repetition; and **cross-circle zone differences** (a zone change between two circles' freezes of the same date yields independent snapshots, `get_submission_options` returns each circle's own deadline and remaining capacity, multi-circle submissions validate and succeed or fail independently, and nothing delays a zone update to synchronize circles).
12. Corresponding **database (pgTAP), RLS, Storage API and concurrency tests** for all of the above, run as mapped in `docs/DEV_ENVIRONMENT.md` section 5. Two cases genuinely need more than the cloud project and are reported rather than skipped: **controlled lock interleavings** (a multi-connection client, owner approval for a driver or `psql`) and **empty-database migration replay and drift detection** (a container runtime on demand, or CI).
13. **Platform exposure guard:** `040_platform_schema_exposure` pins the exact reviewed Supabase-managed exposure (schema privileges, the 12 `net` function signatures per role, every table privilege per role and table, no column-level grants, the `net` sequences, GraphQL inert because `pg_graphql` is not installed) and fails on any other difference or if a platform role loses access. Accepted development risk, to be reassessed before any real-user beta.
14. **Test safety:** project-reference allow-list guard, synthetic data prefix, teardown, never against production.

## Deferred decisions (by phase)
- Phase 1B: hosted region is decided (Singapore, `ap-southeast-1`); remaining: owner confirmation of the permission rules, whether to keep the GitHub repository public, and approval of each remote change.
- Phase 2: D16 brand (as it affects the shell), age-gate mechanism, publishable-key variable naming.
- Phase 3: ownership-transfer consent and notification, removal powers beyond the basics.
- Phase 4: D14 final signed-URL TTL, derivative sizes from measurements.
- Phase 6: quiet-hours definition, notification volume cap.
- Phase 7: production project and plan decision, D13 compliance (privacy policy, terms, report/block, legal retention, app-store requirements), distribution accounts and costs, CI approval.

## Tooling status
Installed and approved: Supabase CLI 3.4.0 (Homebrew), ESLint (`eslint` 9, `eslint-config-expo`), while OrbStack, installed and evaluated in Phase 1A, was uninstalled with its Ourviyo images and volumes (owner-approved); a container runtime is reinstalled only on demand for the two tests that need one. Still deferred, each added only with approval and after checking SDK 58 docs: a Postgres driver or `psql` for interleaving tests, GitHub Actions CI, a test runner (Jest, jest-expo, RNTL), validation library, server-state library, supabase-js, secure-store, `expo-localization` (installed in Phase 2), notifications, camera and image picker, `expo-image-manipulator`.
