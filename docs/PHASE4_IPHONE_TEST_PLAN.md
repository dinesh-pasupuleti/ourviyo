# Phase 4 iPhone verification checklist (owner-run; NOT RUN yet)

Use `npx expo start` and Expo Go on the physical iPhone with **two accounts** where noted (a second phone, or sign out and in). Use only photos you are happy to share inside test circles. Record Pass/Fail and a short note per row; screenshots for failures. **Android is not covered here (deferred pre-beta gate).** Run the two owner scripts first (section 0), because the app depends on them being green.

## 0. Before you start (owner-run scripts, computer)
0. **Diagnostic first (no key, creates nothing):** `node scripts/integration/db-preflight.mjs` must end with `RESULT: PASS`.
1. `node --env-file=.env.local scripts/integration/storage-probe.mjs` (expect `UPLOAD-UNDER-INSERT-ONLY: WORKS`, 0 failed; the preflight must print "database verification query works").
2. `node --env-file=.env.local scripts/integration/photos-e2e.mjs` (about 12 to 20 minutes; expect `PHOTOS-E2E: n passed, 0 failed`; SKIP lines are explained, not failures). It must include the account-deletion physical-removal checks.
3. `node scripts/ops/usage-report.mjs` (no key; baseline for storage numbers).

## 1. Home, entry and states
| # | Case | Expected |
|---|---|---|
| 1.1 | Open the app signed in with a circle | A "Today" card per circle shows capacity ("n of N left"), the deadline in your local time, and Add a photo |
| 1.2 | Circle with no open window / full / unavailable | Clear closed, full or unavailable wording; no broken button |
| 1.3 | Large text and dark mode | Card readable, nothing clipped; VoiceOver reads capacity and deadline |

## 2. Capture and library
| # | Case | Expected |
|---|---|---|
| 2.1 | Take a photo, grant camera | Photo appears in Preview; no photo-library or microphone prompt |
| 2.2 | Deny camera, then try again | Calm explanation and an **Open Settings** button; turning camera on in Settings then works |
| 2.3 | Choose from library (no permission prompt appears) | System picker, one photo only, no multi-select |
| 2.4 | Cancel from the camera and from the picker | Returns cleanly, nothing sent |
| 2.5 | Library photo taken **today** | Accepted at the destination step (exact capture time available) |
| 2.6 | Library photo taken **yesterday or earlier** | Rejected with an explanation and an offer to use the camera; no photo is sent anywhere |
| 2.7 | A screenshot or edited photo with no capture time | Rejected as having no usable capture time; camera offered |
| 2.8 | Photo taken a few minutes before midnight | Behaves per the circle's day window (record what you see) |

## 3. Preview and caption
| # | Case | Expected |
|---|---|---|
| 3.1 | Retake and Choose another | Replace the photo without leaving stale state |
| 3.2 | Caption counter | Live count; 100 characters allowed, 101 blocked with a calm message; emoji count as one each; multiline works; shown as plain text |
| 3.3 | Large 48 MP / panorama | Processes without crash, with progress shown if it takes a moment |
| 3.4 | Portrait and landscape | Displayed correctly oriented in preview |

## 4. Destinations and sending
| # | Case | Expected |
|---|---|---|
| 4.1 | Destination list | Every circle shown with remaining quota and deadline; **nothing preselected** |
| 4.2 | A circle that is full | Disabled with the reason, or offers **Replace** with a confirmation naming the circle |
| 4.3 | Send to two circles | Each row moves Preparing, Uploading, Committing, Sent independently; no success shown before the server confirms |
| 4.4 | Airplane mode part-way through, then back on | A failed row with Retry; retry does not create a duplicate photo (check My photos shows one) |
| 4.5 | Send to two circles where one will fail (for example one at its limit) | Partial result stated plainly; the other circle still has the photo |
| 4.6 | Leave the screen mid-send | The dialog is truthful (a circle still finishing may still receive it; check My photos) |
| 4.7 | Background the app mid-send and return | Send resumes or reports truthfully |

## 5. My photos (management, including older days)
| # | Case | Expected |
|---|---|---|
| 5.1 | Your photos appear with thumbnails, captions and timestamps | Images load; nothing from other members is ever shown |
| 5.2 | Older days (use a later day, or a day-old photo from before) | Older contributions are listed and paged |
| 5.3 | Replace one photo before the deadline | Old stays until the new one is confirmed; then the old is gone; a failed replace (airplane mode) keeps the old |
| 5.4 | Remove before the deadline | Confirmation; photo disappears from that circle only |
| 5.5 | Delete permanently (including after the deadline) | Explicit confirmation; one circle at a time; the other circle's copy stays |
| 5.6 | Former member | After you leave a circle you can still see and delete your own retained photo there, and see nothing of others |

## 6. Privacy and session
| # | Case | Expected |
|---|---|---|
| 6.1 | Sign out and back in | No photos or thumbnails linger on screen; images reload after sign-in |
| 6.2 | Delete-account flow (use a throwaway account) | Sessions revoked, photos gone (the e2e suite verifies physical removal); other members' photos unaffected |
| 6.3 | A saved photo you shared | Share one photo, then verify in Files/Photos that **no copy of the photo with location data is left by the app** (the app should not save to your library) |
| 6.4 | App switcher | Note whether the app-switcher preview shows a photo (known open item: no privacy overlay yet) |
| 6.5 | Open an `ourviyo://add-photo?...` link if you can craft one | The screen must not open locked to a replacement |
| 6.6 | Dev-only Photo spike | Not shown in a release build |

## 7. Report back
For each failed row: the row number, what you saw, and a screenshot. Also tell me: any crash, anything slower than about 5 seconds, any prompt you did not expect.
