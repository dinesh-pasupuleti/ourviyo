# Physical-device testing (one pass, about an hour)

Test the **development APK** (build profile `preview`) before production changes. It uses development data only. Note each failure with the step number and a screenshot.

**You need:** an Android phone; your own development account; the demo sign-in printed by `demo.py seed <dev>`; a second email address for a second account. Owner commands below use `DEV="$(cat supabase/.temp/project-ref)"`.

No Android phone? An iPhone with Expo Go (`npx expo start`) covers most steps, but **not** photo screening (step 5 onward must be repeated on a real build) or push.

## Start
| # | Do | Pass |
|---|---|---|
| 1 | Install the APK | Opens to the welcome screen, which says membership is by invitation |
| 2 | "Sign in with a password" using the demo sign-in | Lands on Home in the sample circle |
| 3 | Memories: play a story, open the collage and one photo | Plays smoothly; pictures load |
| 4 | Sign out; sign in with your own email code | Code arrives; you are in |

## Photos and safety
| 5 | Add an ordinary photo (camera), then one from the library | **Both are accepted.** If every photo says "We couldn't check this photo", stop and report: the screening model did not load |
| 6 | Try several harmless but skin-heavy photos (beach, close-up of an arm, a face) | Not refused |
| 7 | Optional: an explicit adult image you are lawfully allowed to have (never anyone under 18). Delete it afterwards | Refused with the nudity message; nothing is sent |
| 8 | Caption or circle name with an offensive word | "Please remove offensive language." |
| 9 | Two accounts in one circle: report a photo, then block its owner | Hidden at once for you; unblock in the circle restores |
| 10 | `python3 -I scripts/ops/admin.py "$DEV" reports` | Your report is listed; `resolve <id>` clears it |
| 11 | Before 8 AM of the next day, look from the second account | New photos are not visible |

## Owner controls (app open; reopen it after each command)
| 12 | `admin.py "$DEV" pause uploads` | Add photo says uploads are paused; Memories still open |
| 13 | `admin.py "$DEV" maintenance "Back soon"` | Full-screen notice with your message, Sign out and the support address |
| 14 | `admin.py "$DEV" resume`, then "Check again" | Normal app returns |
| 15 | `admin.py "$DEV" retention 30` | Home warns about your photos; Settings shows 30 days |
| 16 | My photos, "Save my photos to this phone" | Pictures appear in the gallery and look right |
| 17 | `admin.py "$DEV" retention permanent` | Warning disappears. **Do not run `purge`** |

## Account and support
| 18 | Settings: your storage line, Privacy and terms, Contact support | Figures shown; pages open; email app opens to ourviyo@gmail.com |
| 19 | Delete the second (throwaway) account | Signed out; it cannot sign in as before |
| 20 | Airplane mode, then add a photo and open Memories | Clear messages; no crash |
| 21 | Dark mode and a large system font | Readable; no cut-off buttons |

## Next morning
| 22 | After 8 AM local time | The highlight for yesterday's photos is on Home and plays |

## After production is deployed (production APK, 10 minutes)
Sign in with your own account, add one ordinary photo, open Memories, check `admin.py <prod> status`, then delete the test photo yourself.

Push notifications are tested separately and only after you approve enabling them.
