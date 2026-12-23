<div align="center">

<img src="docs/assets/readme/logo.webp" alt="Ourviyo logo: a ring holding a rising sun" width="112">

# Ourviyo

### Little moments. Together.

A private photo journal for a few close friends. Everyone shares through the day, and the whole circle opens the day's story at the same moment.

[![Expo SDK 58](https://img.shields.io/badge/Expo-SDK%2058-000020?logo=expo&logoColor=white)](https://docs.expo.dev/versions/v58.0.0/)
[![React Native 0.88](https://img.shields.io/badge/React%20Native-0.88-20232A?logo=react&logoColor=61DAFB)](https://reactnative.dev/)
[![TypeScript strict](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Expo Router](https://img.shields.io/badge/Expo%20Router-58-000020?logo=expo&logoColor=white)](https://docs.expo.dev/router/introduction/)
[![Reanimated 4](https://img.shields.io/badge/Reanimated-4.7-6C47FF)](https://docs.swmansion.com/react-native-reanimated/)
[![Supabase](https://img.shields.io/badge/Supabase-Auth%20%C2%B7%20Postgres%20%C2%B7%20Storage%20%C2%B7%20Edge-3ECF8E?logo=supabase&logoColor=white)](https://supabase.com/)
[![Android](https://img.shields.io/badge/Android-v1.2.0-3DDC84?logo=android&logoColor=white)](#-get-ourviyo)
[![iPhone web app](https://img.shields.io/badge/iPhone-web%20app-000000?logo=apple&logoColor=white)](#-get-ourviyo)

[Website](https://ourviyo-website.vercel.app) · [Android APK](https://github.com/dinesh-pasupuleti/ourviyo/releases/download/android-v1.2.0-9/ourviyo-1.2.0-9.apk) · [iPhone web app](https://ourviyo.expo.app) · [Privacy](https://ourviyo-website.vercel.app/privacy) · [Support](https://ourviyo-website.vercel.app/support)

<br>

<img src="docs/assets/readme/launch-animation.gif" alt="The launch screen: the sun rises over the Home sky, with the wordmark and tagline" width="200">
&nbsp;&nbsp;
<img src="docs/assets/readme/unwrap-animation.gif" alt="The envelope opens and the day's photos rise out of it" width="200">

<sub>Launch screen and the daily envelope opening, recorded from the real app running against synthetic demo data.</sub>

</div>

---

## Contents

1. [Product introduction](#1-product-introduction)
2. [Features](#2-features)
3. [UI/UX showcase](#3-uiux-showcase)
4. [User experience flows](#4-user-experience-flows)
5. [Technical architecture](#5-technical-architecture)
6. [Engineering highlights](#6-engineering-highlights)
7. [Security and privacy](#7-security-and-privacy)
8. [Development and testing](#8-development-and-testing)
9. [Roadmap](#9-roadmap)
10. [Project links](#10-project-links)

---

## 1. Product introduction

### The idea

Ourviyo is a small, private place for the people who matter. You create a **circle** with close friends or family. During the day, each member shares a few photos (1, 4 or 6, chosen per circle). Nobody sees anyone else's photos until the circle's shared reveal, when the day's story **opens for everyone at the same moment** as a short animated film, a game, and a collage to browse and talk about.

### The problem

Mainstream social media turns sharing into performance: public audiences, follower counts, endless feeds and algorithmic ranking. Group chats are the opposite: private, but photos get buried and nothing is ever *presented*. Ourviyo sits between them. It is private by default, has no feed to scroll and nothing to win, and it turns an ordinary day into a small shared ritual that friends open together.

### How it differs from traditional social media

| | Traditional social media | Ourviyo |
|---|---|---|
| Audience | Followers, sometimes the public | A few private circles (up to 20 people each) |
| Timing | Instant, constant | A daily rhythm: share through the day, open together at 6 AM |
| Surface | An infinite feed | One finished story per circle per day, then a browsable archive |
| Metrics | Likes, followers, reach | None public. Streaks reward *everyone showing up*, not popularity |
| Ranking | Algorithmic | None. Everyone sees the same content in the same order |
| Photos | Public or semi-public | Hidden from friends until the reveal; private storage; short-lived signed links |
| Ads and tracking | Yes | None |

### <a id="-get-ourviyo"></a>Get Ourviyo

| Platform | How | Notes |
|---|---|---|
| **Android** | [Download the APK (v1.2.0)](https://github.com/dinesh-pasupuleti/ourviyo/releases/download/android-v1.2.0-9/ourviyo-1.2.0-9.apk) or follow the [install guide](https://ourviyo-website.vercel.app) | Native app. JavaScript updates arrive over the air |
| **iPhone** | Open the [web app](https://ourviyo.expo.app) in Safari, then *Share → Add to Home Screen* | An installable Progressive Web App (PWA) with web push. Step-by-step pictures are on the [website](https://ourviyo-website.vercel.app) |

Ourviyo currently runs with a small, owner-controlled account limit (initially 25 confirmed accounts), so sign-ups can be paused or capped. A native iPhone app is **not** available; see the [roadmap](#9-roadmap).

---

## 2. Features

Everything in the **Deployed** table is live in production (Android 1.2.0 with the latest over-the-air update, and the iPhone web app) and is covered by the automated tests listed in [section 8](#8-development-and-testing). Anything planned or partial is called out separately at the end of this section.

### Deployed

| Area | What you get |
|---|---|
| **Private friend circles** | Create a circle, invite by code, join, leave, remove members, transfer ownership. Up to 20 members per circle and 5 circles per person. Invite codes are stored hashed, expire and can be revoked. |
| **Time-based daily submissions** | Each person's day is split into equal **submission windows** (one per allowed photo) on their own local clock. Capture with the camera or pick from the gallery (gallery photos must be from the active window). A live "Capture your moment" card shows progress, the time left and why a button is disabled. |
| **Multi-circle sharing** | One photo can go to several circles you choose. Each circle gets its own copy and its own slot. |
| **Simultaneous daily reveal** | A circle's day opens for **every member at once**: the first 6 AM after the last member's day has ended, shown in each person's own time zone. Late joiners take part immediately. |
| **Memory Vault and envelope opening** | Home shows each circle's day as a sealed card with a countdown ("Opens in 5 h 12 min"). When it opens, the first playback starts with an animated envelope: glow, particles, confetti and rising photo cards (skippable). |
| **Six cinematic playback themes** | Scrapbook, Cinema, Dreamscape, Retro, Editorial and Universe. A circle's day always gets the same theme on every device, with adaptive collage layouts and a closing collage. |
| **Mystery Photo game** | Before playback, a multiple-choice "Who captured this?" question with names and avatars. The author and caption stay hidden until you answer. It can be skipped. Stats are private to you. |
| **Photo browsing and captions** | A full-screen viewer with swipe, tap and pause, optional captions, and a "Browse photos" collage for any day, for revisiting without the film. |
| **Reactions and comments** | Six emoji reactions (one per person and photo, changeable), flat comments of 1 to 200 characters with a server-side language filter, deletion of your own, and reporting. |
| **Circle streaks and guessing streaks** | A circle streak grows on days when every eligible member shared; your personal Mystery Photo run and best run are tracked privately. |
| **Weekly Rewind** | Each completed week becomes a recap of up to 30 moments, chosen fairly across members and days. Play it as a film or browse it. |
| **Living Home** | Home changes with your local time: dawn, afternoon, sunset and night skies (light and dark variants), a greeting, a daily photography prompt, and the day's progress. |
| **Friend Universe** | The circle's people orbit a centre showing "5 of 7 posted today". It shows **who** shared, never **what**. |
| **Daily photography prompts** | An optional "Today's idea" on the capture card. |
| **Submission progress and countdowns** | Progress per circle, time left in the current window, and a live countdown to the shared reveal. |
| **Circle milestone celebrations** | Confetti moments for 100 / 500 / 1,000 / 2,500 / 5,000 / 10,000 shared photos, circle anniversaries and streak milestones. Shown once per milestone and device. |
| **Profile pictures and avatars** | Upload from the camera or gallery with a round crop preview, pick one of 20 built-in avatars, or use initials. Change or remove any time. Pictures show everywhere a person appears. |
| **Branded loading and refresh** | A rising-sun launch screen, Home skeletons shaped like the real layout, a sun pull-to-refresh, circle cross-fades, and content that stays on screen when a refresh fails. |
| **Light and dark modes** | Follows the device setting across the app, including the story player. |
| **Notifications and reminders** | One reminder per submission window, 30 minutes before it closes and only if you haven't shared in that window; a "memories are ready" notification at the reveal. Optional quiet hours. Android push and iPhone web push. |
| **Privacy, blocking, reporting, deletion** | Mutual blocking, photo and comment reporting, per-photo deletion, leaving circles, and full account deletion with storage cleanup. See [section 7](#7-security-and-privacy). |
| **Accessibility** | Reduced motion everywhere, screen-reader labels and announcements, large touch targets, readable text over every sky. |

### Planned or partial (not live)

| Item | Status |
|---|---|
| Native iPhone app on the App Store | **Not available.** iPhone users use the web app today; a native app needs paid developer accounts that are not yet approved. |
| Google Play listing | **Not available.** Android is distributed as a direct APK. |
| Pinch-to-zoom in the photo viewer | Deferred. |
| Physical-device performance and accessibility pass | Automated tests pass, but a consolidated manual pass on a range of real phones is still pending. |
| Legal and compliance review | Privacy policy and terms are published, but a formal legal review is an open item. |

---

## 3. UI/UX showcase

All screenshots below are **real screens of the current build**, captured from the app running against a mock backend with **synthetic people and illustrated pictures only**. No production user photos or data appear anywhere in this repository. They can be regenerated with `node tests/pwa-e2e/run.mjs readme` (see [section 8](#8-development-and-testing)).

### Authentication and onboarding

Passwordless email sign-in with a six-digit code, then a short onboarding that confirms your name, your time zone and that you are 18 or older.

<table>
<tr>
<td align="center"><img src="docs/assets/readme/auth-signin.webp" width="180" alt="Welcome screen with Continue with email"><br><sub>Welcome</sub></td>
<td align="center"><img src="docs/assets/readme/auth-email.webp" width="180" alt="Email entry"><br><sub>Email</sub></td>
<td align="center"><img src="docs/assets/readme/auth-code.webp" width="180" alt="Six-digit code entry"><br><sub>Six-digit code</sub></td>
<td align="center"><img src="docs/assets/readme/onboarding.webp" width="180" alt="Onboarding: name, time zone and age confirmation"><br><sub>Onboarding</sub></td>
</tr>
</table>

### Home through the day, in light and dark

Home follows the viewer's local time. The same screen at morning, afternoon, evening and night, and in dark mode.

<table>
<tr>
<td align="center"><img src="docs/assets/readme/home-morning.webp" width="170" alt="Home in the morning"><br><sub>Morning</sub></td>
<td align="center"><img src="docs/assets/readme/home-afternoon.webp" width="170" alt="Home in the afternoon"><br><sub>Afternoon</sub></td>
<td align="center"><img src="docs/assets/readme/home-evening.webp" width="170" alt="Home in the evening"><br><sub>Evening</sub></td>
<td align="center"><img src="docs/assets/readme/home-night.webp" width="170" alt="Home at night"><br><sub>Night</sub></td>
</tr>
<tr>
<td align="center"><img src="docs/assets/readme/home-morning-dark.webp" width="170" alt="Home in the morning, dark mode"><br><sub>Morning, dark</sub></td>
<td align="center"><img src="docs/assets/readme/home-night-dark.webp" width="170" alt="Home at night, dark mode"><br><sub>Night, dark</sub></td>
<td></td><td></td>
</tr>
</table>

### Circles, Friend Universe and capture

<table>
<tr>
<td align="center"><img src="docs/assets/readme/circle-new.webp" width="180" alt="Create a circle with a photos-per-day choice"><br><sub>Create a circle (1, 4 or 6 photos a day)</sub></td>
<td align="center"><img src="docs/assets/readme/circle-join.webp" width="180" alt="Join a circle with an invitation code"><br><sub>Join with a code</sub></td>
<td align="center"><img src="docs/assets/readme/circle-detail.webp" width="180" alt="Circle detail with streak card and members"><br><sub>Circle detail</sub></td>
<td align="center"><img src="docs/assets/readme/friend-universe.webp" width="180" alt="Friend Universe: friends orbiting a 5/7 shared today centre"><br><sub>Friend Universe</sub></td>
</tr>
<tr>
<td align="center"><img src="docs/assets/readme/capture-card.webp" width="180" alt="Capture your moment card with progress and daily idea"><br><sub>Capture card and daily idea</sub></td>
<td align="center"><img src="docs/assets/readme/capture-choose.webp" width="180" alt="Add a photo: camera or library"><br><sub>Camera or library</sub></td>
<td align="center"><img src="docs/assets/readme/capture-ready.webp" width="180" alt="Photo preview with optional caption"><br><sub>Preview and caption</sub></td>
<td align="center"><img src="docs/assets/readme/capture-circles.webp" width="180" alt="Choose which circles receive the photo"><br><sub>Choose circles</sub></td>
</tr>
</table>

### The shared reveal: countdown, vault and envelope

<table>
<tr>
<td align="center"><img src="docs/assets/readme/countdown.webp" width="180" alt="Memories unlock in 05 hours 12 minutes"><br><sub>Countdown to the reveal</sub></td>
<td align="center"><img src="docs/assets/readme/vault-sealed.webp" width="180" alt="Sealed Memory Vault card with a New pill"><br><sub>Sealed Memory Vault</sub></td>
<td align="center"><img src="docs/assets/readme/vault-opened.webp" width="180" alt="Opened Memory Vault card with Play memories and Browse photos"><br><sub>Opened Memory Vault</sub></td>
<td align="center"><img src="docs/assets/readme/unwrap-closed.webp" width="180" alt="Your memories are ready: a sealed envelope"><br><sub>Envelope: tap to unwrap</sub></td>
</tr>
<tr>
<td align="center"><img src="docs/assets/readme/unwrap-opening.webp" width="180" alt="The envelope opening with glow and particles"><br><sub>Opening</sub></td>
<td align="center"><img src="docs/assets/readme/unwrap-glow.webp" width="180" alt="Photo cards rising out of the envelope with confetti"><br><sub>Photos rise out</sub></td>
<td align="center"><img src="docs/assets/readme/mystery-question.webp" width="180" alt="Who captured this? with three multiple-choice names"><br><sub>Mystery Photo question</sub></td>
<td align="center"><img src="docs/assets/readme/mystery-answer.webp" width="180" alt="You got it! The answer reveal with personal stats"><br><sub>Answer reveal</sub></td>
</tr>
</table>

### Six cinematic playback themes and the closing collage

Each circle's day deterministically gets one of six themes. The same day looks the same on every phone.

<table>
<tr>
<td align="center"><img src="docs/assets/readme/theme-scrapbook.webp" width="170" alt="Scrapbook theme"><br><sub>Scrapbook</sub></td>
<td align="center"><img src="docs/assets/readme/theme-cinema.webp" width="170" alt="Cinema theme"><br><sub>Cinema</sub></td>
<td align="center"><img src="docs/assets/readme/theme-dreamscape.webp" width="170" alt="Dreamscape theme"><br><sub>Dreamscape</sub></td>
</tr>
<tr>
<td align="center"><img src="docs/assets/readme/theme-retro.webp" width="170" alt="Retro theme"><br><sub>Retro</sub></td>
<td align="center"><img src="docs/assets/readme/theme-editorial.webp" width="170" alt="Editorial theme"><br><sub>Editorial</sub></td>
<td align="center"><img src="docs/assets/readme/theme-universe.webp" width="170" alt="Universe theme"><br><sub>Universe</sub></td>
</tr>
</table>

### Browse, react, comment, streaks, rewinds and milestones

<table>
<tr>
<td align="center"><img src="docs/assets/readme/collage.webp" width="180" alt="Closing collage with Replay and Browse photos"><br><sub>Closing collage</sub></td>
<td align="center"><img src="docs/assets/readme/browse.webp" width="180" alt="Full-screen photo viewer with reactions"><br><sub>Browse photos</sub></td>
<td align="center"><img src="docs/assets/readme/reactions.webp" width="180" alt="Six emoji reactions with counts"><br><sub>Reactions</sub></td>
<td align="center"><img src="docs/assets/readme/comments.webp" width="180" alt="Comments sheet"><br><sub>Comments</sub></td>
</tr>
<tr>
<td align="center"><img src="docs/assets/readme/streak.webp" width="180" alt="Seven day circle streak"><br><sub>Circle streak</sub></td>
<td align="center"><img src="docs/assets/readme/rewind.webp" width="180" alt="Weekly rewind card with Play Rewind and Browse Photos"><br><sub>Weekly Rewind</sub></td>
<td align="center"><img src="docs/assets/readme/celebration.webp" width="180" alt="A milestone: 100 photos together"><br><sub>Milestone celebration</sub></td>
<td></td>
</tr>
</table>

### Profile, avatars and loading

<table>
<tr>
<td align="center"><img src="docs/assets/readme/settings.webp" width="180" alt="Profile and settings with Edit profile picture"><br><sub>Profile and settings</sub></td>
<td align="center"><img src="docs/assets/readme/avatar-editor.webp" width="180" alt="Profile picture options"><br><sub>Edit profile picture</sub></td>
<td align="center"><img src="docs/assets/readme/avatars.webp" width="180" alt="Twenty built-in avatars"><br><sub>20 built-in avatars</sub></td>
<td align="center"><img src="docs/assets/readme/avatar-crop.webp" width="180" alt="Round crop preview with drag and zoom controls"><br><sub>Round crop and zoom</sub></td>
</tr>
<tr>
<td align="center"><img src="docs/assets/readme/skeleton.webp" width="180" alt="Warm Home skeleton placeholders"><br><sub>Home skeleton</sub></td>
<td></td><td></td><td></td>
</tr>
</table>

---

## 4. User experience flows

### The day in plain language

1. **Morning to evening: share.** Your day runs from 6 AM to midnight on your own clock. It is split into equal windows, one per photo your circle allows. Take or choose a photo in a window, add a caption if you like, and pick which circles get it. You can always see your own photos.
2. **A gentle nudge.** If a window is about to close and you haven't shared in it, you get one reminder, 30 minutes before.
3. **Overnight: nothing leaks.** Friends' photos stay hidden. Home shows a countdown and who has shared (never what).
4. **6 AM: the shared moment.** The first 6 AM after the last member's day has ended, the day opens for everyone together.
5. **Open it.** The envelope opens, you guess who took one mystery photo, and the day plays as a themed film that ends in a collage.
6. **Afterwards.** Browse any day, react, comment, keep the streak going, and look back at the weekly rewind.

### New user onboarding

```mermaid
flowchart TD
    A([Open Ourviyo]) --> B[Welcome screen]
    B --> C[Continue with email]
    C --> D[Bot check and email entry]
    D --> E[Six-digit code sent]
    E --> F{Code correct and not expired?}
    F -- no --> E
    F -- yes --> G{New account?}
    G -- returning --> L[Home]
    G -- new --> H[Display name]
    H --> I[Confirm detected time zone]
    I --> J[Confirm 18 or older and accept terms]
    J --> L
```

### Creating or joining a circle

```mermaid
flowchart TD
    A([Home]) --> B{No circle yet?}
    B -- create --> C[Name the circle and choose 1, 4 or 6 photos a day]
    C --> D[Circle created: you are the owner]
    D --> E[Invite people: a hashed, expiring, revocable code]
    B -- join --> F[Enter an invitation code]
    F --> G{Valid, unexpired, circle not full?}
    G -- no --> H[Clear error]
    G -- yes --> I[Join the circle]
    E --> J[Friends redeem the code]
    J --> I
    I --> K[Late joiners take part in the current day at once]
    K --> L([Circle appears on Home])
```

### Daily photo submission lifecycle

```mermaid
sequenceDiagram
    autonumber
    actor U as Member
    participant A as App (on device)
    participant DB as Supabase (Postgres RPC)
    participant ST as Private Storage
    U->>A: Capture or choose a photo
    A->>A: Resize, compress, strip metadata, screen on device
    A->>DB: begin_submission (server clock, window, destinations, idempotency key)
    DB-->>A: Upload slots and paths (or a clear refusal)
    A->>ST: Upload display and thumbnail images
    A->>DB: commit_submission
    DB->>DB: Re-check window, membership, limits under locks
    DB-->>A: Photo is ready in each chosen circle
    Note over DB: At the end of the day the circle's day is frozen and finalized
```

### Simultaneous memory reveal

```mermaid
flowchart LR
    A[Each member's local day ends] --> B[Circle day closes: all members' days have ended]
    B --> C[Server freezes and finalizes the day, builds the story manifest]
    C --> D[Reveal instant = first 6 AM after the last member's day ended]
    D --> E[Everyone's Home card flips from Opens in ... to Ready]
    D --> F[Memories are ready notification]
    E --> G[Each viewer opens the day from that same instant]
```

### Unwrap, Mystery Guess, Answer Reveal, Playback and Collage

```mermaid
flowchart TD
    A([Tap Play memories]) --> B{First playback on this device?}
    B -- yes --> C[Envelope unwrap animation]
    B -- no --> D
    C --> D{Mystery question available and not answered or skipped?}
    D -- yes --> E[Who captured this? Pick a name, or skip]
    E --> F[Answer reveal: who, caption, your stats]
    D -- no --> G
    F --> G[Cinematic playback in the day's theme]
    G --> H[Closing collage of every photo]
    H --> I[Replay, Browse photos, or Close]
```

### Photo browsing and engagement

```mermaid
flowchart TD
    A[Browse photos or a story photo] --> B[Full-screen viewer: swipe, tap, pause]
    B --> C[React with one of six emoji]
    B --> D[Open comments]
    D --> E{Server checks length, language, access, blocks}
    E -- allowed --> F[Comment posted]
    E -- refused --> G[Friendly message]
    B --> H[Report or block a member]
    B --> I[Delete my own photo]
    C --> J[Counts and who reacted, hidden for blocked people]
```

### Weekly Rewind

```mermaid
flowchart TD
    A[A Monday to Sunday week ends] --> B{Every day finalized and revealed to the viewer?}
    B -- no --> X[Nothing shown]
    B -- yes --> C{Viewer can see at least 3 photos?}
    C -- no --> X
    C -- yes --> D[Server picks up to 30 moments fairly across members and days]
    D --> E[Weekly rewinds on Memories]
    E --> F[Play Rewind: cinematic playback, no envelope]
    E --> G[Browse Photos]
```

---

## 5. Technical architecture

### Stack

| Layer | Technology |
|---|---|
| App | React Native 0.88 and Expo SDK 58, TypeScript (strict), Expo Router (file-based routes in `src/app`) |
| Animation | Reanimated 4: the sky, envelope, playback engine, skeletons, pull-to-refresh |
| Android | Native app built with EAS; JavaScript and assets updated over the air through EAS Update |
| iPhone | Progressive Web App built from the same code (`react-native-web`), hosted on EAS Hosting, installed from Safari, web push through the service worker |
| Backend | Supabase: Auth (email one-time code), PostgreSQL with row-level security, private Storage, Edge Functions, `pg_cron` and `pg_net` for scheduling |
| Edge Functions | `sign-images` (authorize, then issue short-lived signed URLs), `cleanup-storage` (deletes queued files), `send-notifications` (push dispatcher) |
| On-device media | WebP compression and thumbnails; TensorFlow Lite content screening on Android and the same model in WASM on the web app |

### System overview

```mermaid
flowchart TB
    subgraph Clients
        ANDR[Android app<br/>React Native]
        PWA[iPhone web app<br/>PWA in Safari]
    end
    subgraph Delivery
        OTA[EAS Update<br/>JS bundles over the air]
        HOST[EAS Hosting<br/>static PWA build]
        WEB[Public website<br/>install guide, privacy, terms]
    end
    subgraph Supabase
        AUTH[Auth<br/>email one-time code]
        PG[(PostgreSQL<br/>RLS and RPC functions)]
        STO[(Private Storage<br/>photos and avatars)]
        EF1[Edge: sign-images]
        EF2[Edge: cleanup-storage]
        EF3[Edge: send-notifications]
        CRON[pg_cron and pg_net<br/>scheduler]
    end
    PUSH[FCM and Web Push services]
    ANDR --> AUTH
    PWA --> AUTH
    ANDR --> PG
    PWA --> PG
    ANDR -- upload --> STO
    PWA -- upload --> STO
    ANDR --> EF1
    PWA --> EF1
    EF1 --> PG
    EF1 --> STO
    CRON --> EF2
    CRON --> EF3
    CRON --> PG
    EF2 --> STO
    EF3 --> PG
    EF3 --> PUSH
    PUSH --> ANDR
    PUSH --> PWA
    OTA --> ANDR
    HOST --> PWA
```

### Photo data flow

```mermaid
flowchart LR
    P[Photo on device] --> S[Screen on device: TFLite or WASM]
    S -- clear --> C[Resize and compress to WebP, make thumbnail]
    S -- explicit or unavailable --> X[Refused: nothing uploaded]
    C --> R[begin_submission RPC: checks window, membership, limits]
    R --> U[Upload to private Storage at a server-issued path]
    U --> M[commit_submission RPC]
    M --> F[Day frozen and finalized: story manifest produced]
    F --> V[Viewer asks for images]
    V --> Z[sign-images: authorize as the caller, then sign for 5 minutes]
    Z --> D[Photos fetched directly from Storage by signed URL]
```

### Notification flow

```mermaid
sequenceDiagram
    participant CRON as pg_cron (every minute)
    participant DB as Postgres
    participant EF as send-notifications
    participant PS as FCM / Web Push
    participant D as Device
    CRON->>DB: Create due reminders and reveal-ready items
    CRON->>EF: Call with a single-use nonce
    EF->>DB: Verify nonce, claim a bounded batch (each item claimed at most once)
    EF->>PS: Send notifications
    PS->>D: Deliver
    EF->>DB: Record each result (retry transient failures)
```

### Cinematic playback engine

Stories are rendered **on the device**, from a small manifest the server produces. There is no server-side video processing. The manifest lists chapters and scenes (a layout key, a variant and the photos); the client composes them with Reanimated.

```mermaid
flowchart LR
    M[Server story manifest<br/>chapters, scenes, layout keys, photo ids] --> T[Theme chosen from a hash of circle id and date]
    T --> L[Adaptive layout templates<br/>27 layouts for 1 to 6 photos]
    L --> E[Reanimated scene renderer<br/>transitions, motion, grain, particles]
    E --> P[Playback: pause, tap to step, reduced-motion variants]
    E --> C[Closing collage]
```

---

## 6. Engineering highlights

**Time-zone-aware submission windows.** A person's day is the local 6 AM to midnight period in their own time zone, divided into *N* equal wall-clock sections (*N* is the circle's photo limit). All boundaries are computed on the server, not from the phone's clock, and the logic is tested across DST changes, skipped or repeated local hours, UTC+14 and UTC-12, and travel. Time-zone changes are rate-limited and applied from the next circle day.

**Simultaneous circle-wide reveal.** Rather than each member's day opening on their own morning, a circle's story opens for everyone at one instant: the first 6 AM after the last member's day has ended. The server freezes membership and eligibility for the day at close, finalizes the story, and stores one reveal time per member row that is identical for all of them. Late joiners are added to a still-open day immediately.

**Server-side access control and RLS.** Every table has row-level security with explicit grants in its own migration. Functions are owned by `postgres`, use an empty `search_path`, live outside `public` when they run as `security definer`, and have execute revoked from `PUBLIC`, `anon` and `service_role` before granting only what is intended. Authorization uses the caller's identity from the token, never an ID supplied by the client. A privilege-audit test fails the build if any new function is callable by a role it should not be.

**Private photo storage and signed URLs.** Photos and avatars live in private buckets. Clients can only *insert* to a server-issued path; they cannot read, list, overwrite or delete through the Storage API. To view a photo, the app calls `sign-images`, which authorizes the request with the *caller's* JWT (membership, reveal state, blocks, deletion), and only then asks Storage for a signed URL valid for five minutes. URLs are never stored or logged.

**Deterministic animation theme selection.** The day's theme is a pure function of the circle and the date. Days are grouped into blocks of six in which every theme appears exactly once, in an order seeded by the circle and the block, and consecutive days never share a theme. Every device computes the same answer without coordination, and replays always match.

**Adaptive collage layouts.** A table of 27 hand-designed layouts covers one to six photos per scene and many aspect-ratio mixes. The server's manifest generator and the client share the layout keys, so both sides agree on how every scene is composed.

**Race-safe photo submission.** Submission is a two-step `begin` and `commit` RPC with an idempotency key per destination circle. Locks are always taken in the same order (user, circle, story, member-day) to prevent deadlocks, unique indexes prevent double-filling a slot, replacements at the limit are atomic, expired pending uploads release their slot, and `commit` re-checks everything (membership, window, deletion) after the locks. Concurrency tests exercise these interleavings.

**Mutual blocking.** Blocking is symmetric and enforced inside database functions: blocked people disappear from members' views, reactions, comments, counts, streak calculations and avatar visibility in both directions, while not changing what other members see.

**Notification reliability.** Reminders and reveal notifications are claimed at most once per item with a single-use scheduler nonce, processed in bounded batches within a time budget, and handled per delivery outcome (retry on transient failures, no repeat after success). A heartbeat flags a stalled queue. Reminders are suppressed after you share or after the window passes.

**Backward-compatible OTA deployment.** JavaScript updates are published to a channel tied to a runtime version, so only compatible binaries receive them. Database changes ship first as additive, backward-compatible migrations (with rollbacks), so a phone still on an older bundle keeps working while it updates. The web app polls a small version file and reloads at a safe moment.

**Free-tier infrastructure optimization.** Everything runs on free tiers: Supabase Free, EAS free plans, static hosting. Images are compressed on the phone (avatars target about 30 KB; photos are uploaded as a display and a thumbnail variant), stories are composed on-device instead of rendered server-side, signed URLs are issued in batches, cleanup is queued and bounded, and an optional photo-retention period (with a "save my photos" notice) keeps storage within quota.

---

## 7. Security and privacy

### Safeguards in place

- **Access control in the database.** Row-level security on every table; membership, reveal state, blocks and deletion are enforced by Postgres functions and Storage policies, including for direct Storage API access. The client is never trusted for time, user or circle identity.
- **Private storage.** Private buckets only; short-lived signed URLs issued after an authorization check; no public image URLs.
- **Reveal restriction.** Other members' photos cannot be read, listed or signed before the circle's reveal, even by a member.
- **Sign-in.** Email one-time codes (10-minute expiry, resend cooldown), a bot check on the sign-in request, a minimum age of 18 by self-declaration, and a combined account cap with sign-ups that can be paused.
- **Invitations.** Codes are stored hashed, expire and can be revoked.
- **Secrets.** The app holds only the public Supabase URL and publishable key. Service credentials exist only as Edge Function secrets. No secrets, tokens or project identifiers are committed, and logs carry no personal data, photo URLs or tokens.
- **Scheduler hardening.** No client-callable function builds SQL from caller input, and scheduler calls carry only a single-use, purpose-limited token.
- **Content safety.** On-device explicit-image screening before upload, a server-side comment language filter, per-item reporting, mutual blocking, and an operator review path.
- **Metadata.** Uploaded images are re-encoded and checked to carry no embedded metadata (such as location); the app also does not request broad media-library or location permissions.
- **Deletion.** Members can delete individual photos, leave circles, and delete their account. Deleted photos and avatars are queued for removal from storage, and deleted photos are removed from stories and interactions.
- **Transparency.** A published [privacy policy](https://ourviyo-website.vercel.app/privacy) and [terms](https://ourviyo-website.vercel.app/terms) describe what is stored and why.

### Limitations, stated plainly

- **Screening is on the device.** A deliberately modified app could skip it. Reporting, blocking and operator review are the backstop. The server checks size and declared type but does not inspect image contents.
- **Members can screenshot or photograph a screen.** Reveal restrictions control access, not what an authorized viewer does afterwards.
- **Self-declared age.** The 18+ requirement is a declaration, not verification.
- **A small number of people can see you.** A circle member's name, picture and photos (after the reveal) are visible to the other members; that is the product.
- **Not a formally audited service.** The design has had internal security reviews, but there has been no independent third-party audit or penetration test, and the legal and compliance review is still open.
- **Free-tier operational limits.** The service runs on free infrastructure sized for a small group; availability targets are best-effort.

---

## 8. Development and testing

### Prerequisites

- Node.js (a current LTS release) and npm. This project uses `package-lock.json`; use `npx`, not yarn or pnpm
- A Supabase project for **development** with synthetic data only
- For device testing: an Android device or emulator; for the iPhone web app, Safari on an iPhone (or a desktop WebKit browser)
- Optional: the Supabase CLI and EAS CLI (run through `npx`)

### Local setup

```bash
git clone https://github.com/dinesh-pasupuleti/ourviyo.git
cd ourviyo
npm install
cp .env.example .env.local     # then fill in your own development values
npx expo start                 # press a for Android, w for web
```

Always add Expo packages with `npx expo install <package>` so versions match SDK 58.

### Environment variables

Only public, client-safe values belong in `.env.local`. Copy [`.env.example`](.env.example) and fill in your own values.

| Variable | Purpose |
|---|---|
| `EXPO_PUBLIC_SUPABASE_URL` | Your Supabase project URL |
| `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Your project's public (publishable) key |
| `EXPO_PUBLIC_TURNSTILE_SITE_KEY` | Public Cloudflare Turnstile site key (bot check) |
| `EXPO_PUBLIC_TURNSTILE_ORIGIN` | The HTTPS origin the Turnstile widget is registered for |

> Never put a service-role key, database password or any secret in this file. Server secrets live only in Supabase Edge Function secrets.

### Project structure

```text
src/
  app/            Expo Router routes. Thin: they only compose features
  features/       One folder per feature: components, hooks, api.ts, types
    auth/ circles/ photos/ story/ home/ avatars/ profile/ safety/
    notifications/ loading/ legal/ web/ ...
  components/ui/  Shared UI (Button, Card, Screen, Avatar, ...)
  constants/      Theme tokens (colors, spacing, motion)
supabase/
  migrations/     Reviewed, additive SQL migrations (54 so far)
  rollback/       Rollback script per migration
  functions/      Edge Functions: sign-images, cleanup-storage, send-notifications
  tests/database/ pgTAP tests (RLS, grants, concurrency, features)
tests/            Unit tests and the iPhone web app end-to-end suites (pwa-e2e)
scripts/          Build, deploy, operations and test runners
website/          Public site: install guide, privacy, terms, support
docs/             PRD, architecture, schema, design system, operations
```

Only `api.ts` files talk to Supabase. Business rules that matter for security live in the database, not the client.

### Development and production separation

- **Development** uses a dedicated Supabase Free project (`ourviyo-dev`) with synthetic data only. Schema changes happen only through reviewed CLI migrations, never the dashboard.
- **Production** is a separate Supabase project. Migrations are applied to development first, dry-run against production, then applied.
- Tests run only against the allow-listed development project; a guard refuses any other project reference.
- The Android app and the web app are built for the production environment from the same commit. See [`docs/DEV_ENVIRONMENT.md`](docs/DEV_ENVIRONMENT.md).

### Testing

```bash
npm run lint                         # ESLint through Expo
npm run typecheck                    # tsc --noEmit (strict)
npm run test:unit                    # node --test 'tests/*.test.ts'
scripts/test-db.sh                   # pgTAP against the development project (needs its database password)
cd tests/pwa-e2e && npm run setup    # once
node tests/pwa-e2e/run.mjs           # iPhone web app suites in WebKit (all, or name suites)
node tests/pwa-e2e/run.mjs readme    # regenerate the README screenshots
```

**Current coverage (all passing at the last release):**

| Layer | What it covers |
|---|---|
| Unit tests (571) | Time and window maths, reveal rules, themes and layouts, collage geometry, image processing and validation, avatars and cropping, state machines, legal-page parity, scheduling helpers |
| Database tests (50 pgTAP files) | RLS and grants on every table, function privilege audit, submission concurrency, DST and time-zone edge cases, reveal and finalization, blocking, deletion, notifications, avatars |
| End-to-end (WebKit, iPhone profile) | Sign-in and onboarding, capture and upload, access control, session and offline behaviour, reveal, mystery game, browse, engagement, Living Home, profile and avatars, loading states, notifications, time handling |

Physical-device performance and accessibility testing is still a manual pass; see the [roadmap](#9-roadmap).

### Deployment overview

1. **Database:** migrations go to development, then production (`supabase db push`), each with a rollback script. Edge Functions are deployed explicitly.
2. **Android:** the native app is built with EAS. JavaScript changes ship with `eas update` on the `production` channel for the matching runtime version.
3. **iPhone web app:** `scripts/pwa/build.mjs` exports a static build against the production environment; `scripts/pwa/deploy.mjs` publishes it to EAS Hosting, and the app reloads when a new version appears.
4. **Website:** the `website/` folder is published from `main`.

---

## 9. Roadmap

Nothing below is live or promised on a date. It is what is documented as deferred, unresolved or out of scope, kept apart from the deployed features above.

| Item | Why it is not live |
|---|---|
| Native iPhone app (App Store) | Requires a paid developer account that is not yet approved; the iPhone web app covers iPhone today |
| Google Play listing | Distribution accounts are unresolved; Android is a direct APK for now |
| Pinch-to-zoom in the viewer | Deferred |
| Real-device performance and accessibility pass | Still to do across a range of phones |
| Formal legal and compliance review | Open item |
| A cap on daily notification volume | Unresolved product decision |
| Multiple circle admins | Out of scope for now; one owner per circle with ownership transfer |

---

## 10. Project links

| | |
|---|---|
| Website | https://ourviyo-website.vercel.app |
| Android APK (v1.2.0) | https://github.com/dinesh-pasupuleti/ourviyo/releases/download/android-v1.2.0-9/ourviyo-1.2.0-9.apk |
| iPhone web app | https://ourviyo.expo.app |
| Privacy policy | https://ourviyo-website.vercel.app/privacy (source: [`docs/PRIVACY.md`](docs/PRIVACY.md)) |
| Terms of use | https://ourviyo-website.vercel.app/terms (source: [`docs/TERMS.md`](docs/TERMS.md)) |
| Support | https://ourviyo-website.vercel.app/support · ourviyo@gmail.com |
| Documentation | [`docs/`](docs): [PRD](docs/PRD.md), [Architecture](docs/ARCHITECTURE.md), [Database schema](docs/DATABASE_SCHEMA.md), [Design system](docs/DESIGN_SYSTEM.md), [Operations](docs/OPERATIONS.md), [PWA](docs/PWA.md) |

<div align="center"><sub>Little moments. Together.</sub></div>
