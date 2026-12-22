import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { FadeIn } from 'react-native-reanimated';

import { ThemedText } from '@/components/themed-text';
import { Avatar } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { DawnBackdrop } from '@/components/ui/dawn-backdrop';
import { PressableScale } from '@/components/ui/pressable-scale';
import { Motion, Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

import { RetryImage } from '../../photos/components/retry-image';
import { useSignedUrls, useViewerTimeZone } from '../../photos/hooks';
import { arrivesLabel, highlightTitle } from '../format.ts';
import { useHighlightStatus } from '../hooks.ts';
import { RevealCountdown } from './reveal-countdown';
import type { HighlightStatus } from '../manifest.ts';

type CircleInfo = { id: string; name: string };
type MemberNames = ReadonlyMap<string, string>;

/**
 * The morning reveal on Home (docs/STORY_DESIGN.md 5.1): per circle, "arriving" (the circle's shared reveal time in the viewer's zone and who shared; no photo,
 * thumbnail or count, D6) and "ready" (the cover, New for 24 hours). Nothing for empty days (P5-D11).
 */
export function HighlightCards({ circles, names }: { circles: readonly CircleInfo[]; names: MemberNames }) {
  const { rows, reload } = useHighlightStatus();
  const router = useRouter();
  const tz = useViewerTimeZone();
  const covers = useSignedUrls(rows.flatMap((r) => (r.state === 'ready' && r.coverPostId ? [r.coverPostId] : [])), 'thumb');
  const circleName = (id: string) => circles.find((c) => c.id === id)?.name ?? 'Your circle';
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);
  if (rows.length === 0) return null;
  return (
    <Animated.View entering={FadeIn.duration(Motion.base)} style={styles.list}>
      {rows.map((r) => (
        <HighlightCard key={`${r.circleId}-${r.state}`} onDue={() => void reload()} now={now} row={r} circleName={circleName(r.circleId)} tz={tz} names={names} cover={r.state === 'ready' && r.coverPostId ? covers(r.coverPostId) : null}
          onPlay={r.state === 'ready' ? () => router.push({ pathname: '/story/[storyId]', params: { storyId: r.storyId } }) : undefined}
          onBrowse={r.state === 'ready' ? () => router.push({ pathname: '/story/[storyId]/collage', params: { storyId: r.storyId } }) : undefined} />
      ))}
      <Button label="Memories" variant="ghost" onPress={() => router.push('/memories')} />
    </Animated.View>
  );
}

function HighlightCard({ now, row, circleName, tz, names, cover, onPlay, onBrowse, onDue }: { onDue: () => void; now: number; row: HighlightStatus; circleName: string; tz: string; names: MemberNames; cover: string | null; onPlay?: () => void; onBrowse?: () => void }) {
  const theme = useTheme();
  if (row.state === 'arriving') {
    const who = row.contributorIds.map((id) => names.get(id)).filter((n): n is string => !!n);
    const arrives = arrivesLabel(row.revealAtMs, now, tz);
    const shared = who.length === 0 ? `${row.contributorIds.length} friend${row.contributorIds.length === 1 ? '' : 's'} shared` : `${who.slice(0, 2).join(', ')}${who.length > 2 ? ` and ${who.length - 2} other${who.length - 2 === 1 ? '' : 's'}` : ''} shared`;
    return (
      <Card accessible accessibilityLabel={`${circleName} highlight ${arrives.toLowerCase()}. ${shared}.`} style={styles.card}>
        <View style={styles.wash}><DawnBackdrop height={48} /></View>
        <ThemedText type="heading">{circleName}</ThemedText>
        <ThemedText type="body" themeColor="textSecondary">{arrives}</ThemedText>
        <RevealCountdown revealAtMs={row.revealAtMs} onDue={onDue} />
        <View style={styles.avatars}>
          {row.contributorIds.filter((id) => names.has(id)).slice(0, 5).map((id) => <Avatar key={id} name={names.get(id)!} seed={id} size={28} />)}
          <ThemedText type="caption" themeColor="textSecondary">{shared}</ThemedText>
        </View>
      </Card>
    );
  }
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(now));
  const title = highlightTitle(row.localDate, circleName, today);
  const isNew = row.revealAtMs !== null && now - row.revealAtMs < 86_400_000;
  return (
    <Card style={styles.card}>
      <View style={styles.ready}>
        {/* the picture plays too; screen readers use the Play button beside it */}
        <PressableScale onPress={onPlay} accessible={false} importantForAccessibility="no" style={[styles.cover, { backgroundColor: theme.backgroundSelected }]}>
          {row.coverPostId ? <RetryImage postId={row.coverPostId} variant="thumb" uri={cover} transition={280} compact style={StyleSheet.absoluteFill} /> : null}
        </PressableScale>
        <View style={styles.readyText}>
          <ThemedText type="heading">{title}</ThemedText>
          <View style={styles.buttons}>
            <Button label="Play memories" size="sm" onPress={onPlay} accessibilityLabel={`${title}${isNew ? ', new' : ''}. Play memories`} />
            <Button label="Browse photos" size="sm" variant="secondary" onPress={onBrowse} accessibilityLabel={`${title}. Browse photos`} />
          </View>
        </View>
        {isNew ? (
          <View style={[styles.newPill, { backgroundColor: theme.primary }]}>
            <ThemedText type="micro" style={{ color: theme.onPrimary }}>New</ThemedText>
          </View>
        ) : null}
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  list: { gap: Spacing.three },
  card: { gap: Spacing.two, overflow: 'hidden' },
  wash: { height: 48, marginHorizontal: -Spacing.three, marginTop: -Spacing.three, marginBottom: Spacing.one },
  avatars: { flexDirection: 'row', alignItems: 'center', gap: Spacing.one, flexWrap: 'wrap' },
  ready: { flexDirection: 'row', gap: Spacing.three, alignItems: 'center' },
  cover: { width: 96, height: 96, borderRadius: Radius.md, overflow: 'hidden' },
  readyText: { flex: 1, gap: Spacing.two, alignItems: 'flex-start' },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
  newPill: { position: 'absolute', top: 0, right: 0, borderRadius: Radius.pill, paddingVertical: 2, paddingHorizontal: 8 },
});
