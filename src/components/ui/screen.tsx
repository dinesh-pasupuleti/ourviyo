import { useState, type ReactNode } from 'react';
import { KeyboardAvoidingView, Platform, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Layout, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { refreshVisible } from '@/lib/refresh';

export type ScreenProps = { children: ReactNode; backdrop?: ReactNode; scroll?: boolean; centered?: boolean; refreshable?: boolean };

/**
 * Dragging the list closes the keyboard on a phone. On the web build react-native-web cannot tell a drag from ANY scroll: Safari scrolls the
 * page to keep the caret in view while someone types in a multi-line field, and that scroll closed the keyboard after every character
 * (found on an iPhone, caption field). The browser already closes its keyboard when the person taps elsewhere.
 */
const KEYBOARD_DISMISS = Platform.OS === 'web' ? 'none' : 'on-drag';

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
          <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled" keyboardDismissMode={KEYBOARD_DISMISS} showsVerticalScrollIndicator={false}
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
