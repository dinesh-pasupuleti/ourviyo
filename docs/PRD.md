# Ourviyo: Product Requirements

Status legend (used across all docs):
- **[Approved]** owner-approved product decision.
- **[Default]** proposed product default. Recommended, **not approved**.
- **[Delegated]** engineering decision delegated to the team. Specified in `docs/ARCHITECTURE.md` and `docs/DATABASE_SCHEMA.md`; it may change without product approval unless it alters an approved decision.
- **[Unresolved]** open. Do not implement or assume.

## Vision [Approved]
Ourviyo is a private social memories app. Friends capture moments throughout their day and receive a shared animated highlight of their circle's activity.

## Scope [Approved]
- Initial beta: at most **12 users**. Circle limits stay at 20 members per circle and 5 circles per user.
- Platforms: Android and iOS. Web is outside the MVP.
- Low-cost infrastructure, developed **cloud-first** on a dedicated Supabase Free project (`ourviyo-dev`, synthetic data only). A separate production project is created before real beta users are invited, subject to plan allowances and explicit approval. Hosting, backups and cost are evaluated first (see `docs/DEV_ENVIRONMENT.md` and `docs/ARCHITECTURE.md` section 13).
- Stack: React Native, Expo SDK 58, TypeScript, Expo Router, Supabase (Auth, Postgres, private Storage, Edge Functions), Expo Notifications, Reanimated.
- Stories are rendered on-device from a server-produced manifest. No server-side video or MP4.
- Photo visibility, circle membership, history eligibility and reveal authorization are enforced by the backend, including direct Storage API access.

## Decisions Register

| ID | Topic | Status |
|---|---|---|
| D1 | Time zone model | Approved |
| D2 | Daily submissions | Approved; **strict time sections supersede flexible slots (2026-12-02)** |
| D3 | Morning reveal | Approved |
| D4 | Photo sources and captions | Approved; caption 100 characters approved; **gallery photos must be captured in the active section (2026-12-02)** |
| D5 | Retention and deletion | Approved |
| D6 | Pre-reveal visibility | Approved |
| D7 | Highlight viewing experience and adaptive collage | Approved; **Phase 5 details approved 2026-12-11 (P5-D1 to P5-D15)** |
| D8 | Circle rules | Approved |
| D9 | Invitations | Approved (hardening details are Defaults) |
| D10 | Authentication | Approved (email OTP, 6 digits, 10-minute expiry; 18+ by self-declaration approved 2026-12-01) |
| D11 | Dynamic daily reminders | Approved; **per-section reminders, sections now restrict submissions (2026-12-02)** |
| D12 | Distribution | Approved, subject to distribution requirements and owner approval |
| D13 | Compliance | **Unresolved** |
| D14 | Signed-URL TTL | **Approved 2026-12-11: 300 s, fixed by the server** (P5-D16) |
| D15 | Former members | Approved |
| D16 | Brand and visual identity | Approved direction 2026-12-01: **First Light** (warm cream, soft ink, ember; shared personal journal). Exact palette, type and assets are Delegated and live in `docs/DESIGN_SYSTEM.md` |
| D17 | New-member history access | Approved (Option B) |

## 1. Approved decisions

### D1 Time zone model [Approved]
- Strict hybrid model. Members submit according to their **local calendar day**.
- A shared story date is finalized after **all eligible members' submission windows close**.
- **Simultaneous circle-wide reveal [Approved, owner decision 2026-12-22; replaces the individual local 8 AM reveal; time changed to 6 AM the same day].** Memories open for **every eligible member of a circle at the same instant**: the first local **6 AM** at or after the moment the last member's daily photo window closes, in the (frozen) time zone whose window closes last. DST-aware. All members' highlight notifications are scheduled for that one instant (existing preferences, quiet hours and deduplication apply). A same-day joiner who moves the close later moves the shared reveal before anything is released. Revealed memories are never hidden again and finalized stories are never reopened. Each viewer sees the upcoming reveal time in their own time zone (for example 7:30 PM in India when California closes last).
- No duplicate or overlapping submission windows during travel or DST transitions.
- Story-date eligibility, time zone snapshots, windows, photo limit and reveal schedule are **frozen when the first eligible member's local story date begins**.
- Time zone changes apply to the next unfrozen story date. A completed window is never reopened or duplicated.
- Each circle freezes its own member windows and time zone snapshots **independently**. After a zone change, a user's frozen zones, and therefore their deadlines, can **temporarily differ across circles** for the same story date. Zone updates are never delayed to synchronize circles.
- **Late joiners take part at once [Approved, owner decision 2026-12-22; replaces "a member joining after the freeze begins contributing on the next unfrozen date"].** A member who joins while a frozen day of that circle is still open is added to it with their OWN window in their OWN time zone: the sections that are still open are theirs, sections that already ended stay expired, and no quota is reset. Their window is always their NORMAL window, local 06:00 to local midnight, with the same fixed sections as everyone else (6 photos: 06-09, 09-12, 12-15, 15-18, 18-21, 21-24; 4 photos: 06:00-10:30, 10:30-15:00, 15:00-19:30, 19:30-24:00; 1 photo: 06:00-24:00): joining never moves, shortens or redistributes a boundary, it only decides which sections are still ahead, and a finished section stays closed. An OPEN story closes when its last window closes (as at freeze), so a joiner whose day ends later moves that close out and nobody's window is cut; a finalized story is never reopened, and photos are revealed no earlier than each member's first local 08:00 after the story is finalized. They get reminders for the sections that remain. When nothing of today is left for them (every section ended, or the story is finalized) they start on the next full day and the app says so. Someone who left and returned on the same day is not restored to the earlier period.
- Members who never submit still count toward the frozen finalization deadline. A removed member's frozen window may stay in the schedule; access is revoked immediately for new requests.

### D2 Daily submissions [Approved; **strict time sections supersede the flexible-slot rules, owner decision 2026-12-02**]
- **Superseded (2026-12-02):** "capture times are flexible throughout the local day", "unused slots do not carry forward" as a free-slot count, and "retake, replace or remove photos before their deadline (local midnight)". They are replaced by the **strict section policy below**. Unchanged: the **photo limit** is configurable to **1, 4 or 6** (default **4**) and all members share the same limit for a given story date; all submissions are optional; there is no post-midnight grace period; deleting a contribution later is a privacy deletion under D5.
- **Active submission day: the member's local 06:00 to local midnight.** **No submissions between local midnight and 06:00.**
- **Fixed local wall-clock sections [Approved, owner decision 2026-12-22; replaces "equal elapsed time"].** The active period is divided into **N sections on the local wall clock**, identical for every member in their own zone, all year (6 photos: 06-09-12-15-18-21-24; 4 photos: 06:00-10:30-15:00-19:30-24:00; 1 photo: 06:00-24:00). On the few days a zone's clocks change inside 06:00-24:00 only the section that contains the change is an hour longer or shorter in elapsed time. Earlier text: the active period is divided into **N equal elapsed-time sections**, where **N is the frozen circle photo limit** for that story date (1, 4 or 6). Sections are half-open intervals `[start, end)` in server-authoritative time. For a normal 18-hour active period: N=1 is 06:00-24:00; N=4 is 06:00-10:30, 10:30-15:00, 15:00-19:30 and 19:30-24:00; N=6 is 06:00-09:00, 09:00-12:00, 12:00-15:00, 15:00-18:00, 18:00-21:00 and 21:00-24:00. On a day where a DST change falls inside the active period the sections are still equal in **elapsed** time (for example N=4 over 19 hours).
- **Exactly one successful contribution per member, per circle, per section.** A pending submission reserves only its own section. **A missed section expires permanently:** no catch-up, borrowing, carry-over or early submission. A contribution can only be made while its own section is open.
- **Replacement and removal are permitted only while the original section is still open;** a replacement inherits that section and cannot consume another. **Permanent privacy deletion (D5) stays available at any time** but can never reopen an expired section.
- Section boundaries are **frozen with the member-day snapshot** (time zone, DST, travel and membership rules from D1 are unchanged). A member whose window opens late (a new circle, a join, a time-zone change) can use only the sections that are still open; earlier sections are simply missed. A shortened or empty window never reopens an expired section.
- **Confirmed by the owner (2026-12-04):** (a) a member may remove or delete their contribution and submit another while the original section is still open (one live contribution at a time); (b) a section shortened by travel can be used from the moment the valid frozen participation window opens, and an expired section never reopens.
- **Camera and gallery follow the same rule (2026-12-04):** **both the capture and the successful commit must happen inside the eligible destination section**, evaluated independently for each circle. A camera photo captured in a previous section is **rejected**, never counted toward the next section, even if circles are chosen after the boundary. The time of destination selection or of `begin_submission` is **never** substituted for the capture time. If a section ends during selection, processing, upload or confirmation, the submission is rejected: *"This moment belongs to a section that has ended. Take a new photo to share in your current section."*

### D3 Morning reveal [Approved]
- Reveal for the whole circle at once at **6 AM local time in the zone that closes last** (see the simultaneous reveal decision above). The 6 AM reveal time is fixed for MVP and is not configurable per circle; it is the default for every circle, single-zone circles included.
- Partial participation never blocks generation. No photos means no story.
- All eligible members receive the same finalized content and ordering, subject to later privacy deletions.

### D4 Photo sources and captions [Approved]
- Camera capture and gallery selection are both supported. Optional short captions (plain text, at most 100 Unicode characters, counted the same way on client and server).
- **Camera and gallery photos must have been captured in the destination's ACTIVE SECTION (camera added 2026-12-04).** The camera capture time is the capture event as accurately as the native APIs permit: the photo's own capture timestamp when the camera supplies a consistent one, otherwise the moment the camera was opened (the earliest the shot can have been taken), corrected by the server clock offset. Client-reported capture times are **not tamper-proof**; this is best-effort eligibility, not proof of when a picture was taken.
- **Gallery photos must have been captured in the destination's ACTIVE SECTION (changed 2026-12-02, owner decisions; the earlier "taken today" rule is tightened by D2's strict sections).** For each selected circle the photo's original capture time must fall inside that circle's **currently open section** (frozen member-day snapshot, half-open interval) and not in the future; a photo taken in an earlier section of the day is **ineligible** for a later section. Photos that are old, in the future, or whose capture time is missing, invalid or ambiguous are **rejected, never clamped or re-dated**, with an explanation and an offer to use the camera. System-camera photos use the capture event time. Eligibility is evaluated independently per circle. This is best-effort eligibility validation, not proof of authenticity: client-reported timestamps and gallery metadata can be manipulated. No library scanning or invasive device access.
- Client timestamps are never trusted for authorization or deadlines.
- Strip sensitive EXIF and GPS metadata before storage. Original full-resolution images are not retained.

### D5 Retention and deletion [Approved]
- Memories are kept until manually deleted. **No automatic expiry**, including to save infrastructure cost.
- Users can delete their own contributions. Remaining story content is preserved when one photo is deleted.
- Deletion rules are in D15 and in "Deletion and ownership" below.

### D6 Pre-reveal visibility [Approved]
Before the viewer's eligible reveal time:
- Authors can view their own submitted photos.
- Members can see **which friends have contributed**.
- Other members' photos, captions, thumbnails and story content are inaccessible. Enforced on the backend, not only in the UI.

### D7 Highlight viewing experience [Approved]
Primary: full-screen cinematic animated story, rendered on-device with React Native and Reanimated.
- Auto-play with pause, resume, previous, skip and replay.
- Morning, afternoon, evening and night chapters. Contributor names shown.
- Respects accessibility and reduced-motion preferences.

Secondary: interactive daily collage. Browse all photos, open one full-screen, see contributor info and optional captions, replay the story. Past highlights are reachable through a memories archive.

Adaptive collage and partial participation:
- Layouts are generated only from available photos. **Never** render blank, black or placeholder images for missing submissions. Skip empty chapters.
- Layout density, image sizes, transitions and playback duration adapt to the content, from **1 to 120 photos** under current limits. Single-photo highlights are supported.
- Affected chapter layouts are regenerated after a photo deletion; unaffected chapters are preserved where practical. Layouts are deterministic across eligible members.
- If no photos remain, no playable highlight is generated or shown.
- Historical manifest versions stay compatible. Unsupported layouts fall back to the interactive collage.
- Detailed visual layouts and animations are delegated to the UI/UX designer and mobile engineer in Phase 5.
- Backend: one deterministic, versioned manifest per shared story date (photo references, ordering, chapters, layout instructions). Access requires successful finalization, membership eligibility and viewer-specific reveal authorization. No server-side MP4.

**Phase 5 decisions (owner-approved 2026-12-11; `docs/PHASE5_PLAN.md` section 0):**
- **Pacing (P5-D1):** adaptive duration, flexible design targets, not rigid: 1 photo 6-8 s; 2-4 photos 10-16 s; 5-12 photos 18-30 s; 13-24 photos 30-45 s; 25-60 photos 45-65 s; 61-120 photos 65-90 s. **Every available photo appears at least once.** Comfortable viewing, cinematic pacing, adaptive multi-photo compositions; no overly fast transitions.
- **Chapters (P5-D2):** morning, afternoon, evening and night by capture time, independent of the submission sections; empty chapters skipped.
- **Captions (P5-D3, extended 2026-12-22 by owner request):** shown in single-photo scenes and now also on collage tiles in the animated playback (a translucent band at the foot of each tile with the contributor and caption, fading in and rising with the tile; tiles too small keep the name chip). A scene stays on screen long enough to read its longest caption (about 1.6 s plus 55 ms per character, at most 8 s; the server duration is the minimum). Every caption stays reachable in the collage and the fullscreen viewer.
- **Blocking keeps the animation (2026-12-22, owner request):** a block (either direction) or the viewer's own report hides those photos and captions from that viewer only, on every read path, enforced by the database. The animated highlight is **not** lost: `get_story` builds that viewer's own manifest from the photos they may see (scenes regrouped, layouts and pacing for the remaining count, no empty slots; it names no hidden id, caption or count). Everyone else keeps the shared manifest. The shared manifest stays unreadable through the table for a viewer with hidden photos. After a block or unblock the app clears signed URLs and the image memory and reloads the visible screens; the screens also revalidate on return to the foreground. The notification recheck, immediately before sending, drops a highlight whose every photo is hidden from the recipient. Blocking stays private and circle memberships are unchanged.
- **Both ways in (2026-12-22):** every revealed memory card (Home highlight card and each Memories row) offers **Play memories** (primary, the animated highlight) and **Browse photos** (secondary, the photo viewer) at once; browsing does not need playback. The same reveal, privacy and block rules apply to both.
- **Cover (P5-D4):** the first available photo in story order, recomputed deterministically after a deletion.
- **Player (P5-D5):** dark background in both system themes. **Reduced motion (P5-D6):** manual navigation, no automatic playback.
- **Caching (P5-D7):** memory-only image caching for the MVP; app-controlled cached content is cleared on sign-out, on access revocation and on relevant manifest changes. Previously downloaded images and issued signed URLs **cannot** be remotely erased, and no such claim is made.
- **Keep awake (P5-D8):** `expo-keep-awake`, the only new dependency, active only during foreground playback and released on pause, backgrounding, exit and errors.
- **Generation (P5-D9):** deterministic manifest generation in PostgreSQL; all animation and rendering stay on the device. **Validation (P5-D10):** hand-written runtime validation (no Zod); malformed or unsupported manifests fail safely.
- **Empty days (P5-D11):** no playable story; calm empty states, never blank photo placeholders.
- **Privacy cover (P5-D12):** app-switcher cover on photo screens; device verification deferred. **Pinch zoom (P5-D13):** deferred.
- **Rate limits (P5-D14):** existing image-access limits retained; a legitimate 120-photo story, collage, preloading and replay must not be throttled (batched, de-duplicated requests).
- **Device budgets (P5-D15):** physical-device frame-rate, memory and comprehensive manual testing are deferred to the consolidated pre-beta pass; automated performance-related tests and both platform bundle checks remain mandatory; device budgets are not claimed as met.

### D8 Circle rules [Approved]
- Maximum **20 members** per circle (including the creator) and **5 circles per user**. Both enforced on the backend, including concurrent operations, and centrally configurable.
- Creator-only administration for MVP. Ownership transfer is supported. Multiple admins are out of scope.
- The creator sets the daily photo limit (1, 4 or 6). A change applies to the next shared story date not started for any eligible member. Existing submissions and history are unaffected.
- Members can leave. The creator must transfer ownership or confirm circle deletion before leaving.

### D9 Invitations [Approved]
- Private invitation **links and codes**. Membership requires a valid invitation. Concurrent acceptance cannot exceed capacity.

### D10 Authentication [Approved]
- Email OTP. No phone OTP or social authentication for MVP.
- **Approved 2026-12-01 (Phase 2):** six-digit code, 10-minute expiry, 60-second resend cooldown (operational default), one flow for sign-up and sign-in, no passwords. **Minimum age 18+ by self-declaration** (a required confirmation during onboarding, recorded server-side as a timestamp only; no date of birth is collected). Self-declaration is not a claim of legal compliance: D13 (privacy policy, terms, report and block, account-deletion UX, retention, store requirements) stays **Unresolved** and is a mandatory release gate. Time-zone changes after onboarding: **24-hour cooldown**. Identifiers: iOS bundle identifier and Android package `com.ourviyo.app`. Email delivery provider: Brevo, conditional on reliable delivery without buying a domain (see `docs/PHASE2_PLAN.md` and `docs/EMAIL_SETUP.md`).

**Approved 2026-12-15 (owner): registration is open to everyone.** Anyone may register with an email code without prior approval (this replaces invite-only registration). Circles remain private and are joined only by circle invitation. A configurable cap on confirmed accounts applies (initially 25 in production; owner decision 2026-12-16, was 12; demo and unconfirmed accounts do not count); at the cap the app says registrations are temporarily full. The owner can pause and resume registrations. OTP rate limits, 18+ self-declaration and storage limits are unchanged.

### D11 Dynamic daily reminders [Approved; **section semantics superseded 2026-12-02**]
- The local period **06:00 to 24:00** is divided into **N equal sections**, where N is the circle's photo limit for that story date. **One reminder opportunity per section, sent 30 minutes before that section closes.**
- **Confirmed (2026-12-04):** removing a contribution restores the section's reminder eligibility **only if no reminder has been sent for that section**; a section never receives a duplicate reminder (delivery claims each reminder at most once). Quiet hours remain a Phase 6 decision.
- **Send only if that section has no successful contribution** (the old "fewer than k photos" rule is superseded). Suppress a stale reminder after a successful submission or after the section has expired. Each reminder has a **section-specific idempotency key** (`capture:<story>:<user>:<section>`) so a section can never produce a duplicate.
- **Superseded:** "Sections are reminder intervals only. They never restrict when a member may capture or submit." Sections are now the **submission windows themselves** (D2); reminders follow the same frozen boundaries.
- Respect notification permissions, preferences, quiet hours, and the frozen story-day configuration (time zone, DST, travel). A new limit takes effect with the story date it applies to.
- Reminders across multiple circles are consolidated where practical. The highlight-ready notification (sent at the circle's shared reveal instant) is separate.

| Limit N | Reminder times (local) |
|---|---|
| 1 | 23:30 |
| 4 | 10:00, 14:30, 19:00, 23:30 (30 minutes before each section closes) |
| 6 | 08:30, 11:30, 14:30, 17:30, 20:30, 23:30 |

### D12 Distribution [Approved, subject to distribution requirements and owner approval]
- Android and iOS only. TestFlight and Google Play internal testing for the beta. Web is outside the MVP.

### D15 Former members [Approved]
- A member who leaves or is removed keeps their existing photos in historical stories unless they delete them.
- Leaving or removal immediately revokes access to other members' private circle content for new requests.
- Former members can still manage and delete their own contributions, without regaining access to others' content.
- Contributor attribution stays consistent: names and avatars are preserved where available and authorized, exposing only the limited contributor information needed for accessible stories. No unrelated profile data is exposed.

### D17 New-member history access [Approved, Option B]
(Supersedes the earlier joining-calendar-date wording.)
- History access begins from the **first story date on which the member is eligible to participate**. Joining after a freeze does not grant access to that date's highlight.
- Members cannot access memories from before their first eligible participation date.
- Rejoining never restores access to historical periods, including periods of absence. Enforced with membership periods and story-date eligibility for manifests, photos, thumbnails, captions and signed-URL issuance.

### Multi-circle sharing [Approved, part of D2/D8]
- A user captures or selects a photo once and chooses one or more destination circles before submitting. They may share different photos with different circles. A photo is never auto-shared to an unselected circle.
- Each circle keeps independent limits, eligibility, deadlines, permissions and manifests. A shared photo counts as **one submission toward each selected circle's daily limit**, validated independently per circle.
- Each circle can succeed or fail independently. Partial success is communicated clearly.
- The app shows the **applicable submission deadline and remaining capacity for each destination circle**, and validates each circle's submission independently.
- MVP uses independent per-circle submission records and storage objects. The image is compressed once on the device and reused. There is no cross-circle deduplication or reference counting.

### Engagement features: reactions, comments, circle streaks, weekly rewind, reveal countdown [Approved, owner request 2026-12-23]
- **Reactions:** six emoji (❤️ 😂 🔥 😍 😮 🥹) on a photo the member may already see. One per member and photo (change or remove at any time); counts and who reacted are shown. A member may react to their own photo.
- **Comments:** 1 to 200 characters, on revealed photos only (replies: see "Comment replies and notifications" below; no attachments or GIFs); the author deletes their own; any member can report another member's comment (it disappears for the reporter at once and the operator keeps a snapshot). **No notifications** for reactions or comments. Server-side: a starter profanity filter (a term list in the locked table `profanity_terms`, extendable without a release; it folds look-alike digits and punctuation, and matches whole words for short or ambiguous terms so innocent words pass), rate limits (60 comments per 10 minutes, 300 per day, 20 per photo; raised from 6 and 60 during beta validation so a person can comment through a whole day's photos in one sitting; 120 reactions per hour; 20 comment reports per day).
- **Privacy for both:** a viewer sees and may interact with a photo's reactions and comments only if they may see the photo (member, from their first eligible date, revealed to them). Blocking is mutual and hides the other person's reactions, comments and counts (not an outsider's: blocking never changes what other members see). Deleting a photo or hiding it (leaving 'ready') removes its reactions and comments; deleting an account removes the user's reactions and comments; leaving a circle keeps nothing visible to the former member. Reaction and comment counts are shown in Browse Photos.
- **Circle streaks:** a day counts when the circle's day has **closed** (its story is finalized, or empty) and **every eligible member** shared at least one photo that day. Eligible: had a submission window that opened after they joined and did not leave before the day closed (or posted anyway). A circle needs at least two eligible members to have a streak (decision 2026-12-23). An open day never breaks the streak. Current and longest are shown on the circle screen with a subtle flame and one-time milestone celebrations at 3, 7, 14, 30, 50, 100, 200 and 365 days.
- **Weekly rewind:** a recap of each completed Monday to Sunday week (in the circle's own frozen days), offered only once every day of the week is finalized and revealed to the viewer, and only when the viewer can see at least 3 photos from it (decision 2026-12-23). Up to **30** existing photos (owner decision 2026-12-23; playback time scales with the count, about 48 s for 30), chosen by the server for fairness: round by round, the photo whose author, then whose day, has been used the least (ties by a stable hash), so no contributor or day dominates and no photo repeats. It is built per viewer (blocked people never appear), rendered on the device from a server manifest like any story (no server-side video), with contributor names and captions. **Memories** lists it with **Play Rewind** and **Browse Photos**. It is not stored: only a stable id per (circle, week) is.
- **Reveal countdown:** each circle's arriving card on Home shows "Opens in 5 h 12 min", counted against the server's reveal timestamp (the simultaneous 6 AM rule), in seconds only in the last 90 seconds, no polling, paused in the background and recomputed on return, and the card refreshes itself when the time is reached.
- Reduced motion is respected everywhere (reactions, flame, celebration, countdown).
- **Security review (2026-12-23) outcomes:** the streak is computed per viewer without anyone hidden from them by a block, and never reaches back before the viewer's own first eligible date; interaction counts leave out accounts being deleted; comments of only invisible or control/bidi characters are refused; short profanity terms match whole words. **Decided 2026-12-23:** report snapshots (`comment_reports.body_snapshot`) are kept at most **90 days** (daily purge job) and are removed earlier with the photo or the author's account; they stay when an author deletes their own comment, until the 90 days end. Comments and reactions of a member who later leaves a circle are **kept** for the members who remain. Minimums unchanged: two eligible members for a streak, three visible photos for a rewind; comment rate limits and the viewer-specific streak are unchanged. A reaction or comment takes a lock on the photo before checking access, so none can outlive a concurrent photo deletion.

### Comment replies and notifications [Approved, owner request 2026-12-23; decisions 2026-12-23; development only until released]
Approved as the one exception to the beta feature freeze, implemented and tested on the development project. **Not deployed to production and the production switch (`app_config.comment_notifications_enabled`) stays off until the owner approves.**
- **Replies:** one level, Instagram style. A reply to a comment or to another reply sits in the thread of the top-level comment; "Replying to Name" shows who a reply answers. Same 200 character limit, moderation, access, reveal, block and report rules as comments; replies can be deleted and reported. Reply counts and threads are computed per viewer.
- **Limits:** 20 top-level comments and **40 replies** per person and photo, counted separately. Both share the existing rate limits (60 per 10 minutes, 300 per day).
- **Deleted, blocked, hidden or reported parents:** a comment with replies stays as one neutral placeholder ("This comment isn't available") with no name, avatar or text, identical for every reason, so it never reveals a block or hidden content. A comment nobody can see replies under is simply absent. A deleted comment that has replies becomes a tombstone (no author, no text); valid replies are preserved.
- **Account deletion:** the person's comments, replies, personal information and notification records are removed; other people's replies stay (under an anonymous tombstone where their parent was deleted); nothing keeps the deleted person's identity.
- **Notifications:** a top-level comment notifies the photo owner; a reply notifies **only the person it answers** (the photo owner is not told about replies to others); never yourself. The notification says **who** (the one person's display name, when it is one comment or reply) and **where** (the circle's name, when every item is in one circle), or **how many** (several), for example "Vikas commented on your photo / In aatagallu · Tap to join the conversation.", "Ashish replied to your comment", "3 new comments on your photo". It never carries comment text, captions or photos, and falls back to generic wording ("New comment") whenever a name cannot be used. One item, or several on the **same photo**, open that photo with the comments sheet on the exact comment or reply (several photos open Home). Owner-approved 2026-12-28 (it replaces the earlier no-names rule). Existing push consent does **not** cover these: two **independent** preferences (comments on my photos, replies to my comments), **off by default**, asked once through a lightweight card on Home to people who already have notifications on, and in Settings. Aggregated (30 second delay), at most one notification per recipient and kind every 2 minutes, and a **separate** daily allowance of 15 (configurable; direct replies have priority and a reserve), never touching the reminder and reveal allowance. Access, blocking, deletion, reporting, preferences and quiet hours are revalidated before sending and again when the notification is opened.
- **Older apps:** unaffected; they list top-level comments only and ignore the new notification kinds.

### Daily Reveal Experience: unwrap, six themes, mystery photo [Approved, owner request 2026-12-23]
- **Unwrap Your Memories.** The first time a daily memory is played on a device it opens with an animated sealed envelope (glow, particles, light confetti, rising photo cards) that hands over to the playback. Skippable; Browse photos is untouched; never for weekly rewinds. Reduced motion: a calm card and a fade. *Assumption:* "first playback" is remembered per device (SecureStore on Android, localStorage on the iPhone web app), so a second device shows it once more. Nothing is stored on the server.
- **Six surprise themes.** Living Scrapbook, Cinema, Dreamscape, Retro, Editorial, Memory Universe. A theme is a pure function of circle and day (every member, every replay, the same one); each circle sees all six in every block of six days in a circle-specific order, and never the same theme on consecutive days. Weekly rewinds are seeded separately. Photo order, names, captions and reading time are unchanged; the closing card assembles the day's photos (up to 30) into a collage in the theme's style. Client-only: no manifest or server change, so installed Android builds keep working.
- **Mystery photo "Who captured this?"** (revised 2026-12-24: a step before the playback, no Home card). The daily flow is Unwrap -> Mystery question -> animated answer reveal -> cinematic playback -> final collage. The question is offered once per person, circle and day, on any device: answering or skipping is recorded on the server, so it never returns that day, on replays or elsewhere. It comes only with a daily memory the viewer is already allowed to play (after the circle-wide reveal), never with weekly rewinds or Browse photos. One photo (not the player's own, not from anyone blocked with them) and two to four multiple-choice answers (names and avatars, no text input): the author plus other people with a photo in that day's memory. No eligible question, a failure or a slow answer: the playback starts directly. Skip starts the playback at once. After an answer the reveal (animated flip, avatar, caption, a small celebration if right) plays and the playback follows by itself. Personal totals and run of correct guesses are shown to the player only, on the Memories page. No notification. *Known limit:* authorship of a revealed photo is visible in the memory itself, so the game is casual and not tamper-proof. Answers and skips are kept until the account is deleted.

### Daily memory cards: sealed until opened [Approved, owner request 2026-12-24]
A newly revealed daily memory is **sealed** on Home for the person until they enter its cinematic playback: an animated envelope instead of the photo (no spoiler, no thumbnail is even requested), the New badge, and only **Play memories** (no Browse photos). The first opening runs Unwrap -> Mystery question (or Skip) -> reveal -> playback. Entering the playback (not finishing it) marks the memory opened for that person, on the server, so it holds across devices and restarts; the card then shows the photo and both buttons, and New goes. Interrupted flows (closing during the unwrap or the question) leave it sealed; no question, a failure or a skip go straight to the playback. Weekly rewinds, the Memories archive and direct Browse photos are unaffected. *Assumption:* memories that people watched before this change count as unopened once (they see the sealed card and the unwrap once).

### Living Home Experience [Approved, owner request 2026-12-24, design mockup approved]
Home is rebuilt to answer three questions in seconds: *what can I do now, what are my friends doing today, when can I see our memories.* No new data is collected; nothing changes about who can see what.
- **Atmosphere and greeting:** "Good morning/afternoon/evening/night, <name>" by the viewer's own time zone (profile zone) with a one-line subtitle, over a sunrise, daylight, sunset or starry sky (light and dark variants). Idle animation (sun glow, twinkling stars) runs only while Home is on screen and the app is in the foreground, and not when the OS asks for reduced motion.
- **Memory Vault:** one prominent dark card: a newly revealed memory is a glowing sealed envelope with a New pill and only Play memories; a memory still to come shows HRS/MIN/SEC tiles under "Memories unlock in" with the circle-wide reveal time; an opened memory shows its photo with Play memories and Browse photos. With several circles one card is full (unopened ready, then soonest arriving, then opened) and up to three more are short rows.
- **Capture your moment:** the primary action for the chosen circle, with "N of M photos added" progress, the open window and its time left, a plain reason when it is disabled and when the next window opens, and an optional **daily idea** (curated local list, one per calendar day, no effect on eligibility, limits or streaks). Nothing is celebrated before the server confirms an upload.
- **Friend Universe:** the circle's people around its centre; those who shared today glow; "5 of 7 posted". It shows WHO shared (allowed by D6), never what. People hidden by blocking (either direction), former members, accounts being deleted and people not yet eligible that day are not listed. Tapping a person says only whether they shared; "Show as list" is the accessible alternative. Up to 20 members without overlap.
- **Circle celebrations:** once per milestone and device: 100 / 500 / 1,000 / 2,500 / 5,000 / 10,000 revealed photos you may see, the circle's yearly anniversary, and the existing streak milestones. Light confetti, never repeated on later visits, none for content the person cannot see.
- **Empty states and guidance:** no circles: create or join with a three-step explanation; every disabled action says why inline. No tutorial is required.

### Deletion and ownership [Approved, part of D5/D8/D15]
- **Photo deletion:** removes that circle's contribution, revokes new access, deletes storage objects through reliable cleanup, regenerates affected manifests and layouts, and preserves unrelated photos. It never deletes independent submissions to other circles.
- **Leaving or removal:** previously shared photos stay unless the author deletes them. Access to others' private content is revoked.
- **Account deletion:** deletes all of the user's photo contributions and captions in every circle, their storage objects and personal account information (subject to legal requirements, D13), regenerates affected manifests, and revokes sessions. It must be reliable, retryable and leave no accessible orphan content. It stays possible when the user owns circles (the flow requires transfer or circle deletion).
- **Circle deletion:** needs explicit confirmation. It revokes access immediately and permanently deletes circle content, memberships, invitations, manifests and storage objects through a reliable workflow. Contributions to other circles are unaffected.
- Limits of revocation (downloaded content, caches, issued signed URLs) are in `docs/ARCHITECTURE.md` section 12.

## 2. Proposed product defaults [Default, NOT approved]
| Default | Notes |
|---|---|
| No highlight-ready notification for empty days | |
| Captions limited to 100 characters | D4 approves captions |
| Beta restricted to users 18 or older | Mechanism is part of D13 |
| Creator-only invitation creation | |
| Invitations revocable, expiring and brute-force protected | |
| Pending photo-limit changes can be cancelled or replaced before taking effect | |
| Suppress highlight-ready notifications more than 12 hours after the reveal time | |
| Users can disable capture reminders | D11 requires respecting preferences |

## 3. Delegated engineering decisions
Specified in `docs/ARCHITECTURE.md`; summary: request-time freeze enforcement, per-circle submission RPCs with pending and commit steps, unique immutable storage paths, row-lock concurrency, one-minute SQL scheduler (subject to verification), deterministic manifest generator and layout registry, wrap-around night chapter ordering, gallery timestamp fallback, time zone auto-detection safeguards, reminder bucketing, deletion and cleanup workflows, caching and low-end device budgets, the contributor-profile visibility rule, and the proposed Phase 5a/5b split.

## 4. Unresolved
| Item | Status | Needed by |
|---|---|---|
| D13 compliance: privacy policy, terms, report/block, account-deletion UX and legal retention, app-store requirements (verify before submission). The 18+ self-declaration mechanism is approved (D10) but is not legal compliance | Unresolved (partially: age mechanism) | Phase 7 (drafts tracked from Phase 2) |
| D16 brand: direction approved (First Light); final logo, palette values and type are Delegated and reviewed in Phase 2 | Direction approved | Phase 2 |
| Quiet hours | **Approved 2026-12-12:** optional, off by default; reminders inside them are dropped; highlight-ready waits until they end, within 12 hours (`docs/PHASE6_PLAN.md` section 21) | Done |
| Cap on daily notification volume | Unresolved | Phase 6 |
| Ownership-transfer consent and notification UX | Unresolved (immediate transfer to a current member is the Delegated assumption) | Phase 3 |
| Whether removal of members by the creator is limited to this basic power (D15 references removal) | Unresolved beyond basic removal | Phase 3 |
| Distribution costs and accounts (Apple Developer, Google Play), owner approval | Unresolved | Phase 7 |

## 5. Non-goals [Approved]
Public social feed, direct messaging, multiple-admin management, web app, server-side video rendering, MP4 export, background music, external social sharing, monthly/yearly recaps (the weekly rewind is approved, see above), social authentication, large-scale distributed infrastructure.

## 6. User stories
- As a user, I create a circle and invite friends with a link or code.
- As a member, I capture or pick a photo once, choose which circles get it, and add an optional caption.
- As a member, I see which friends have posted, but not their photos, until my reveal time.
- As a member, I get capture reminders, and a separate notification when the highlight is ready.
- As a member, I watch the animated highlight, browse its collage, and revisit past memories.
- As a member, I delete my contributions, leave a circle, or delete my account.

## 7. Traceability
The earlier open-question lists (Q1–Q36, K1–K7) are consolidated into the decisions above: eligibility, travel, time zones, deadlines and freeze into D1/D2; reveal and empty days into D3; capture metadata into D4; deletion into D5/D15; visibility into D6/D17; chapters, ordering, collage and manifests into D7 and `docs/ARCHITECTURE.md`; ownership into D8; reminders into D11. No separate open-question list is kept.

## 8. Profile and Home entry [Approved 2026-12-25]
- The Home avatar (top right) opens the one Profile and settings screen. It shows the current picture, an **Edit profile picture** action and the editable display name, above the existing settings.
- Picture: take a photo or choose one (round crop preview first), choose from 20 bundled avatars, or use initials; replace or remove any time. Shown everywhere a person appears. Stored as a small WebP, screened like photos, visible only to people who share a circle or a viewable story with the person, removed on replacement and with the account.
