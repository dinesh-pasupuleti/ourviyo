# Ourviyo: Architecture (draft, proposed)

Everything here is **[Proposed]** unless marked **[Confirmed]**. Nothing is implemented yet. Product choices are **TBD** per `docs/PRD.md`.

## Principles
- The client is untrusted. Postgres RLS, private Storage and Edge Functions enforce membership and photo visibility. The UI only reflects what the server allows.
- Simple and low cost: 10-20 beta users, Supabase free tier, Expo push, on-device rendering.

## Client (target layout; nothing created in `src/` yet)
```
src/
  app/                  routes only: (auth), (app)/(tabs), circle/[id], story/[circleId]/[date], join/[code]
  features/             auth, circles, daily-photo, story, memories, notifications
                        each: components/, hooks/, api.ts, types.ts
  lib/                  supabase client, env validation, time helpers
  components/ui/        design-system primitives
  providers/            session, query client
supabase/               migrations/, functions/, config
```
- Only `api.ts` files call Supabase. Screens -> hooks -> `api.ts`.
- Session stored in `expo-secure-store` (adapter). Client holds only URL + anon key.
- Server state library, validation library and others are deferred until approved.

## Highlight story: on-device manifest [Confirmed direction]
At reveal time the server writes an ordered **manifest** (references to photos, order, optional captions TBD). The app fetches authorized short-lived URLs and renders the animation on-device with Reanimated. **No server-side video/FFmpeg processing.**

## Security and privacy considerations

### 1. Photo visibility, including direct Storage API access
- Private bucket, no public URLs.
- Storage policies on `storage.objects`: before reveal, **SELECT only for the author**; after `reveal_at`, SELECT for **current** members of that circle. Reveal time is computed from the database clock, never a client value.
- Policies do not trust the object path alone; they join `circle_members` and the post row.
- INSERT allowed only for a current member, only to their own path, with size/MIME limits. No client-reachable listing of other users' objects.
- Required test: another member calling Storage REST directly (list, download, createSignedUrl) before reveal is denied.
- The service-role key is used only in Edge Functions.

### 2. Daylight saving time
Days are defined by an IANA time zone plus a stored `local_date`, never "+24h". Reveal instants are computed per date with the tz database so 23h/25h days and skipped/repeated local times behave correctly. Whose zone applies (user vs circle) is **TBD (D1)**. Tests for spring-forward and fall-back dates are required.

### 3. Signed URL expiry
Short TTL (**TBD, D14**), issued on demand after an authorization check, never stored in the DB or logs. A URL already issued works until expiry even if membership changes, which is why the TTL is short.

### 4. Photo deletion
Deleting removes the post row and the Storage object, and invalidates references in stories/manifests. Orphan cleanup job and account-deletion cascade needed. Retention, effect on past stories and backups are **TBD (D5)**.

### 5. Former-member access
Policies key on current membership (e.g. `left_at is null`), so leaving/removal blocks new signed URLs immediately. What former members keep and what remains in circle history is **TBD (D15)**. Already-issued URLs are bounded by the TTL.

### 6. Invite security
High-entropy random codes stored **hashed**; expiry, max uses, revocable/regenerable; rate-limited redemption via an RPC/Edge Function; authenticated redemption only; no enumerable circle IDs. Mechanism and who may invite are **TBD (D9)**.

### General
RLS on every table; never trust client-supplied `user_id`, `circle_id` or time; generated DB types; no PII/URLs/tokens in logs.

## Project agents and enforcement
Defined in `.claude/agents/`. Only `system-architect` and `security-reviewer` have a hard boundary (a `tools` allowlist of Read, Grep, Glob). `ui-ux-designer` has Write/Edit and the other three have Edit/Write/Bash; their path/command limits are prompt guidance, **not** a security boundary. Command-level limits belong in permission settings (suggested deny rules are in `CLAUDE.md`).

## Known issues
- `npm audit`: 3 moderate findings, one root cause: `minimatch` 7.0.0-11.0.0 DoS (GHSA-g3hv-75wg-m249) via `expo` -> `@expo/fingerprint`. Build/CLI tooling, not shipped in the app bundle. `npm audit fix --force` would downgrade Expo to SDK 52 and must not be used. Revisit with a normal SDK 58 patch bump (`npx expo install --fix`) after owner approval.
- No test runner installed yet.
