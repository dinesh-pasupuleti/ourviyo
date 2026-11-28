# Ourviyo: Roadmap

Only **Phase 0** is approved. Each later phase needs its own approval. Every phase ends with `npx expo lint`, `npm run typecheck` and relevant tests, plus owner sign-off. Dependencies are installed only with approval, at the phase that needs them (Expo packages with `npx expo install`). Product decisions are in `docs/PRD.md`.

| Phase | Scope | Exit criteria |
|---|---|---|
| 0 Foundations (approved, docs updated) | CLAUDE.md, 6 agents, docs, `.gitignore`, `.env.example`, `typecheck` script | Docs reviewed and consistent; lint/typecheck baseline reported; no app code changed |
| 1A Backend preflight and design hardening | Architecture review findings recorded as 1B requirements and tests; verified infrastructure facts; baseline cleanup (web-only template files removed, ESLint configured); local tooling (OrbStack, Supabase CLI, local pgTAP) and a running local stack. **No product migrations, backend functions, Supabase client dependencies or hosted resources** | Docs consistent; typecheck and lint clean; local stack runs; owner approves moving to 1B |
| 1B Backend skeleton | Supabase project (owner approval), migrations, RLS, Storage policies, `app_config`, time helpers, `ensure_frozen`, membership periods, `is_story_viewable`, deletion and job tables, hardened functions, generated types | RLS, Storage, concurrency and hardening tests below pass; DST/time tests pass; scheduler and quota verification reported |
| 2 App shell and auth | Replace template screens, Supabase client, email OTP, secure session, auth gate, time zone detection and `set_timezone`, age-gate mechanism (from D13) | Sign in/out on iOS and Android dev builds |
| 3 Circles | Create, invite (link and code), join, leave, remove, ownership transfer, photo-limit setting, circle deletion workflow | Two accounts share a circle; caps (20, 5) hold under concurrent operations |
| 4 Daily photo | Camera and gallery, single on-device compression and thumbnail, caption, multi-circle destination picker, begin and commit upload, replace and remove, cleanup jobs, contribution RPCs | Direct Storage denial tests pass; deadline and DST tests pass; partial multi-circle success works; metadata stripped on real devices |
| 5a Reveal and manifest | Freeze and finalization jobs, manifest generator and revisions, per-viewer reveal, signed-URL path, collage and memories archive, deletion regeneration | Next-morning reveal correct across zones; deletion regenerates only the affected chapter; determinism fixtures pass |
| 5b Animated story | Reanimated player, chapters, adaptive layouts (designed by the UI/UX designer and mobile engineer), reduced motion, low-end performance | Frame-rate and memory budgets met on a low-end Android and older iPhone with 120 photos |
| 6 Notifications | Push tokens, preferences, dynamic capture reminders (D11), highlight-ready push, consolidation, deep links, quiet hours (once defined) | Reminders and pushes correct on both platforms; duplicates and stale sends handled |
| 7 Hardening and beta | Security review, performance, compliance items (D13), account deletion end-to-end, EAS build, TestFlight and Play internal track | Beta ready for at most 12 testers |

5a/5b is a **proposed** split of the original Phase 5 and is scope-neutral.

## Phase 1B detail (not started; needs explicit approval; Phase 1A is documentation only)
**Hosting [Approved]:** Supabase Free for development. No hosted project, region, paid service or upgrade until hosting, backups and cost are evaluated before real beta users.

**Verified in Phase 1A (2026-11-28; details in `docs/ARCHITECTURE.md` section 13):** free-tier quotas (500 MB database, 1 GB storage, separate 5 GB uncached and 5 GB cached egress), 1-week inactivity pause, no free-tier backups and no Storage objects in database backups, custom SMTP required for email OTP, one-minute `pg_cron` schedules documented, Edge Function limits, batch signed URLs, no Image Transformations on free, `expo-localization` and Expo push facts.

**Still to confirm during 1B:** whether `pg_cron` is plan-restricted (confirm when enabling, which happens only at the hosted step), cached-versus-uncached treatment of signed-URL downloads, `cron.job_run_details` default retention, and local resource use.

**Approved in Phase 1A:** OrbStack (personal use), Supabase CLI via Homebrew, pgTAP through the local stack, and ESLint. Client dependencies (supabase-js, secure-store and others) wait for Phase 2. Creating or linking a hosted project needs separate approval.

**Work:** local-first migrations for the tables in `docs/DATABASE_SCHEMA.md`; RLS and Storage policies; helper and `ensure_frozen` functions; the minimal membership RPCs needed to test policies; generated types; documentation of the verified limits.

**Acceptance tests:**
- Non-members read nothing (tables, manifests, Storage).
- Before reveal, other members are denied for list, download and createSignedUrl; the author is not.
- Members can see who contributed, and nothing else.
- Late joiner, rejoiner (gap dates), former and removed members behave per D15/D17.
- Time helpers across DST, midnight-gap zones, UTC+14 and UTC-12; the London/Los Angeles coincidence.
- `ensure_frozen` holds when the scheduler is idle (join, limit change and submission cannot cross the boundary).
- Concurrency: joins at 19 to 20 members, a user's sixth circle, limit change racing a freeze.

**Additional Phase 1B requirements and tests (architecture review findings; engineering refinements, no product change):**
1. Lock order user -> circle -> story -> member-day is never reversed. Test interleavings for deadlock, including submission versus join, limit change, circle deletion and finalization.
2. **Replacement at the limit:** an atomic replacement succeeds when the member already has the maximum photos, and the count stays unchanged.
3. **One pending replacement per photo:** two concurrent replacements of the same photo are refused (second gets "replacement in progress"); a repeated identical request returns the same row.
4. **Idempotency per destination circle:** one request ID per circle; the same ID reused for another circle or target returns `idempotency_conflict`; retries do not duplicate.
5. **Expired pending cannot block slots:** an expired pending post is released at request time (no sweeper needed) for both slot and replacement indexes, and its late commit is refused.
6. **Commit rechecks:** commit after the caller left or was removed, after the circle was deleted, after account deletion was requested, after the window closed (server clock, checked after locks), against a post owned by another user, and with a vanished replacement target are all refused.
7. **Finalization barrier:** a commit racing finalization at the deadline either lands in the manifest or is refused; none is lost or admitted late.
8. **No stale manifest:** deleting a post marks the manifest stale in the same transaction, no manifest is served until regeneration completes, and the deleted photo is unreachable in the interim; regeneration failure stays fail closed.
9. **Function hardening:** fixed empty `search_path` (shadowing attack test), explicit grants (anon and authenticated denied on internal functions), actor only from `auth.uid()`, no caller-supplied viewer ID (calling a helper with another user's ID is impossible or denied).
10. **Author exceptions end with deletion:** after circle deletion or account-deletion request, authors cannot list, download or sign their own photos; the deletion workflows themselves still complete.
11. **Travel and DST windows:** eastward and westward jumps, shortened windows, empty windows (`has_window = false`), nonexistent local midnight or 06:00, reminder pruning outside the window, F unaffected by empty windows, and no overlap or repetition; and **cross-circle zone differences** (a zone change between two circles' freezes of the same date yields independent snapshots, `get_submission_options` returns each circle's own deadline and remaining capacity, multi-circle submissions validate and succeed or fail independently, and nothing delays a zone update to synchronize circles).
12. Corresponding **database (pgTAP), RLS, Storage and scripted parallel-session concurrency tests** for all of the above.

## Deferred decisions (by phase)
- Phase 2: D16 brand (as it affects the shell), age-gate mechanism.
- Phase 3: ownership-transfer consent and notification, removal powers beyond the basics.
- Phase 4: D14 final signed-URL TTL, derivative sizes from measurements.
- Phase 6: quiet-hours definition, notification volume cap.
- Phase 7: D13 compliance (privacy policy, terms, report/block, legal retention, app-store requirements), distribution accounts and costs.

## Deferred tooling (not installed)
Approved in Phase 1A: OrbStack, Supabase CLI (Homebrew), local pgTAP via the stack, ESLint (`eslint`, `eslint-config-expo`). Still deferred: test runner (Jest, jest-expo, RNTL), validation library, server-state library, supabase-js, secure-store, `expo-localization` (verified API; installed in Phase 2), notifications, camera and image picker, `expo-image-manipulator`. Each is added only with approval and after checking SDK 58 docs.
