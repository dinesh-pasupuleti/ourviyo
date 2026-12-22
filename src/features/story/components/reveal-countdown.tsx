import { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withRepeat, withSequence, withTiming } from 'react-native-reanimated';

import { ThemedText } from '@/components/themed-text';
import { Radius, Spacing } from '@/constants/theme';
import { useReducedMotion } from '@/hooks/use-reduced-motion';
import { useTheme } from '@/hooks/use-theme';

import { useCountdown } from '../countdown.ts';

/** "Opens in 5 h 12 min": a quiet live countdown to the circle's shared reveal. The dot breathes slowly (still when motion is reduced). */
export function RevealCountdown({ revealAtMs, onDue }: { revealAtMs: number; onDue: () => void }) {
  const theme = useTheme();
  const reduced = useReducedMotion();
  const { text, due } = useCountdown(revealAtMs, onDue);
  const o = useSharedValue(1);
  useEffect(() => {
    if (!reduced) o.value = withRepeat(withSequence(withTiming(0.35, { duration: 1500, easing: Easing.inOut(Easing.sin) }), withTiming(1, { duration: 1500, easing: Easing.inOut(Easing.sin) })), -1, true);
    else o.value = 1;
  }, [reduced, o]);
  const dot = useAnimatedStyle(() => ({ opacity: o.value }));
  return (
    <View style={styles.row} accessible accessibilityRole="timer" accessibilityLabel={due ? 'Opening now' : `Opens in ${text}`} testID="reveal-countdown">
      <Animated.View style={[styles.dot, { backgroundColor: theme.primary }, dot]} />
      <ThemedText type="bodyStrong">{due ? 'Opening now…' : `Opens in ${text}`}</ThemedText>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  dot: { width: 8, height: 8, borderRadius: Radius.pill },
});
