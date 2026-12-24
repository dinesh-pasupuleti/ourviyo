import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';
import Animated, { FadeInDown } from 'react-native-reanimated';

import { ThemedText } from '@/components/themed-text';
import { Button } from '@/components/ui/button';
import { PressableScale } from '@/components/ui/pressable-scale';
import { Radius, Spacing } from '@/constants/theme';
import { useSceneShadow } from '@/hooks/theme-patch';
import { useReducedMotion } from '@/hooks/use-reduced-motion';
import { useTheme } from '@/hooks/use-theme';

import { RetryImage } from '../photos/components/retry-image';
import { useSignedUrls, useViewerTimeZone } from '../photos/hooks';
import { arrivesLabel, highlightTitle } from '../story/format.ts';
import { useHighlightStatus } from '../story/hooks.ts';
import type { HighlightStatus } from '../story/manifest.ts';
import { RevealCountdown } from '../story/components/reveal-countdown';
import { SealedEnvelope } from '../story/components/sealed-envelope';

const MAX_SMALL = 3;

type Item = { row: HighlightStatus; opened: boolean };
/** What comes first: a memory waiting to be opened, then the next one to arrive, then opened ones. */
const rank = (i: Item): number => (i.row.state === 'ready' ? (i.opened ? 2 : 0) : 1);

/**
 * The Memory Vault: the one thing to do about memories right now, in one prominent card. A new memory is a glowing sealed envelope with Play memories;
 * one that is still arriving counts down to the circle-wide reveal; an opened one shows its photo with Play memories and Browse photos.
 * More circles appear as short rows below, so Home never fills up.
 */
export function MemoryVault({ circles }: { circles: readonly { id: string; name: string }[] }) {
  const router = useRouter();
  const theme = useTheme();
  const narrow = useWindowDimensions().width < 360;        // on a very small screen the cover goes above the buttons so their labels stay on one line
  const shadow = useSceneShadow();
  const INK = theme.text;
  const INK2 = theme.textSecondary;
  const tz = useViewerTimeZone();
  const reduced = useReducedMotion();
  const { rows, opened, reload } = useHighlightStatus();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);
  const items: Item[] = rows.map((row) => ({ row, opened: row.state === 'ready' && opened.has(row.storyId) })).sort((a, b) => rank(a) - rank(b) || (a.row.revealAtMs ?? 0) - (b.row.revealAtMs ?? 0));
  const covers = useSignedUrls(items.flatMap((i) => (i.row.state === 'ready' && i.row.coverPostId && i.opened ? [i.row.coverPostId] : [])), 'thumb');
  const name = (id: string) => circles.find((c) => c.id === id)?.name ?? 'Your circle';
  const play = (storyId: string) => router.push({ pathname: '/story/[storyId]', params: { storyId } });
  const browse = (storyId: string) => router.push({ pathname: '/story/[storyId]/collage', params: { storyId } });
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(now));
  if (items.length === 0) return null;
  const [hero, ...rest] = items as [Item, ...Item[]];
  const small = rest.slice(0, MAX_SMALL);
  const enter = (i: number) => (reduced ? undefined : FadeInDown.delay(80 * i).duration(360));
  const r = hero.row;
  const title = highlightTitle(r.localDate, name(r.circleId), today);
  return (
    <Animated.View entering={enter(0)} style={[styles.wrap, { backgroundColor: theme.backgroundElement, borderColor: theme.border }, shadow]} testID="memory-vault">
      <View style={styles.hero}>
        {r.state === 'arriving' ? (
          <>
            <SealedEnvelope size={104} dim framed={false} />
            <ThemedText type="heading" style={[styles.center, { color: INK }]}>{title}</ThemedText>
            <ThemedText type="caption" style={[styles.center, { color: INK2 }]}>Memories unlock in</ThemedText>
            <RevealCountdown revealAtMs={r.revealAtMs} onDue={() => void reload()} tiles />
            <ThemedText type="caption" style={[styles.center, { color: INK2 }]}>{`Everyone in ${name(r.circleId)} gets them at the same moment. ${arrivesLabel(r.revealAtMs, now, tz)}.`}</ThemedText>
          </>
        ) : hero.opened ? (
          <View style={[styles.openedRow, narrow ? styles.openedColumn : null]}>
            <PressableScale onPress={() => play(r.storyId)} accessible={false} importantForAccessibility="no" style={styles.cover}>
              {r.coverPostId ? <RetryImage postId={r.coverPostId} variant="thumb" uri={covers(r.coverPostId)} transition={280} compact style={StyleSheet.absoluteFill} /> : null}
            </PressableScale>
            <View style={[styles.openedText, narrow ? styles.openedTextNarrow : null]}>
              <ThemedText type="heading" style={{ color: INK }}>{title}</ThemedText>
              <Button label="Play memories" size="sm" onPress={() => play(r.storyId)} accessibilityLabel={`${title}. Play memories`} />
              <Button label="Browse photos" size="sm" variant="secondary" onPress={() => browse(r.storyId)} accessibilityLabel={`${title}. Browse photos`} />
            </View>
          </View>
        ) : (
          <>
            <SealedEnvelope size={132} intense framed={false} />
            <View style={styles.titleRow}>
              <ThemedText type="heading" style={[styles.center, { color: INK }]}>{title}</ThemedText>
              <View style={styles.newPill}><ThemedText type="micro" style={styles.newText}>New</ThemedText></View>
            </View>
            <ThemedText type="caption" style={[styles.center, { color: INK2 }]}>Your friends’ memories are ready!</ThemedText>
            <Button label="Play memories" onPress={() => play(r.storyId)} accessibilityLabel={`${title}, new. Play memories`} />
          </>
        )}
      </View>
      {small.map((i, k) => {
        const row = i.row;
        const t = highlightTitle(row.localDate, name(row.circleId), today);
        return (
          <Animated.View key={`${row.circleId}-${row.state}`} entering={enter(k + 1)} style={[styles.small, { backgroundColor: theme.backgroundSelected }]}>
            <View style={styles.smallText}>
              <ThemedText type="bodyStrong" numberOfLines={1} style={{ color: INK }}>{t}</ThemedText>
              <ThemedText type="micro" style={{ color: INK2 }}>
                {row.state === 'arriving' ? `Unlocks ${arrivesLabel(row.revealAtMs, now, tz).replace('Arrives ', '')}` : i.opened ? 'Opened' : 'New · ready to open'}
              </ThemedText>
            </View>
            {row.state === 'ready' ? <Button label="Play" size="sm" variant={i.opened ? 'secondary' : 'primary'} onPress={() => play(row.storyId)} accessibilityLabel={`${t}. Play memories`} /> : null}
          </Animated.View>
        );
      })}
      {rest.length > MAX_SMALL ? <ThemedText type="micro" style={[styles.center, { color: INK2 }]}>{`+${rest.length - MAX_SMALL} more in Memories`}</ThemedText> : null}
      <PressableScale onPress={() => router.push('/memories')} accessibilityRole="link" accessibilityLabel="All memories" style={styles.all}>
        <ThemedText type="bodyStrong" style={{ color: INK }}>All memories ›</ThemedText>
      </PressableScale>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: Spacing.two, borderRadius: Radius.lg, padding: Spacing.three, borderWidth: 1 },
  hero: { alignItems: 'center', gap: Spacing.two, paddingVertical: Spacing.two },
  center: { textAlign: 'center' },
  titleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: Spacing.two, flexWrap: 'wrap' },
  newPill: { borderRadius: Radius.pill, paddingVertical: 2, paddingHorizontal: 10, backgroundColor: '#F08A61' },
  newText: { color: '#2A1208', fontWeight: '700' },
  openedRow: { flexDirection: 'row', gap: Spacing.three, alignItems: 'center', alignSelf: 'stretch' },
  cover: { width: 104, height: 128, borderRadius: Radius.md, overflow: 'hidden', backgroundColor: '#3A2F28' },
  openedColumn: { flexDirection: 'column', alignItems: 'center' },
  openedTextNarrow: { flex: 0, alignSelf: 'stretch', alignItems: 'center' },
  openedText: { flex: 1, gap: Spacing.two, alignItems: 'flex-start' },
  small: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two, paddingVertical: Spacing.two, paddingHorizontal: Spacing.two, borderRadius: Radius.md },
  all: { minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  smallText: { flex: 1, gap: 1 },
});
