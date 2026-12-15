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

## Development (already set up, 15 December)
Development uses Cloudflare's published **test** keys (public values; no Cloudflare account needed): site key `1x00000000000000000000AA` (always passes, visible), secret
`1x0000000000000000000000000000000AA`, dummy token `XXXX.DUMMY.TOKEN.XXXX`. To force the interactive challenge use site key `3x00000000000000000000FF`.
They prove the flow, not bot protection. The Auth configuration of `ourviyo-dev` has CAPTCHA and the before-user-created hook enabled (config pushed 15 December).
`EXPO_PUBLIC_TURNSTILE_ORIGIN` (any https host) is only the page address the WebView reports.

## Manual checklist (everything that needs your account or a secret, in one place)
Type secrets only at hidden prompts; never paste them into chat, a file in the repository or a command line.

1. [ ] Cloudflare: sign up (free) and open **Turnstile**, **Add widget**. Mode **Managed**. Hostname: the website host you choose for `EXPO_PUBLIC_TURNSTILE_ORIGIN` (for example the one in `docs/RELEASE.md`). One widget can serve development and production, or make two.
2. [ ] Copy the **site key** (public) and **secret key** (secret). Keep the secret in your password manager.
3. [ ] `.env.local` (local development): set `EXPO_PUBLIC_TURNSTILE_SITE_KEY` and `EXPO_PUBLIC_TURNSTILE_ORIGIN` (`https://` plus the hostname from step 1).
4. [ ] Production build environment: `npx eas-cli@latest env:create production --name EXPO_PUBLIC_TURNSTILE_SITE_KEY --value <site key> --visibility plaintext` and the same for `EXPO_PUBLIC_TURNSTILE_ORIGIN`.
5. [ ] Production Auth: in your own shell, `read -rs SUPABASE_AUTH_CAPTCHA_SECRET; export SUPABASE_AUTH_CAPTCHA_SECRET`, then `python3 -I scripts/setup/prod-config.py "$PROD"` (shows the diff), and with `--push` after you have read it.
6. [ ] Optional, development with the real widget: the same `read -rs` and `supabase config push --remote="$DEV"`, plus the real site key in the `preview` environment.
7. [ ] After production deploy: a sign-in with a real address from a phone (the code arrives), then `python3 -I scripts/ops/admin.py "$PROD" status`.

Rollback: set `captcha.enabled` to false in `supabase/config.jsonc` and push (requests no longer need a token); the app keeps working because it simply sends one.
Migration rollback: `supabase/rollback/20261217090000_open_registration_down.sql` (restores invite-only from the archived list).
