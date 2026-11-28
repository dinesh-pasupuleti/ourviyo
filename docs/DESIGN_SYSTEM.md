# Ourviyo: Design System (draft)

**[Proposed]** unless marked. Brand, palette and typography choices are **TBD (D16)**.

## Existing foundation [Confirmed, from repo]
`src/constants/theme.ts` defines `Colors` (light/dark: text, background, backgroundElement, backgroundSelected, textSecondary), `Fonts` (sans, serif, rounded, mono per platform) and `Spacing` (half 2, one 4, two 8, three 16, four 24, five 32, six 64). Themed primitives exist in `src/components/` (`themed-text`, `themed-view`). Extend these; do not replace them.

## Token plan
- Color: keep the semantic names; add accent, success, danger, overlay (values TBD).
- Spacing: reuse `Spacing`. Radius, shadow and motion tokens to be added (values TBD).
- Typography: scale and weights TBD.
- Never hardcode colors or spacing in screens.

## Components (to be specified as needed)
Button, TextField, Avatar, CircleCard, PhotoTile (locked/unlocked states), StoryProgressBar, EmptyState, Toast. Each defines variants, sizes and states (default, pressed, disabled, loading, error).

## Motion
Reanimated, UI-thread animations, transform/opacity only. Story: crossfade/pan between photos with a progress bar. Respect reduced-motion settings. Keep cheap on low-end Android.

## Accessibility
Labels on all controls, minimum 44pt touch targets, WCAG AA contrast in light and dark, dynamic type, reduced motion fallback, locked-photo state announced to screen readers.

## Native feel
Prefer native patterns (Expo Router native stack/tabs, platform conventions) over custom chrome. See the `expo-native-ui` skill when implementing.
