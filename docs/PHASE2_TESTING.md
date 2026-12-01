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
| Real sign-in, `auth.uid()` through PostgREST for onboarding, profile isolation, circle RPCs, 24 h cooldown, cleanup | API | `scripts/integration/run.mjs` (owner-run, hidden prompt for the privileged key) | **PASS 35 of 35** (owner-reported 2026-12-01: real sessions, cross-user profile isolation, onboarding authorization, 18+ declaration, time-zone validation, 24 h cooldown, circle create and invite redemption, membership privacy, unauthorized submission rejection, sign-out restrictions, synthetic cleanup; privileged key entered at the hidden prompt, not stored) |
| Password pre-hijacking probe | API | `scripts/integration/password-probe.mjs` (owner-run, sends no email) | **NOT RUN**: result pending; mandatory before inviting anyone else (`docs/AUTH_PASSWORD_PATH.md`) |
| Email OTP delivery | DEVICE/manual | `docs/EMAIL_SETUP.md` section 4 | PASS to the owner's address and additional providers (owner-reported 2026-12-01; the providers were not named in the report) |
| Screens, sign-in, onboarding, restore, offline, dark mode, sign-out | DEVICE (iOS) | owner-reported above | PASS (iOS only) |
| Android physical device | DEVICE | checklist below | **DEFERRED mandatory release gate** (owner decision 2026-12-01: to be done at the pre-beta release stage; not passed, not claimed) |
| iPhone: corrected UI (copy, time-zone display, back button, account email, sign-out confirmation) and remaining manual checklist | DEVICE (iOS) | owner-reported | PASS (owner-reported 2026-12-01) |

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

## Phase 2 verified inventory (2026-12-01)
Database 449 of 449 (pgTAP, live) + mobile unit 41 of 41 + authenticated API integration 35 of 35 = **525 passing assertions** across three suites; plus 11 concurrency scenarios (each at least 3 runs) and the owner-run independent database runner (404 of 404 before migration 8). Manual iPhone checks passed (owner-reported). **Pending or deferred, explicitly not claimed:** Android physical-device testing (deferred mandatory release gate), the password pre-hijacking probe (owner-run, mandatory before any other person is invited), VoiceOver, TalkBack and reduced-motion device passes beyond what the owner reported.

## Phase 3 integration run (owner-run, 2026-12-02): two assertions failed, root cause was the fixture
**Failures:** "a member requests deletion with a fresh session" (`owns_circles`) and "every session of that account was revoked and the token loses read access". **Root cause:** the script's user A creates a first circle ("Integration circle") and never transfers or deletes it (B only leaves it); only the second circle is transferred to B. A therefore still owned a live circle when it requested deletion, and the backend correctly refused (`owns_circles`); the second assertion failed only because the request never happened. **The backend rule is unchanged and correct** (an owner cannot delete the account until ownership is accepted elsewhere or the circle is deleted; a pending transfer does not count). **Fix:** the successful-deletion test now uses a dedicated non-owner synthetic member (D); two separate assertions keep proving that BOTH owners (A of the first circle, B of the transferred one) are refused; added assertions for immediate read and write denial, refresh-token failure, disappearance from the member list, other members unaffected, and eventual Auth-user removal by the scheduled worker (polled up to 5 minutes). The script also now cleans up on Ctrl-C and removes the finished deletion-job row of each synthetic account the worker deleted. **Leftovers from the failed run** (4 synthetic users, 2 circles, 3 transfer requests, 2 attempt rows; verified all synthetic: every user matched `zz-int-%@example.invalid`, every circle was owned by them, no foreign memberships) were removed with the guarded `scripts/integration/cleanup.sql`; the 3 manual accounts were untouched. **Status of the corrected run: NOT RUN yet (owner-run).**

## Phase 3 owner results (2026-12-02)
- **iPhone (physical device, owner-reported): all 10 functional areas work as expected**: OTP sign-in, session restoration, circle creation, invitations, joining, member permissions, circle settings, ownership transfer and deletion flows.
- **Authenticated API integration (owner-run, corrected suite): 61 of 61 PASS**, including genuine account deletion by the scheduled worker, session revocation and immediate access denial, password-path refusal with the OTP-only message, and synthetic cleanup.
- **Verified inventory:** database 633 of 633 (pgTAP, live), mobile unit 60 of 60, authenticated API integration 61 of 61 = **754 passing assertions**, plus 12 concurrency scenarios (x2 runs, all pass), both platform bundles, typecheck and lint.
- **Latency finding:** see `docs/OTP_LATENCY.md`.
- **Deferred, not claimed:** Android physical-device testing (pre-beta gate).

## Phase 4 Storage probe
`scripts/integration/storage-probe.mjs` is an owner-run probe of the REAL Storage REST API with real authenticated user JWTs. It is written but **NOT RUN yet** (status: owner-run pending). Run it only after migration 16 (`supabase/migrations/20261203100000_image_access.sql`) is deployed; the `sign-images` Edge Function is optional (a 404 is treated as "not deployed" and those checks are skipped, so re-run after deploying it).

**How to run** (your own terminal, in the repository root, same as `run.mjs`):
`node --env-file=.env.local scripts/integration/storage-probe.mjs`
It reads only `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_ANON_KEY` from `.env.local`, and asks for the privileged key at a hidden prompt (memory only, never printed). It needs the `supabase` CLI linked as for `run.mjs` (cleanup uses `scripts/integration/cleanup.sql`) and no new dependencies. It takes a few minutes: the rate-limit check waits for a fresh clock minute. It needs an open submission window for a new circle at the time you run it (otherwise it stops with a clear message and cleans up; retry later).

**What it does:** creates synthetic users `zz-int-*@example.invalid` (author A, member B, stranger C) with magiclink-OTP sessions, uploads tiny valid 1x1 WebP files to the paths returned by `begin_submission`, and checks: (1) upload under the INSERT-only policy without upsert; (2) a second upload to the same path returns "already exists"; (3) `commit_submission` needs both objects; (4) download (authenticated, direct, public), info, list, list-v2, createSignedUrl(s) and a one-year expiry are all denied for A, B, C and the anon key, before commit, after commit and after deletion; (5) `sign-images` behaviour, a 300 s lifetime, exact bytes, bad input, 401, and 429; (6) client DELETE, upsert overwrite, PUT, move, copy, wrong MIME, oversize and uploads to another user's path are denied; (7) Data API schemas `net`, `vault`, `private`, `cron`, `storage` and GraphQL expose nothing to the anon key.

**Output:** one `PASS`/`FAIL` line per check, plus indented HTTP status lines; no keys, URLs, tokens or ids are printed. Please paste back the whole output, in particular the line `UPLOAD-UNDER-INSERT-ONLY: WORKS|FAILS (status ...)` and the final `RESULT:` line. **Cleanup** always runs (also on Ctrl-C): it removes every uploaded object with the Storage API and the service credential, then runs the guarded `cleanup.sql`, then verifies that no synthetic user or object is left. If it reports leftovers, run `cleanup.sql` manually.
