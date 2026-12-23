import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';

import { ThemedText } from '@/components/themed-text';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Radius, Spacing } from '@/constants/theme';
import { useReducedMotion } from '@/hooks/use-reduced-motion';
import { useTheme } from '@/hooks/use-theme';

import { timeLeftText, timeOfDay } from '../photos/eligibility.ts';
import { serverNow } from '../photos/server-clock.ts';
import type { SubmissionOption } from '../photos/types.ts';
import { promptFor } from './prompts.ts';
import { useScreenActive } from './use-active.ts';

export type CaptureState =
  | { kind: 'open'; used: number; limit: number; window: string }
  | { kind: 'done'; used: number; limit: number; next: string }
  | { kind: 'wait'; used: number; limit: number; why: string }
  | { kind: 'none'; why: string };

/** What the person can do about capturing right now, in plain words (advisory: the server decides at upload). Pure. */
export function captureState(o: SubmissionOption | undefined, nowMs: number, tz: string): CaptureState {
  if (!o) return { kind: 'none', why: 'Photo moments aren’t available right now. Pull down to refresh in a moment.' };
  const used = o.used;
  const limit = o.photoLimit;
  const nextAt = o.nextSectionStartsAtMs !== null && o.nextSectionStartsAtMs > nowMs ? o.nextSectionStartsAtMs : null;
  const nextText = nextAt !== null ? `The next moment opens at ${timeOfDay(nextAt, tz) ?? 'a little later'} (${timeLeftText(nextAt, nowMs).replace(' left', '')}).` : 'There are no more moments today. See you tomorrow!';
  if (o.sectionCount !== null) {
    if (!o.hasWindow) return { kind: 'none', why: 'Today’s first moment hasn’t opened yet. Check back soon.' };
    if (limit > 0 && used >= limit) return { kind: 'done', used, limit, next: nextText };
    if (o.currentSection !== null && o.sectionEndsAtMs !== null && o.sectionAvailable) return { kind: 'open', used, limit, window: `Moment ${o.currentSection} is open · ${timeLeftText(o.sectionEndsAtMs, nowMs).replace(' left', ' left to add a photo')}` };
    if (o.currentSection !== null) return { kind: 'wait', used, limit, why: `You’ve already shared this moment. ${nextText}` };
    return { kind: 'wait', used, limit, why: nextAt !== null ? nextText : 'Moments are closed for today. See you tomorrow!' };
  }
  if (!o.hasWindow || o.closesAtMs <= nowMs) return { kind: 'none', why: 'This circle isn’t taking photos right now.' };
  if (o.remaining <= 0) return { kind: 'done', used, limit, next: 'See you tomorrow for a new day of moments.' };
  return { kind: 'open', used, limit, window: `Open now · ${timeLeftText(o.closesAtMs, nowMs).replace(' left', ' left to add photos')}` };
}

function Progress({ used, limit }: { used: number; limit: number }) {
  const theme = useTheme();
  const reduced = useReducedMotion();
  const w = useSharedValue(0);
  const share = limit > 0 ? Math.min(1, used / limit) : 0;
  useEffect(() => {
    w.set(reduced ? share : withTiming(share, { duration: 600, easing: Easing.out(Easing.cubic) }));
  }, [share, w, reduced]);
  const bar = useAnimatedStyle(() => ({ width: `${w.value * 100}%` }));
  return (
    <View style={[styles.track, { backgroundColor: theme.backgroundSelected }]} accessible accessibilityRole="progressbar" accessibilityLabel={`${used} of ${limit} photos added`} accessibilityValue={{ min: 0, max: limit, now: used }}>
      <Animated.View style={[styles.fill, { backgroundColor: share >= 1 ? theme.success : theme.primary }, bar]} />
    </View>
  );
}

/** "Capture your moment": the one obvious action, today's progress, the open window and its time left, why it may be unavailable, and an optional prompt. */
export function CaptureCard({ option, loading, tz, localDate, circleName }: { option: SubmissionOption | undefined; loading: boolean; tz: string; localDate: string; circleName: string }) {
  const router = useRouter();
  const theme = useTheme();
  const active = useScreenActive();
  const [tick, setTick] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const i = setInterval(() => setTick(Date.now()), 30_000);   // the minute-level wording only
    return () => clearInterval(i);
  }, [active]);
  const nowMs = serverNow(option, tick);
  const s = loading && !option ? null : captureState(option, nowMs, tz);
  const capture = () => router.push('/add-photo');
  return (
    <Card testID="capture-card">
      <View style={styles.head}>
        <ThemedText type="heading" style={styles.flex}>Your photos today</ThemedText>
        {s && s.kind !== 'none' ? <ThemedText type="bodyStrong" themeColor="textSecondary" testID="capture-progress-text">{`${s.used} of ${s.limit} photos added`}</ThemedText> : null}
      </View>
      {s === null ? <ThemedText themeColor="textSecondary">Checking today…</ThemedText> : null}
      {s && s.kind !== 'none' ? <Progress used={s.used} limit={s.limit} /> : null}
      {s?.kind === 'open' ? (
        <>
          <Button label="Capture your moment" onPress={capture} accessibilityLabel={`Capture your moment. ${s.used} of ${s.limit} photos added in ${circleName}`} />
          <ThemedText type="caption" themeColor="textSecondary" accessibilityLiveRegion="polite">{s.window}</ThemedText>
        </>
      ) : null}
      {s?.kind === 'done' ? (
        <View style={[styles.done, { backgroundColor: theme.successSurface }]} accessible accessibilityLabel={`You’re all set for today. ${s.next}`}>
          <ThemedText type="bodyStrong" style={{ color: theme.success }}>✓ You’re all set for today!</ThemedText>
          <ThemedText type="caption" themeColor="textSecondary">Your friends can’t see your photos until the reveal.</ThemedText>
          <ThemedText type="caption" themeColor="textSecondary">{s.next}</ThemedText>
        </View>
      ) : null}
      {s?.kind === 'wait' ? (
        <>
          <ThemedText type="caption" themeColor="textSecondary" accessibilityLiveRegion="polite" testID="capture-why">{s.why}</ThemedText>
          <Button label="Capture your moment" onPress={capture} disabled accessibilityHint={s.why} />
        </>
      ) : null}
      {s?.kind === 'none' ? (
        <>
          <ThemedText type="caption" themeColor="textSecondary" testID="capture-why">{s.why}</ThemedText>
          <Button label="Capture your moment" onPress={capture} disabled accessibilityHint={s.why} />
        </>
      ) : null}
      <View style={[styles.prompt, { backgroundColor: theme.backgroundSelected }]} accessible accessibilityLabel={`Today’s idea, optional: ${promptFor(localDate)}`} testID="daily-prompt">
        <ThemedText type="caption" themeColor="textSecondary" style={styles.promptLabel}>✦ Today’s idea (optional)</ThemedText>
        <ThemedText type="body">{promptFor(localDate)}</ThemedText>
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two, flexWrap: 'wrap' },
  flex: { flex: 1 },
  track: { height: 10, borderRadius: Radius.pill, overflow: 'hidden' },
  fill: { height: '100%', borderRadius: Radius.pill },
  done: { borderRadius: Radius.md, padding: Spacing.three, gap: 2 },
  prompt: { borderRadius: Radius.md, padding: Spacing.three, gap: 2 },
  promptLabel: { fontWeight: '600' },
});
