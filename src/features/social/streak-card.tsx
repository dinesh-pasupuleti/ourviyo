import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withDelay, withRepeat, withSequence, withSpring, withTiming } from 'react-native-reanimated';

import { ThemedText } from '@/components/themed-text';
import { Card } from '@/components/ui/card';
import { Motion, Radius, Spacing } from '@/constants/theme';
import { useReducedMotion } from '@/hooks/use-reduced-motion';
import { useTheme } from '@/hooks/use-theme';
import { successFeedback } from '@/lib/haptics';

import { useResource } from '../circles/use-resource.ts';
import { fetchStreak } from './api.ts';
import { readCelebrated, writeCelebrated } from './celebrated.ts';
import { milestoneToCelebrate, streakLine } from './model.ts';

/** A small, slow flame: it breathes while the streak is alive and sits still when it is not (or when the person prefers less motion). */
function Flame({ alive, reduced }: { alive: boolean; reduced: boolean }) {
  const s = useSharedValue(1);
  useEffect(() => {
    if (alive && !reduced) s.value = withRepeat(withSequence(withTiming(1.1, { duration: 1400, easing: Easing.inOut(Easing.sin) }), withTiming(0.96, { duration: 1400, easing: Easing.inOut(Easing.sin) })), -1, true);
    else s.value = withTiming(1, { duration: Motion.quick });
  }, [alive, reduced, s]);
  const style = useAnimatedStyle(() => ({ transform: [{ scale: s.value }] }));
  return <Animated.Text accessibilityElementsHidden importantForAccessibility="no" style={[styles.flame, { opacity: alive ? 1 : 0.35 }, style]}>🔥</Animated.Text>;
}

function Celebration({ milestone, reduced }: { milestone: number; reduced: boolean }) {
  const theme = useTheme();
  const p = useSharedValue(reduced ? 1 : 0);
  useEffect(() => {
    if (!reduced) p.value = withDelay(120, withSpring(1, { damping: 11, stiffness: 140 }));
    successFeedback();
  }, [reduced, p]);
  const style = useAnimatedStyle(() => ({ opacity: p.value, transform: [{ scale: 0.9 + 0.1 * p.value }] }));
  return (
    <Animated.View style={[styles.celebrate, { backgroundColor: theme.successSurface }, style]} accessibilityLiveRegion="polite" testID="streak-milestone">
      <ThemedText type="bodyStrong" themeColor="success">{`${milestone} days in a row! Everyone showed up.`}</ThemedText>
    </Animated.View>
  );
}

/** Circle streak: days in a row that every member shared a photo. Hidden until there is something to say. */
export function StreakCard({ circleId, memberCount }: { circleId: string; memberCount: number }) {
  const reduced = useReducedMotion();
  const { resource } = useResource(() => fetchStreak(circleId));
  const [celebrate, setCelebrate] = useState<number | null>(null);
  const streak = resource.status === 'ready' ? resource.data : null;
  const current = streak?.current ?? 0;
  useEffect(() => {
    if (!streak) return;
    let live = true;
    void readCelebrated(circleId).then((done) => {
      const m = milestoneToCelebrate(streak.current, done);
      if (live && m) {
        setCelebrate(m);
        void writeCelebrated(circleId, m);
      }
    });
    return () => {
      live = false;
    };
  }, [streak, circleId]);
  if (memberCount < 2 || !streak) return null;
  const alive = current > 0;
  return (
    <Card>
      <View style={styles.row} testID="streak-card">
        <Flame alive={alive} reduced={reduced} />
        <View style={styles.text}>
          <ThemedText type="heading" accessibilityLabel={alive ? `Current streak ${streakLine(current)}` : 'No streak yet'}>{alive ? streakLine(current) : 'Start a streak'}</ThemedText>
          <ThemedText type="caption" themeColor="textSecondary">
            {alive
              ? streak.todayComplete ? "Everyone's in today. Keep it going tomorrow." : 'Every member sharing a photo today keeps it going.'
              : 'When every member shares a photo in a day, the streak begins.'}
          </ThemedText>
          {streak.longest > 0 ? <ThemedText type="caption" themeColor="textSecondary">{`Longest: ${streakLine(streak.longest)}`}</ThemedText> : null}
        </View>
      </View>
      {celebrate ? <Celebration milestone={celebrate} reduced={reduced} /> : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three },
  flame: { fontSize: 36 },
  text: { flex: 1, gap: Spacing.half },
  celebrate: { borderRadius: Radius.md, paddingHorizontal: Spacing.three, paddingVertical: Spacing.two, marginTop: Spacing.two },
});
