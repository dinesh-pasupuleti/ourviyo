import { useState, type ReactNode } from 'react';
import { KeyboardAvoidingView, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Layout, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { refreshVisible } from '@/lib/refresh';

export type ScreenProps = { children: ReactNode; backdrop?: ReactNode; scroll?: boolean; centered?: boolean; refreshable?: boolean };

/** Safe-area-aware screen: keyboard avoidance, scrolling that keeps taps working, centered max width. */
export function Screen({ children, backdrop, scroll = true, centered = false, refreshable = false }: ScreenProps) {
  const theme = useTheme();
  const [refreshing, setRefreshing] = useState(false);
  const refresh = () => {
    setRefreshing(true);
    void refreshVisible().finally(() => setRefreshing(false));
  };
  const body = <View style={[styles.body, centered && styles.centered]}>{children}</View>;
  return (
    <SafeAreaView style={[styles.fill, { backgroundColor: theme.background }]}>
      {backdrop}
      <KeyboardAvoidingView style={styles.fill} behavior="padding">
        {scroll ? (
          <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" showsVerticalScrollIndicator={false}
            refreshControl={refreshable ? <RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={theme.primary} colors={[theme.primary]} /> : undefined}>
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
