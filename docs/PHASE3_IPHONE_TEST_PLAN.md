# Ourviyo: Phase 3 iPhone multi-account test plan (manual)

> **Status:** owner-reported 2026-12-02: the 10 functional areas work on a physical iPhone (`docs/PHASE2_TESTING.md`). Step 14 (production deep link) and Android remain deferred to the pre-beta pass (`docs/PRE_BETA_MANUAL_TESTING.md`).

Prerequisites: the OTP-only hook verified (`docs/AUTH_PASSWORD_PATH.md`), Expo Go on the iPhone, `.env.local` configured. You need **two accounts**: use your own email as Account A, and a second address you control (an alias or another mailbox) as Account B. Optionally a third (C) as a stranger. Use one phone and sign out and in between accounts (or a second device). Android is deferred (pre-beta gate). Record PASS or FAIL with notes; do not claim a step passed unless you did it.

1. **Account A, fresh start:** sign in, complete onboarding. Home = **My circles**, empty state with Create a circle and Join with a code.
2. **Create:** tap Create a circle, try a blank name (error), then "Family" with 4 photos a day. You land on the circle: you are the owner, members 1 of 20, "4 photos a day per person".
3. **Invite:** Invite people, choose 7 days and 10 people (defaults), create. The code appears **once**; tap Share (copy it, or send it to yourself). Close the screen, reopen Invite: the code is NOT shown again, but the invitation is listed with "10 of 10 uses left · 7 days left".
4. **Account B:** sign out of A (confirm the dialog), sign in as B, onboard. Join with a code: paste the code (with and without dashes, lower case). Press Join (nothing happens until you press it). You land in the circle. Try the same code again: "already in this circle".
5. **Members:** both accounts see two members with names and roles, no emails. Account C (or a signed-out check): a random code gives the generic "didn't work" message; five bad tries in a row show the wait message.
6. **Rename and limit (owner A):** Settings, rename the circle; change the limit to 6: the screen shows the date it applies from and that days already started keep their limit; cancel the pending change.
7. **Owner-only (B):** Account B cannot open Invite or Settings (friendly not-available).
8. **Ownership transfer:** A requests a transfer to B (confirm). The circle shows a pending request to A and B. A cancels, requests again; **B declines** (confirm): ownership unchanged. A requests again; **B accepts** (confirm): B is owner, A is a member and cannot rename. Check that nothing changed until B accepted.
9. **Revoke:** B creates an invitation and revokes it (confirm); the old code now gives the generic message.
10. **Remove and leave:** B removes A (confirm; wording explains consequences); A sees "not available" for the circle. A rejoins with a NEW code. Then A leaves the circle (confirm); owner B cannot leave (transfer or delete first).
11. **Delete circle (owner B):** Delete circle (distinct destructive styling, confirm). It disappears for both accounts at once.
12. **Account deletion (A):** Settings, Delete account: read the consequences. If A owns a circle the screen says to transfer or delete first. With no owned circles, confirm. If asked, enter a fresh email code (security re-check). The screen says the account is closed and removal is in progress (it must NOT say "deleted"), then signs out. Wait about a minute; signing in with the same email should now create a brand new account (onboarding again), proving the old one was removed.
13. **Appearance and access:** repeat steps 1 to 3 in dark mode and with large text; with VoiceOver on, every button has a label; airplane mode shows retry states, not blank screens; reduce motion on.
14. **Deep link (Expo Go caveat):** open `ourviyo://join?code=...` from Notes: it may not open Expo Go; if it does, the code must be prefilled and NOT redeemed. Production deep links are not claimed verified.

Record results in `docs/PHASE2_TESTING.md` style (a table with date and who ran it).
