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
- **DestinationCirclePicker:** multi-select of circles before submitting. Shows, for each circle, the **applicable submission deadline (in the user's local time) and the remaining capacity**; these can differ per circle after a zone change. After submitting, shows per-circle success or failure so partial success is clear, with retry for failed circles. Late-deadline rejections use a friendly message.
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
