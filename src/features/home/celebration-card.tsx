import { useEffect, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withDelay, withSpring, withTiming } from 'react-native-reanimated';

import { ThemedText } from '@/components/themed-text';
import { Button } from '@/components/ui/button';
import { Radius, Spacing } from '@/constants/theme';
import { useReducedMotion } from '@/hooks/use-reduced-motion';
import { useSceneShadow } from '@/hooks/theme-patch';
import { useTheme } from '@/hooks/use-theme';
import { successFeedback } from '@/lib/haptics';

import { fetchStreak } from '../social/api.ts';
import { localDateIn } from '../photos/eligibility.ts';
import { hash32 } from '../story/themes.ts';
import { fetchCircleStats } from './api.ts';
import { readMark, writeMark } from './marks.ts';
import { pickCelebration, type Celebration } from './milestones.ts';

const COLORS = ['#F08A61', '#F2B95C', '#F4EBE1', '#6CC59A', '#D98C8C'];
const rnd = (s: string) => (hash32(s) % 1000) / 1000;

function Piece({ i, p }: { i: number; p: { value: number } }) {
  const c = useMemo(() => ({ x: (rnd(`x${i}`) - 0.5) * 300, up: 30 + rnd(`u${i}`) * 50, fall: 70 + rnd(`f${i}`) * 60, rot: (rnd(`r${i}`) - 0.5) * 540, w: 5 + rnd(`w${i}`) * 4, col: COLORS[i % COLORS.length]! }), [i]);
  const st = useAnimatedStyle(() => {
    const t = p.value;
    return { opacity: Math.sin(Math.min(1, t) * Math.PI) * 0.9, transform: [{ translateX: c.x * t }, { translateY: -c.up * Math.min(1, t * 2.2) + c.fall * Math.max(0, t - 0.35) * Math.max(0, t - 0.35) * 2.4 }, { rotate: `${c.rot * t}deg` }] };
  });
  return <Animated.View style={[styles.piece, { width: c.w, height: c.w * 1.6, backgroundColor: c.col }, st]} />;
}

/**
 * A warm, short celebration for a milestone of a circle: photos together (100, 500, 1,000...), the circle's birthday, or a streak. Light confetti once, animated words,
 * never again for the same milestone on this device (recorded as soon as it is shown), and only from what this person may see.
 */
export function CelebrationCard({ circles, tz }: { circles: readonly { id: string; name: string }[]; tz: string }) {
  const theme = useTheme();
  const shadow = useSceneShadow();
  const reduced = useReducedMotion();
  const [c, setC] = useState<Celebration | null>(null);
  const key = circles.map((x) => x.id).join(',');
  const p = useSharedValue(0);
  const pop = useSharedValue(reduced ? 1 : 0);

  useEffect(() => {
    let live = true;
    void (async () => {
      const stats = await fetchCircleStats();
      const today = localDateIn(Date.now(), tz) ?? new Date().toISOString().slice(0, 10);
      for (const circle of circles.slice(0, 5)) {
        const st = stats.ok ? stats.value.find((s) => s.circleId === circle.id) : undefined;
        const celebrated = { photos: await readMark('photos', circle.id), anniversary: await readMark('anniversary', circle.id), streak: await readMark('streak', circle.id) };
        const input = { circleId: circle.id, circleName: circle.name, photoTotal: st?.photoTotal ?? null, createdOn: st?.createdOn ?? null, today, streakCurrent: null, celebrated };
        let found = pickCelebration(input);
        if (!found) {
          const streak = await fetchStreak(circle.id);
          found = pickCelebration({ ...input, streakCurrent: streak.ok && streak.value ? streak.value.current : null });
        }
        if (!live) return;
        if (found) {
          await writeMark(found.kind, found.circleId, found.value);   // recorded as shown: a later Home visit will not repeat it
          if (live) setC(found);
          return;
        }
      }
    })();
    return () => {
      live = false;
    };
    // the circles' identities, not the array object, decide when to look again
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, tz]);

  useEffect(() => {
    if (!c) return;
    successFeedback();
    if (reduced) {
      pop.set(1);
      return;
    }
    pop.set(withDelay(80, withSpring(1, { damping: 11, stiffness: 150 })));
    p.set(withTiming(1, { duration: 1700, easing: Easing.out(Easing.cubic) }));
  }, [c, reduced, p, pop]);
  const title = useAnimatedStyle(() => ({ opacity: pop.value, transform: [{ scale: 0.86 + 0.14 * pop.value }] }));
  if (!c) return null;
  return (
    <View style={[styles.card, { backgroundColor: theme.backgroundElement, borderColor: theme.accent }, shadow]} accessibilityLiveRegion="polite" testID="celebration-card">
      {!reduced ? <View pointerEvents="none" style={styles.confetti}>{Array.from({ length: 14 }, (_, i) => <Piece key={i} i={i} p={p} />)}</View> : null}
      <ThemedText type="micro" themeColor="link" style={styles.kicker}>{c.kind === 'photos' ? '✦ A MILESTONE' : c.kind === 'anniversary' ? '✦ A BIRTHDAY' : '✦ A STREAK'}</ThemedText>
      <Animated.View style={title}><ThemedText type="title" style={styles.center}>{c.title}</ThemedText></Animated.View>
      <ThemedText themeColor="textSecondary" style={styles.center}>{c.message}</ThemedText>
      <Button label="Thanks!" variant="secondary" size="sm" onPress={() => setC(null)} />
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: Radius.lg, borderWidth: 1.5, padding: Spacing.three, gap: Spacing.two, alignItems: 'center', overflow: 'hidden' },
  center: { textAlign: 'center' },
  kicker: { letterSpacing: 1.5, fontWeight: '700' },
  confetti: { position: 'absolute', top: 24, left: '50%', width: 0, height: 0 },
  piece: { position: 'absolute', borderRadius: 1.5 },
});
