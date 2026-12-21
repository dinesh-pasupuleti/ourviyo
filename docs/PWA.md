# iPhone web app (branch `ios-pwa`)

Owner request, 16 December 2026: a free iPhone distribution while Apple Developer enrollment is pending, for 15 to 20 people, installed with Safari's **Add to Home Screen**. This supersedes "web is out of scope" for this branch only.

## Boundaries
- Development backend and a separate HTTPS preview URL only. No production deploy, no change to `website/`, nothing paid.
- **This branch is not merged into `main` or `release/*` without the owner's approval.** In particular its migration must not reach `main` before the Android launch, which applies exactly migrations 34 to 36 to production.
- Android and native iOS behaviour must not change. Prefer `*.web.ts(x)` files; a shared file is touched only when unavoidable, with tests.

## What the proof of concept (`pwa-poc`) got wrong
| Then | Now |
|---|---|
| Served from the owner's Mac with a self-signed certificate | Static export on free public HTTPS hosting, stable URL |
| No photo moderation | The same `.tflite` model, preprocessing and `screen-rule.ts`, run in WASM on the phone, fail closed |
| No CAPTCHA | Turnstile in the page, same token flow |
| Photo links worked only through a proxy | CORS on `sign-images` for an explicit origin allow-list |
| Push was a local toy | Web Push transport inside the existing `send-notifications` dispatcher |
| No updates story | Versioned build, client checks for a new build and reloads at a safe moment |
| "PoC" debug panel | No debug UI |

`pwa-poc` remains a source of working pieces (WebP encoder worker, dialogs, JS stack transitions, Metro resolver). Reuse what is sound; review it first.

## Client and backend contract

### Database (new migration, after `20261219090000`)
- `public.register_web_push_subscription(p_endpoint text, p_p256dh text, p_auth text) returns void`, `authenticated` only. Actor is `auth.uid()`, bound to the JWT `session_id` exactly as `register_push_token` is. An endpoint moves to the caller if it belonged to another account. Rate limited, at most 5 per user.
- `public.unregister_web_push_subscription(p_endpoint text) returns void`, `authenticated` only, own rows only, idempotent.
- `p_endpoint`: https URL on an allow-listed push host (`web.push.apple.com`, `fcm.googleapis.com`, `updates.push.services.mozilla.com`, one label under `notify.windows.com`), no userinfo, no port, bounded length. `p_p256dh`: base64url, 65-byte uncompressed P-256 point. `p_auth`: base64url, 16 bytes.
- Clients cannot read subscriptions. Opt-in, toggles, quiet hours, claims, recheck, daily budget, tags: the existing functions, unchanged in meaning. Removed on account deletion and when the session ends, like native tokens.

### Delivery
- `send-notifications` sends to Expo for native tokens as today and by Web Push (RFC 8291 `aes128gcm`, RFC 8292 VAPID) for subscriptions. Secrets: `WEB_PUSH_VAPID_PUBLIC_KEY`, `WEB_PUSH_VAPID_PRIVATE_KEY`, `WEB_PUSH_SUBJECT`. With them unset, behaviour is exactly as today. A missing `EXPO_ACCESS_TOKEN` must not stop web delivery.
- 404 or 410 from a push service removes that subscription. At-most-once rules stay.
- Plaintext payload: `{"v":1,"k":"capture"|"highlight","s"?:"<story uuid>","t":"<16 hex account tag>"}`. **No title or body from the server**: the service worker maps `k` to the same fixed text as native.

### `sign-images`
- Answers `OPTIONS` and adds `Access-Control-Allow-Origin` only for origins listed in the secret `WEB_ALLOWED_ORIGINS` (comma separated, exact match). Unset means no CORS headers, as today.

### Client
- Public build variables: `EXPO_PUBLIC_SUPABASE_URL`, `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `EXPO_PUBLIC_TURNSTILE_SITE_KEY`, `EXPO_PUBLIC_VAPID_PUBLIC_KEY`. Turnstile runs on the page's own origin, so the preview hostname must be allowed in the widget.
- Service worker: push and notification click only. **It caches nothing**, in particular no photos or API responses. Every push shows a notification (required by iOS). A click focuses the app and opens `/story/<s>` for a highlight with `s`, else `/`; the app re-checks `t` against the account tag before routing.
- Updates: the build writes `version.json`; the app compares it on launch and on becoming visible and reloads only when no upload or draft is in progress.

## Push payload, urgency and device receipts (second reliability audit, 19 December 2026)

- **What is sent.** Every push is end-to-end encrypted, `TTL` = seconds until the section ends (capture) or the 12 hour stale cutoff (highlight), `Urgency: high` for both kinds, no `Topic`, and the notification has **no `tag`**, so one notification never replaces another. Both payload shapes are padded to the same length.
- **Two shapes, one worker.** With a known origin the plaintext is an Apple Declarative Web Push message (`web_push: 8030`, `notification: {title, body, navigate, silent: false, data}`): on iOS 18.4 and later the system shows it by itself if the service worker cannot run, and the worker still receives the same JSON and replaces the text with its own identical text (no duplicate). Older iOS, and any subscription whose origin is not yet known, get the classic `{v, k, s?, t, c?}`; `public/sw.js` reads both. The text is fixed; `navigate` carries only the same `{v, k, s?, t}` the app already validates against the account tag.
- **Origin.** `web_push_subscriptions.origin` is read from the `Origin` header of the registration request (never from the body), must be a bare https origin, and is refreshed whenever the app opens.
- **Provider acceptance is not delivery.** The dispatcher logs `web_ok` when the push service answers 2xx; that is all it can know. `c` in the payload is the claim id. The worker keeps `received`, then `shown` or `show_failed`, with the phone's clock, whether an app window was visible and its own version, in IndexedDB (`ourviyo-push`), and the signed-in app reports them through `record_web_push_events` (claims of that account only, at most 30 per call, kept 30 days, unreadable by clients, no endpoint, no text). `received` without `shown` means the worker was stopped in between; a claim `sent` with no receipt at all means the push never reached the worker (and, on iOS 18.4+, that the operating system either showed the declarative message itself or dropped it).
- **Limits.** A receipt is reported only when the app is next opened. The server cannot see a notification that the operating system showed without running the worker, nor one that Focus or the Notification Summary held back.

## Exit criteria before hand-over
1. Lint, typecheck, unit tests pass; Android JS bundle shows no unintended change against `main`.
2. Web moderation verified in a real browser engine against reference scores from the same images; model or runtime failure refuses the photo.
3. Uploaded files carry no EXIF/GPS (byte-level test).
4. Web Push encryption verified against the RFC 8291 test vector; migration rehearsed with pgTAP in a rolled-back transaction on development.
5. Independent security review, findings fixed.
6. Automated run in WebKit at iPhone size over the main flows; Chromium smoke test.
7. Owner's 24-hour test on a real iPhone. Home Screen install, camera and closed-app push can only be proven there.

## Production release (22 December 2026)
- **Web app:** `https://ourviyo.expo.app` (EAS Hosting production deployment), built with `OURVIYO_PWA_TARGET=production` (EAS `production` environment values plus the production VAPID public key) and deployed with `node scripts/pwa/deploy.mjs --production`. Both scripts refuse a build made for the other backend. The development preview (`ios-preview`) stays development-only.
- **Same backend as Android:** one production project, one account pool; the 25-account cap (`max_accounts`) counts confirmed accounts of both platforms together. No development data was migrated.
- **Migrations applied to production:** `20261220090000` to `20261222100000` (Web Push, reliability, declarative push, wording and accuracy, notifications on). Functions deployed: `send-notifications`, `sign-images`. Secrets set with `supabase/setup-notifications-prod.sh`. No Android APK change (1.2.0 build 9 stays current).
- **Rollback:** notifications off: `update public.app_config set notifications_enabled = false, web_push_enabled = false;` (or the rollback file of `20261222100000`). Web app: redeploy the previous deployment from the EAS dashboard (Hosting, Deployments, promote). Database: the `rollback/` file of each migration, newest first; data restore from the 21 December 2026 backup only as a last resort (`docs/GO_LIVE.md`).
- **Known limitation:** from iOS 18.4 the system shows a declarative push itself, so the app cannot report device receipts; "delivered" means the push service accepted it, and device delivery is confirmed only by looking at Notification Centre. Reminders never arrive later than 5 minutes after their time.
- `prod-verify.py` reports `notifications are OFF` as a failure from now on: that is expected.
