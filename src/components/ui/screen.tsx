import { useCallback, useRef, useState, type ReactNode } from 'react';
import { useSharedValue } from 'react-native-reanimated';
import { KeyboardAvoidingView, Platform, RefreshControl, ScrollView, StyleSheet, View, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Layout, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { PullSun } from '@/features/loading/pull-sun';
import { pullProgress, shouldRefresh } from '@/features/loading/pull.ts';
import { refreshVisible } from '@/lib/refresh';

export type ScreenProps = { children: ReactNode; backdrop?: ReactNode; scroll?: boolean; centered?: boolean; refreshable?: boolean; /** the colour behind everything when a scene is drawn (overscroll, safe-area edges) */ surface?: string };

/**
 * Dragging the list closes the keyboard on a phone. On the web build react-native-web cannot tell a drag from ANY scroll: Safari scrolls the
 * page to keep the caret in view while someone types in a multi-line field, and that scroll closed the keyboard after every character
 * (found on an iPhone, caption field). The browser already closes its keyboard when the person taps elsewhere.
 */
const KEYBOARD_DISMISS = Platform.OS === 'web' ? 'none' : 'on-drag';

/** Safe-area-aware screen: keyboard avoidance, scrolling that keeps taps working, centered max width. */
export function Screen({ children, backdrop, scroll = true, centered = false, refreshable = false, surface }: ScreenProps) {
  const theme = useTheme();
  const [refreshing, setRefreshing] = useState(false);
  const pull = useSharedValue(0);
  const busy = useRef(false);
  const refresh = useCallback(() => {
    if (busy.current) return;
    busy.current = true;
    setRefreshing(true);
    void refreshVisible().finally(() => {
      busy.current = false;
      setRefreshing(false);
    });
  }, []);
  // The branded sun follows the pull wherever the list can be pulled past its top (iPhone, iPhone web app). Android's own gesture still starts the refresh;
  // the iPhone web app has no native pull-to-refresh, so releasing a long enough pull starts it here.
  const onScroll = refreshable ? (e: NativeSyntheticEvent<NativeScrollEvent>) => { pull.set(pullProgress(e.nativeEvent.contentOffset.y)); } : undefined;
  const onEnd = refreshable && Platform.OS === 'web' ? (e: NativeSyntheticEvent<NativeScrollEvent>) => { if (shouldRefresh(e.nativeEvent.contentOffset.y)) refresh(); } : undefined;
  const body = <View style={[styles.body, centered && styles.centered]}>{children}</View>;
  return (
    <SafeAreaView style={[styles.fill, { backgroundColor: surface ?? theme.background }]}>
      {backdrop}
      {refreshable ? <PullSun progress={pull} refreshing={refreshing} /> : null}
      <KeyboardAvoidingView style={styles.fill} behavior="padding">
        {scroll ? (
          <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled" keyboardDismissMode={KEYBOARD_DISMISS} showsVerticalScrollIndicator={false}
            onScroll={onScroll} onScrollEndDrag={onEnd} scrollEventThrottle={16}
            refreshControl={refreshable && Platform.OS !== 'web' ? <RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor="transparent" colors={['transparent']} progressBackgroundColor="transparent" /> : undefined}>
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
