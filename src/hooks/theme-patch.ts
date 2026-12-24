import { createContext, useContext } from 'react';

import type { PaletteKey } from '@/constants/palette';

/**
 * A screen can lay its own scene behind its content (the Home environments): inside that screen `useTheme()` returns the palette with these
 * colours replaced (text, cards, borders), so every existing component adapts without being touched. Anything not listed (primary, onPrimary,
 * danger, success, ...) keeps its palette value, so the terracotta primary buttons look the same in every scene. `background` is never patched.
 */
export type ThemePatch = Partial<Record<Exclude<PaletteKey, 'background' | 'primary' | 'primaryPressed' | 'onPrimary'>, string>>;
export const ThemePatchContext = createContext<ThemePatch | null>(null);

/** The soft card shadow of the scene, or nothing outside a scene (other screens keep their flat cards). */
export function useSceneShadow(): { boxShadow: string } | null {
  const patch = useContext(ThemePatchContext);
  return patch?.shadow ? { boxShadow: `0 6px 18px ${patch.shadow}` } : null;
}
