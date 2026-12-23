import { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { LogoMark } from '@/components/ui/logo';
import { StoryPalette } from '@/constants/palette';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

import { fetchMystery, skipMystery } from '../api.ts';
import { statsLine, type MysteryGame, type MysteryStats } from '../model.ts';
import { MysteryGameView } from './mystery-game';

/** Longest the playback waits for the question: if it has not arrived by then, the memories simply start. */
const WAIT_MS = 4000;

/**
 * The step between the unwrap and the playback. Asks the server for today's question for THIS memory; when there is none (no eligible photo, already
 * answered or skipped on any device, a failure, a slow answer) it ends at once and the playback starts. Skip records the skip and ends at once.
 */
export function MysteryGate({ circleId, storyId, onDone }: { circleId: string; storyId: string; onDone: () => void }) {
  const theme = useTheme();
  const [game, setGame] = useState<MysteryGame | null>(null);
  const [stats, setStats] = useState<MysteryStats | null>(null);
  const finished = useRef(false);
  const finish = useCallback(() => {
    if (finished.current) return;
    finished.current = true;
    onDone();
  }, [onDone]);

  useEffect(() => {
    let live = true;
    const timer = setTimeout(finish, WAIT_MS);
    void fetchMystery(circleId).then((r) => {
      if (!live) return;
      const g = r.ok ? r.value.games.find((x) => x.circleId === circleId && x.storyId === storyId && x.state === 'open') : undefined;
      if (!r.ok || !g) {
        finish();
        return;
      }
      clearTimeout(timer);
      setStats(r.value.stats);
      setGame(g);
    });
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [circleId, storyId, finish]);

  const skip = useCallback(() => {
    void skipMystery(circleId, storyId);
    finish();
  }, [circleId, storyId, finish]);
  const answered = useCallback(() => {
    void fetchMystery(circleId).then((r) => {
      if (r.ok) setStats(r.value.stats);
    });
  }, [circleId]);

  if (!game) {
    return (
      <SafeAreaView style={[styles.fill, styles.center, { backgroundColor: StoryPalette.storyCanvas }]}>
        <LogoMark size={48} scheme="dark" />
      </SafeAreaView>
    );
  }
  return (
    <SafeAreaView style={[styles.fill, { backgroundColor: theme.background }]}>
      <View style={styles.fill}>
        <MysteryGameView game={game} line={stats ? statsLine(stats) : null} onAnswered={answered} onSkip={skip} onContinue={finish} />
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  center: { alignItems: 'center', justifyContent: 'center', gap: Spacing.three },
});
