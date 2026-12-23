import { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withRepeat, withSequence, withTiming } from 'react-native-reanimated';

import { ThemedText } from '@/components/themed-text';
import { Radius, Spacing } from '@/constants/theme';
import { useReducedMotion } from '@/hooks/use-reduced-motion';
import { useTheme } from '@/hooks/use-theme';

import { useCountdown } from '../countdown.ts';

/** "Opens in 5 h 12 min": a quiet live countdown to the circle's shared reveal. The dot breathes slowly (still when motion is reduced). */
export function RevealCountdown({ revealAtMs, onDue, tiles = false, onDark = false }: { revealAtMs: number; onDue: () => void; tiles?: boolean; onDark?: boolean }) {
  const theme = useTheme();
  const reduced = useReducedMotion();
  const { text, due, remainingMs } = useCountdown(revealAtMs, onDue);
  const o = useSharedValue(1);
  useEffect(() => {
    if (!reduced) o.value = withRepeat(withSequence(withTiming(0.35, { duration: 1500, easing: Easing.inOut(Easing.sin) }), withTiming(1, { duration: 1500, easing: Easing.inOut(Easing.sin) })), -1, true);
    else o.value = 1;
  }, [reduced, o]);
  const dot = useAnimatedStyle(() => ({ opacity: o.value }));
  const ink = onDark ? '#FFF3E6' : undefined;
  const totalMin = Math.ceil(remainingMs / 60_000);
  const parts: [string, string][] = remainingMs <= 90_000 ? [['00', 'HRS'], ['00', 'MIN'], [String(Math.ceil(remainingMs / 1000)).padStart(2, '0'), 'SEC']] : [[String(Math.floor(totalMin / 60)).padStart(2, '0'), 'HRS'], [String(totalMin % 60).padStart(2, '0'), 'MIN']];
  return (
    <View style={tiles ? styles.block : undefined} accessible accessibilityRole="timer" accessibilityLabel={due ? 'Opening now' : `Opens in ${text}`} testID="reveal-countdown">
      {tiles && !due ? (
        <View style={styles.tiles} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          {parts.map(([n, label]) => (
            <View key={label} style={styles.tile}>
              <ThemedText type="title" style={{ color: '#FFF3E6', fontVariant: ['tabular-nums'] }}>{n}</ThemedText>
              <ThemedText type="micro" style={{ color: 'rgba(255,243,230,0.7)', letterSpacing: 1 }}>{label}</ThemedText>
            </View>
          ))}
        </View>
      ) : null}
      <View style={styles.row}>
        <Animated.View style={[styles.dot, { backgroundColor: theme.primary }, dot]} />
        <ThemedText type="bodyStrong" style={ink ? { color: ink } : undefined}>{due ? 'Opening now…' : `Opens in ${text}`}</ThemedText>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  block: { alignItems: 'center', gap: Spacing.two },
  tiles: { flexDirection: 'row', gap: Spacing.two },
  tile: { minWidth: 66, alignItems: 'center', paddingVertical: Spacing.two, paddingHorizontal: Spacing.two, borderRadius: Radius.md, backgroundColor: 'rgba(255,243,230,0.08)', borderWidth: 1, borderColor: 'rgba(240,138,97,0.28)' },
  row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  dot: { width: 8, height: 8, borderRadius: Radius.pill },
});
