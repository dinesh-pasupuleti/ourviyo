import { StyleSheet, View } from 'react-native';

import { Colors } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

function mix(a: string, b: string, t: number): string {
  const ch = (h: string, i: number) => parseInt(h.slice(i, i + 2), 16);
  const c = [1, 3, 5].map((i) => Math.round(ch(a, i) + (ch(b, i) - ch(a, i)) * t));
  return `#${c.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

/** The "dawn" wash: a vertical blend from dawnStart to dawnEnd drawn with stacked bands (no gradient dependency). */
export function DawnBackdrop({ height = 320, bands = 24, scheme, end }: { height?: number; bands?: number; scheme?: 'light' | 'dark'; end?: string }) {
  const themed = useTheme();
  const theme = scheme ? Colors[scheme] : themed;   // the story player forces dark (P5-D5)
  const to = end ?? theme.dawnEnd;
  return (
    <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={[styles.wrap, { height }]}>
      {Array.from({ length: bands }).map((_, i) => (
        <View key={i} style={{ flex: 1, backgroundColor: mix(theme.dawnStart, to, i / (bands - 1)) }} />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({ wrap: { position: 'absolute', top: 0, left: 0, right: 0 } });
