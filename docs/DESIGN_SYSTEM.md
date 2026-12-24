# Ourviyo: Design System

**[Delegated]** unless stated. Brand, palette and typography are **D16 (unresolved)**. Specific story layouts and animations are delegated to the UI/UX designer and mobile engineer in Phase 5; this document sets constraints only.

## Existing foundation [Confirmed, from repo]
`src/constants/theme.ts` defines `Colors` (light/dark: text, background, backgroundElement, backgroundSelected, textSecondary), `Fonts` (sans, serif, rounded, mono per platform) and `Spacing` (half 2, one 4, two 8, three 16, four 24, five 32, six 64). Themed primitives exist in `src/components/` (`themed-text`, `themed-view`). Extend these; do not replace them.

## Token plan
- Color: keep the semantic names; add accent, success, danger, overlay (values depend on D16).
- Spacing: reuse `Spacing`. Radius, shadow and motion tokens to be added (values TBD).
- Typography: scale and weights depend on D16.
- Never hardcode colors or spacing in screens.

## Components (to be specified as needed)
Button, TextField (including a 100-character caption field with a counter **[Default]**), Avatar, CircleCard, PhotoTile, ContributorChip, StoryProgressBar, ChapterCard, DestinationCirclePicker, ReminderSettings, EmptyState, Toast. Each defines variants, sizes and states (default, pressed, disabled, loading, error).

- **PhotoTile:** states for pending upload, committed, per-circle failure, and "locked until reveal". Another member's photo is never shown before the reveal time, and a locked state shows only who has contributed (D6).
- **SectionTimeline (Today, 2026-12-02):** one row or compact segment per section of the active day (1, 4 or 6), each showing its local time window and one of five states: **Upcoming** (muted, opens at the shown time), **Active / Add moment** (primary emphasis, remaining time, the only state with an action), **Uploading** (progress, calm wording), **Shared** (success with a thumbnail of the member's own photo) and **Missed** (neutral, never alarming, no action, no catch-up). Also shows the active section's remaining time, the next section's opening time and a daily progress summary (for example "2 of 4 moments shared"). Never color alone: every state has an icon and text; times use the viewer's zone; the 1, 4 and 6 layouts must not overcrowd (6 collapses past sections into a compact strip); crossing a boundary updates the screen without a restart; reduced motion removes the countdown animation. Between midnight and 06:00 it shows "Moments open at 6:00 AM".
- **DestinationCirclePicker:** multi-select of circles before submitting. Shows, for each circle, the **active section window (in the user's local time), its remaining time and whether this circle's section is already used**; these can differ per circle after a zone change. After submitting, shows per-circle success or failure so partial success is clear, with retry for failed circles. Late-deadline rejections use a friendly message.
- **ReminderSettings:** capture reminders on/off, highlight-ready on/off, quiet hours (definition unresolved, Phase 6).

## Story and collage

### Animated story
Full-screen, auto-playing, with pause, resume, previous, skip and replay. Chapter title cards (morning, afternoon, evening, night) and contributor names. Captions are optional and shown only where the layout allows. The registered layouts adapt to photo count.

### Interactive collage and memories archive
Browse all photos in a finalized highlight, open one full-screen with contributor info and caption, replay the story. The archive lists only playable highlights (no placeholder rows for days with no story). The collage is also the fallback for unsupported manifest versions or layouts.

### Adaptive layout constraints
- Use only available photos. **Never** render a blank, black or placeholder image for missing participation. Skip empty chapters.
- Scale density, image size, transitions and duration with content, from 1 to 120 photos. A single photo must look intentional, not sparse. Target about 60 seconds **[Default]**.
- Layout choice is deterministic and comes from the manifest. The client does no randomization.
- A layout registry keyed by `layout_id`; layouts are added over time, never removed. A missing or unknown layout falls back to the collage.
- A deleted photo triggers regeneration of only its chapter. The player must tolerate the manifest changing between sessions. While regeneration is pending the server returns **no manifest** (fail closed); the player shows the interactive collage of the remaining photos with an "updating" note instead of replaying a stale story.

## Home environments (2026-12-24, owner-approved exception)
The Home screen draws one scene per part of the day (`src/features/home/environment.ts`: morning peach and golden sunrise, afternoon sky blue with clouds, evening lavender with an orange sunset and distant mountains, night navy with stars, moon and dark mountains), each in a light and a dark variant, behind the whole screen (`home-environment.tsx`). The period comes from the existing `periodFor`; nothing is fetched. The scene is plain views and one `backgroundImage` gradient, no images and no blur; motion is a slow twinkle and glow, only while the screen is active and never under reduced motion.
- A scene re-skins the screen through `ThemePatchContext` (`src/hooks/theme-patch.ts`): `useTheme()` returns the palette with text, secondary text, `link`, card fill (translucent), selected fill, borders and `shadow` replaced. `background`, `primary`, `primaryPressed` and `onPrimary` are never replaced, so primary buttons stay terracotta. Components just keep using theme tokens; `Card`, the vault and the Home cards add the scene shadow through `useSceneShadow()`.
- Two tokens were added to the palette: `link` (terracotta-hued text and spinners, AA on both sceneries) and `shadow`.
- Contrast is enforced by `tests/home-environment.test.ts`: 4.5:1 for text, secondary text and links on the sky and on the translucent card over the sky, 3:1 for strong borders.

## Motion
Reanimated, UI-thread animations, transform and opacity only. One shared progress clock per story. No blur or glass effects inside the story. Keep it cheap on low-end Android: mount only the current and next scene, cap visible images (about 4-6), and test the Android `decodeFormat: 'rgb'` fallback. Motion token values to be added.

## Accessibility
- Labels on all controls, minimum 44 pt touch targets, WCAG AA contrast in light and dark, dynamic type.
- Reduced motion: use cuts or simple fades instead of pans, zooms and crossfades, and do **not** autoplay by default (manual stepping, with play available).
- Autoplay content can always be paused.
- Screen reader: scene summaries ("Morning: photos by A and B"), labelled photos ("Photo by A, morning"), locked state announced, progress announced.
- Verify the Reanimated reduced-motion API against SDK 58 docs at implementation.

## Native feel
Prefer native patterns (Expo Router native stack and tabs, platform conventions) over custom chrome. See the `expo-native-ui` skill when implementing.

## First Light (D16 direction approved 2026-12-01; implemented in Phase 2)
**Idea:** a shared personal journal: warm cream paper, soft ink, an ember accent, and one "dawn" gesture for the 6 AM reveal. Original mark: a ring (the circle of friends) holding a half sun on a horizon (`src/components/ui/logo.tsx`; PNG assets are generated by `scripts/make-brand-assets.py`: app icon, splash light and dark, Android adaptive foreground and monochrome). Wordmark: lowercase "ourviyo" in the system serif. Not derived from any other brand.

**Tokens** (`src/constants/palette.ts` data, `src/constants/theme.ts` scale; follows the system light/dark setting, no in-app toggle):
| Token | Light | Dark |
|---|---|---|
| background / surface / selected | `#FBF6EF` / `#FFFCF7` / `#F1E6D8` | `#17120F` / `#211A16` / `#2C231E` |
| text / textSecondary | `#2A211C` / `#6B5D53` | `#F4EBE1` / `#B9A99A` |
| border (decorative) / borderStrong (inputs) | `#E3D8CA` / `#8C7B6C` | `#3A2F28` / `#7D6B5D` |
| primary / pressed / onPrimary | `#B4492B` / `#8F3820` / `#FFFFFF` | `#F08A61` / `#D9704A` / `#2A1208` |
| accent (decorative only, never text) | `#E8A33D` | `#F2B95C` |
| success / danger / warning | `#2F6B4F` / `#B3261E` / `#8A5A00` | `#6CC59A` / `#FF8A80` / `#E3A83A` |
| danger and success surfaces | `#FBE9E7` / `#E4F1EA` | `#3A1F1B` / `#17291F` |
| dawn wash | `#FBE3C8` to `#FBF6EF` | `#3A2218` to `#17120F` |

**Accessibility:** every text pair is validated by `tests/contrast.test.ts` (WCAG AA 4.5:1; component borders and focus 3:1) in both themes; the test also asserts the accent is not text-safe. Type scale: display 40/46 and title 30/38 in the system serif, heading 22/30, body 16/24, caption 14/20, micro 12/16, code 24/32 (OTP); font scaling capped at 1.3x on display, title and code, free elsewhere. Spacing 2, 4, 8, 16, 24, 32, 64; radius 8, 14, 22, pill; elevation card and sheet; motion 90, 180, 280, 700 ms with a 120 ms fade under reduced motion (`useReducedMotion`); touch targets at least 48 dp.

**Components** (`src/components/ui/`): Button (primary, secondary, ghost; sm, md, lg; loading ignores presses), TextField (label, helper, text errors announced), OtpInput (one hidden input for typing, paste and one-time-code autofill; six boxes in two groups, flexible so they fit 320 dp), Banner (error, success, info with glyph and edge, never color alone), EmptyState, Avatar (initials on deterministic warm tints), LogoMark and Wordmark, DawnBackdrop (stacked bands, no gradient dependency), Screen (safe area, keyboard avoidance, taps persist). Screens: Welcome, Email, OTP, Profile onboarding (with the searchable time-zone picker), Home (no fake data), Settings, Retry.

## Phase 5 story language (2026-12-11)
The full visual and motion specification of the highlight, collage, viewer and memories archive is `docs/STORY_DESIGN.md` (27 layout ids with 78 templates, motion tied to one clock, chapter cards, attribution, controls, accessibility and the privacy cover). Tokens added: `StoryPalette` (`storyCanvas` `#120E0C`, `storyText`, `storyTextSecondary` canvas-only, `storyScrim`, progress track and fill; theme independent, contrast-tested) and `StoryMotion` (reusing the 90/180/280/700 ms scale). `LogoMark`, `DawnBackdrop` and `Avatar` accept an optional `scheme` override so the always-dark player renders correctly under a light system theme. Implemented deviations from the spec: swipe-down-to-close and chrome auto-hide are not built (a Close button and Android back stay; the chrome never overlaps photos).

## Touch feedback
Cards and buttons give way slightly under the finger (`PressableScale`). Haptics (`src/lib/haptics.ts`) are used only for a
main or destructive button (light impact), a change of choice or mode (selection) and a finished action such as a sent photo
(success). Full-screen viewing closes with a downward drag (`useSwipeDismiss`).
