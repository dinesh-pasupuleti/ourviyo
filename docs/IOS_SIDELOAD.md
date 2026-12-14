# iOS without the Apple Developer Program (proof of concept)

Status: **experiment.** The GitHub build and the bundle swap work (14 December 2026); installation on a device is not yet tested. It does not replace the store route.

## How it works
1. GitHub Actions (`.github/workflows/ios-unsigned.yml`, pushes to the `ios-sideload` branch) builds an unsigned IPA with placeholder configuration. Standard runners are free for public repositories. No repository secrets are used.
2. On the Mac, `scripts/ios-sideload/inject.sh` replaces the JavaScript bundle with one built from the local checkout and `.env.local`.
3. Sideloadly (or SideStore) signs the result with a free Apple ID and installs it.

The Mac cannot build the app itself: SDK 58 needs Xcode 26.4 or later, which needs macOS 26.2 or later.

## First install (Sideloadly)
1. Download the artifact from the workflow run (it is deleted after 3 days), unzip it, then run
   `scripts/ios-sideload/inject.sh ~/Downloads/Ourviyo-unsigned.ipa ~/Downloads/Ourviyo-dev.ipa`
2. Install Sideloadly from https://sideloadly.io. Connect the iPhone by cable and trust the Mac.
3. Drag `Ourviyo-dev.ipa` in, enter a free Apple ID (use a separate one kept for this), press Start.
4. On the iPhone: Settings > Privacy & Security > Developer Mode (restarts the phone), then Settings > General > VPN & Device Management > trust the Apple ID.

## Updating and refreshing
- **JavaScript changes:** run `inject.sh` again and reinstall. No new CI build is needed.
- **Native changes** (a new package with native code, `app.json` plugins, SDK): push to `ios-sideload` and download a new IPA.
- **Every 7 days:** the signature expires. Reinstall the same IPA with the same Apple ID; data is kept. Sideloadly's daemon can do this when the Mac is on and sees the phone by cable or Wi-Fi.
- Do not delete the app before refreshing: that removes its data and sign-in.

## Limitations
- The app stops opening 7 days after signing.
- At most 3 sideloaded apps per device and 10 new App IDs per week.
- No remote push, so no notification when a highlight is ready. The in-app notification settings are not adapted to this yet.
- No over-the-air updates, universal links or other paid capabilities. `ourviyo://` links should work.
- The identifier is `com.ourviyo.app.sideload`; data does not carry over to a later TestFlight or App Store install.
- Sideloadly is closed-source third-party software and receives the Apple ID password (it says it only sends it to Apple). Apple or iOS updates can break these tools without notice.
- Free signing is meant by Apple for personal testing, not for distributing an app to others.
- The injected IPA holds the backend address and publishable key. Do not upload it.

## Friends (not for the proof of concept)
Each person needs their own free Apple ID, a computer for the first install, and a refresh every 7 days. SideStore (open source; first install with `iloader`, later refreshes on the phone with the LocalDevVPN app and Wi-Fi) avoids the weekly computer visit but takes one of the 3 app slots.

## SideStore (refreshing without a computer), investigated 14 December 2026
Try it only after the Sideloadly install works. It is not ready to recommend:
- Its releases say sign-in is broken in 0.6.4 and earlier after an Apple server change. The fix is in **0.7.0-alpha**, described as temporary.
- iOS 26.4 and later had VPN errors that 0.6.3 asked users to fix by reinstalling with `iloader`. The docs name no iOS 26 or 27 version as supported.

If tried: install with `iloader` (cable, once), connect the LocalDevVPN app on Wi-Fi, then in SideStore use **+** to import the IPA (first AirDrop it to the phone). Refresh with the days counter; background refresh exists but is not guaranteed. A computer is needed again if the pairing file expires (after some iOS updates or resets, or at random). SideStore uses one of the 3 app slots. Moving from a Sideloadly install may create a second app with separate data.

## Local notifications (evaluation only, not implemented)
`expo-notifications` can schedule on-device notifications without any push entitlement.
- **Can:** a daily 8 AM "see whether your memories are ready" and a daily posting reminder, respecting quiet hours.
- **Cannot:** know that someone else posted or that a highlight really exists, or react to anything while the app is closed.
- Text must be generic, schedules must be cancelled at sign-out, iOS keeps at most 64 pending, and times follow the device time zone.
- It changes product behaviour, so it needs owner approval.

## Sources
- https://docs.expo.dev/versions/v58.0.0/ and https://docs.expo.dev/versions/v58.0.0/sdk/notifications/
- https://developer.apple.com/support/xcode/
- https://docs.github.com/en/billing/managing-billing-for-github-actions/about-billing-for-github-actions
- https://sideloadly.io/faq
- https://docs.sidestore.io/docs/installation/prerequisites and https://docs.sidestore.io/docs/faq
- https://github.com/SideStore/SideStore/releases
- https://faq.altstore.io/altstore-classic/app-ids
