# Ourviyo: OTP email latency for returning users (investigation, 2026-12-02)

**Report:** the owner observed that sign-in codes arrive more slowly for returning users than for first-time registration.

## Evidence (hosted Auth logs, last 24 hours, personal data redacted)
| Request type (Auth action) | Requests that sent mail | Server time to hand the message to the SMTP relay (Brevo) | Rate-limited (429) |
|---|---|---|---|
| First-time sign-up (`user_confirmation_requested`, template "Confirm signup") | 4 | **1.7 to 2.3 s** (mean about 2.1 s) | 0 |
| Returning user (`user_recovery_requested`: the label Auth uses for a code to an existing account; template "Magic Link") | 8 real sends (the 4 to 30 ms entries are admin-generated test codes that send no mail) | **1.3 to 1.9 s** (mean about 1.6 s) | 3 |

Conclusions:
1. **The application and Supabase are not slower for returning users.** The hand-off to Brevo happens inside the request and is, if anything, slightly faster for returning users. Nothing in the Auth logs shows queuing, retries or errors on the Supabase side.
2. **Any extra delay therefore happens after hand-off**: inside Brevo (queueing on its shared free-plan infrastructure, and the sender-address rewriting it applies when the verified sender is a free-mail address) or at the receiving mailbox provider (spam scoring, greylisting, delayed delivery of repeated similar messages from a shared sending domain). The logs cannot separate those two.
3. Both templates are identical: the same subject and the same file `supabase/templates/otp_code.html` for `confirmation` and `magic_link`; the hosted config diff is clean (0 updates), so the hosted templates equal the file (the push reported both bodies as updated).
4. **Rate limits are a perceived-delay amplifier, not the cause.** Returning users have a 60-second minimum between codes (`max_frequency`); 3 of the returning requests in the window were refused with 429. A user who waits 30 seconds for a slow email and taps Resend is refused, and a fresh request would in any case replace the earlier code. First-time sign-up requests are not subject to that interval.
5. **Mobile code review:** no duplicate requests (both screens guard in-flight calls). Two real defects found and fixed: (a) the resend countdown used chained one-second timers, which pause while the app is in the background, so a user checking the mail app for 45 seconds came back to a timer that still showed nearly a minute; it now uses a wall-clock deadline and refreshes the moment the app returns to the foreground; (b) resubmitting the same address within 60 seconds hit the rate limit with no way forward even though the earlier code was still valid for 10 minutes; the screen now offers "I already have a code".

## What changed in the app (verified: 60 unit tests, typecheck, lint, both bundles)
Wall-clock resend countdown (`src/features/auth/resend-timer.ts`); after 20 seconds the verify screen explains that email can take a minute or two, to check Spam or Promotions, and to wait for the timer because a new code replaces the old one; "Only the newest code works" after a resend; "I already have a code" after a rate-limit on the email screen; rate-limit messages already show the server's wait time. No hosted setting, security protection, SMTP or plan was changed.

## What only the owner can determine (Brevo delivery log, free)
Brevo dashboard, **Transactional, Logs** (the exact menu name may differ): find the message for a slow returning-user request and compare three times: (A) the time you tapped Send (note it), (B) Brevo's "sent" or "processed" time, (C) Brevo's "delivered" time and, if shown, the recipient domain's response. Reading: A to B large means Brevo queued it (provider latency); B to C large or "deferred" means the receiving provider delayed it (mailbox latency); A to B small and C small but the email appeared late in the inbox means the mail client or spam folder. Repeat once for a first-time and once for a returning address at the **same provider** (for example both Gmail) at the same minute, so the comparison is fair. Please send those three timestamps if the delay persists.

## If the delay is the provider (recommendations, lowest cost first, nothing purchased)
1. **Ask testers to add the sender to Contacts** (or mark one code email "Not spam") before the first sign-in: free and usually the biggest effect for shared-IP senders.
2. Keep the wait guidance (done) and tell testers to request **one** code and wait the full minute.
3. If Brevo's log shows queueing: wait for the free-plan queue to clear or retry at off-peak times; this is a free-plan characteristic.
4. If delivery is mailbox-side and inconsistent: the structural fix is a sender on a **domain you own** with its own DKIM and SPF (about 10 USD a year; **needs your approval; not purchased**), which also removes Brevo's sender-address rewriting. Resend's free plan (100 per day) with the same domain is the alternative. Neither requires a plan upgrade.
5. Do not shorten security settings to mask latency: the 10-minute expiry already covers delays of a few minutes.
