# Ourviyo: Roadmap

Only **Phase 0** is approved. Each later phase needs its own approval. Every phase ends with `npx expo lint`, `npm run typecheck` and relevant tests, plus owner sign-off. Dependencies are installed only with approval, at the phase that needs them (Expo packages with `npx expo install`). Product decisions are in `docs/PRD.md`.

| Phase | Scope | Exit criteria |
|---|---|---|
| 0 Foundations (approved, docs updated) | CLAUDE.md, 6 agents, docs, `.gitignore`, `.env.example`, `typecheck` script | Docs reviewed and consistent; lint/typecheck baseline reported; no app code changed |
| 1 Backend skeleton | Supabase project (owner approval), migrations, RLS, Storage policies, `app_config`, time helpers, `ensure_frozen`, membership periods, `is_story_viewable`, deletion and job tables, generated types | RLS and Storage tests prove the access rules below; DST/time tests pass; scheduler and quota verification reported |
| 2 App shell and auth | Replace template screens, Supabase client, email OTP, secure session, auth gate, time zone detection and `set_timezone`, age-gate mechanism (from D13) | Sign in/out on iOS and Android dev builds |
| 3 Circles | Create, invite (link and code), join, leave, remove, ownership transfer, photo-limit setting, circle deletion workflow | Two accounts share a circle; caps (20, 5) hold under concurrent operations |
| 4 Daily photo | Camera and gallery, single on-device compression and thumbnail, caption, multi-circle destination picker, begin and commit upload, replace and remove, cleanup jobs, contribution RPCs | Direct Storage denial tests pass; deadline and DST tests pass; partial multi-circle success works; metadata stripped on real devices |
| 5a Reveal and manifest | Freeze and finalization jobs, manifest generator and revisions, per-viewer reveal, signed-URL path, collage and memories archive, deletion regeneration | Next-morning reveal correct across zones; deletion regenerates only the affected chapter; determinism fixtures pass |
| 5b Animated story | Reanimated player, chapters, adaptive layouts (designed by the UI/UX designer and mobile engineer), reduced motion, low-end performance | Frame-rate and memory budgets met on a low-end Android and older iPhone with 120 photos |
| 6 Notifications | Push tokens, preferences, dynamic capture reminders (D11), highlight-ready push, consolidation, deep links, quiet hours (once defined) | Reminders and pushes correct on both platforms; duplicates and stale sends handled |
| 7 Hardening and beta | Security review, performance, compliance items (D13), account deletion end-to-end, EAS build, TestFlight and Play internal track | Beta ready for at most 12 testers |

5a/5b is a **proposed** split of the original Phase 5 and is scope-neutral.

## Phase 1 detail (not started; needs explicit approval)
**Verification first (no resources created):** Supabase free-tier quotas, `pg_cron` and `pg_net` availability and minimum interval, Edge Function limits, project pausing and backups, and email OTP delivery limits (custom SMTP likely). Report results; adopt the one-minute scheduler only if supported and affordable.

**Needs your approval to start:** creating the Supabase project; installing the Supabase CLI and Docker for a local stack; adding a database test setup (pgTAP via the CLI). Client dependencies (supabase-js, secure-store and others) wait for Phase 2.

**Work:** local-first migrations for the tables in `docs/DATABASE_SCHEMA.md`; RLS and Storage policies; helper and `ensure_frozen` functions; the minimal membership RPCs needed to test policies; generated types; documentation of the verified limits.

**Acceptance tests:**
- Non-members read nothing (tables, manifests, Storage).
- Before reveal, other members are denied for list, download and createSignedUrl; the author is not.
- Members can see who contributed, and nothing else.
- Late joiner, rejoiner (gap dates), former and removed members behave per D15/D17.
- Time helpers across DST, midnight-gap zones, UTC+14 and UTC-12; the London/Los Angeles coincidence.
- `ensure_frozen` holds when the scheduler is idle (join, limit change and submission cannot cross the boundary).
- Concurrency: joins at 19 to 20 members, a user's sixth circle, limit change racing a freeze.

## Deferred decisions (by phase)
- Phase 2: D16 brand (as it affects the shell), age-gate mechanism.
- Phase 3: ownership-transfer consent and notification, removal powers beyond the basics.
- Phase 4: D14 final signed-URL TTL, derivative sizes from measurements.
- Phase 6: quiet-hours definition, notification volume cap.
- Phase 7: D13 compliance (privacy policy, terms, report/block, legal retention, app-store requirements), distribution accounts and costs.

## Deferred tooling (not installed)
Test runner (Jest, jest-expo, RNTL), Supabase CLI and database tests, validation library, server-state library, supabase-js, secure-store, expo-localization (if used), notifications, camera and image picker, `expo-image-manipulator`. Each is added only with approval and after checking SDK 58 docs.
