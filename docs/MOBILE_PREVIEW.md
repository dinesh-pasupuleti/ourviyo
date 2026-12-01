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

## Sign in and finish onboarding (now possible: SMTP and the 6-digit code template are live)
1. In Expo Go, **Continue with email**, enter your address, **Send code**. The email "Your Ourviyo sign-in code" should arrive within a minute with a **6-digit code** (no link). Check spam if not; note which folder and how long it took in `docs/EMAIL_SETUP.md` section 4.
2. Type or paste the code. It auto-submits after the sixth digit. A wrong or expired code shows a generic message and clears the boxes; **Resend code** unlocks after 60 seconds.
3. **Profile screen:** enter your display name; your device time zone is shown for you to confirm ("Yes, that's right") or change with the search picker; tick "I confirm that I am 18 or older"; **Continue**.
4. You land on **Home** (no fake data; it explains circles). **Settings**: your name, your time zone (a change is refused for 24 hours after the last one; the first change right after onboarding is allowed), **Sign out**.
5. Also try: close and reopen Expo Go (you stay signed in), airplane mode then reopen (you should see the offline retry screen, not the login), sign out then back in.

If you signed in earlier with the old link email, your address already exists as an unconfirmed account; that is fine, the new code works for it.

If something fails, tell me the exact on-screen message and the time; I can check the project's Auth logs with you.

## Notes
- Expo Go shows the Expo Go icon and a generic launch screen, not the Ourviyo icon and splash; those need a development or release build (later).
- If the app opens a "Configuration needed" screen, `.env.local` is missing, misspelled, or contains a disallowed key; restart with `npx expo start --clear` after fixing it.
