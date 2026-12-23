import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import Animated, { cancelAnimation, Easing, useAnimatedStyle, useSharedValue, withRepeat, withTiming } from 'react-native-reanimated';

import { ThemedText } from '@/components/themed-text';
import { Avatar } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Radius, Spacing } from '@/constants/theme';
import { SkeletonBlock, SkeletonGroup } from '@/features/loading/skeleton';
import { useReducedMotion } from '@/hooks/use-reduced-motion';
import { useTheme } from '@/hooks/use-theme';
import { selectionFeedback } from '@/lib/haptics';

import { participationLine, type Participant, type Participation } from './model.ts';
import { layoutUniverse } from './universe.ts';
import { useScreenActive } from './use-active.ts';

function Halo({ d, color, t }: { d: number; color: string; t: { value: number } }) {
  const st = useAnimatedStyle(() => ({ opacity: 0.55 - 0.35 * t.value, transform: [{ scale: 1 + 0.28 * t.value }] }));
  return <Animated.View pointerEvents="none" style={[{ position: 'absolute', left: -4, top: -4, width: d + 8, height: d + 8, borderRadius: d, borderWidth: 2, borderColor: color }, st]} />;
}

/**
 * Friend Universe: the circle's people around its centre; those who shared today glow. Only WHO shared (never what), only people the viewer may see
 * (the database leaves out anyone blocked either way). Tapping a person says it in words; a list is one tap away (and what screen readers get).
 */
export function FriendUniverse({ circleName, isOwner, onInvite, data, loading, failed, onRetry }: { circleName: string; isOwner: boolean; onInvite: () => void; data: Participation | null; loading: boolean; failed: boolean; onRetry: () => void }) {
  const theme = useTheme();
  const reduced = useReducedMotion();
  const active = useScreenActive();
  const { width } = useWindowDimensions();
  const [picked, setPicked] = useState<string | null>(null);
  const [asList, setAsList] = useState(false);
  const t = useSharedValue(0);
  useEffect(() => {
    if (reduced || !active) {
      cancelAnimation(t);
      return;
    }
    t.set(withRepeat(withTiming(1, { duration: 2200, easing: Easing.out(Easing.quad) }), -1));
    return () => cancelAnimation(t);
  }, [reduced, active, t]);

  const people = data?.people ?? [];
  const line = participationLine(people);
  const layout = layoutUniverse(people.length, Math.min(width - Spacing.three * 4 - 8, 340));
  const who = people.find((p) => p.userId === picked) ?? null;
  const said = (p: Participant) => `${p.me ? 'You' : p.name} ${p.posted ? 'shared a moment today.' : p.me ? "haven’t shared yet today." : "hasn’t shared yet today."}`;
  const label = (p: Participant) => `${p.me ? 'You' : p.name}, ${p.posted ? 'shared today' : 'not yet today'}`;

  return (
    <Card testID="friend-universe">
      <View style={styles.head}>
        <ThemedText type="heading" style={styles.title}>{`${circleName} today`}</ThemedText>
      </View>
      {loading && !data ? <SkeletonGroup label="Checking who has shared"><View style={{ alignItems: 'center', gap: Spacing.two }}><SkeletonBlock h={110} round /><SkeletonBlock w="40%" h={12} /></View></SkeletonGroup> : null}
      {failed && !data ? (
        <>
          <ThemedText themeColor="textSecondary">We couldn’t check who has shared just now.</ThemedText>
          <Button label="Try again" variant="secondary" size="sm" onPress={onRetry} />
        </>
      ) : null}
      {data ? (
        <>
          <ThemedText type="caption" themeColor="textSecondary" accessibilityLiveRegion="polite">{line.text}</ThemedText>
          {asList ? (
            <View style={styles.list} accessibilityRole="list">
              {people.map((p) => (
                <View key={p.userId} style={styles.listRow} accessible accessibilityLabel={label(p)}>
                  <Avatar name={p.name} seed={p.userId} size={36} />
                  <ThemedText type="bodyStrong" style={styles.flex} numberOfLines={1}>{p.me ? `${p.name} (you)` : p.name}</ThemedText>
                  <ThemedText type="caption" style={{ color: p.posted ? theme.success : theme.textSecondary }}>{p.posted ? '✓ Shared today' : 'Not yet'}</ThemedText>
                </View>
              ))}
            </View>
          ) : (
            <View style={[styles.universe, { width: layout.size, height: layout.size }]} testID="universe-ring">
              <View style={[styles.centre, { width: layout.centre * 0.86, height: layout.centre * 0.86, borderRadius: layout.centre, backgroundColor: theme.backgroundSelected, left: (layout.size - layout.centre * 0.86) / 2, top: (layout.size - layout.centre * 0.86) / 2 }]}>
                <ThemedText type="title" style={styles.centreNum}>{`${line.posted}/${line.total}`}</ThemedText>
                <ThemedText type="micro" themeColor="textSecondary">shared today</ThemedText>
              </View>
              {people.map((p, i) => {
                const s = layout.spots[i];
                if (!s) return null;
                const on = picked === p.userId;
                return (
                  <Pressable key={p.userId} accessibilityRole="button" accessibilityLabel={label(p)} hitSlop={Math.max(0, (44 - layout.d) / 2)}
                    onPress={() => { selectionFeedback(); setPicked(on ? null : p.userId); }}
                    style={[styles.spot, { left: s.x, top: s.y, width: layout.d, height: layout.d, borderRadius: layout.d }, p.posted ? { borderColor: theme.accent, borderWidth: 2.5, boxShadow: `0 0 14px 2px ${theme.accent}88` } : { borderColor: theme.border, borderWidth: 1.5, opacity: 0.8 }, on ? styles.on : null]}>
                    {p.posted && !reduced ? <Halo d={layout.d} color={theme.accent} t={t} /> : null}
                    <Avatar name={p.name} seed={p.userId} size={layout.d - 5} />
                  </Pressable>
                );
              })}
            </View>
          )}
          {!asList && who ? <ThemedText type="bodyStrong" style={styles.center} accessibilityLiveRegion="polite" testID="universe-who">{said(who)}</ThemedText> : null}
          {!asList && !who && people.length > 1 ? <ThemedText type="micro" themeColor="textSecondary" style={styles.center}>Tap a friend to see if they shared today (only whether, never what).</ThemedText> : null}
          {people.length === 1 ? (
            isOwner ? (
              <>
                <ThemedText themeColor="textSecondary">It’s just you so far. Invite a friend to see who shares each day.</ThemedText>
                <Button label="Invite friends" onPress={onInvite} />
              </>
            ) : (
              <ThemedText themeColor="textSecondary">It’s just you so far. Ask the circle’s owner to invite more friends.</ThemedText>
            )
          ) : null}
          {people.length > 1 ? <Button label={asList ? 'Show as circle' : 'Show as list'} variant="ghost" size="sm" onPress={() => setAsList(!asList)} /> : null}
        </>
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two, flexWrap: 'wrap' },
  title: { flexGrow: 1, flexShrink: 1, minWidth: 140 },
  flex: { flex: 1 },
  center: { textAlign: 'center' },
  universe: { alignSelf: 'center' },
  centre: { position: 'absolute', alignItems: 'center', justifyContent: 'center' },
  centreNum: { fontVariant: ['tabular-nums'] },
  spot: { position: 'absolute', alignItems: 'center', justifyContent: 'center' },
  on: { transform: [{ scale: 1.12 }] },
  list: { gap: Spacing.two },
  listRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three, minHeight: 44, borderRadius: Radius.md },
});
