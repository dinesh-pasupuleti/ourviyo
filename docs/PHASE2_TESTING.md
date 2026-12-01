# Ourviyo: Phase 2 testing matrix (what ran, and what did not)

Legend: **AUTO** automated unit test (Node), **SQL** database test through pgTAP, **API** real PostgREST/Auth integration (owner-run), **DEVICE** manual on a physical phone. Status is stated honestly; nothing is marked passed unless it was executed.

| Area | Type | Where | Status |
|---|---|---|---|
| Palette contrast (WCAG AA, both themes, tool-computed) | AUTO | `tests/contrast.test.ts` | PASS |
| Session storage: 20 KB values, unicode, replacement, interrupted writes, crash before AND after the meta switch, overlapping reads/writes with slow storage, concurrent writers, missing chunk, corrupt meta, failing delete on logout, cleanup | AUTO | `tests/chunked-store.test.ts` | PASS |
| Auth state machine and route protection table (first launch, returning, incomplete onboarding, revoked session, logout, offline startup, late events) | AUTO | `tests/session.test.ts` | PASS |
| Email validation, OTP sanitising, error mapping (wrong/expired, rate limit, network, no account-existence leaks), env validation (service-role key refused), time-zone detection fallback, onboarding validation | AUTO | `tests/auth-logic.test.ts` | PASS |
| Migration 8: onboarding, age declaration, cooldown boundaries, audit, recovery, frozen-window preservation, access isolation | SQL | `supabase/tests/database/170_onboarding.test.sql` | PASS: rehearsal 420 of 420; **deployed 2026-12-01**; live 449 of 449 (420 combined + 29 for test 010) |
| Existing backend regression | SQL | 000-160 (404) | PASS (live, after migration 8; owner-run independent runner confirmed 404 of 404 before it) |
| Both platform JavaScript bundles compile (Hermes) | AUTO | `npx expo export` | PASS |
| Real sign-in, `auth.uid()` through PostgREST for onboarding, profile isolation, circle RPCs, 24 h cooldown, cleanup | API | `scripts/integration/run.mjs` (owner-run: `node --env-file=.env.local scripts/integration/run.mjs`; hidden prompt for the privileged key) | **NOT RUN** (migration 8 is deployed, so it can run now) |
| Email OTP delivery | DEVICE/manual | `docs/EMAIL_SETUP.md` section 4 | PASS to the owner's address (Brevo, no domain); additional providers NOT RUN |
| Screens, sign-in, onboarding, restore, offline, dark mode, sign-out | DEVICE (iOS) | owner-reported above | PASS (iOS only) |
| Android; large text, reduced motion, VoiceOver, TalkBack; paste/autofill details | DEVICE | checklist below | **NOT RUN** |

## Owner-reported iOS results (physical iPhone, Expo Go, 2026-12-01; reported by the owner, not executed by the agent)
| Test | Result |
|---|---|
| Email OTP delivery through Brevo, no domain purchased | PASS |
| Six-digit OTP verification | PASS |
| First-time profile onboarding; name and time-zone persistence | PASS |
| Session restoration after restarting the app | PASS |
| Light and dark mode | PASS |
| Initial offline behavior | PASS |
| Sign out; returning-user OTP login; returning users go straight to Home (no repeated onboarding) | PASS |
Findings from that session, fixed in the next commit: misleading "Nothing is revealed early, not even to you" copy; "next morning" reveal wording; "Asia/Kolkata UTC" time-zone display (Hermes returns only "GMT" for the short-offset format; offsets are now computed directly and unit-tested including +5:30, +5:45, +12:45 and DST); Settings back button; Settings now shows the account email; sign-out asks for confirmation. The floating blue gear is **not** in the app: it is Expo Go's developer-menu tools button (a debug-only feature per the expo-dev-menu docs, `setToolsButtonVisible`); it is absent from release builds, which must be confirmed on the first TestFlight/release build (Phase 7).

**Not yet done:** Android device testing (no Android hardware available to the agent; the owner has not reported Android results; **no Android claim is made**), email delivery to additional providers (owner), and the authenticated API integration run (owner-run, below).

## Device preview (Expo Go, no paid developer account)
1. Copy `.env.example` to `.env.local`; fill the project URL and the **public anon/publishable key** only.
2. `npx expo start`; scan the QR code with Expo Go on a physical iPhone and Android phone (same network).
3. Note: Expo Go shows the app icon instead of the real splash screen; test the splash on a release build later.

## Device checklist (mark when actually executed)
- [ ] Fresh install: Welcome appears; Continue goes to Email; invalid email shows an inline error; valid email requests a code.
- [ ] OTP: 6 boxes fit a 320 dp screen; paste a code; wrong code shows the generic message and clears; resend countdown 60 s; rate limit message; "different email" returns.
- [ ] Onboarding: name validation; detected time zone shown for confirmation; picker search; 18+ required; Continue completes; kill app mid-onboarding and relaunch resumes it.
- [ ] Home shows no fake data; Settings shows name and zone; zone change refused inside 24 h with a friendly message; Sign out returns to Welcome.
- [ ] Restart with a session restores the app; airplane mode at launch shows the retry screen, not the login; reconnect and Try again works.
- [ ] Dark mode, 200 percent text, reduced motion, VoiceOver and TalkBack read every control; touch targets at least 48 dp.
- [ ] iOS only: reinstall behaviour of the Keychain session (documented risk: iOS keeps Keychain items across reinstall).

**Unit suite:** `npm run test:unit` runs 41 tests (palette 5, session store 13, state machine 11, auth logic 7, time-zone display 5). Independent security review of the session store, auth flow, migration 8 and the proposed Auth config found no blockers and two should-fix session-store defects (overlapping read/write, crash after the metadata switch), both fixed and covered by the tests above.
