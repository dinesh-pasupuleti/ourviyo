import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

export type BannerProps = { kind?: 'error' | 'success' | 'info'; message: string };

/** Status banner: icon glyph plus text plus a leading edge, so meaning never depends on color alone. */
export function Banner({ kind = 'error', message }: BannerProps) {
  const theme = useTheme();
  const edge = kind === 'error' ? theme.danger : kind === 'success' ? theme.success : theme.borderStrong;
  const surface = kind === 'error' ? theme.dangerSurface : kind === 'success' ? theme.successSurface : theme.backgroundSelected;
  const glyph = kind === 'error' ? '!' : kind === 'success' ? '✓' : 'i';
  return (
    <View
      accessibilityRole={kind === 'error' ? 'alert' : 'text'}
      accessibilityLiveRegion="polite"
      style={[styles.box, { backgroundColor: surface, borderLeftColor: edge }]}>
      <ThemedText type="bodyStrong" style={{ color: edge, width: 20, textAlign: 'center' }} accessibilityElementsHidden>
        {glyph}
      </ThemedText>
      <ThemedText type="caption" style={styles.text}>
        {message}
      </ThemedText>
    </View>
  );
}

const styles = StyleSheet.create({
  box: { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.two, padding: Spacing.three, borderLeftWidth: 4, borderRadius: Radius.md },
  text: { flex: 1 },
});
