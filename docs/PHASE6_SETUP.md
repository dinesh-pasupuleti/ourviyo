# Phase 6 owner setup (push notifications, Android first)

Facts only. Everything here is **free tier**, and every secret is typed by you at a hidden prompt or pasted into the vendor's own web form: **never paste a key, token, URL or project reference into chat, Git, a log, `app.json` or a `.env` file that is tracked.** The notifications **kill switch stays OFF** (`app_config.notifications_enabled = false`) until every step below is done and verified; Apple (iPhone) setup is **deferred to Phase 7**.

## 0. What is already in the repository (done by Claude)
Migrations 26 and 27 (not yet deployed until you run the push), the `send-notifications` Edge Function, `expo-notifications`, the client code, `eas.json` (an internal Android APK profile named `preview`, no `expo-dev-client` needed) and the `expo-notifications` entry in `app.json`.

## 1. Deploy migrations 26 and 27 to ourviyo-dev (your terminal, needs the database password)
```
supabase db push --remote=<ref> --dry-run --skip-vault     # must list exactly the two notification migrations, in order
supabase db push --remote=<ref> --skip-vault
```
Then tell Claude: it regenerates `src/types/database.types.ts`, runs the concurrency scenarios and finishes the client.

## 2. Expo account and project (free)
1. Create or sign in to a free account at expo.dev.
2. In the repository: `npx eas-cli login`, then `npx eas-cli init`. This creates the project and writes a **project id** into `app.json` (`extra.eas.projectId`). A project id is an identifier, not a secret, but this repository is public: **tell Claude before committing it**, so you decide whether it is committed.
3. Create an **access token** with "Enhanced Security for Push Notifications" enabled: expo.dev, Account settings, Access tokens, create a token for this project, then turn on *Enhanced push security* (project settings, Notifications). Copy the token once: it goes only into step 5.

## 3. Firebase and Android FCM v1 (free)
1. console.firebase.google.com: create a project (Analytics not needed).
2. Add an **Android app** with package name `com.ourviyo.app`. Download `google-services.json`. Keep it **out of Git** (`google-services.json` is in `.gitignore`).
3. Firebase, Project settings, Service accounts, **Generate new private key** (a JSON file). Do not open it in chat.
4. Upload that JSON to Expo: `npx eas-cli credentials` -> Android -> the `preview` profile -> Google Service Account -> *FCM V1 service account key* (or expo.dev -> project -> Credentials). Then delete the downloaded JSON from your Downloads folder.
5. Give the file to EAS Build as a **file secret** (it is not committed): `npx eas-cli env:create --name GOOGLE_SERVICES_JSON --type file --visibility secret --environment preview` and choose the downloaded file (`app.config.ts` already reads it). Delete your local copy afterwards if you do not build locally.

## 4. Build and install the Android test build (free plan: about 30 builds a month)
The app's `EXPO_PUBLIC_*` values are needed at build time: `npx eas-cli env:create` (visibility: *sensitive*; these two values are embedded in the app bundle anyway, so they are not secrets, but they are kept out of Git), names `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_ANON_KEY`, environment `preview` (add `"environment": "preview"` to the `preview` profile in `eas.json` if EAS does not pick it up). Then `npx eas-cli build --platform android --profile preview` and install the APK on your phone (or an Android emulator with Google Play services; the app treats a failed token fetch as "notifications unavailable"). Expo Go cannot receive push on Android.

## 5. Edge Function and secrets (your terminal)
```
supabase functions deploy send-notifications --project-ref <ref> --no-verify-jwt
supabase secrets set EXPO_ACCESS_TOKEN --project-ref <ref>        # paste the token at the hidden prompt, nothing on the command line
```
The function **refuses to run** (nothing claimed, nothing sent) when `EXPO_ACCESS_TOKEN` is missing.

## 6. Vault: the function URL (hidden prompt, as for cleanup)
Create the Vault secret named `notify_function_url` with the function's URL (`https://<ref>.functions.supabase.co/send-notifications`). Use the same method you used for `cleanup_function_url` (docs/OPERATIONS.md). The URL is never put in Git.

## 7. Enable (only after Claude confirms the checks)
The kill switch is flipped by a reviewed one-line migration (`notifications_enabled = true`), never from the dashboard. Claude prepares it; you run the push.
