# Ourviyo: password sign-in path and the leaked-password-protection advisor (security assessment)

Assessed 2026-12-01. Trigger: the Supabase advisor `auth_leaked_password_protection` (WARN, Auth) appeared after the Auth configuration push.

## Correction to an earlier statement
An earlier note in `docs/ROADMAP.md` said password sign-ups "could not be confirmed because both sign-up emails are code-only". **That was wrong.** A code-only Confirm-signup email still carries a code, and `verifyOtp` accepts it, so an account created with a password can be confirmed. Code-only templates do **not** prevent direct use of the password endpoints. The app has no password screen, but the Auth API is public to anyone holding the project's public anon key.

## Established facts
- Public Auth settings (read-only `GET /auth/v1/settings`, 2026-12-01): sign-ups enabled, email provider enabled, email confirmation required (`mailer_autoconfirm` false). Password sign-up and password sign-in are therefore reachable through the API.
- The owner-run integration run (35 of 35) signed users in with `signInWithPassword` using the anon key, which proves the password grant is live on this project.
- Leaked-password protection (HaveIBeenPwned check) is **not available on the Free plan** (Supabase password-security docs: Pro plan and above). It cannot be enabled here. It is a mitigation for weak passwords only; it does not address the account-takeover scenario below.
- Hosted Auth has no switch that turns off password sign-in while keeping email OTP (searched; no official toggle found). Disabling sign-ups would also disable OTP sign-up (`shouldCreateUser`), so it is not an option.

## Actual security implications
1. **Account pre-hijacking (potentially severe for a private-memories app; status UNVERIFIED on this project).** An attacker who knows a friend's email address registers it with a password they choose. The account stays unconfirmed. When the friend later signs in with the emailed code, the account becomes confirmed. If the attacker's password survives that confirmation, the attacker can sign in as the friend and read everything the friend can see. Upstream reports describe exactly this pattern (Supabase keeps the first password on an unconfirmed account). A pull request in the upstream auth server (#2887, "clear existing password on recover") describes wiping the password when ownership is proven by OTP, magic link or recovery, but I could not confirm that it shipped in the version this project runs. **The owner-run probe below answers this empirically.**
2. **Extra credential type.** Any user can add a password to their own OTP account (`updateUser`), creating a second way in that the app never shows, with weak-password risk (no leak check on Free; the minimum length is a configurable setting).
3. **Guessing.** Password sign-in has the same per-IP rate limits as OTP; weak passwords make guessing cheaper than 6-digit codes. Acceptable only if passwords cannot exist.
4. **What is NOT affected:** a confirmed account's password cannot be changed by someone else's sign-up (sign-up on an existing confirmed address returns an obfuscated success without change; this also keeps sign-up from revealing whether an address has an account).

## Verification still owed (owner-run, about two minutes, no email is sent)
`node --env-file=.env.local scripts/integration/password-probe.mjs` (hidden prompt for the privileged key, synthetic address only, cleanup always runs). It simulates the attacker's pre-registration with admin `generateLink` (same resulting state as a public sign-up), obtains the victim's code without sending mail, verifies it exactly as the app does, then tries the attacker's password. Output ends with `VERDICT: SAFE ...` (exit 0) or `VERDICT: VULNERABLE ...` (exit 3). **Result: pending.** Record it below.

Result: _not yet run_.

## Recommended mitigation (needs your approval; proposed as part of migration 9)
**Make passwords impossible in the database.** Add a `BEFORE INSERT OR UPDATE OF encrypted_password` trigger on `auth.users` (security definer in `private`, alongside the existing profile trigger) that sets `encrypted_password` to an empty value. Then no password credential can ever exist: password sign-in always fails, pre-hijacking is impossible whatever the upstream behaviour, `updateUser({ password })` becomes a no-op, and all email-OTP flows (which never need a password) are unaffected. Costs and requirements:
- The integration script currently creates synthetic users with passwords. It must switch to password-free sessions (`admin.generateLink` magic link, `verifyOtp` with the returned code), and be re-run.
- pgTAP tests: inserting and updating a user with a password leaves it empty; the profile trigger and sign-up flow still work; the existing 449 assertions stay green.
- Verified on the live project: after deployment, `signInWithPassword` must fail for a user created with a password, and an OTP sign-in must still succeed (owner-run).
- The trigger touches a platform-owned table, so it gets the full per-migration workflow (tests first, rehearsal, independent security review, dry run) and a documented rollback (drop the trigger).
Complementary, lower value: raise the minimum password length in hosted settings (a one-property config change, needs approval) only if the trigger is rejected; revisit the paid leaked-password check with the Phase 7 plan decision.

**Gate:** the trigger (or a `VERDICT: SAFE` result plus explicit owner acceptance) is a **mandatory gate before any person other than the owner is invited**. Today every account belongs to the owner, so there is no current exposure to other people's data.

## Stage 3A decision (2026-12-02): reject password token issuance with the Custom Access Token Hook (supported mechanism), not an `auth.users` trigger
**Evidence gathered (read-only):** all 3 existing accounts, including OTP-created ones, have a non-empty password hash (the Auth server stores a random hash for OTP sign-ups), so blanking passwords would rewrite every account's stored credential with unverifiable effects on the Auth server; no existing session was issued by a password login (amr methods: otp only); `auth.users.encrypted_password` is nullable; the only application trigger on `auth.users` is the profile trigger.

**Options compared:**
| Option | Verdict |
|---|---|
| Disable password sign-in in hosted Auth | no such switch exists; disabling sign-ups would also break OTP sign-up |
| Leaked-password protection | Pro plan only; addresses weak passwords, not takeover |
| `BEFORE` trigger blanking `encrypted_password` on `auth.users` | works in principle but rewrites managed rows and credentials of OTP accounts, depends on undocumented Auth-server behaviour, and interacts with future Auth upgrades: **rejected** unless the hook fails verification |
| **Custom Access Token Hook rejecting `authentication_method = 'password'`** | **chosen.** Supported, listed as available on Free, no managed-table writes, deny-list so an unexpected method can never lock users out |

**Hook specification (from the official docs, via a web-fetch review):** input `{user_id, claims, authentication_method}`; `authentication_method` includes `password`, `otp`, `magiclink`, `recovery`, `token_refresh`, `email/signup`, ...; a SQL hook rejects by returning `{"error": {"http_code": 403, "message": "..."}}`; Postgres hooks have a 2-second limit and run in a transaction; grants: execute to `supabase_auth_admin`, usage on the schema, revoke from `authenticated`, `anon`, public; docs advise against security definer. **Documented unknowns:** whether email-OTP reports as `otp` or `magiclink` (irrelevant: both are allowed), what the Auth server does on hook error or timeout (inferred: all token issuance fails, so the function is a trivial pure function with no table access), and use of a non-`public` schema (the URI has a schema placeholder; it is verified live by the owner-run test below).

**Deployed (migration 9, `20261202090000_otp_only_hook`):** `private.custom_access_token_hook(jsonb)`: stable, security invoker, empty search path, pure (no queries), owner `postgres`, executable only by `postgres` and `supabase_auth_admin`; `supabase_auth_admin` has usage on `private`; no client role gained anything. 41 new assertions (all other methods pass through byte-identical, malformed events never raise, exact grantees, no dependency on any table). Live suite 490 of 490. **The function is inert until the hook is enabled.**

**Pending approval (hosted Auth change, exact delta, nothing else):** `auth.hook.custom_access_token.enabled` false to true, and `auth.hook.custom_access_token.uri = pg-functions://postgres/private/custom_access_token_hook` (the local file declares it disabled; the other 6 diff entries are the intentionally unmanaged SMTP properties). **Rollback:** set `enabled` back to false and push (logins recover immediately); a failed hook would block all sign-ins, which is why it is verified immediately after enabling.

**Verification after enabling (owner-run, in this order):** (1) `node --env-file=.env.local scripts/integration/password-probe.mjs` must print `VERDICT: SAFE: password sign-in is refused by the OTP-only hook`; (2) the real app: request a code and sign in on the iPhone (OTP must still work, including session restore and a token refresh); (3) `node --env-file=.env.local scripts/integration/run.mjs` (now password-free; includes the password-path regression: a password account cannot obtain a session, yet signs in with an email code). Existing password-derived sessions: none exist (verified), so no revocation is needed; any session obtained before the hook was enabled stays valid until it expires or is signed out, which is acceptable because none were password-derived. **No external tester is invited until all three pass.**

**Maintenance:** re-run the probe after any Supabase Auth upgrade announcement and after any change to hooks; keep the function pure; the pgTAP file `180_otp_only_hook.test.sql` guards its shape and privileges.

## Hook ENABLED on ourviyo-dev (2026-12-02, owner-approved): status and what is still unverified
**Applied:** `supabase config push --remote=<ref>` wrote exactly two properties, `auth.hook.custom_access_token.enabled` (false to true) and `auth.hook.custom_access_token.uri` (`pg-functions://postgres/private/custom_access_token_hook`); no secrets were sent; `supabase config diff` afterwards shows 0 updates (only the six intentionally unmanaged SMTP properties). SMTP, OTP length and expiry, templates, TOTP MFA, `site_url`, redirects and the resend interval are unchanged.

**Verified from the database side (read-only):** the hook function is executable by `supabase_auth_admin` only (not `anon`, `authenticated`, `service_role`; the CLI role itself is denied); `supabase_auth_admin` has usage on `private`; no session with a `password` authentication method exists (0 of 2 sessions at the time; all otp). Alternate paths: password sign-in, password sign-up followed by confirmation, `updateUser({password})` and recovery all end in a token request whose method is `password`, which the hook rejects; OTP, magic-link, token refresh, recovery-session and sign-up confirmation methods are passed through unchanged. Existing password-derived sessions: none exist, so no revocation is required; refresh tokens of OTP sessions are unaffected.

**NOT YET VERIFIED (requires the owner; do not treat the hardening as verified until all three pass):**
1. `node --env-file=.env.local scripts/integration/password-probe.mjs`, which must end with `VERDICT: SAFE: password sign-in is refused by the OTP-only hook`.
2. A normal email-code sign-in on the iPhone, including closing and reopening the app (session restore and token refresh) and a sign-out and sign-in. **If sign-in fails everywhere right after enabling, roll back immediately.**
3. `node --env-file=.env.local scripts/integration/run.mjs`, which now asserts that a password account cannot obtain a session while the same account still signs in with a code.
The agent cannot run these (they need the privileged key or the phone). No external tester is invited until all three pass.

**Rollback (restores the previous behaviour in minutes):** in `supabase/config.jsonc` set `auth.hook.custom_access_token.enabled` to `false`; run `supabase config diff --remote=<ref>` (it must show only that one update); run `supabase config push --remote=<ref>`; run the diff again (clean). Sign-in recovers at once because the Auth server stops calling the function. The function itself can stay deployed (inert). A hook failure would block all token issuance (documented 2-second limit; the function is a pure comparison with no table access), which is why verification 2 comes first.

## Live verification results (owner-run, 2026-12-02)
- **Password probe: `VERDICT: SAFE` in both runs; cleanup succeeded** (owner-reported). The pre-hijacking path is closed: a password pre-registered for an address cannot obtain a session after the owner confirms with a code.
- **Authenticated integration suite, authentication-hardening assertions: PASS** (owner-reported): password sign-in is refused; the refusal is the specific OTP-only message (not a generic failure); the same account still signs in with an email code.
- **iPhone code sign-in with restart, session restore and sign-out and sign-in: PASS** (owner-reported 2026-12-02, as part of the Phase 3 iPhone testing). **All three live hardening checks have now passed (probe SAFE twice, API assertions, iPhone). The OTP-only hardening is verified.** The remaining text of this bullet is kept for history:  The integration run proves code sign-in works through the API; the phone check covers the real client. **The hook stays "enabled, API-verified, device check pending"; no external tester until the iPhone check passes.**
- The same run exposed a **test-fixture defect, not a backend defect** (see `docs/PHASE2_TESTING.md`, "Phase 3 integration run").

## Exception for the store-review sample account (2026-12-14, migration 32, not yet deployed)
The token hook is now `security definer` and reads `private.demo_accounts`. A password session is still refused for every account without a row there. The reviewer sample account may sign in by password while its `login_until` is in the future; sample friends may not sign in at all. Demo accounts cannot share a circle with real accounts. `scripts/ops/demo.py disable` stops new and refreshed tokens at once; an access token already issued lives up to one hour. Someone holding the reviewer password could change it or delete the account; `demo.py seed` restores it. Because the hook now reads a table, do not run schema changes on `private.demo_accounts` while people are signing in.
