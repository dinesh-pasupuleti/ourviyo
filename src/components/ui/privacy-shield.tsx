import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import { useAppCovered } from '@/hooks/use-app-covered';
import { useTheme } from '@/hooks/use-theme';

import { LogoMark } from './logo';

/**
 * App-switcher privacy cover (P5-D12) for every screen that can show private photo content (Home highlight cards and Today
 * thumbnails, My photos, the add-photo preview, Memories). While the app is not in the foreground an opaque themed surface with
 * the mark covers the screen at once, with no animation, no text, and hidden from accessibility. It is best effort: the
 * operating system takes its snapshot on its own schedule (device verification is deferred to the pre-beta pass).
 */
export function PrivacyShield({ children }: { children: ReactNode }) {
  const covered = useAppCovered();
  const theme = useTheme();
  return (
    <View style={styles.fill}>
      {children}
      {covered ? (
        <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={[StyleSheet.absoluteFill, styles.cover, { backgroundColor: theme.background }]}>
          <LogoMark size={64} />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 }, cover: { alignItems: 'center', justifyContent: 'center', zIndex: 100 } });
