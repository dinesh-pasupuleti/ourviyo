import type { ReactNode } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Layout, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

export type ScreenProps = { children: ReactNode; backdrop?: ReactNode; scroll?: boolean; centered?: boolean };

/** Safe-area-aware screen: keyboard avoidance, scrolling that keeps taps working, centered max width. */
export function Screen({ children, backdrop, scroll = true, centered = false }: ScreenProps) {
  const theme = useTheme();
  const body = <View style={[styles.body, centered && styles.centered]}>{children}</View>;
  return (
    <SafeAreaView style={[styles.fill, { backgroundColor: theme.background }]}>
      {backdrop}
      <KeyboardAvoidingView style={styles.fill} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        {scroll ? (
          <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" showsVerticalScrollIndicator={false}>
            {body}
          </ScrollView>
        ) : (
          body
        )}
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  scroll: { flexGrow: 1, alignItems: 'center' },
  body: { flexGrow: 1, width: '100%', maxWidth: Layout.maxFormWidth, padding: Layout.screenPadding, gap: Spacing.four },
  centered: { justifyContent: 'center' },
});
