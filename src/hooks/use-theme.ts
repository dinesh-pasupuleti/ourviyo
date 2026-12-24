/**
 * Learn more about light and dark modes:
 * https://docs.expo.dev/guides/color-schemes/
 */

import { useContext, useMemo } from 'react';

import { Colors } from '@/constants/theme';
import type { PaletteKey } from '@/constants/palette';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { ThemePatchContext } from '@/hooks/theme-patch';

export function useTheme(): Readonly<Record<PaletteKey, string>> {
  const scheme = useColorScheme();
  const base = Colors[scheme === 'dark' ? 'dark' : 'light'];
  const patch = useContext(ThemePatchContext);
  return useMemo(() => (patch ? { ...base, ...patch } : base), [base, patch]);
}
