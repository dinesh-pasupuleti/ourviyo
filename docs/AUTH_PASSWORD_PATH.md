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
