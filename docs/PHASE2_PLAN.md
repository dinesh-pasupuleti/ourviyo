# Ourviyo: Phase 2 Plan, Authentication and Mobile Foundation (PROPOSAL, nothing implemented)

Status: planning only, written 2026-12-01 after Phase 1C. Nothing here is approved until the owner says so. Tags: **[Needs decision]**, **[Needs approval]** (dependency, hosted change or cost), **[Verify]** (a fact to confirm during the first spike). Product decisions in `docs/PRD.md` are unchanged; D13 (compliance) and D16 (brand) stay **Unresolved** and are not assumed.

## 1. Phase 1C completion (summary; details in `docs/ROADMAP.md`)
9 of 9 migrations synchronized; 404 of 404 pgTAP assertions on the live dev project; 11 concurrency scenarios (each at least 3 runs, all pass; one run met a platform HTTP 500 on a racer that never reached Postgres, the harness now retries once, and the scenario passed 3 of 3 afterwards); advisors clean; no synthetic leftovers; the only cron job is `ourviyo_cleanup_daily`; generated types identical to the live schema; typecheck, lint and `git diff --check` pass; private-schema exposure exactly the audited 26 functions. **One owner action keeps Phase 1C formally open:** run `scripts/test-db.sh` in your terminal (needs the database password) and report PASS.

## 2. Findings that shape Phase 2
- The app is still the Expo template (`src/app` has `index`, `explore`, tabs; `app.json` has no `ios.bundleIdentifier` or `android.package`; `web.output: "server"` is still set and web is out of scope). Installed: Expo SDK 58, Router, Reanimated 4.7.1, `expo-image`, `expo-constants`. **Not installed:** Supabase client, secure storage, localization.
- Hosted Auth differs from `supabase/config.jsonc` (read-only `supabase config diff`, 14 differences): email confirmations **on** (local off); email OTP length **8** (local 6); email `max_frequency` **1 minute** (local 1 s); TOTP MFA enroll/verify **enabled** (local off); `site_url` `http://localhost:3000` and redirect URLs are web/local placeholders; SMS confirmations on (phone is unused); pooler sizes differ; storage vector settings differ (irrelevant). The email send rate limit is not managed by the file. **A bare `supabase config push` would overwrite hosted settings from a local-oriented file: never run it until `config.jsonc` is reconciled and the diff reviewed.**
- Expo SDK 58 docs: `expo-secure-store` may reject large values on some iOS releases (about 2048 bytes historically) and Expo enforces no limit; a Supabase session JSON is larger. `Localization.getCalendars()[0].timeZone` can be `null` or a non-IANA string such as `GMT+1`, and on Android can change without a restart (re-read on foreground). iOS keychain items survive app reinstall; Android SecureStore does not.
- Supabase email: the built-in sender allows about 2 emails per hour and is not for production, so **custom SMTP is required even for 12 users**; a new custom SMTP setup starts at 30 emails per hour (adjustable).

## 3. Email delivery options (no account, domain or purchase made)
| Option | Free allowance | Sender requirement | Notes |
|---|---|---|---|
| **Resend** | 100/day, 3,000/month (official pricing page) | Verify a **domain** (SPF, DKIM DNS records) | Best developer experience; documented Supabase guide; needs a domain you control (about 10 USD a year) |
| **Brevo** | 300/day, about 9,000/month | Domain authentication recommended; one source says single-sender verification may suffice **[Verify]** | Works without buying a domain if single-sender is accepted, with weaker deliverability |
| Postmark | 100/month, no overage | Sender signature or domain | Too small for beta testing |
| Amazon SES | pay as you go, about 0.10 USD per 1,000; new accounts start in a sandbox (verified recipients, 200/day) | Domain or address verification, production-access request | Most setup work; no free benefit here |

**Recommendation:** Resend on a domain you own, because deliverability of one-time codes decides whether anyone can sign in. If you do not want a domain yet, Brevo with a verified single sender is the fallback, accepting that codes may land in spam. Either needs one decision from you: **which sender address and domain.** Email templates must contain the code (`{{ .Token }}`): OTP sign-in uses the **Magic Link** template for existing users and the **Confirm signup** template for new users, so **both** must be edited **[Verify]**.

## 4. Authentication design
- **Client:** `src/lib/supabase.ts` creates one typed client (`createClient<Database>`) from `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_ANON_KEY` (validated at startup; fail loudly with a developer message; the publishable-key variable naming is a roadmap open item). Options: `persistSession: true`, `autoRefreshToken: true`, `detectSessionInUrl: false`. An `AppState` listener calls `startAutoRefresh()` when active and `stopAutoRefresh()` otherwise. `onAuthStateChange` callbacks do no awaited Supabase calls inside the callback (deadlock caveat) **[Verify]**.
- **Session storage:** a small **chunked SecureStore adapter** (values split into pieces under about 1,800 bytes; one dependency). Alternative from Supabase's tutorial (AsyncStorage plus AES key in SecureStore) needs three more packages; not recommended for the beta. iOS reinstall persistence is handled by clearing stored session on first launch of a fresh install marker **[Verify]**.
- **Flow:** `signInWithOtp({ email, options: { shouldCreateUser: true } })`, then `verifyOtp({ email, token, type: 'email' })`. One code path for sign-up and sign-in. 60 s resend countdown (matches hosted `max_frequency`). Code length follows the hosted setting (**8 today, 6 if you choose**); the OTP component takes a `length` prop.
- **State machine** (`src/features/auth/session.ts`, a pure reducer so it is testable without a device): `initializing` -> `signedOut | signedIn(needsOnboarding | ready) | error`. Events: `RESTORED(session|null)`, `OTP_REQUESTED`, `OTP_VERIFIED`, `TOKEN_REFRESHED`, `SIGNED_OUT`, `PROFILE_LOADED(profile)`, `OFFLINE`, `ONLINE`. `needsOnboarding` is derived from the profile.
- **Logout and invalidation:** `signOut({ scope: 'local' })` on this device (and an explicit "sign out everywhere" later with `global`); after account deletion the server deletes sessions, the next refresh fails and the reducer lands in `signedOut`. Photo-cache clearing on sign-out arrives with Phase 4.
- **Errors:** one mapper from Auth error codes to user messages (wrong code, expired code, rate limited with remaining time, offline/retryable fetch error, unexpected). No email addresses, codes or tokens in logs.
- **Hosted configuration reconciliation (approval required, section 8).**

## 5. Onboarding and profile
- A database profile row already exists after sign-up (trigger, display name "New member", time zone UTC). Onboarding sets the display name (1 to 50 characters, trimmed) and **confirms** the time zone.
- **Time zone detection:** read `getCalendars()[0].timeZone`; accept it only if it is in a bundled list of valid IANA names; otherwise show the picker with no preselection. The bundled list is generated once from the database's `pg_timezone_names` through the same rules as `private.is_valid_timezone` (so client and server agree); the server remains the authority and rejects anything else. Re-read on foreground (Android) and offer a non-blocking "your device time zone changed" prompt that never changes the zone silently.
- **Backend work required (new migration 8, needs approval):** `complete_onboarding(display_name, time_zone)` RPC (atomic, validates, stamps `profiles.onboarded_at`), and the deferred `set_timezone(time_zone)` RPC with an audit row in `timezone_changes` and a cooldown **[Needs decision: cooldown length]** that takes effect from each circle's next unfrozen date (circle snapshots are per circle by design). Types are then regenerated.
- **Recovery:** killed app mid-onboarding resumes at onboarding (derived from `onboarded_at`); a failed save keeps the form; an offline save is refused with the form kept.
- **Product decisions with legal weight (D13, needs your input before sign-up ships):** the beta age gate (PRD says 18+; mechanism undecided: a required "I am 18 or older" confirmation at onboarding, or date of birth); privacy policy and terms (text and public URLs, also required by the app stores); what is shown at sign-up about data use and deletion.

## 6. Mobile architecture
- **Routes** (`src/app`, thin): `_layout.tsx` (providers, splash held until the session restore finishes), `(auth)/welcome.tsx`, `(auth)/email.tsx`, `(auth)/verify.tsx`, `(onboarding)/profile.tsx`, `(app)/_layout.tsx` (tabs), `(app)/index.tsx` (empty home), `(app)/settings.tsx` (sign out, later account deletion). Protection with Expo Router's protected-route guards on the root stack, driven by the auth state, so a signed-out user can never mount an `(app)` screen and a deep link into it redirects **[Verify the v58 `Stack.Protected` API against the SDK 58 docs]**.
- **Feature folders:** `src/features/auth/` (`api.ts`, `session.ts`, `provider.tsx`, `use-session.ts`, `errors.ts`, components), `src/features/profile/` (`api.ts`, `timezones.ts`, `use-profile.ts`, components), `src/features/circles/` (placeholder for Phase 3). Only `api.ts` files and `src/lib/supabase.ts` talk to Supabase (project rule).
- **Shared:** `src/lib/` (`supabase.ts`, `env.ts`, `storage.ts` chunked adapter), `src/components/ui/` (`button`, `text-field`, `otp-input`, `error-banner`, `avatar`, `empty-state`, `screen`), `src/constants/theme.ts` (tokens). Remove the template routes and components, and `web.output`, as part of the shell step.
- **State:** React context plus the reducer; server data through small hooks; no state library, no data-fetching library for Phase 2 (a handful of calls). Revisit in Phase 3.
- **Config:** `.env.local` (gitignored by the existing `.env.*` rule) holds only the two public variables; `.env.example` stays the template. Nothing private in the public repository.

## 7. Design foundation (proposal from the `ui-ux-designer` agent; the owner decides)
**D16 brand direction, three options, recommendation A:**
- **A "First Light"**: warm cream and ink with an ember accent, a dawn gradient as the only decoration; calm anticipation; the locked state is a dim dawn wash that brightens at reveal. Risk: needs a distinctive mark so it does not read as a generic warm-minimal app.
- **B "Night Letter"**: indigo-plum night with candle-gold type and a sealed-letter motif; intimate; dark-first, kitschy risk, heavier on low-end Android.
- **C "Polaroid Pop"**: off-white with saturated per-friend sticker colors, photos "develop"; playful; fights calm anticipation and contrast rules.

**Palette for A (light / dark):** background `#FBF6EF` / `#17120F`; surface `#FFFCF7` / `#211A16`; raised `#FFFFFF` / `#2C231E`; text `#2A211C` / `#F4EBE1`; muted text `#6B5D53` / `#B9A99A`; border `#E3D8CA` / `#3A2F28`; strong border `#8C7B6C` / `#7D6B5D`; primary `#B4492B` / `#F08A61`; primary pressed `#8F3820` / `#D9704A`; on-primary `#FFFFFF` / `#2A1208`; accent `#E8A33D` / `#F2B95C` (decorative only); success `#2F6B4F` / `#6CC59A`; warning `#8A5A00` / `#E3A83A`; danger `#B3261E` / `#FF8A80`; dawn gradient `#FBE3C8` to `#FBF6EF` (dark `#3A2218` to `#17120F`). Hand-computed contrast: text 14.7:1 and 15.8:1; muted 5.9:1 and 8.2:1; on-primary 5.3:1 and 7.2:1; primary link text 5.0:1 and 7.5:1; accent fails as text (2.0:1), used decoratively only. **These were computed by hand and must be re-checked with a tool before use; dark success and warning were not computed.**

**Type:** system fonts only, no dependency: sans for UI, system serif (New York on iOS, Noto Serif on Android; rendering differs, test on a real Android device) for display and titles. Scale: display 40/46, title 30/38, heading 22/30, body 16/24, caption 14/20, micro 12/16, OTP digits 24/32 mono; cap scaling at about 1.3x on display and title. **Tokens:** keep the spacing scale (2, 4, 8, 16, 24, 32, 64); radius 8, 14, 22, pill; two elevation levels; motion 90, 180, 280, 700 ms with ease-out cubic, animating transform and opacity only, reduced motion becomes a short fade; touch targets at least 48 dp. **Components:** Button (primary, secondary, ghost; 40, 48, 56; pressed, disabled, loading), TextField (52 high), OTP input (one hidden input for paste and autofill, 8 boxes as two groups of 4 so it fits 320 dp, announced as one field), ErrorBanner (alert role, icon plus text), Avatar (initials on deterministic warm tints), EmptyState. **Screens:** Welcome, Email entry, OTP verification, Profile onboarding, empty Home, each with loading, offline and error states, keyboard handling and accessibility labels (wireframes and states are in the agent report; they will be copied into `docs/DESIGN_SYSTEM.md` once a direction is approved). **Implementation notes:** add the new keys to both theme objects, keep `ThemeColor` valid, replace the hard-coded link color with `primary`, add an `overlay` token.

**Design decisions needed:** brand direction (D16); system serif versus a bundled open-licence font (needs a dependency); who creates the mark and wordmark; OTP length; dark mode follows the system only; whether the empty Home puts "Join with a code" first; English only for the beta.

## 8. Dependencies and hosted changes requiring approval
**Dependencies (install only with `npx expo install` after approval):**
| Package | Why |
|---|---|
| `@supabase/supabase-js` | typed client, Auth, RPC; **[Verify]** whether a URL polyfill is still needed on RN 0.88 (not assumed) |
| `expo-secure-store` | encrypted session storage (chunked adapter) |
| `expo-localization` | device time zone (`getCalendars`), foreground re-read |
Not planned: AsyncStorage, `aes-js`, NetInfo (offline is detected from request failures in Phase 2), a state library, a form library. **Optional dev dependencies for UI/unit tests:** `jest-expo` and `@testing-library/react-native`. Without them the reducer and error mapper are tested with Node's built-in test runner (Node 24 here strips TypeScript types **[Verify under the project's strict TypeScript]**), and screens are tested by hand on devices.

**Hosted configuration changes (nothing applied; each needs your explicit approval, run by you or with a consented command):**
1. Custom SMTP (host, port, user, password held by you; sender name and address) after you choose the provider and domain.
2. `site_url` and redirect URLs: replace localhost with the app scheme (`ourviyo://`); remove the web placeholders.
3. Email OTP length (keep 8 or reduce to 6) and OTP expiry (default 1 hour; recommend 10 minutes) **[Needs decision]**.
4. Email rate limits after SMTP is enabled (default 30 per hour is enough for 12 users; OTP verification per-IP limits unchanged).
5. Edit both email templates to show the code.
6. Disable TOTP MFA enroll and verify (unused; reduces surface) and phone confirmations (unused).
7. Reconcile `supabase/config.jsonc` with the intended hosted state in a reviewed commit, then `supabase config diff` must show zero unintended differences before any push.
Also **database**: migration 8 (`complete_onboarding`, `set_timezone`, `onboarded_at`) applied to `ourviyo-dev` with the Phase 1C per-migration workflow.

## 9. Implementation sequence (about 9 to 13 working days)
| Step | Work | Days |
|---|---|---|
| 2.0 | Owner decisions (section 11) and approvals; Phase 1C `test-db.sh` confirmation | owner |
| 2.1 | Spike (half day): install the three packages, client, chunked storage, one OTP round trip on Expo Go (iOS and Android) to settle the **[Verify]** items | 0.5-1 |
| 2.2 | Email: SMTP, templates, config reconciliation, hosted settings (owner-run, reviewed diff) | 1 |
| 2.3 | Tokens and shell: theme, `Screen`, `Button`, `TextField`, `ErrorBanner`, remove template routes | 1-1.5 |
| 2.4 | Auth core: env, client, storage adapter, reducer, provider, error mapper, protected route groups | 2 |
| 2.5 | Auth screens: Welcome, Email, OTP (resend, errors, rate limits, offline) | 2 |
| 2.6 | Backend migration 8 plus pgTAP, types regeneration | 1 |
| 2.7 | Onboarding: name, time zone detection and picker, `complete_onboarding`, recovery; empty Home; Settings with sign out | 2 |
| 2.8 | Integration tests: authenticated RPC and RLS through PostgREST, profile isolation; device matrix; regression of the 404 database assertions | 1.5-2 |
| 2.9 | Docs, review (`security-reviewer` on the auth and storage code), commit | 0.5-1 |

**Integration test approach for real authenticated calls:** hosted email OTP needs a real mailbox, so the repeatable gate uses an **owner-run script** (the owner enters the service-role key at a hidden prompt; the key is never given to the agent, logs or the repository) that creates and deletes confirmed synthetic users and signs them in with temporary passwords, then calls every RPC and table through PostgREST with their real JWTs and checks isolation (user A cannot read user B's profile, prefs or tokens; RLS and column grants as designed). The OTP flow itself is tested by hand on devices with a real mailbox. **[Needs decision: accept this approach.]**

## 10. Testing
- **State transitions:** reducer tests for every event pair, including restore failure, refresh failure, sign-out during OTP, offline then online.
- **OTP:** wrong, expired, reused code; resend countdown and its reset; rate-limited message; auto-submit; paste; change email.
- **Session:** kill and relaunch restores the session; airplane-mode launch with a valid session shows the app, not the login; token refresh after a long background; revoked session lands signed out.
- **Protected routes:** deep link to an `(app)` or `(onboarding)` path while signed out redirects; a signed-in, not-onboarded user cannot reach `(app)`.
- **Backend regression:** the full pgTAP suite and concurrency runner after migration 8.
- **Devices:** physical iOS and Android devices through Expo Go (no paid developer account is needed for Phase 2); smallest supported width 320 dp; large font scale; dark mode; reduced motion; screen readers (VoiceOver, TalkBack).

## 11. Product decisions needed from the owner
1. D16 brand direction (A, B or C) and who produces the logo mark.
2. Email provider and **sender domain or address** (Resend with a domain, or Brevo single sender).
3. OTP length (8 or 6) and expiry (recommend 10 minutes).
4. D13 for Phase 2: age gate mechanism, privacy policy and terms text with public URLs, sign-up disclosures.
5. Time-zone change cooldown length.
6. App identifiers (`ios.bundleIdentifier`, `android.package`) and display name spelling.
7. System serif versus bundled font; dark mode follows system; English-only beta; "Join with a code" placement on the empty Home.
8. Approval of the three dependencies, migration 8, the hosted configuration changes, and the owner-run integration script approach.

## 12. Acceptance criteria
A new user can sign up and sign in with an email code on a physical iPhone and Android phone; wrong, expired, resent and rate-limited codes behave as specified; the session survives restart and background refresh and a revoked session signs out cleanly; signed-out users cannot reach protected routes including by deep link; onboarding saves a validated name and IANA time zone (unsupported device identifiers fall back to the picker; the server rejects invalid zones); users cannot read or change other users' profiles, prefs or tokens through the real API; all existing 404 database assertions and concurrency scenarios still pass after migration 8 with new pgTAP for it; lint, typecheck and `git diff --check` pass; no secret, project reference or URL in the repository; the security review has no unresolved blockers; docs updated; clean pushed tree.

## 13. Deferred to later phases
- **Phase 3:** circle create, join with code, members, limits, ownership transfer, leave and remove screens (backend RPCs exist); invite sharing.
- **Phase 4:** camera and gallery, on-device compression and EXIF stripping, pending/commit upload, replacement, deletion, the **Storage REST denial gate**, signed-URL strategy (Edge Function with fixed TTL), photo cache clearing on sign-out.
- **Phase 5:** finalization worker, manifest generation and regeneration (stale-flag rule), scheduler tick activation, on-device story player and collage.
- **Phase 6:** push tokens (registration RPC), capture reminders, highlight-ready notifications, quiet hours decision, notification volume cap.
- **Phase 7:** production project, D13 compliance deliverables (policies, report/block, retention), store submissions and signing, pg_net exposure review, captcha and abuse limits, separate production Auth/SMTP configuration.
