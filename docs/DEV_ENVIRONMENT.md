# Ourviyo: Development Environment (cloud-first)

Engineering environment, not product scope. Product decisions are in `docs/PRD.md`; design is in `docs/ARCHITECTURE.md` and `docs/DATABASE_SCHEMA.md`. Tags: **[Approved]** owner decision; **[Delegated]** engineering choice; **[Verified]** checked against official docs or the CLI on 2026-11-28; **[Unverified]** to confirm in Phase 1B.

## 1. Strategy [Approved]
- Development is **cloud-first**: Supabase Cloud Free, a dedicated project named `ourviyo-dev`, **synthetic data only**.
- Migrations, application code and tests live in GitHub. The repository is the source of truth; the dashboard is for inspection, not for schema changes.
- A **separate production project** is created before real beta users are invited, subject to plan allowances and explicit approval. Production is never used for experiments, and no real user data enters `ourviyo-dev`.
- All approved product decisions, security requirements and architecture are unchanged.

| Environment | Purpose | Data | Created |
|---|---|---|---|
| `ourviyo-dev` (Supabase Free) | Development, tests, scheduler and policy verification | Synthetic only | Phase 1B, with owner approval |
| `ourviyo-prod` (name proposed) | Real beta users | Real | Phase 7, with explicit approval |
| Local stack (container runtime plus CLI) | Optional, on demand, **not currently installed** (see section 6) | Throwaway | Evaluated in Phase 1A with OrbStack, then removed |

Two active free projects are allowed per owner or admin **[Verified]**, so dev plus prod fit on Free. Whether production should stay on Free (1-week inactivity pause, no automatic backups) is decided before real users, as recorded in `docs/ARCHITECTURE.md` section 13.

## 2. Setting up `ourviyo-dev` (owner steps; nothing here is done yet)
1. **Account.** Sign in at supabase.com (GitHub or email) and turn on multi-factor authentication for the account. Create a **dedicated organization** for Ourviyo on the Free plan and put no other projects or people in it. Project-scoped roles exist only on Team and Enterprise plans **[Verified]**, so on Free every member and every access token reaches **all** projects in the organization; a dedicated organization is the available boundary.
2. **Create the project:** New project, name `ourviyo-dev`, plan **Free**. Do not enable any paid add-on (compute upgrade, IPv4 add-on, point-in-time recovery). Stop at any step that shows a price.
3. **Region.** A project lives in one region and **cannot be moved** (only migrated to a new project) **[Verified]**. Available regions include Mumbai (`ap-south-1`), Singapore, Tokyo, Sydney, London, Frankfurt, Ireland, Stockholm, US East and West, Canada and São Paulo, or a general region (Americas, Europe, APAC). The region also fixes where data is stored (D13). **Recommendation: Mumbai (`ap-south-1`)**, because this development machine's time zone is India; choose the region closest to most testers instead if that differs. Production may be a different region; this is the owner's call.
4. **Database password.** Generate 24 or more random characters in a password manager and store it **only there**. Never put it in the repository, an env file, chat, a log, a prompt, or shell history. The CLI asks for it interactively, or it can be set for a single command (`SUPABASE_DB_PASSWORD=... supabase ...`), never exported in a profile. If it is ever exposed, reset it in the dashboard (Database settings) and treat it as compromised.
5. **CLI sign-in.** In your own terminal (not through the agent) run `supabase login` (browser flow). The access token is account-wide. Sign out with `supabase logout` when idle and revoke unused tokens under Account, Access Tokens. Do not paste a token anywhere.
6. **Link.** `supabase link --project-ref <ref>`. The project reference is in the dashboard URL and is not a secret. **This Mac has no IPv6, and Free-plan direct connections are IPv6-only, so the CLI must use the shared pooler in session mode (IPv4)** **[Verified]**. `link` uses the pooler by default; do not pass `--skip-pooler`.
7. **Keys and environment variables** **[Verified]**:
   - Supabase now issues a **publishable key** (`sb_publishable_...`, safe in the app and in the repository's docs) and a **secret key** (`sb_secret_...`, bypasses RLS). The legacy `anon` and `service_role` JWT keys are being deprecated in early 2027, so new work uses the new keys.
   - Client `.env.local` (git-ignored) holds only the project URL and the **publishable** key. `.env.example` still names the variable `EXPO_PUBLIC_SUPABASE_ANON_KEY`; rename it to a publishable-key name when the first client code needs it (Phase 2), with owner approval.
   - The **secret key**, database password and access token are never in the client, the repository or the agent's environment. Edge Function secrets are set by the owner (`supabase secrets set` or the dashboard).
8. **Auth and project configuration** are code: keep them in `supabase/config.jsonc` and apply with the owner running `supabase config push` (the CLI lists `config diff`, `pull`, `push`, `validate`). Do not change Auth settings by hand in the dashboard. For synthetic test users the dev project turns email confirmation off; custom SMTP for real OTP email arrives in Phase 2 (the built-in sender only delivers to team addresses, 2 per hour) **[Verified]**.

## 3. Safe migration workflow [Delegated]
- Create each change with `supabase migration new <name>` and write the SQL by hand. **Forward-only**: a mistake is fixed by a new migration, not by editing an applied one. Storage buckets, Storage policies, RLS, functions, grants and extensions are all in migrations.
- Review the diff in Git. Then, against `ourviyo-dev` only: `supabase db push --dry-run`, review the listed migrations, then `supabase db push`.
- After each push: `supabase db advisors --remote --fail-on error` (security and performance), `supabase db lint --remote`, and `supabase test db --remote` (section 5).
- Confirm history parity with `supabase migration list` (local files against the remote history table).
- Types are generated with `supabase gen types --remote`; where they are saved needs approval (Phase 1C, likely `src/`).
- **No undocumented schema changes.** If the dashboard was used, run drift detection (`supabase db diff --remote`, which builds a shadow database from `supabase/migrations` and so needs a container runtime, section 6) and capture the result as a migration or revert it.
- `supabase db reset --remote` wipes the target and is allowed only against `ourviyo-dev` with explicit approval each time. It is never run against production.
- Production (Phase 7): migrations are applied from CI after a manual approval step, following Supabase's environments guide (GitHub Actions with a project-scoped secret for the access token and database password), not from a laptop.

## 4. Restricted access for development agents [Approved direction, Delegated details]
- **The agent works in the repository.** It writes migrations, tests and docs and may hold only non-secrets: project URL, project reference, publishable key.
- **The agent never holds** the database password, an access token, a secret or `service_role` key, or Edge Function secrets. Run any command that needs a secret yourself, in your own terminal.
- **Residual risk (be aware):** after `supabase login`, the CLI stores a token on the machine, and any `supabase` command the agent runs uses it with account-wide power. Reduce this with the dedicated organization above, the permission rules below, signing out when idle, and running secret-bearing and destructive commands yourself.
- **Recommended permission rules** for `.claude/settings.local.json` (yours to add; not applied automatically):
  - Allow (read-only or non-remote): `Bash(supabase migration list:*)`, `Bash(supabase db advisors:*)`, `Bash(supabase db lint:*)`, `Bash(supabase gen types:*)`, `Bash(supabase test db:*)`, `Bash(supabase migration new:*)`, `Bash(supabase config validate:*)`.
  - Ask every time: `Bash(supabase db push:*)`, `Bash(supabase db query:*)`, `Bash(supabase db diff:*)`, `Bash(supabase db dump:*)`.
  - Deny: `Bash(supabase db reset:*)`, `Bash(supabase projects:*)`, `Bash(supabase config push:*)`, `Bash(supabase secrets:*)`, `Bash(supabase login:*)`, `Bash(supabase logout:*)`, `Bash(supabase link:*)`, `Bash(supabase orgs:*)`, `Bash(supabase branches:*)`, `Bash(supabase backups:*)`, `Bash(supabase domains:*)`, `Bash(supabase network-bans:*)`, `Bash(supabase network-restrictions:*)`, `Bash(supabase ssl-enforcement:*)`, `Bash(supabase sso:*)`, plus the existing git and env rules in `CLAUDE.md`.
- **Test credentials:** synthetic users are created by sign-up with the publishable key and random per-run passwords held only in memory. Test code refuses to run unless the target project reference equals the `ourviyo-dev` entry in a committed allow-list, so a wrong link can never run tests against production.

## 5. Testing without a continuously running local stack
All of the Phase 1C acceptance criteria in `docs/ROADMAP.md` remain. They run as follows.

| Test type | How it runs | Notes and limits |
|---|---|---|
| **pgTAP** (RLS, functions, constraints, time helpers, grants) | `supabase test db --remote` against `ourviyo-dev`. Each file is `begin; ... rollback;` and creates pgTAP inside the transaction (`create extension if not exists pgtap with schema extensions`), impersonating synthetic users with `set local role` and JWT claims. Nothing persists. | The extension and this pattern were verified on the local stack. **[Unverified]** whether the remote runner needs a container runtime (the pgTAP runner may run in a container); if it does, a container runtime is installed on demand or CI is used, and the test is not skipped. |
| **Time and DST logic** | Time-dependent functions have private variants that take an explicit instant (`as_of`), and the public ones pass the clock. pgTAP therefore tests spring-forward, fall-back, UTC+14, UTC-12 and the freeze and finalization timelines without waiting. | Design requirement for Phase 1C. |
| **Storage policies** | Two layers: (a) pgTAP against the `storage.objects` policies by role impersonation; (b) **API-level** tests with Node's built-in `fetch` and `node:test` (no dependency), where synthetic users call Storage REST (list, download, sign, upload) as other users and assert denial. | Layer (b) runs against `ourviyo-dev` and cleans up through the account-deletion RPC; a documented cleanup SQL (synthetic prefix) covers leftovers. |
| **Concurrency: outcome races** (caps at 19 to 20 members, sixth circle, double redemption, concurrent replacements, idempotent retries, limit change versus freeze) | Parallel RPC calls (`Promise.all`) as different synthetic users through the Data API, asserting the invariants (for example exactly one winner). | These rows must commit, so they run only on `ourviyo-dev`, with the project guard, a synthetic prefix and teardown. |
| **Concurrency: controlled interleavings** (lock order, deadlock, finalization barrier, commit versus circle deletion) | A client that holds several **session-mode** database connections (through the IPv4 session pooler) and coordinates with advisory locks. | **Needs a multi-connection client** that does not exist yet: a Postgres driver as a dev dependency or the `psql` client (neither is installed). It needs owner approval in Phase 1C. This is a real limitation, not a reason to skip the tests. An in-database approach using `dblink` is an unverified alternative. |
| **Scheduler (pg_cron and pg_net)** | Verified in the cloud project (section 7). Tick logic is tested through its SQL functions with `as_of`. | `pg_cron` plan restriction and default job-history retention are **[Unverified]** until run. |
| **Empty-database replay** (every migration applies to a fresh database; catches missing objects) | Needs a throwaway database. Free allows only two projects (dev and prod), so there is no spare cloud project. Use the **local stack on demand** (install a Docker-compatible runtime, for which Supabase recommends OrbStack on macOS, then `supabase db reset` and `supabase test db`), or a GitHub Actions job (as in Supabase's environments guide). | **Genuine limitation:** this test requires local infrastructure or CI. Until CI exists, run it locally before each production deploy. |
| **Schema drift detection** | `supabase db diff --remote` (shadow database from migrations) | Also needs a container runtime. |
| **Migration validation** | `db push --dry-run`, `db advisors`, `db lint`, history parity (`migration list`), and a push to `ourviyo-dev` | No local stack needed. |

Guards applied to every remote test: allow-listed project reference only, synthetic data only (prefix), teardown in `finally`, never against production, never printing a credential, and no tracked output containing tokens.

## 6. Local stack (optional, not currently installed)
Phase 1A proved it works (OrbStack 2.2.5, Supabase CLI 3.4.0, Postgres 17.12, Auth, Storage, Studio, Mailpit, pgTAP 1.3.3; about 5.8 GB of images and 0.8 GiB of container memory, started with `-x realtime,imgproxy,edge-runtime,logflare,vector,supavisor`). It held no product data. On the owner's approval, OrbStack, its Ourviyo containers, images and volumes, and its data were then removed to free disk space; the Supabase CLI, `supabase/config.jsonc`, source code and tooling were kept. It remains the basis for the two tests that need a container runtime (empty-database replay and drift detection) until CI exists: reinstall a Docker-compatible runtime on demand (about 6 GB of disk for the images; check free space first), then `supabase start -x realtime,imgproxy,edge-runtime,logflare,vector,supavisor` and `supabase stop` (`--no-backup` also deletes the data volumes).

## 7. Verification tasks for Phase 1B (not done yet)
1. **Scheduler:** with approval, enable `pg_cron`, `pg_net` and Vault through a reviewed infrastructure migration, schedule a one-minute no-op job, confirm at least three runs and their timing in `cron.job_run_details`, then unschedule it. Record whether `pg_cron` is allowed on Free, the run history size, and the interval actually achieved. Add the daily `job_run_details` cleanup.
2. **pgTAP on the remote:** run a one-file smoke test with `supabase test db --remote`; record whether a container runtime was needed.
3. **Connectivity:** confirm the session pooler works from this IPv4-only network for `link`, `db push` and `test db`, and note the free-plan connection limits shown in the dashboard.
4. **Usage:** read the dashboard usage page for storage, uncached and cached egress after the first Storage tests, to settle whether signed-URL downloads count as cached egress.
5. **Advisors:** run `supabase db advisors --remote` on the empty project and record the baseline.

## 8. Production environment (Phase 7)
A separate project, created only with explicit approval after the plan, backup and cost review. It gets its own database password and keys, migrations applied from CI with manual approval, no synthetic test runs, scheduled database export plus a **separate** Storage export (Free has no backups, and database backups exclude Storage objects **[Verified]**), and the checks in `docs/ARCHITECTURE.md` section 13.
