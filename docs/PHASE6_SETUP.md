# Phase 6 owner setup (push notifications, Android first)

Everything here is free tier. Type or paste secrets only into the vendor's web form: never into chat, Git, a command line or a tracked file. The kill switch stays **off** (`app_config.notifications_enabled = false`) until you approve activation.

## Already done (2026-12-13)
- Migrations 26, 27 and the `safeupdate` fix (`20261213120000`) deployed to `ourviyo-dev`.
- EAS project `ourviyo` created; its public project ID is in `app.json`. `eas.json` selects the `preview` and `production` EAS environments.
- `send-notifications` Edge Function deployed (refuses to run without `EXPO_ACCESS_TOKEN`).
- Vault secret `notify_function_url` created.

## A. Phase 6 closure (DONE 2026-12-13: chain test 51/0)
1. **Create an Expo access token** (your personal Expo account, the one that owns the project): <https://expo.dev/settings/access-tokens>. On the same page, turn on **Enhanced Security for Push Notifications**.
2. **Add it to Supabase** as a secret named `EXPO_ACCESS_TOKEN`: <https://supabase.com/dashboard/project/_/functions/secrets> (choose `ourviyo-dev`).
3. **Run the full chain test** from the repository root (asks for the privileged key at a hidden prompt; fake device tokens only; turns the kill switch on for a few minutes and restores it):
   ```sh
   node --env-file=.env.local scripts/integration/notify-e2e.mjs --chain
   ```
   Keys: <https://supabase.com/dashboard/project/_/settings/api-keys>. Send Claude the PASS/FAIL lines.

## B. Android device pass
Superseded by the single ordered checklist in `docs/PHASE7_PLAN.md`.

## Activation (later, needs your approval)
The kill switch is turned on only by a reviewed one-line migration, never from the dashboard. iPhone push needs the paid Apple Developer membership and is planned in `docs/PHASE7_PLAN.md`.
