# Phase 4 iPhone verification checklist (owner-run; updated for STRICT TIME SECTIONS and camera capture rules)

> **Status (2026-12-11): DEFERRED by owner decision** to the consolidated pre-beta device pass (`docs/PRE_BETA_MANUAL_TESTING.md`). Not run under the section policy; nothing here is claimed as passed. Re-read it against the build current at that time.

**First run `git pull`** (the current backend requires the app build that sends camera capture times).

**Your earlier iPhone pass was under the old flexible policy and does not verify sections.** Do section S below first, then the rest. Times below assume the default 4-photo limit: sections 06:00-10:30, 10:30-15:00, 15:00-19:30, 19:30-midnight in your own time zone. Between midnight and 06:00 nothing can be submitted. Tip: to test 1 and 6, set a circle's daily photo limit to 1 or 6; it applies from the next circle day.

Use `npx expo start` and Expo Go on the physical iPhone with **two accounts** where noted (a second phone, or sign out and in). Use only photos you are happy to share inside test circles. Record Pass/Fail and a short note per row; screenshots for failures. **Android is not covered here (deferred pre-beta gate).** Run the two owner scripts first (section 0), because the app depends on them being green.

## 0. Before you start (owner-run scripts, computer)
0. **Diagnostic first (no key, creates nothing); the scripts were rewritten for sections and pick time zones at run time, so run them whenever the printed margin allows:** `node scripts/integration/db-preflight.mjs` must end with `RESULT: PASS`.
1. `node --env-file=.env.local scripts/integration/storage-probe.mjs` (expect `UPLOAD-UNDER-INSERT-ONLY: WORKS`, 0 failed; the preflight must print "database verification query works").
2. `node --env-file=.env.local scripts/integration/photos-e2e.mjs` (about 12 to 20 minutes; expect `PHOTOS-E2E: n passed, 0 failed`; SKIP lines are explained, not failures). It must include the account-deletion physical-removal checks.
3. `node scripts/ops/usage-report.mjs` (no key; baseline for storage numbers).

## S. Strict time sections (new)
| # | Case | Expected |
|---|---|---|
| S.1 | Open the app during a section | Today shows every section with its window; the current one says **Add moment** with time remaining; earlier unsent ones say **Missed**, later ones **Upcoming**; progress such as "0 of 4 moments shared"; each state has an icon and words |
| S.2 | Dark mode and Large Text; VoiceOver | All states readable and spoken; nothing clipped |
| S.3 | Type a caption in **dark mode** | Typed text, placeholder, cursor and selection are clearly visible; switch the system appearance while the screen is open |
| S.4 | Share a photo in the active section | Row shows **Uploading**, then **Shared** only after confirmation; progress becomes 1 of 4; the section offers no second Add moment |
| S.5 | Try to send a second photo in the same section | Refused with a plain explanation; Replace offered only where allowed, with a confirmation naming the circle |
| S.6 | Library photo taken in the current section | Accepted |
| S.7 | Library photo taken **earlier today in a previous section**, and one from yesterday | Rejected with an explanation that it was taken before the current moment began, and the camera offered; nothing sent |
| S.8 | Screenshot / no capture time | Rejected (capture time missing), camera offered |
| S.9 | Remove your photo while its section is open, then add another | Removal works; a new photo can be added in the same section |
| S.10 | Replace a photo in the open section | Old photo stays until the new one is confirmed |
| S.11 | **Wait for the section to end** with the app open (or just before a boundary) | The screen updates by itself at the boundary (no restart): old section becomes Missed or Shared, the next becomes Active |
| S.12 | Be mid-way through preview or destinations when the section ends | You are told that moment closed and when the next opens; stale choices clear by themselves; **no success is shown**. If you already tapped Send as it ended, it must end as "That moment has ended, so this photo was not shared", never in the next moment |
| S.13 | Send just before a boundary with airplane mode, then restore after it | Failed with the "moment closed" explanation; nothing shared; never a false success |
| S.14 | Background the app across a boundary and return | The state is correct on return |
| S.15 | After a section ended, open My photos | No Replace or Remove for it ("This moment has ended; you can still delete it permanently"); permanent delete works, with the warning that it does not reopen the moment; Today still shows it as not reusable |
| S.16 | Two circles with different time zones or limits | Each circle shows its own sections; one photo may be eligible for one and not the other, with the reason |
| S.17 | Between midnight and 06:00 (if you can) | "Moments open at 6:00 AM"; nothing can be sent |
| S.18 | Take a camera photo just before a boundary, then choose circles or send after it | **Refused**: "This moment belongs to a section that has ended. Take a new photo to share in your current section." It never counts for the new section. Taking a new photo works |
| S.18b | Open the camera just before a boundary and press the shutter just after it | If the photo carries its own capture time it counts for the new section; if not, it is refused (the camera-open time is used) and you can retake |
| S.18c | Airplane mode, then Take a photo (or change the phone clock while the camera is open) | "We couldn't check the time with Ourviyo..." and no photo is accepted; retaking online works |
| S.19 | Change the phone's clock by hand 20 minutes ahead or behind, then reopen the screen | Moment states, countdown and Add moment still follow the server's time; no success appears for a closed section |
| S.20 | Leave the Today screen open for a long time, or open another screen on top | The state updates at boundaries; no constant reloading or battery drain |
| S.21 | (Optional) Remove and re-add in one open section until it is refused (the 6th try) | "You've used all the tries for this moment, including photos you removed or replaced..." with when you can try again; no "Add a new photo" button for that circle; the next moment works |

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
| 2.5 | Library photo taken **in the current section** | Accepted at the destination step (exact capture time available) |
| 2.6 | Library photo taken in an **earlier section or on an earlier day** | Rejected with an explanation and an offer to use the camera; no photo is sent anywhere |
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
