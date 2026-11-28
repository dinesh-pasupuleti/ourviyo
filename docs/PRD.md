# Ourviyo: Product Requirements (draft)

Legend: **[Confirmed]** stated by the owner. **[Proposed]** suggestion awaiting approval. **TBD** undecided; do not implement or assume.

## Vision [Confirmed]
Ourviyo is a private social networking app that helps close friends stay connected through everyday moments.

## Confirmed requirements
- Users create private friend circles and invite friends.
- Members capture and submit a daily photo.
- Photos stay hidden from other members until the next morning.
- Every morning, members receive a shared animated highlight story of the previous day.
- Members can revisit previous daily memories.
- Daily reminders encourage participation.
- Platforms: Android and iOS. Low-cost MVP for 10-20 initial beta users.
- Stack: React Native, Expo, TypeScript, Expo Router, Supabase (Auth, Postgres, Storage, Edge Functions), Expo Notifications, Reanimated.
- Photo visibility and circle membership are enforced on the backend.

## User stories [Proposed, wording only]
- As a user, I create a circle and invite friends.
- As a member, I submit my photo for the day.
- As a member, I see the previous day's story each morning.
- As a member, I browse past memories of my circles.
- As a member, I get a reminder to post.

## Non-goals
TBD (owner to confirm). Candidates: public feed, comments/likes, direct messages, web app, server-side video export.

## Decisions Register
All entries are **TBD (needs owner decision)**. "Options" are non-binding.

| ID | Question | Options considered | Status |
|---|---|---|---|
| D1 | Time zone model | Per-user zone; one zone per circle | TBD |
| D2 | Submission deadline, late posts, retake/replace | Cutoff at day end; rolling until reveal; late goes to next day | TBD |
| D3 | Morning reveal time | Fixed for all; configurable per circle; behavior for empty/partial days | TBD |
| D4 | Photo source and metadata | Camera only; camera + gallery; captions; EXIF/location stripping | TBD |
| D5 | Retention and deletion | Keep forever; expiry; effect of deleting a photo on past stories; backups | TBD |
| D6 | Pre-reveal visibility | Author sees own photo; others see who has posted (not the photo) | TBD |
| D7 | Highlight content | Ordering, captions, music, overlays; shareable export (not in scope for server video) | TBD |
| D8 | Circle rules | Max members, circles per user, admin powers | TBD |
| D9 | Invite mechanism | Link, code, QR; who may invite | TBD |
| D10 | Auth method and age | Email OTP/magic link, Apple/Google, phone; minimum age | TBD |
| D11 | Reminders | Time, frequency, quiet hours, skip if already posted | TBD |
| D12 | Distribution and web | TestFlight + Play internal testing; whether web is in scope (`app.json` currently has `web.output: "server"`) | TBD |
| D13 | Compliance | Privacy policy, terms, report/block, account deletion | TBD |
| D14 | Signed-URL TTL | A short value in seconds/minutes | TBD |
| D15 | Former members | Keep own photos? Past photos stay in circle history? | TBD |
| D16 | Brand and visual identity | Palette, typography, tone | TBD |
