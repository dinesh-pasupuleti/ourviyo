# Ourviyo: Email sign-in codes (Brevo + Supabase) and the hosted Auth change

Status 2026-12-01: **APPLIED to ourviyo-dev** after the owner configured custom SMTP (Brevo) and approved the 4-entry delta. `supabase config push --remote=<ref> --yes` wrote only: `auth.email.otp_length` (6), `auth.email.otp_expiry` (600), and the Confirm-signup and Magic-Link template subjects and bodies; no secret was sent, the six SMTP properties were left as the owner set them, and `supabase config diff` afterwards shows **0 updates** (only the 6 SMTP properties appear, as remote-only, because the file intentionally does not declare them). The local `supabase/config.jsonc` and
`supabase/templates/otp_code.html` hold the applied state. Never run a bare `supabase config push`. SMTP credentials are typed only
by the owner, directly into the Supabase dashboard: never into chat, files, logs or `EXPO_PUBLIC_*` variables.

## 1. Can Brevo deliver sign-in codes without buying a domain? Plausible, unproven (the test in section 4 decides)
- **Free plan:** 300 emails per day, SMTP relay included (`smtp-relay.brevo.com`, port 587, an SMTP *key* as the password). Plenty for 12 testers.
- **Brevo's own help center** ([Comply with Gmail, Yahoo and Microsoft's requirements](https://help.brevo.com/hc/en-us/articles/14925263522578)) says free-provider sender addresses such as `gmail.com` cannot be authenticated, so Brevo **replaces** them with its own authenticated domain (`brevosend.com`; `t-sender-sib.com` for transactional mail), and describes this as a stopgap that keeps basic deliverability. So a verified Gmail sender is **not rejected**; mail leaves from Brevo's domain with Brevo's SPF and DKIM.
- **What that means for us:** the "From" shown to testers will be a Brevo address, not yours, and inbox placement depends on Brevo's shared reputation. Whether Gmail, Outlook and iCloud inbox it reliably is something only a real test can show. I cannot create accounts or send mail, so **this is unverified**.
- **If the test fails** (codes in spam, slow, or rejected): the simplest fix is a domain you own (about 10 USD a year; **needs your approval; nothing is purchased**), authenticated in Brevo. There is no other free path to reliable code delivery.

## 2. Hosted Auth change: exact delta for your approval (4 entries)
`supabase config diff --remote=<ref>` reports **4 updates, 0 remote-only, 0 local-only**:

| Setting | Hosted now | Proposed |
|---|---|---|
| `auth.email.otp_length` | 8 | **6** (approved) |
| `auth.email.otp_expiry` | 3600 s | **600 s** = 10 minutes (approved) |
| `auth.email.template.magic_link` (subject and body) | default link email | code-only template `supabase/templates/otp_code.html` showing `{{ .Token }}` (returning members) |
| `auth.email.template.confirmation` (subject and body) | default confirm email | the same template (new members) |

**Deliberately unchanged** (all already equal or reverted to the hosted value): the 60-second resend interval (hosted `max_frequency` is already 1 minute), email confirmations on, signups on, JWT expiry, refresh-token rotation, **TOTP MFA (kept as hosted, per your decision)**, `site_url`, redirect URLs, phone settings, pooler and storage settings.

**`ourviyo://` is not needed and is not proposed.** The sign-in flow is code-only: `signInWithOtp` then `verifyOtp` with no redirect, and `site_url` only appears in links inside email templates, which are replaced by the code-only template. The other default templates (recovery, email change, invite) are unused; they still contain links and must not be enabled without making them code-only. (Custom URL schemes can be claimed by any app, so adding one would only add risk.)

**Verified 2026-12-01 (push attempt): custom SMTP must be configured BEFORE this change.** Supabase rejected the push with `entitlement_required` ("Email template modification is not available for free tier projects using the default email provider"). The rejection is atomic: nothing was applied, and `supabase config diff` still shows exactly these 4 entries. The default email provider therefore cannot send a code at all (its Magic Link and Confirm signup emails carry only a link), so **OTP sign-in cannot be tested with the built-in sender**; Brevo (section 3) comes first. Approved by the owner on 2026-12-01 (4 entries; TOTP MFA, `site_url` and the 60-second resend untouched).

**Procedure (after section 3 is done):** (1) finish section 3 so email can be sent; (2) `supabase config diff --remote=<ref>` must show exactly the 4 rows above; (3) you run `supabase config push --remote=<ref>`; (4) diff again must be empty. Roll back by restoring the old values from Git history and pushing that reverse diff the same way. Until then the hosted code length is 8 and the default emails contain a link instead of the code, so the app cannot complete a sign-in.

## 3. Connect Brevo to Supabase (step by step, owner)
1. Go to brevo.com and create a **free** account (no card needed for the free plan; do not upgrade).
2. In Brevo open **Senders, Domains & Dedicated IPs, Senders**, click **Add a sender**, enter the name `Ourviyo` and the email address you want codes to come from, then click the verification link Brevo emails to that address.
3. In Brevo open **SMTP & API, SMTP**. Note the **Login** shown (an address ending in `@smtp-brevo.com`) and click **Generate a new SMTP key**; copy the key (you will paste it once, in step 4).
4. In the Supabase dashboard open project **ourviyo-dev**, **Authentication, Emails, SMTP Settings** (older layout: Project Settings, Authentication, SMTP). Turn on **Enable custom SMTP** and fill: Sender email = the address verified in step 2; Sender name = `Ourviyo`; Host = `smtp-relay.brevo.com`; Port = `587`; Username = the Brevo Login from step 3; **Password = the SMTP key**. Save. (Do not paste the key anywhere else.)
5. In **Authentication, Rate Limits** leave the defaults (30 emails per hour is enough for a dozen people). Do not turn off any protection.
6. Tell me "SMTP done" and approve section 2. I will then verify the diff; you run the push command.

## 4. Delivery test (owner, after sections 2 and 3)
Open the app, request a code to each of: your Gmail, an Outlook or Hotmail address, an iCloud or Yahoo address, and (with their permission) each tester. For each, record: seconds to arrive, inbox versus spam, and in "Show original" the lines `spf=`, `dkim=`, `dmarc=`. **Pass:** every code lands in the inbox on all three provider types within 60 seconds with DKIM or DMARC pass. Write the results below before inviting testers.

Results (owner-reported 2026-12-01): code delivered through Brevo **without a purchased domain** to the owner's address and to additional providers (provider names and inbox-versus-spam detail were not included in the report; record them here when available). Delivery to the actual tester addresses remains to be confirmed when they are invited.

## 5. Abuse and operational notes (from the security review)
- The 30-emails-per-hour project limit is shared: anyone who can request codes for random addresses can exhaust it and block every tester for an hour, and can harm sender reputation. Acceptable for a private beta; **captcha and stricter limits are a Phase 7 gate before any public launch.** Since 15 December registration is open (no invite list), so this now applies: a stranger can use up the hourly limit and delay everyone's code. Pausing registrations does not stop codes for existing accounts. **Mitigation added 15 December: Cloudflare Turnstile on every code request (`docs/CAPTCHA_SETUP.md`).**
- 6 digits with a 10-minute expiry and Supabase's per-IP verification limits is acceptable for the beta; many-IP guessing is a Phase 7 concern.
- A secret key wrongly placed in `EXPO_PUBLIC_*` is refused at runtime but would still be bundled by a build: add a build-time check before the first store build.

## 6. Moving the sender to the official address, ourviyo@gmail.com (prepared 2026-12-14, not done)
Nothing changes until step 3 passes. The working OTP setup stays as it is meanwhile. SMTP host, login and key do not change; only the "Sender email" field does.

1. Protect the mailbox first: turn on 2-Step Verification for the Google account and save its recovery codes. It receives complaints and privacy requests.
2. Brevo, **Senders, Domains & Dedicated IPs, Senders, Add a sender**: name `Ourviyo`, email `ourviyo@gmail.com`. Confirm with the code or link Brevo sends to that mailbox. Keep the old sender.
3. **Development first.** Supabase project `ourviyo-dev`, Authentication, Emails, SMTP Settings: change only **Sender email** to `ourviyo@gmail.com`; save. Request a code to Gmail, Outlook and iCloud addresses. Pass: each arrives in the inbox within 60 seconds and signs in.
4. Only after it passes, make the same one-field change in production and test one sign-in.
5. **Rollback:** put the previous sender address back and save.

**What recipients see:** Brevo cannot authenticate a `gmail.com` address, so it sends from its own `brevosend.com` address under the name Ourviyo, and replies will probably not reach the new mailbox. Showing your own address needs a domain you own (paid; not approved). Also check [Brevo's status page](https://status.brevo.com) before testing.

**Before public launch:** anyone can request a code for an invited or existing address. The invite hook stops mail to strangers, and Auth limits repeats to one per address per minute with 30 per hour for the whole project. A determined person who knows a member's address could still use up that hour's allowance. A CAPTCHA would close this and is not yet built.

## 7. Gmail SMTP from the official address (owner's choice to evaluate, 2026-12-15; development first)
Replaces the plan in section 6 if it passes. Free, no domain: Google sends the mail, so recipients see `ourviyo@gmail.com`.

**Fit and risks.** Gmail Help describes errors above [500 emails a day](https://support.google.com/mail/answer/22839?hl=en); Supabase allows 30 an hour by default. Neither Supabase nor Google documents a personal Gmail account as an SMTP sender for an app, so it works on tolerance, not on a promise: if Google blocks the account, sign-in mail and the support mailbox stop together. Changing the Google password [revokes the app password](https://support.google.com/accounts/answer/185833?hl=en). The app password gives access to the mailbox: store it only in the Supabase SMTP password field. Revisit before growing past the beta.

**Rollback first.** `~/OurviyoBackups/smtp-rollback.txt` holds the Brevo settings. Supabase cannot show the saved Brevo key again, so have it, or be able to generate a new one in Brevo. Keep the Brevo account and sender.

1. Google account `ourviyo@gmail.com`: turn on 2-Step Verification (an authenticator or phone, not security keys only), then create an app password named `Supabase dev` at https://myaccount.google.com/apppasswords.
2. Supabase dashboard, project `ourviyo-dev`, Authentication, Emails, SMTP Settings: sender email `ourviyo@gmail.com`, sender name `Ourviyo`, host `smtp.gmail.com`, port `587`, username `ourviyo@gmail.com`, password = the 16 characters without spaces. Save. Leave rate limits and templates alone.
3. Test (below). Do not change production until every row passes and the owner approves. Use a separate app password (`Supabase prod`) there.

| Test | Pass |
|---|---|
| Returning user: sign out, request a code, sign in (3 times, more than a minute apart) | Code arrives and signs in |
| Invited new address signs up | Same |
| Delivery to Gmail, Outlook and iCloud or Yahoo | Inbox, not spam |
| Time from tapping Send code to arrival | Under 30 seconds typically, never over 60 |
| Message header | From `ourviyo@gmail.com`; SPF, DKIM and DMARC pass |


## 8. Runbook (resolved on development 16 December: new key saved, real CAPTCHA and code sign-in confirmed on a phone): "We couldn't send your sign-in code" (Auth answers 500, SMTP 535)
Found 16 December on development: every code request, after CAPTCHA had passed, failed with `535 5.7.8 Authentication failed` in the Auth log (first seen 15 December 16:38 UTC, before the CAPTCHA work), so the stored SMTP login or key is no longer accepted. Check with `supabase logs --remote --service auth --since 3h` and look for `unexpected_failure` on `/otp`. Fix (owner, dashboard, nothing typed in chat): Brevo, SMTP & API, **Generate a new SMTP key**; Supabase `ourviyo-dev`, Authentication, Emails, SMTP Settings: keep host `smtp-relay.brevo.com`, port 587, the Brevo login as user, paste the new key as the password, save; request a code. The app now says this is a problem on our side instead of "you're offline" (every 5xx answer was previously shown as offline: supabase-js wraps all 5xx in `AuthRetryableFetchError`).
