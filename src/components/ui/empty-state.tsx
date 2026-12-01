import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { LogoMark } from '@/components/ui/logo';
import { Spacing } from '@/constants/theme';

export type EmptyStateProps = { title: string; body: string; children?: ReactNode; illustration?: ReactNode };

export function EmptyState({ title, body, children, illustration }: EmptyStateProps) {
  return (
    <View style={styles.wrap}>
      {illustration ?? <LogoMark size={96} />}
      <ThemedText type="title" style={styles.center}>
        {title}
      </ThemedText>
      <ThemedText themeColor="textSecondary" style={styles.center}>
        {body}
      </ThemedText>
      {children ? <View style={styles.actions}>{children}</View> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignItems: 'center', gap: Spacing.three, maxWidth: 320, alignSelf: 'center' },
  center: { textAlign: 'center' },
  actions: { gap: Spacing.two, alignSelf: 'stretch', marginTop: Spacing.two },
});
