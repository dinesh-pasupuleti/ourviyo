@AGENTS.md

# Ourviyo: project context

Ourviyo is a private social memories app for close friends. Users create private circles, invite friends, and each member shares up to the circle's daily photo limit (1, 4 or 6; default 4), choosing which circles receive each photo. Photos stay hidden from other members until each member's next simultaneous 6 AM reveal (the first 6 AM, in each member’s own time zone, after the last member’s day has ended), when they get a shared animated highlight story. Members can revisit past memories, and dynamic daily reminders encourage participation.

Status: released, in beta validation: feature freeze, production deployments frozen (see `docs/ROADMAP.md`, "Beta validation"). Only critical production bugs, security/privacy issues, data integrity issues, licensing compliance and significant user-reported usability problems are in scope; no new features, deployments, APK builds, infrastructure changes or paid services without owner approval. The Android app (v1.2.0, with over-the-air updates) and the iPhone web app (PWA) are live in production on a shared backend; see `README.md` for the current feature list and `docs/ROADMAP.md` for history. Product decisions are in the `docs/PRD.md` Decisions Register: only **[Approved]** items are decided. **[Default]** and **[Unresolved]** items (D13, D14, D16 and the listed unresolved items) must not be implemented or assumed without owner approval.

## Stack
React Native + Expo SDK 58 + TypeScript (strict), Expo Router, Supabase (Auth, Postgres, Storage, Edge Functions), Expo Notifications, Reanimated. Target: Android + iOS, low-cost MVP with an initial production limit of 25 confirmed accounts, configurable by the owner (circle cap 20, 5 circles per user). The iPhone version is a PWA built from the same code (`docs/PWA.md`); other web use is out of scope. npm project (`package-lock.json`): use `npx`.

Follow AGENTS.md: check `https://docs.expo.dev/versions/v58.0.0/` before touching any Expo/RN API, and install packages only with `npx expo install`.

## Docs
`docs/PRD.md`, `docs/ARCHITECTURE.md`, `docs/DESIGN_SYSTEM.md`, `docs/DATABASE_SCHEMA.md`, `docs/ROADMAP.md`, `docs/DEV_ENVIRONMENT.md`. Keep them in sync with code. Distinguish confirmed requirements from proposals.

## Coding standards
- Strict TypeScript: no `any`, no unchecked casts; validate external data (API, deep links, push payloads) at the boundary.
- Routes in `src/app/` stay thin; feature code goes in `src/features/<name>/` (components, hooks, `api.ts`, types). Only `api.ts` files talk to Supabase.
- Use the `@/` alias. Reuse `src/constants/theme.ts` tokens; no hardcoded colors/spacing.
- Keep it simple: no abstractions for hypothetical needs (initially at most 25 users).
- Stories are rendered **on-device** from a server-produced manifest. No server-side video processing.

## Security requirements
- Never commit secrets. Client holds only the Supabase URL + anon key (`EXPO_PUBLIC_*`). Service-role key lives only in Edge Function secrets.
- Photo visibility and circle membership are enforced by the backend (RLS + Storage policies + Edge Functions), including direct Storage API access. Never rely on client checks or client-supplied time/user/circle IDs.
- Private storage bucket only; signed URLs are short-lived, issued after an authorization check, never stored or logged.
- RLS on every table. Invite codes stored hashed, expiring, revocable.
- Functions: revoke execute from **PUBLIC** (PostgreSQL grants it by default) as well as `anon`, `authenticated` and `service_role`, then grant only the intended roles. `security definer` functions: owned by `postgres`, fixed empty `search_path`, schema-qualified names, never in `public`, authenticated caller validated, never a caller-supplied user or viewer ID (see `docs/ARCHITECTURE.md` section 6).
- Every application table enables RLS and grants explicitly in its own migration; the automatic-RLS trigger is only a backstop.
- No client-callable function builds SQL from caller input (a client role could reach `pg_net` through it), and `pg_net` headers carry only a purpose-limited scheduler token, never a service or secret key. `pg_graphql` stays uninstalled; installing it needs a new exposure review (`docs/DEV_ENVIRONMENT.md` section 9).
- No PII, photo URLs or tokens in logs.
- The GitHub repository is public: never commit or print secrets, project references or URLs, or anything private (see `docs/DEV_ENVIRONMENT.md`).
- Consider DST/time zones, photo deletion, and former-member access in every backend change (see `docs/ARCHITECTURE.md`).

## Workflow
1. Plan, get approval, then implement.
2. Do not install dependencies, create cloud resources, deploy, commit or push without explicit approval.
   Development is **cloud-first** (`docs/DEV_ENVIRONMENT.md`): a Supabase Free project `ourviyo-dev` with synthetic data only, schema changes only through reviewed CLI migrations (never the dashboard), and a separate production project later. Never put the database password, an access token or a secret/service-role key in Git, logs, prompts or the agent's environment; the owner runs commands that need them. Never run `supabase db reset`, `projects`, `config push`, `secrets` or `link` against any remote without explicit approval, and never run tests against anything but the allow-listed dev project.
3. Before declaring a task done run `npx expo lint` and `npm run typecheck`, plus, for database changes, the Docker-free pgTAP runner `scripts/test-db.sh` (the owner runs it in their own terminal because it needs the database password; see `docs/DEV_ENVIRONMENT.md`). Any temporary scheduler job must self-expire (10 minutes by default) and be checked and cleaned up in the same session.
4. Known issue: `npm audit` reports 3 moderate findings (minimatch via expo -> @expo/fingerprint). Do NOT run `npm audit fix --force` (it downgrades Expo to SDK 52).

## Agents (`.claude/agents/`)
Work in the main session by default. Invoke a specialized agent only when a task needs isolated deep work or independent review (Pro usage is limited). Only `system-architect` and `security-reviewer` have an enforced read-only `tools` allowlist. The other four have Write/Edit and/or Bash; their scope limits are guidance, not a boundary. Command-level limits belong in permission rules.

Recommended permission deny rules (for the user to add to `.claude/settings.local.json`; not applied automatically):
`Bash(git push:*)`, `Bash(git commit:*)`, `Bash(npm install:*)`, `Bash(npm audit fix:*)`, `Read(./.env*)` (re-allow `.env.example` as needed), plus the Supabase CLI allow, ask and deny lists in `docs/DEV_ENVIRONMENT.md` section 4.
