@AGENTS.md

# Ourviyo: project context

Ourviyo is a private social app for close friends. Users create private circles, invite friends, and each member submits one daily photo. Photos stay hidden from other members until the next morning, when everyone gets a shared animated highlight story of the previous day. Members can revisit past memories, and daily reminders encourage participation.

Status: Phase 0 (foundations). See `docs/ROADMAP.md`. Product decisions marked **TBD** in `docs/PRD.md` (Decisions Register) are NOT decided: do not implement or assume them without owner approval.

## Stack
React Native + Expo SDK 58 + TypeScript (strict), Expo Router, Supabase (Auth, Postgres, Storage, Edge Functions), Expo Notifications, Reanimated. Target: Android + iOS, low-cost MVP for 10-20 beta users. npm project (`package-lock.json`): use `npx`.

Follow AGENTS.md: check `https://docs.expo.dev/versions/v58.0.0/` before touching any Expo/RN API, and install packages only with `npx expo install`.

## Docs
`docs/PRD.md`, `docs/ARCHITECTURE.md`, `docs/DESIGN_SYSTEM.md`, `docs/DATABASE_SCHEMA.md`, `docs/ROADMAP.md`. Keep them in sync with code. Distinguish confirmed requirements from proposals.

## Coding standards
- Strict TypeScript: no `any`, no unchecked casts; validate external data (API, deep links, push payloads) at the boundary.
- Routes in `src/app/` stay thin; feature code goes in `src/features/<name>/` (components, hooks, `api.ts`, types). Only `api.ts` files talk to Supabase.
- Use the `@/` alias. Reuse `src/constants/theme.ts` tokens; no hardcoded colors/spacing.
- Keep it simple: no abstractions for hypothetical needs (10-20 users).
- Stories are rendered **on-device** from a server-produced manifest. No server-side video processing.

## Security requirements
- Never commit secrets. Client holds only the Supabase URL + anon key (`EXPO_PUBLIC_*`). Service-role key lives only in Edge Function secrets.
- Photo visibility and circle membership are enforced by the backend (RLS + Storage policies + Edge Functions), including direct Storage API access. Never rely on client checks or client-supplied time/user/circle IDs.
- Private storage bucket only; signed URLs are short-lived, issued after an authorization check, never stored or logged.
- RLS on every table. Invite codes stored hashed, expiring, revocable.
- No PII, photo URLs or tokens in logs.
- Consider DST/time zones, photo deletion, and former-member access in every backend change (see `docs/ARCHITECTURE.md`).

## Workflow
1. Plan, get approval, then implement.
2. Do not install dependencies, create cloud resources, deploy, commit or push without explicit approval.
3. Before declaring a task done run `npx expo lint` and `npm run typecheck`, plus relevant tests once a test setup exists (none yet).
4. Known issue: `npm audit` reports 3 moderate findings (minimatch via expo -> @expo/fingerprint). Do NOT run `npm audit fix --force` (it downgrades Expo to SDK 52).

## Agents (`.claude/agents/`)
Work in the main session by default. Invoke a specialized agent only when a task needs isolated deep work or independent review (Pro usage is limited). Only `system-architect` and `security-reviewer` have an enforced read-only `tools` allowlist. The other four have Write/Edit and/or Bash; their scope limits are guidance, not a boundary. Command-level limits belong in permission rules.

Recommended permission deny rules (for the user to add to `.claude/settings.local.json`; not applied automatically):
`Bash(git push:*)`, `Bash(git commit:*)`, `Bash(npm install:*)`, `Bash(npm audit fix:*)`, `Read(./.env*)` (re-allow `.env.example` as needed).
