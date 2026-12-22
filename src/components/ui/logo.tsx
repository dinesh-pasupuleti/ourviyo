import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Colors } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

/**
 * Original Ourviyo mark: a ring (the circle of friends) holding a half sun on a horizon (the morning reveal).
 * Built from plain views so it needs no image dependency and follows the theme.
 */
export function LogoMark({ size = 72, scheme }: { size?: number; scheme?: 'light' | 'dark' }) {
  const themed = useTheme();
  const theme = scheme ? Colors[scheme] : themed;   // the story player forces dark (P5-D5)
  const ring = Math.max(3, Math.round(size * 0.07));
  const inner = size - ring * 2;
  const sun = inner * 0.5;
  const horizon = inner * 0.62;
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ width: size, height: size, borderRadius: size / 2, borderWidth: ring, borderColor: theme.primary, overflow: 'hidden' }}>
      <View style={{ position: 'absolute', left: (inner - sun) / 2, top: horizon - sun / 2 - ring * 0, width: sun, height: sun, borderRadius: sun / 2, backgroundColor: theme.accent }} />
      <View style={{ position: 'absolute', left: 0, right: 0, top: horizon, bottom: 0, backgroundColor: theme.background }} />
      <View style={{ position: 'absolute', left: inner * 0.2, right: inner * 0.2, top: horizon, height: Math.max(2, ring / 2), backgroundColor: theme.primary }} />
    </View>
  );
}

/** Mark plus the lowercase serif wordmark. */
export function Wordmark({ size = 56 }: { size?: number }) {
  return (
    <View style={styles.col} accessible accessibilityRole="header" accessibilityLabel="Ourviyo">
      <LogoMark size={size} />
      <ThemedText type="display" style={{ letterSpacing: 0.5 }} accessibilityElementsHidden>
        ourviyo
      </ThemedText>
    </View>
  );
}

const styles = StyleSheet.create({ col: { alignItems: 'center', gap: 12 } });
