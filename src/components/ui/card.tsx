import type { ReactNode } from 'react';
import { StyleSheet, View, type ViewProps } from 'react-native';

import { Radius, Spacing } from '@/constants/theme';
import { useSceneShadow } from '@/hooks/theme-patch';
import { useTheme } from '@/hooks/use-theme';

/** Plain bordered surface used to group related content. `tone="danger"` marks a destructive area. */
export function Card({ children, tone = 'default', style, ...rest }: ViewProps & { children: ReactNode; tone?: 'default' | 'danger' }) {
  const theme = useTheme();
  const shadow = useSceneShadow();
  return (
    <View
      style={[styles.box, { backgroundColor: tone === 'danger' ? theme.dangerSurface : theme.backgroundElement, borderColor: tone === 'danger' ? theme.danger : theme.border }, shadow, style]}
      {...rest}>
      {children}
    </View>
  );
}
const styles = StyleSheet.create({ box: { borderWidth: 1, borderRadius: Radius.md, padding: Spacing.three, gap: Spacing.two } });
