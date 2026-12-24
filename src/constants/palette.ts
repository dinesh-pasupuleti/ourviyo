/**
 * First Light palette (D16 direction approved 2026-12-01): warm cream paper, soft ink, ember accent.
 * Pure data with no React Native imports so `tests/contrast.test.ts` can validate it under Node.
 * Rules: `accent` is decorative only (never text); `border` is decorative, `borderStrong` is for inputs. `link` is the colour of text and spinners
 * in the primary hue (the Home environment may lighten it on a dark scene; filled primary buttons always keep `primary`); `shadow` is the card shadow.
 */
export const Palette = {
  light: {
    text: '#2A211C',
    textSecondary: '#6B5D53',
    background: '#FBF6EF',
    backgroundElement: '#FFFCF7',
    backgroundSelected: '#F1E6D8',
    border: '#E3D8CA',
    borderStrong: '#8C7B6C',
    primary: '#B4492B',
    link: '#B4492B',
    shadow: 'rgba(42, 33, 28, 0.14)',
    primaryPressed: '#8F3820',
    onPrimary: '#FFFFFF',
    accent: '#E8A33D',
    success: '#2F6B4F',
    successSurface: '#E4F1EA',
    warning: '#8A5A00',
    danger: '#B3261E',
    dangerSurface: '#FBE9E7',
    overlay: 'rgba(42, 33, 28, 0.5)',
    dawnStart: '#FBE3C8',
    dawnEnd: '#FBF6EF',
  },
  dark: {
    text: '#F4EBE1',
    textSecondary: '#B9A99A',
    background: '#17120F',
    backgroundElement: '#211A16',
    backgroundSelected: '#2C231E',
    border: '#3A2F28',
    borderStrong: '#7D6B5D',
    primary: '#F08A61',
    link: '#F08A61',
    shadow: 'rgba(0, 0, 0, 0.35)',
    primaryPressed: '#D9704A',
    onPrimary: '#2A1208',
    accent: '#F2B95C',
    success: '#6CC59A',
    successSurface: '#17291F',
    warning: '#E3A83A',
    danger: '#FF8A80',
    dangerSurface: '#3A1F1B',
    overlay: 'rgba(0, 0, 0, 0.6)',
    dawnStart: '#3A2218',
    dawnEnd: '#17120F',
  },
} as const;

export type PaletteKey = keyof typeof Palette.light;

/**
 * Story canvas (Phase 5, docs/STORY_DESIGN.md section 1): the player is dark in both system themes (owner decision P5-D5).
 * Theme-independent. `storyTextSecondary` is for the canvas only, never over a photo (it fails on the scrim over white).
 */
export const StoryPalette = {
  storyCanvas: '#120E0C',
  storyText: '#F4EBE1',
  storyTextSecondary: '#B9A99A',
  /** storyCanvas at 72% (flat pill behind names on photos; no gradient, no blur) */
  storyScrim: 'rgba(18, 14, 12, 0.72)',
  storyScrimAlpha: 0.72,
  storyProgressTrack: 'rgba(244, 235, 225, 0.28)',
  storyProgressTrackAlpha: 0.28,
  storyProgressFill: '#F4EBE1',
} as const;
