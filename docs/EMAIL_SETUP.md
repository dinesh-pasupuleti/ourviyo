# Ourviyo: Email OTP delivery and hosted Auth change (PROPOSAL awaiting owner approval)

Status 2026-12-01: **nothing has been applied to the hosted project.** The local `supabase/config.jsonc` and
`supabase/templates/otp_code.html` hold the intended state; `supabase config diff` shows exactly 7 differences (below).
Never run a bare `supabase config push` outside this procedure. SMTP credentials are entered only by the owner, directly in the
Supabase dashboard; they never go in chat, files, logs or `EXPO_PUBLIC_*` variables.

## 1. Can Brevo deliver reliably without buying a domain? (UNPROVEN: blocker risk)
Verified from sources (several are vendor blogs, none is an official statement for this exact case):
- Free plan: **300 emails per day**, SMTP relay included (`smtp-relay.brevo.com`, port 587, authentication with an SMTP key, not the account password). Enough for 12 beta users.
- Sender rules **conflict**: some sources say a From address at a free mailbox provider (gmail.com, outlook.com, yahoo.com) is rejected, filtered or rewritten; others say domain authentication is optional on the free plan. Brevo's own blog says DKIM is expected for all senders.
- Technical reality: mail that claims `@gmail.com`, `@outlook.com` or `@yahoo.com` but is sent from Brevo's servers fails DMARC alignment for those domains, so large providers often junk or reject it. A **verified individual sender on a free-mail address is therefore not a reliable basis** for one-time codes (as you instructed, it is not assumed sufficient).
- I cannot create accounts or send test mail, so reliability is **not verified**. The delivery test below decides it.

**Decision rule:** run section 3. If every test code lands in the inbox (not spam) on Gmail, Outlook and one more provider within 60 seconds, and the message headers show `dkim=pass` or an aligned `dmarc=pass`, continue with Brevo. If not, the blocker is real and the simplest fix is a domain you own (about 10 USD a year, **needs your approval; not purchased**) authenticated in Brevo (or Resend, 100 per day free). No other free path gives reliable code delivery.

## 2. Connect Brevo SMTP to Supabase (manual steps for the owner)
1. Create a free Brevo account. Choose the sender address you will use (ideally on a domain you control).
2. Brevo: **Senders, Domains and Dedicated IPs**. Add and verify the sender. If you have a domain: add it and create the DKIM, SPF and DMARC DNS records Brevo shows, then authenticate.
3. Brevo: **SMTP and API, SMTP tab**: note the SMTP server `smtp-relay.brevo.com`, port `587`, your SMTP login, and create an **SMTP key**.
4. Supabase dashboard, project `ourviyo-dev`: **Authentication, Emails, SMTP Settings**: enable custom SMTP; host `smtp-relay.brevo.com`; port `587`; username = your Brevo SMTP login; **password = the SMTP key (type it in the dashboard only)**; sender email = the verified sender; sender name `Ourviyo`. Save.
5. **Authentication, Rate Limits**: confirm "Emails sent per hour" (default 30 for custom SMTP is enough for 12 people). Leave other limits at their defaults. Do not disable any protection.
6. Do not enable captcha yet (tracked for Phase 7, see section 5).

## 3. Delivery test (owner, after step 2 and after the hosted change in section 4)
Send a code to (a) your Gmail, (b) an Outlook or Hotmail address, (c) an iCloud or Yahoo address, and (d) with their permission, each beta tester. For each: record time to arrive, inbox versus spam, and in "Show original" the lines `spf=`, `dkim=`, `dmarc=`. Pass: 100 percent inbox on a, b and c, under 60 seconds, DKIM or DMARC pass. Record results in this file before inviting testers.

## 4. Hosted Auth change (exact, narrow; approval required before `config push`)
`supabase config diff --remote=<ref>` currently reports **7 updates, 0 remote-only, 0 local-only** (the template rows count as subject plus body):

| Setting | Hosted now | Proposed | Why |
|---|---|---|---|
| `auth.email.otp_length` | 8 | **6** | approved (D10) |
| `auth.email.otp_expiry` | 3600 s | **600 s** | approved: 10 minutes |
| `auth.site_url` | `http://localhost:3000` | `ourviyo://` | the app scheme; localhost is a placeholder |
| `auth.email.template.magic_link` (subject, body) | default link email | code-only template `supabase/templates/otp_code.html` (shows `{{ .Token }}`) | returning members get this template |
| `auth.email.template.confirmation` (subject, body) | default confirm email | same template | new members get this template |
| `auth.mfa.totp.enroll_enabled` | true | **false** | unused feature, smaller surface |
| `auth.mfa.totp.verify_enabled` | true | **false** | unused feature |

Unchanged on purpose (already equal): email confirmations on, resend minimum interval 1 minute (the app shows a 60-second countdown), signups enabled, JWT expiry 3600 s, refresh-token rotation on. Unrelated settings (pooler sizes, storage vector, phone confirmations) were aligned in the local file to the **hosted** values so the push changes nothing else. The built-in email send limit is not managed by the file; set it in the dashboard (section 2, step 5).

**Procedure after approval:** (1) complete section 2 so the sender works; (2) `supabase config diff --remote=<ref>` must again show exactly the table above; (3) the owner runs `supabase config push --remote=<ref>`; (4) diff again must be empty; (5) run section 3. To roll back: restore the previous values in the file from Git history and push the reverse diff the same way.

**Security review notes (2026-12-01):** (1) `additional_redirect_urls` is deliberately left empty: the code-only flow needs no redirect, and any app can claim a custom URL scheme, so a wildcard would only help an attacker who triggered one of the other default templates (recovery, email change, invite), which still contain links. Those flows are unused; do not enable them without making their templates code-only. (2) The 30-emails-per-hour project limit is shared: anyone who can request codes for random addresses can exhaust it and block every beta user for an hour, and harm sender reputation; acceptable for a private invite-only beta, a Phase 7 gate before public launch. (3) A secret key wrongly placed in `EXPO_PUBLIC_*` would be refused at runtime but still bundled by a build: add a build-time check (EAS or `app.config`) before the first store build.

## 5. Abuse protection status
Per-IP and per-email limits come from Supabase defaults (OTP verification per IP, email per hour). Account creation is open to anyone who can receive email: acceptable for a 12-person invite-only beta whose circles need invite codes, but **captcha and stricter limits are a Phase 7 gate before any public launch**.
