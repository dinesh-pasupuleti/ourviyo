# Ourviyo: Roadmap (draft)

Only **Phase 0** is approved. Each later phase needs its own approval. Every phase ends with `npx expo lint`, `npm run typecheck` and relevant tests, plus owner sign-off. Dependencies are installed only with `npx expo install`, with approval, at the phase that needs them.

| Phase | Scope | Exit criteria |
|---|---|---|
| 0 Foundations (approved) | CLAUDE.md, 6 agents, docs, `.gitignore` and `.env.example`, `typecheck` script | Docs reviewed; lint/typecheck baseline reported; no app code changed |
| 1 Backend skeleton | Supabase project (owner approval), migrations, RLS, types | RLS tests prove non-members read nothing |
| 2 App shell and auth | Replace template screens, Supabase client, secure session, auth gate | Sign in/out on iOS and Android dev builds |
| 3 Circles | Create, invite, join, members | Two accounts share a circle |
| 4 Daily photo | Camera, compress, private upload, locked state | Direct Storage API denial test passes; DST tests pass |
| 5 Reveal and story | Reveal job, manifest, signed-URL path, on-device story player, memories | Next-morning reveal correct across time zones |
| 6 Notifications | Tokens, reminders, reveal push, deep links (dev build + credentials) | Reminders and deep links work on both platforms |
| 7 Hardening and beta | Security review, performance, compliance items, EAS build, TestFlight/internal track | Beta ready for 10-20 testers |

## Deferred tooling (not installed)
Test runner (Jest/jest-expo/RNTL), Supabase CLI and database tests, validation library, server-state library, supabase-js, secure-store, notifications, camera. Each is added only with approval.

## Blocked on owner decisions
See the Decisions Register in `docs/PRD.md` (D1-D16). Phases 4-6 cannot start until D1-D7 and D14 are decided.
