import { useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import Animated, { cancelAnimation, Easing, runOnJS, useAnimatedStyle, useSharedValue, withRepeat, withSequence, withTiming } from 'react-native-reanimated';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Button } from '@/components/ui/button';
import { LogoMark } from '@/components/ui/logo';
import { Spacing, StoryPalette } from '@/constants/theme';
import { successFeedback, tapFeedback } from '@/lib/haptics';

import { easeInOutCubic, easeOutCubic, span } from '../motion.ts';
import { hash32 } from '../themes.ts';
import { StoryText } from './story-parts';

const OPEN_MS = 2300;
const GOLD = '#E8C27A';
const PARTICLES = 24;
const CONFETTI = 18;
const CONFETTI_COLORS = ['#E8C27A', '#F2E3C0', '#D98C8C', '#9CB8A0', '#B7A6F2'];
const r = (seed: string): number => (hash32(seed) % 10000) / 10000;

type Props = { circleName: string; dateLine: string; photoCount: number; reduced: boolean; onDone: () => void };

/** "Unwrap your memories": a sealed envelope that opens in glow, confetti and rising photos, then hands over to the playback. Skippable. */
export function UnwrapGift({ circleName, dateLine, photoCount, reduced, onDone }: Props) {
  const p = useSharedValue(0);          // 0 closed .. 1 opened (the story of the animation)
  const idle = useSharedValue(0);       // slow breathing while it waits
  const [opening, setOpening] = useState(false);
  const exit = useSharedValue(1);

  useEffect(() => {
    if (reduced) return;
    idle.set(withRepeat(withSequence(withTiming(1, { duration: 1700, easing: Easing.inOut(Easing.sin) }), withTiming(0, { duration: 1700, easing: Easing.inOut(Easing.sin) })), -1));
    return () => cancelAnimation(idle);
  }, [reduced, idle]);

  const finish = () => onDone();
  const open = () => {
    if (opening) return;
    setOpening(true);
    tapFeedback();
    if (reduced) {
      exit.set(withTiming(0, { duration: 260 }, (done) => { if (done) runOnJS(finish)(); }));
      return;
    }
    p.set(withTiming(1, { duration: OPEN_MS, easing: Easing.linear }, (done) => { if (done) runOnJS(finish)(); }));
    setTimeout(successFeedback, 700);
  };
  const skip = () => {
    cancelAnimation(p);
    exit.set(withTiming(0, { duration: reduced ? 120 : 200 }, (done) => { if (done) runOnJS(finish)(); }));
  };

  const root = useAnimatedStyle(() => ({ opacity: Math.min(exit.value, reduced ? 1 : 1 - span(p.value, 0.86, 1)) }));
  const box = useAnimatedStyle(() => {
    const t = p.value;
    const breathe = reduced ? 0 : idle.value * 0.025;
    return { transform: [{ scale: 1 + breathe + 0.04 * Math.sin(Math.min(1, t / 0.2) * Math.PI) - 0.06 * span(t, 0.7, 1) }, { translateY: -14 * easeOutCubic(span(t, 0.1, 0.5)) }] };
  });
  const flap = useAnimatedStyle(() => ({ opacity: 1 - span(p.value, 0.2, 0.3), transform: [{ perspective: 700 }, { rotateX: `${-176 * easeInOutCubic(span(p.value, 0.05, 0.38))}deg` }] }));
  const seal = useAnimatedStyle(() => ({ opacity: 1 - span(p.value, 0, 0.14), transform: [{ scale: 1 + 0.5 * span(p.value, 0, 0.14) }] }));
  const glow = useAnimatedStyle(() => {
    const t = p.value;
    const base = reduced ? 0.25 : 0.22 + 0.16 * idle.value;
    return { opacity: Math.min(1, base + 0.75 * span(t, 0.1, 0.4)) * (1 - span(t, 0.7, 0.95)), transform: [{ scale: 0.9 + 1.7 * easeOutCubic(span(t, 0.08, 0.7)) }] };
  });
  const prompt = useAnimatedStyle(() => ({ opacity: 1 - span(p.value, 0, 0.08) }));

  const particles = useMemo(() => Array.from({ length: PARTICLES }, (_, i) => ({ a: r(`pa${i}`) * Math.PI * 2, d: 90 + r(`pd${i}`) * 170, s: 3 + r(`ps${i}`) * 4, t0: 0.12 + r(`pt${i}`) * 0.18 })), []);
  const confetti = useMemo(() => Array.from({ length: CONFETTI }, (_, i) => ({ x: (r(`cx${i}`) - 0.5) * 260, up: 120 + r(`cu${i}`) * 130, fall: 150 + r(`cf${i}`) * 140, rot: (r(`cr${i}`) - 0.5) * 720, c: CONFETTI_COLORS[i % CONFETTI_COLORS.length]!, w: 5 + r(`cw${i}`) * 4, t0: 0.18 + r(`ct${i}`) * 0.16 })), []);
  const cards = useMemo(() => [{ x: -78, rot: -12, t0: 0.24 }, { x: 0, rot: 3, t0: 0.3 }, { x: 78, rot: 11, t0: 0.27 }], []);

  return (
    <Animated.View style={[StyleSheet.absoluteFill, styles.root, root]}>
      <SafeAreaView style={styles.fill}>
        <View style={styles.top}>
          <StoryText type="caption" secondary numberOfLines={1}>{`${dateLine}`}</StoryText>
          <Button label="Skip" variant="ghost" onPress={skip} accessibilityLabel="Skip the unwrap and watch the memories" />
        </View>
        <Pressable style={styles.center} onPress={open} accessibilityRole="button" accessibilityLabel={`Unwrap your memories from ${circleName}`} accessibilityHint="Opens the memories and starts playback">
          <View style={styles.stageBox} pointerEvents="none">
            <Animated.View style={[styles.glow, glow]} />
            {!reduced && opening ? particles.map((q, i) => <Particle key={`p${i}`} q={q} p={p} />) : null}
            {!reduced && opening ? cards.map((c, i) => <FloatCard key={`c${i}`} c={c} p={p} />) : null}
            <Animated.View style={[styles.envelope, box]}>
              <View style={styles.body}>
                <View style={styles.bodyFoldL} />
                <View style={styles.bodyFoldR} />
              </View>
              <Animated.View style={[styles.flap, flap]} />
              <Animated.View style={[styles.seal, seal]}><LogoMark size={22} scheme="dark" /></Animated.View>
            </Animated.View>
            {!reduced && opening ? confetti.map((c, i) => <Confetti key={`f${i}`} c={c} p={p} />) : null}
          </View>
          <Animated.View style={[styles.copy, prompt]}>
            <StoryText type="title" accessibilityRole="header">Your memories are ready</StoryText>
            <StoryText type="caption" secondary>{`${photoCount} photo${photoCount === 1 ? '' : 's'} from ${circleName}`}</StoryText>
            <StoryText type="caption" style={styles.hint}>Tap to unwrap</StoryText>
          </Animated.View>
        </Pressable>
      </SafeAreaView>
    </Animated.View>
  );
}

function Particle({ q, p }: { q: { a: number; d: number; s: number; t0: number }; p: { value: number } }) {
  const st = useAnimatedStyle(() => {
    const e = easeOutCubic(span(p.value, q.t0, q.t0 + 0.5));
    return { opacity: Math.sin(Math.min(1, span(p.value, q.t0, q.t0 + 0.55)) * Math.PI) * 0.9, transform: [{ translateX: Math.cos(q.a) * q.d * e }, { translateY: Math.sin(q.a) * q.d * e - 30 }, { scale: 1 - 0.5 * e }] };
  });
  return <Animated.View style={[styles.particle, { width: q.s, height: q.s, borderRadius: q.s }, st]} />;
}
function Confetti({ c, p }: { c: { x: number; up: number; fall: number; rot: number; c: string; w: number; t0: number }; p: { value: number } }) {
  const st = useAnimatedStyle(() => {
    const t = span(p.value, c.t0, c.t0 + 0.6);
    const y = -c.up * easeOutCubic(Math.min(1, t * 2)) + c.fall * Math.max(0, t - 0.4) * Math.max(0, t - 0.4) * 2.7;
    return { opacity: Math.sin(t * Math.PI) * 0.85, transform: [{ translateX: c.x * easeOutCubic(t) }, { translateY: y }, { rotate: `${c.rot * t}deg` }] };
  });
  return <Animated.View style={[styles.confetti, { width: c.w, height: c.w * 1.7, backgroundColor: c.c }, st]} />;
}
function FloatCard({ c, p }: { c: { x: number; rot: number; t0: number }; p: { value: number } }) {
  const st = useAnimatedStyle(() => {
    const t = span(p.value, c.t0, c.t0 + 0.5);
    const e = easeOutCubic(t);
    return { opacity: Math.sin(Math.min(1, t) * Math.PI * 0.9 + 0.2) * (1 - span(p.value, 0.75, 0.9)), transform: [{ translateX: c.x * e }, { translateY: -40 - 170 * e }, { rotate: `${c.rot * e}deg` }, { scale: 0.5 + 0.55 * e }] };
  });
  return <Animated.View style={[styles.floatCard, st]}><View style={styles.floatPhoto} /></Animated.View>;
}

const styles = StyleSheet.create({
  root: { backgroundColor: StoryPalette.storyCanvas },
  fill: { flex: 1 },
  top: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: Spacing.three, paddingTop: Spacing.two },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: Spacing.five },
  stageBox: { width: 260, height: 220, alignItems: 'center', justifyContent: 'center' },
  glow: { position: 'absolute', width: 200, height: 200, borderRadius: 200, backgroundColor: 'rgba(232,194,122,0.30)', boxShadow: '0 0 90px 50px rgba(232,194,122,0.28)' },
  envelope: { width: 188, height: 128, alignItems: 'center' },
  body: { position: 'absolute', left: 0, right: 0, bottom: 0, top: 0, borderRadius: 10, backgroundColor: '#F1E6CF', borderWidth: 1, borderColor: 'rgba(232,194,122,0.7)', overflow: 'hidden', boxShadow: '0 14px 30px rgba(0,0,0,0.5)' },
  bodyFoldL: { position: 'absolute', left: -38, bottom: -34, width: 128, height: 128, backgroundColor: 'rgba(0,0,0,0.045)', transform: [{ rotate: '45deg' }] },
  bodyFoldR: { position: 'absolute', right: -38, bottom: -34, width: 128, height: 128, backgroundColor: 'rgba(0,0,0,0.045)', transform: [{ rotate: '45deg' }] },
  flap: { position: 'absolute', top: 0, left: 0, width: 0, height: 0, borderLeftWidth: 94, borderRightWidth: 94, borderTopWidth: 78, borderLeftColor: 'transparent', borderRightColor: 'transparent', borderTopColor: '#E6D6B4', transformOrigin: '50% 0%' },
  seal: { position: 'absolute', top: 44, width: 40, height: 40, borderRadius: 40, backgroundColor: GOLD, alignItems: 'center', justifyContent: 'center' },
  particle: { position: 'absolute', backgroundColor: '#FFF3D6', boxShadow: '0 0 8px 2px rgba(255,220,150,0.8)' },
  confetti: { position: 'absolute', borderRadius: 1.5 },
  floatCard: { position: 'absolute', width: 54, height: 70, padding: 4, borderRadius: 3, backgroundColor: '#F6F0E4', boxShadow: '0 6px 14px rgba(0,0,0,0.4)' },
  floatPhoto: { flex: 1, backgroundColor: 'rgba(120,150,190,0.55)' },
  copy: { alignItems: 'center', gap: Spacing.one, paddingHorizontal: Spacing.four },
  hint: { color: GOLD, letterSpacing: 1.5 },
});
