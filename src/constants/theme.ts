/** First Light design tokens (D16 direction approved 2026-12-01). Never hardcode colors, spacing or radii in screens. */

import '@/global.css';

import { Platform } from 'react-native';

import { Palette } from './palette';

export const Colors = Palette;
export { StoryPalette } from './palette';

export type ThemeColor = keyof typeof Palette.light & keyof typeof Palette.dark;

export const Fonts = Platform.select({
  ios: {
    /** iOS `UIFontDescriptorSystemDesignDefault` */
    sans: 'system-ui',
    /** iOS `UIFontDescriptorSystemDesignSerif` */
    serif: 'ui-serif',
    /** iOS `UIFontDescriptorSystemDesignRounded` */
    rounded: 'ui-rounded',
    /** iOS `UIFontDescriptorSystemDesignMonospaced` */
    mono: 'ui-monospace',
  },
  default: {
    sans: 'normal',
    serif: 'serif',
    rounded: 'normal',
    mono: 'monospace',
  },
  web: {
    sans: 'var(--font-display)',
    serif: 'var(--font-serif)',
    rounded: 'var(--font-rounded)',
    mono: 'var(--font-mono)',
  },
});

export const Spacing = {
  half: 2,
  one: 4,
  two: 8,
  three: 16,
  four: 24,
  five: 32,
  six: 64,
} as const;

export const BottomTabInset = Platform.select({ ios: 50, android: 80 }) ?? 0;
export const MaxContentWidth = 800;

export const Radius = { sm: 8, md: 14, lg: 22, pill: 999 } as const;

/** Type scale. Display and title use the system serif (moments); everything else the system sans. */
export const Type = {
  display: { fontSize: 40, lineHeight: 46, fontWeight: '600', family: 'serif', maxScale: 1.3 },
  title: { fontSize: 30, lineHeight: 38, fontWeight: '600', family: 'serif', maxScale: 1.3 },
  heading: { fontSize: 22, lineHeight: 30, fontWeight: '600', family: 'sans', maxScale: 1.6 },
  body: { fontSize: 16, lineHeight: 24, fontWeight: '400', family: 'sans', maxScale: 2 },
  bodyStrong: { fontSize: 16, lineHeight: 24, fontWeight: '600', family: 'sans', maxScale: 2 },
  caption: { fontSize: 14, lineHeight: 20, fontWeight: '500', family: 'sans', maxScale: 2 },
  micro: { fontSize: 12, lineHeight: 16, fontWeight: '500', family: 'sans', maxScale: 2 },
  code: { fontSize: 24, lineHeight: 32, fontWeight: '600', family: 'mono', maxScale: 1.3 },
} as const;
export type TypeName = keyof typeof Type;

export const Elevation = {
  card: { shadowColor: '#2A211C', shadowOpacity: 0.08, shadowRadius: 8, shadowOffset: { width: 0, height: 2 }, elevation: 2 },
  sheet: { shadowColor: '#2A211C', shadowOpacity: 0.14, shadowRadius: 16, shadowOffset: { width: 0, height: 4 }, elevation: 6 },
} as const;

/** Durations in ms. Animate transform and opacity only; reduced motion replaces movement with a short fade. */
export const Motion = { instant: 90, quick: 180, base: 280, reveal: 700, reducedFade: 120 } as const;

export const Layout = { minTouch: 48, screenPadding: Spacing.four, maxFormWidth: 440 } as const;

/** Story player motion (docs/STORY_DESIGN.md section 1); every value reuses the Motion scale. */
export const StoryMotion = {
  dissolve: Motion.reveal,
  dip: Motion.base,
  stagger: Motion.quick,
  staggerDense: Motion.instant,
  chipFade: Motion.base,
  pushMax: 0.05,
  heroPush: 0.03,
  drift: 0.015,
  enterOffset: Spacing.three,
  holdToPause: Motion.base,
  chromeHideAfter: 3000,
  loadingLabelAfter: Motion.reveal,
  stalledAfter: 10000,
} as const;
