import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { useTheme } from '@/hooks/use-theme';

const TINTS_LIGHT = ['#F6D9C4', '#EBD9A8', '#D9E3C5', '#CFE0DC', '#E4D2E3', '#F2CFCB'];
const TINTS_DARK = ['#5A3A2A', '#5A4A24', '#3C4A2E', '#2F4A45', '#4B3A4A', '#5A302D'];

function hash(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}

/** Initials on a deterministic warm tint (text uses the theme ink color). */
export function Avatar({ name, seed, size = 40 }: { name: string; seed: string; size?: number }) {
  const theme = useTheme();
  const dark = theme.background === '#17120F';
  const tint = (dark ? TINTS_DARK : TINTS_LIGHT)[hash(seed) % TINTS_LIGHT.length]!;
  const initials = name.trim().split(/\s+/).slice(0, 2).map((p) => p[0]?.toUpperCase() ?? '').join('') || '?';
  return (
    <View accessibilityElementsHidden importantForAccessibility="no" style={[styles.box, { width: size, height: size, borderRadius: size / 2, backgroundColor: tint }]}>
      <ThemedText type={size >= 56 ? 'heading' : 'caption'}>{initials}</ThemedText>
    </View>
  );
}

const styles = StyleSheet.create({ box: { alignItems: 'center', justifyContent: 'center' } });
