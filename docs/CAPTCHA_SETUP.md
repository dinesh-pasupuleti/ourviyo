# CAPTCHA (Cloudflare Turnstile) and open registration

Registration is open, so every request for a sign-in code (new or returning) and every password sign-in must carry a Turnstile token.
Supabase Auth checks it itself (`auth.captcha` in `supabase/config.jsonc`); a request without a valid token is refused before any email is sent.
The free Turnstile tier is enough (1,000,000 verifications a month, unlimited widgets).

## How it works
- **App:** `src/features/captcha/`. A small sheet with a WebView (`react-native-webview`) loads one page that renders the Turnstile widget and posts the token
  back. The WebView may load only its own page and Cloudflare; the site key is validated before it is placed in the page; messages are validated; a token is
  single use, so every request (including Resend) gets a fresh one. Android and iOS behave the same. With no site key in the build, no token is sent
  (development only: with CAPTCHA on in Auth the request is then refused).
- **Server:** Supabase verifies the token with Cloudflare using the secret held in the Auth configuration (never in the app or the repository).
- **Privacy:** Cloudflare sees the IP address and basic device signals of the person asking for a code. The privacy policy says so.
- **Same answer for everyone:** the signed-out app reads `public.registration_status()` ('open', 'full' or 'paused': global, nothing about an address). When it is not
  open, the app requests a code **without creating accounts** and treats a refusal like a success, after a short delay. An address with an account gets its code and
  an address without one gets nothing, and both people see the same screen and the same message. Limit: someone calling the Auth API directly (not the app) can still
  see "signup_full" for a new address; each request needs a human-solved token, so it cannot be done in bulk.
- **Exact cap:** a trigger on `auth.users` (migration 34) serializes sign-ups with an advisory lock; the Auth hook is only the early, friendly refusal.
  `scripts/concurrency/signup_cap.py`: 8 simultaneous sign-ups with 2 places left created exactly 2.

## Independent review (15 December) and what changed
A read-only security review found: **High** unconfirmed accounts counted toward the cap (a stranger could fill it): **fixed in migration 35** (only confirmed accounts count; the cap is enforced exactly when an address is first confirmed; unconfirmed, never-signed-in accounts are purged after 24 hours; `signup_cap.py` phase B races 8 confirmations for 2 places: exactly 2 succeed). Anonymous status permissions and the trigger's locking were found sound. **Accepted:** direct Auth callers can still tell a known from an unknown address with `create_user:false` (one human-solved token per probe, Auth rate limits); a lost sign-up race can show Auth's generic "Database error saving new user"; the sign-up lock is held while Auth sends the email, so simultaneous brand-new sign-ups queue (fine at beta scale); a demo account must carry both markers (`demo.py` sets them).

## Development (already set up, 15 December)
Development uses Cloudflare's published **test** keys (public values; no Cloudflare account needed): site key `1x00000000000000000000AA` (always passes, visible), secret
`1x0000000000000000000000000000000AA`, dummy token `XXXX.DUMMY.TOKEN.XXXX`. To force the interactive challenge use site key `3x00000000000000000000FF`.
They prove the flow, not bot protection. The Auth configuration of `ourviyo-dev` has CAPTCHA and the before-user-created hook enabled (config pushed 15 December).
`EXPO_PUBLIC_TURNSTILE_ORIGIN` (any https host) is only the page address the WebView reports.

## Real keys with the existing website host (free; no domain purchase)
Cloudflare Turnstile does not require the hostname to be on Cloudflare or to be a domain you bought ([hostname management](https://developers.cloudflare.com/turnstile/additional-configuration/hostname-management/)).
Add the **exact** host of the website, `ourviyo-website.vercel.app`, and not `vercel.app` (that would let every site on that shared domain use your widget). No wildcards; a free widget holds 10 hostnames. The app never loads that website: it only tells the WebView to report that origin.
The WebView page reports `EXPO_PUBLIC_TURNSTILE_ORIGIN` = `https://ourviyo-website.vercel.app`.

## Manual checklist (everything that needs your account or a secret, in one place)
Type secrets only at hidden prompts; never paste them into chat, a file in the repository or a command line. `$DEV` is `$(cat supabase/.temp/project-ref)`.

A. Cloudflare (once)
1. [ ] dash.cloudflare.com, sign up (free), then **Turnstile**, **Add widget**. Name `Ourviyo`. **Hostname management, Add hostnames:** `ourviyo-website.vercel.app`. Widget mode **Managed**. Create.
2. [ ] Copy the **site key** (public) and the **secret key** (secret, shown once; store it in your password manager).

B. Verify with real credentials on development (I cannot do this part: it needs your secret)
3. [ ] `read -rs SUPABASE_AUTH_CAPTCHA_SECRET; export SUPABASE_AUTH_CAPTCHA_SECRET` (paste the secret, Enter), then `supabase config push --remote="$DEV"`. Read the diff: only `auth.captcha.secret` changes. Confirm.
4. [ ] `unset SUPABASE_AUTH_CAPTCHA_SECRET`. In `.env.local` set `EXPO_PUBLIC_TURNSTILE_SITE_KEY=<site key>` and `EXPO_PUBLIC_TURNSTILE_ORIGIN=https://ourviyo-website.vercel.app`.
5. [ ] `npx eas-cli@latest env:create preview --name EXPO_PUBLIC_TURNSTILE_SITE_KEY --value <site key> --visibility plaintext --force` and the same for `EXPO_PUBLIC_TURNSTILE_ORIGIN`. Then ask Claude to build the development APK (version 1.2.0).
6. [ ] `set -a; source .env.local; set +a; python3 -I scripts/integration/registration-e2e.py --real`: every endpoint refuses a token-less request, and Cloudflare's dummy token is refused. Expect `ALL PASSED (real keys)`.
7. [ ] On the phone with the new development APK: request a code. A genuine challenge runs (it may be invisible), then the code arrives. Also try Resend and the password sign-in with the demo account.
8. [ ] To return development to test keys later: `export SUPABASE_AUTH_CAPTCHA_SECRET=1x0000000000000000000000000000000AA`, push, and use site key `1x00000000000000000000AA`.

C. Production (only after you approve the rollout in `docs/RELEASE.md` section C2)
9. [ ] EAS production environment: the same two variables with the real site key and origin.
10. [ ] `read -rs SUPABASE_AUTH_CAPTCHA_SECRET; export SUPABASE_AUTH_CAPTCHA_SECRET`, then `python3 -I scripts/setup/prod-config.py "$PROD"` (diff) and, once read, `--push`.

Rollback: set `captcha.enabled` to false in `supabase/config.jsonc` and push (requests no longer need a token); the app keeps working because it simply sends one.
Migration rollback: `supabase/rollback/20261217090000_open_registration_down.sql` (restores invite-only from the archived list).
