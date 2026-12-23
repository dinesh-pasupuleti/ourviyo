import { useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ThemedText } from '@/components/themed-text';
import { Avatar } from '@/components/ui/avatar';
import { BackButton } from '@/components/ui/back-button';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { PressableScale } from '@/components/ui/pressable-scale';
import { ErrorRetry, Loading } from '@/components/ui/status-views';
import { Radius, Spacing } from '@/constants/theme';
import { useReducedMotion } from '@/hooks/use-reduced-motion';
import { useTheme } from '@/hooks/use-theme';
import { selectionFeedback, successFeedback } from '@/lib/haptics';

import { useResource } from '../../circles/use-resource.ts';
import { RetryImage } from '../../photos/components/retry-image';
import { useSignedUrls } from '../../photos/hooks';
import { fetchMystery, submitGuess } from '../api.ts';
import { openGames, statsLine, type MysteryGame, type Reveal } from '../model.ts';

const FLIP_MS = 900;

/** "Who captured this?": one photo from today's memories, up to four faces to pick from. Optional: leaving costs nothing and nothing is stored until you answer. */
export function MysteryScreen({ circleId }: { circleId: string | null }) {
  const router = useRouter();
  const theme = useTheme();
  const { resource, refetch } = useResource(() => fetchMystery(circleId ?? undefined));
  const data = resource.status === 'ready' ? resource.data : null;
  const game = useMemo(() => {
    if (!data) return null;
    return openGames(data)[0] ?? data.games[0] ?? null;
  }, [data]);
  return (
    <SafeAreaView style={[styles.fill, { backgroundColor: theme.background }]}>
      <View style={styles.top}>
        <BackButton onPress={() => router.back()} />
      </View>
      {resource.status === 'loading' ? <Loading /> : null}
      {resource.status === 'error' ? <ErrorRetry message={resource.failure.message} onRetry={() => void refetch()} /> : null}
      {data && !game ? (
        <EmptyState title="No mystery photo right now" body="A mystery photo shows up when today's memories are ready and at least two other friends took part.">
          <Button label="Back" variant="secondary" onPress={() => router.back()} />
        </EmptyState>
      ) : null}
      {data && game ? <Game key={game.storyId} game={game} line={statsLine(data.stats)} onDone={() => void refetch()} onLeave={() => router.back()} /> : null}
    </SafeAreaView>
  );
}

function Game({ game, line, onDone, onLeave }: { game: MysteryGame; line: string | null; onDone: () => void; onLeave: () => void }) {
  const theme = useTheme();
  const reduced = useReducedMotion();
  const [reveal, setReveal] = useState<Reveal | null>(game.reveal);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const flip = useSharedValue(game.reveal ? 1 : 0);
  const uri = useSignedUrls([game.postId], 'display')(game.postId);
  const answered = reveal !== null;

  const pick = useCallback(async (userId: string) => {
    if (busy || answered) return;
    selectionFeedback();
    setBusy(userId);
    setError(null);
    const r = await submitGuess(game.circleId, game.storyId, userId);
    setBusy(null);
    if (!r.ok) {
      setError(r.failure.message);
      return;
    }
    setReveal(r.value);
    if (r.value.correct) successFeedback();
    flip.set(withTiming(1, { duration: reduced ? 200 : FLIP_MS, easing: Easing.inOut(Easing.cubic) }));
    onDone();
  }, [busy, answered, game.circleId, game.storyId, flip, reduced, onDone]);

  const front = useAnimatedStyle(() => ({ opacity: reduced ? 1 - flip.value : flip.value < 0.5 ? 1 : 0, transform: reduced ? [] : [{ perspective: 900 }, { rotateY: `${180 * flip.value}deg` }] }));
  const back = useAnimatedStyle(() => ({ opacity: reduced ? flip.value : flip.value < 0.5 ? 0 : 1, transform: reduced ? [] : [{ perspective: 900 }, { rotateY: `${180 * flip.value - 180}deg` }] }));
  const winner = reveal && reveal.correctUserId ? game.choices.find((c) => c.userId === reveal.correctUserId) : null;
  const chosen = reveal?.chosenUserId ? game.choices.find((c) => c.userId === reveal.chosenUserId) : null;

  return (
    <ScrollView contentContainerStyle={styles.body} showsVerticalScrollIndicator={false}>
      <ThemedText type="title">{answered ? (reveal.correct ? 'You got it!' : 'Not this time') : 'Who captured this?'}</ThemedText>
      <ThemedText type="caption" themeColor="textSecondary">{`A mystery photo from ${game.circleName}`}</ThemedText>

      <View style={styles.card} testID="mystery-card">
        <Animated.View style={[StyleSheet.absoluteFill, styles.face, { backgroundColor: theme.backgroundElement }, front]} pointerEvents={answered ? 'none' : 'auto'}>
          <RetryImage postId={game.postId} variant="display" uri={uri} fit="contain" rounded label="Mystery photo" style={StyleSheet.absoluteFill} />
        </Animated.View>
        <Animated.View style={[StyleSheet.absoluteFill, styles.face, styles.backFace, { backgroundColor: theme.backgroundElement }, back]} pointerEvents={answered ? 'auto' : 'none'} accessibilityLiveRegion="polite">
          {reveal ? (
            <View style={styles.reveal} testID="mystery-reveal">
              {winner ? <Avatar name={winner.name} seed={winner.userId} size={88} /> : null}
              <ThemedText type="heading" style={styles.center}>{reveal.correctName ?? winner?.name ?? 'A friend'}</ThemedText>
              <ThemedText type="caption" themeColor="textSecondary" style={styles.center}>
                {reveal.correct ? 'took this one, and you knew.' : chosen ? `took this one. You guessed ${chosen.name}.` : 'took this one.'}
              </ThemedText>
              {reveal.caption ? <ThemedText type="body" style={styles.center}>{`“${reveal.caption}”`}</ThemedText> : null}
              {reveal.correct ? <Sparkles reduced={reduced} /> : null}
            </View>
          ) : null}
        </Animated.View>
      </View>

      {error ? <Banner kind="error" message={error} /> : null}

      {!answered ? (
        <View style={styles.choices} accessibilityRole="radiogroup">
          {game.choices.map((c) => (
            <PressableScale key={c.userId} accessibilityRole="button" accessibilityLabel={`Guess ${c.name}`} disabled={busy !== null} onPress={() => void pick(c.userId)}
              style={[styles.choice, { backgroundColor: theme.backgroundElement, borderColor: busy === c.userId ? theme.accent : theme.border, opacity: busy && busy !== c.userId ? 0.5 : 1 }]}>
              <Avatar name={c.name} seed={c.userId} size={44} />
              <ThemedText type="bodyStrong" numberOfLines={1} style={styles.choiceName}>{c.name}</ThemedText>
            </PressableScale>
          ))}
          <Button label="Skip for now" variant="ghost" onPress={onLeave} />
        </View>
      ) : (
        <View style={styles.choices}>
          {line ? <ThemedText type="caption" themeColor="textSecondary" style={styles.center} testID="mystery-stats">{line}</ThemedText> : null}
          <Button label="Done" onPress={onLeave} />
        </View>
      )}
    </ScrollView>
  );
}

const SPARKS = Array.from({ length: 10 }, (_, i) => ({ a: (i / 10) * Math.PI * 2, d: 54 + (i % 3) * 14 }));
/** A few quiet sparks around the avatar for a right answer. */
function Sparkles({ reduced }: { reduced: boolean }) {
  const p = useSharedValue(0);
  useEffect(() => {
    if (reduced) return;
    p.set(withTiming(1, { duration: 1400, easing: Easing.out(Easing.cubic) }));
  }, [reduced, p]);
  if (reduced) return null;
  return (
    <View pointerEvents="none" style={styles.sparks} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {SPARKS.map((s, i) => <Spark key={i} s={s} p={p} />)}
    </View>
  );
}
function Spark({ s, p }: { s: { a: number; d: number }; p: { value: number } }) {
  const theme = useTheme();
  const st = useAnimatedStyle(() => ({ opacity: Math.sin(p.value * Math.PI) * 0.9, transform: [{ translateX: Math.cos(s.a) * s.d * p.value }, { translateY: Math.sin(s.a) * s.d * p.value - 30 }, { scale: 1 - 0.4 * p.value }] }));
  return <Animated.View style={[styles.spark, { backgroundColor: theme.accent }, st]} />;
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  top: { paddingHorizontal: Spacing.two, paddingTop: Spacing.two },
  body: { padding: Spacing.three, gap: Spacing.three, paddingBottom: Spacing.six },
  card: { width: '100%', maxWidth: 420, alignSelf: 'center', aspectRatio: 0.78 },
  face: { borderRadius: Radius.lg, overflow: 'hidden', backfaceVisibility: 'hidden' },
  backFace: { alignItems: 'center', justifyContent: 'center' },
  reveal: { alignItems: 'center', gap: Spacing.two, padding: Spacing.four },
  center: { textAlign: 'center' },
  choices: { width: '100%', maxWidth: 420, alignSelf: 'center', gap: Spacing.two },
  choice: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three, padding: Spacing.two, borderRadius: Radius.md, borderWidth: 1, minHeight: 60 },
  choiceName: { flex: 1 },
  sparks: { position: 'absolute', top: '24%', left: '50%', width: 0, height: 0 },
  spark: { position: 'absolute', width: 7, height: 7, borderRadius: 7 },
});
