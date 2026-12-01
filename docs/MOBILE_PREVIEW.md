# Ourviyo: preview on your iPhone with Expo Go (First Light welcome and sign-in screens)

You can see the real Welcome, Email and code-entry screens **before SMTP is configured**. Nothing is bypassed: the app still talks to
the real backend, and you cannot get past sign-in without a valid emailed code.

## 1. Get the two public values
Supabase dashboard, project **ourviyo-dev**, **Project Settings, API** (or **Connect**): copy the **Project URL** and the **anon / publishable key**.
Never copy the **service_role** or any key marked secret: the app refuses to start if you do.

## 2. Create `.env.local` (this file is Git-ignored)
In a terminal, in the project folder:
```
cp .env.example .env.local
open -e .env.local
```
Fill exactly two lines and save:
```
EXPO_PUBLIC_SUPABASE_URL=https://<your-project>.supabase.co
EXPO_PUBLIC_SUPABASE_ANON_KEY=<the anon / publishable key>
```
No quotes, no spaces. Nothing else goes in this file (no database password, no SMTP key, no service key).

## 3. Start the dev server
```
npx expo start --clear
```
A QR code appears. Your Mac and iPhone must be on the **same Wi-Fi**. (If they cannot be, tell me; the tunnel option needs an extra package I will not add without your approval.)

## 4. Open it on the iPhone
1. Install **Expo Go** from the App Store. It must support Expo SDK 58 (the store version normally tracks the latest SDK; if it says the project is incompatible, tell me the message).
2. Open the iPhone **Camera**, scan the QR code, tap the Expo Go banner.
3. You should see: the **Welcome** screen (dawn wash, ring-and-sunrise mark, "ourviyo", "Little moments, opened together at 8."), then **Continue with email**, then the **email** screen (try an invalid address to see the inline error), then **send a code** to your own address to reach the **code-entry** screen.
4. Light and dark: change iPhone Settings, Display; the app follows it. Try large text (Settings, Accessibility, Display and Text Size) and Reduce Motion.

## What works before SMTP and the hosted change
- Welcome, email entry and validation, the code-entry screen layout, resend countdown: yes.
- Receiving a usable code: **no, and it cannot be tested with the built-in sender**: Supabase refuses template changes on a free project until custom SMTP is configured, so Brevo must be connected first. Until the hosted change is applied, the hosted code length is 8 and the default email contains a link, not a code. Using the built-in sender, only your own project-team address can receive mail, at about 2 emails per hour.
- Onboarding, Home and Settings need a signed-in session, so they appear only after real sign-in is possible (sections 2 and 3 of `docs/EMAIL_SETUP.md`).

## Notes
- Expo Go shows the Expo Go icon and a generic launch screen, not the Ourviyo icon and splash; those need a development or release build (later).
- If the app opens a "Configuration needed" screen, `.env.local` is missing, misspelled, or contains a disallowed key; restart with `npx expo start --clear` after fixing it.
