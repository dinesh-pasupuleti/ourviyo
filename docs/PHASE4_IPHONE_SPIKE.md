# Phase 4, stage 4A: iPhone compatibility spike (owner-run, about 10 minutes)

**Purpose:** prove on your real iPhone, before any photo migration is finalized, that (1) WebP encoding really works (decided from the output bytes, not the file name), (2) the output has no EXIF, XMP, GPS or other metadata, (3) orientation and sizes are right, (4) the capture timestamp is available from the library picker and what shape it has (offset or not), and (5) the photo renders. **Nothing is uploaded or saved.** The screen only processes one photo on the phone and shows the result. It exists only in development builds (`__DEV__`); it cannot be reached in a release build.

**Use photos you are happy to look at on screen.** No real personal photos are uploaded anywhere in this stage.

## Run
1. `git pull`, then `npx expo start` (as in `docs/MOBILE_PREVIEW.md`) and open the app in Expo Go. Sign in as usual.
2. Open **Settings**, scroll to the button **Photo spike (dev only)**.
3. Run these cases, one photo each. After each, take a screenshot of the whole result list (it shows no photo metadata values apart from the parsed capture time):
   - **A. Library, portrait photo** taken today with the iPhone camera (normally HEIC).
   - **B. Library, landscape photo** taken today.
   - **C. Library, a large photo** (a 48 MP or Pro-camera photo if you have one; otherwise a panorama).
   - **D. Library, an old photo** (taken months ago) and a **screenshot** (usually has no capture time).
   - **E. Take a photo** with the camera button (grant camera permission when asked).
   - **F. Deny test:** in iPhone Settings, Expo Go, turn Camera off, tap **Take a photo**; expect a calm message and an **Open Settings** button. Turn it back on.
4. Note for case A whether the phone felt slow, warm or whether Expo Go crashed on the large photo (C).

## What to send me
The screenshots, plus one line each for: did the photo look right when displayed (not rotated, not stretched, acceptable sharpness for a full-screen story), and anything that crashed or took more than about 5 seconds.

## What I will read from each result
| Row | Pass condition |
|---|---|
| WebP requested: bytes are really | **WEBP** (if it says JPEG, WebP is not available and the JPEG fallback is required) |
| Display / Thumbnail | `OK webp WxH`, display within 1080 x 1440 (or 1440 x 1080), thumb 360 px longest edge, sizes near the Lean objective (about 120 KB and 20 KB; larger is acceptable but I will adjust quality) |
| Output refused | any `REFUSED:` row means a metadata container, trailing data or malformed file was found: that is a blocker I must fix |
| Capture time parsed | for library photos taken today: `exact instant` (best) or `local wall clock` (no offset); `missing` for screenshots; the camera case shows what the camera API provides |
| Verdict | "WebP encoding WORKS ... no metadata found in the output" |
| JPEG comparison | informational: the size if the fallback were needed |

## Known limits of this spike
Expo Go is a stand-in for the final app (its bundled native modules are the same SDK 58 versions). Native memory use during large-photo processing cannot be measured from inside JavaScript; I rely on whether the 48 MP case completes without a crash, and on the downsampling load option being used. The spike does not replace the final device checklist at the end of Phase 4.

## Status (updated 2026-12-02)
**Owner-reported:** the system camera and gallery selection work on the physical iPhone. **Still needed:** the result rows of the spike screen (WebP real bytes, display and thumbnail sizes, `REFUSED` rows if any, capture time parsed for library and camera photos, orientation, large-photo behavior). Until they are recorded, WebP encoding, compression, metadata removal and capture timestamps are **not confirmed**, and migration 18 (capture eligibility) waits for them.
