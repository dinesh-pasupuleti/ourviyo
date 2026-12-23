# Ourviyo: D13 compliance tracker and draft requirements (NOT legal advice, NOT published)

D13 stays **Unresolved**. A self-declared 18+ checkbox exists in the app (approved 2026-12-01 as the beta age mechanism); it is **not** a claim of legal compliance. Nothing here is a published policy. The owner (and a qualified adviser) must review and finalize everything before any real beta user beyond a private test group.

## Mandatory release gates (all open)
1. **Privacy policy**: public URL; what is collected (email, display name, time zone, 18+ declaration timestamp, photos and captions, device push token later), purposes, processors (Supabase hosting region Singapore, the email provider, Expo push later), retention (photos kept until deleted; no automatic expiry), deletion path, contact. Store listings require it.
2. **Terms of use**: acceptable use, content responsibility, circle owner powers, termination.
3. **Reporting and blocking** of content and members (Phase 3+; app stores expect it for user-generated content).
4. **Account-deletion UX** in the app (backend exists: `request_account_deletion`, workers); the stores require in-app initiation.
5. **Legal retention** limits for deletion (D13).
6. **Age gate**: confirm with an adviser that self-declaration is adequate for the jurisdictions of the testers; consider stronger measures before public release.
7. **Store requirements** (privacy labels, data-safety form, export compliance already set to non-exempt false for SecureStore only) verified before submission.
8. **Email consent and transactional-mail rules**: sign-in codes are transactional only; no marketing email.

## Onboarding wording currently implemented (draft, owner to review)
- Declaration: "I confirm that I am 18 or older." (required; stored only as a timestamp, no date of birth).
- Data note: "Ourviyo is private by design: only people in your circles see your name or photos, and photos stay hidden until the circle's shared 6 AM reveal. We store your email, name and time zone to run your account."
- Settings placeholder: "The privacy policy and terms will be published before the beta opens to more people."
Not yet present: links to a privacy policy and terms (they do not exist), consent logging beyond the declaration timestamp.
