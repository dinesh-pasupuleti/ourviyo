import { useMemo } from 'react';
import { Image as RNImage, StyleSheet, Text, View, useWindowDimensions, type ViewStyle } from 'react-native';
import Animated, { useAnimatedStyle, type SharedValue } from 'react-native-reanimated';

import { Fonts } from '@/constants/theme';

import { GRAIN_URI } from '../grain.ts';
import { span } from '../motion.ts';
import { hash32, type FontKey, type ThemeSpec } from '../themes.ts';

/** Deterministic pseudo-random in [0, 1) for decoration that must not move between renders. */
const rnd = (seed: string): number => (hash32(seed) % 10000) / 10000;
const wrap = (x: number, m: number): number => {
  'worklet';
  return ((x % m) + m) % m;
};

export const fontFamily = (k: FontKey): string | undefined => (Fonts as Record<string, string> | undefined)?.[k];

function Grain({ opacity }: { opacity: number }) {
  return <RNImage source={{ uri: GRAIN_URI }} resizeMode="repeat" style={[StyleSheet.absoluteFill, { opacity }]} accessible={false} />;
}

type Backdrop = { theme: ThemeSpec; elapsed: SharedValue<number>; reduced: boolean; width: number; height: number };

/** Everything behind the photos: ambient decoration that drifts with the story clock (so it pauses with the story and costs nothing when still). */
export function ThemeBackdrop({ theme, elapsed, reduced }: { theme: ThemeSpec; elapsed: SharedValue<number>; reduced: boolean }) {
  const { width, height } = useWindowDimensions();
  const p = { theme, elapsed, reduced, width, height };
  return (
    <View style={[StyleSheet.absoluteFill, { backgroundColor: theme.canvas }]} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {theme.key === 'scrapbook' ? <ScrapbookBackdrop {...p} /> : null}
      {theme.key === 'cinema' ? <CinemaBackdrop {...p} /> : null}
      {theme.key === 'dreamscape' ? <DreamBackdrop {...p} /> : null}
      {theme.key === 'retro' ? <RetroBackdrop {...p} /> : null}
      {theme.key === 'editorial' ? <EditorialBackdrop {...p} /> : null}
      {theme.key === 'universe' ? <UniverseBackdrop {...p} /> : null}
    </View>
  );
}

function ScrapbookBackdrop({ width, height, elapsed, reduced }: Backdrop) {
  const strips = useMemo(() => [
    { l: 0.06, t: 0.08, w: 120, rot: -14, c: 'rgba(231,185,138,0.16)' }, { l: 0.62, t: 0.16, w: 96, rot: 11, c: 'rgba(156,184,160,0.16)' },
    { l: 0.1, t: 0.78, w: 110, rot: 9, c: 'rgba(217,140,140,0.15)' }, { l: 0.66, t: 0.88, w: 130, rot: -8, c: 'rgba(231,185,138,0.14)' },
  ], []);
  const drift = useAnimatedStyle(() => ({ transform: [{ translateY: reduced ? 0 : Math.sin(elapsed.value / 2600) * 5 }] }));
  return (
    <>
      <Grain opacity={0.55} />
      <Animated.View style={[StyleSheet.absoluteFill, drift]}>
        {strips.map((s, i) => <View key={i} style={{ position: 'absolute', left: s.l * width, top: s.t * height, width: s.w, height: 26, backgroundColor: s.c, transform: [{ rotate: `${s.rot}deg` }] }} />)}
      </Animated.View>
    </>
  );
}

function CinemaBackdrop({ width, height, elapsed, reduced }: Backdrop) {
  const holes = Math.ceil(width / 20);
  const flicker = useAnimatedStyle(() => ({ opacity: reduced ? 0 : 0.035 * ((Math.floor(elapsed.value / 70) * 7) % 5) / 4 }));
  const bar = Math.max(26, Math.round(height * 0.045));
  const row = (top: boolean) => (
    <View style={[styles.bar, { height: bar }, top ? { top: 0 } : { bottom: 0 }]}>
      <View style={styles.holes}>{Array.from({ length: holes }, (_, i) => <View key={i} style={styles.hole} />)}</View>
    </View>
  );
  return (
    <>
      {row(true)}
      {row(false)}
      <View style={[styles.edge, { left: 6 }]} />
      <View style={[styles.edge, { right: 6 }]} />
      <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: '#fff' }, flicker]} />
    </>
  );
}

function DreamBackdrop({ theme, width, height, elapsed, reduced }: Backdrop) {
  const layers = useMemo(() => [0, 1, 2].map((l) => Array.from({ length: 6 }, (_, i) => ({ x: rnd(`dx${l}${i}`) * width, off: rnd(`do${l}${i}`) * (height + 60), s: 3 + l * 2 + rnd(`ds${l}${i}`) * 3, a: 0.35 + rnd(`da${l}${i}`) * 0.5 }))), [width, height]);
  const speeds = [0.012, 0.02, 0.032];
  const l0 = useAnimatedStyle(() => ({ transform: [{ translateY: reduced ? 0 : -wrap(elapsed.value * speeds[0]!, height + 60) }] }));
  const l1 = useAnimatedStyle(() => ({ transform: [{ translateY: reduced ? 0 : -wrap(elapsed.value * speeds[1]!, height + 60) }] }));
  const l2 = useAnimatedStyle(() => ({ transform: [{ translateY: reduced ? 0 : -wrap(elapsed.value * speeds[2]!, height + 60) }] }));
  const glow1 = useAnimatedStyle(() => ({ transform: [{ translateX: reduced ? 0 : Math.sin(elapsed.value / 3800) * 26 }, { translateY: reduced ? 0 : Math.cos(elapsed.value / 4600) * 20 }] }));
  const styleOf = [l0, l1, l2];
  return (
    <>
      <Animated.View style={[{ position: 'absolute', left: -width * 0.2, top: height * 0.05, width: width * 1.1, height: width * 1.1, borderRadius: width, backgroundColor: 'rgba(124,98,255,0.13)' }, glow1]} />
      <View style={{ position: 'absolute', right: -width * 0.3, bottom: height * 0.02, width: width * 0.9, height: width * 0.9, borderRadius: width, backgroundColor: 'rgba(255,138,216,0.08)' }} />
      {layers.map((dots, l) => (
        <Animated.View key={l} style={[StyleSheet.absoluteFill, styleOf[l]]}>
          {dots.map((d, i) => (
            <View key={i} style={{ position: 'absolute', left: d.x, top: d.off + height * 0.0, width: d.s, height: d.s, borderRadius: d.s, backgroundColor: `rgba(255,255,255,${d.a})`, boxShadow: `0 0 ${Math.round(d.s * 2.4)}px ${Math.round(d.s * 0.6)}px ${theme.frame.glow ?? '#fff'}55` }} />
          ))}
        </Animated.View>
      ))}
    </>
  );
}

function RetroBackdrop({ width }: Backdrop) {
  return (
    <>
      <View style={{ position: 'absolute', right: -width * 0.25, top: -width * 0.2, width: width * 0.9, height: width * 0.9, borderRadius: width, backgroundColor: 'rgba(255,154,60,0.10)' }} />
      <View style={{ position: 'absolute', right: -width * 0.1, top: -width * 0.05, width: width * 0.5, height: width * 0.5, borderRadius: width, backgroundColor: 'rgba(255,213,138,0.07)' }} />
      <Grain opacity={1} />
      <View style={[StyleSheet.absoluteFill, { borderWidth: 26, borderColor: 'rgba(0,0,0,0.20)', borderRadius: 44 }]} />
      <View style={[StyleSheet.absoluteFill, { borderWidth: 12, borderColor: 'rgba(0,0,0,0.18)', borderRadius: 30 }]} />
    </>
  );
}

function EditorialBackdrop({ width, height }: Backdrop) {
  const side = Math.round(width * 0.05);
  return (
    <>
      <View style={[styles.rule, { top: Math.round(height * 0.085), left: side, right: side }]} />
      <View style={[styles.rule, { top: Math.round(height * 0.94), left: side, right: side }]} />
      <View style={[styles.vrule, { left: side }]} />
      <View style={[styles.vrule, { right: side }]} />
    </>
  );
}

function UniverseBackdrop({ width, height, elapsed, reduced }: Backdrop) {
  const size = Math.max(width, height) * 1.5;
  const layers = useMemo(() => [0, 1].map((l) => Array.from({ length: 22 }, (_, i) => ({ x: rnd(`ux${l}${i}`) * size, y: rnd(`uy${l}${i}`) * size, s: l === 0 ? 1 + rnd(`us${l}${i}`) * 1.4 : 1.6 + rnd(`us${l}${i}`) * 1.8, a: 0.3 + rnd(`ua${l}${i}`) * 0.6 }))), [size]);
  const a = useAnimatedStyle(() => ({ transform: [{ rotate: `${reduced ? 0 : elapsed.value / 1000 * 0.7}deg` }] }));
  const b = useAnimatedStyle(() => ({ transform: [{ rotate: `${reduced ? 0 : -elapsed.value / 1000 * 1.3}deg` }] }));
  const st = [a, b];
  return (
    <>
      <View style={{ position: 'absolute', left: -width * 0.3, top: height * 0.1, width: width * 1.2, height: width * 1.2, borderRadius: width, backgroundColor: 'rgba(61,90,254,0.10)' }} />
      <View style={{ position: 'absolute', right: -width * 0.4, bottom: height * 0.05, width: width * 1.1, height: width * 1.1, borderRadius: width, backgroundColor: 'rgba(176,77,255,0.08)' }} />
      {layers.map((dots, l) => (
        <Animated.View key={l} style={[{ position: 'absolute', left: (width - size) / 2, top: (height - size) / 2, width: size, height: size }, st[l]]}>
          {dots.map((d, i) => <View key={i} style={{ position: 'absolute', left: d.x, top: d.y, width: d.s, height: d.s, borderRadius: d.s, backgroundColor: `rgba(220,232,255,${d.a})` }} />)}
        </Animated.View>
      ))}
    </>
  );
}

/** What sits on a photo frame: tape, film edges, an index mark. `tau` is the clock time since the scene began, `delay` the photo's own entry delay. */
export function FrameChrome({ theme, w, h, idx, elapsed, startMs, delay, reduced }: { theme: ThemeSpec; w: number; h: number; idx: number; elapsed: SharedValue<number>; startMs: number; delay: number; reduced: boolean }) {
  const show = useAnimatedStyle(() => ({ opacity: reduced ? 1 : span(elapsed.value - startMs, delay + 260, delay + 520) }));
  if (theme.key === 'scrapbook' && w >= 70) {
    const tw = Math.min(46, w * 0.34);
    const tape = { position: 'absolute', top: -6, width: tw, height: 15, backgroundColor: 'rgba(236,222,176,0.82)', borderColor: 'rgba(160,140,90,0.35)', borderWidth: StyleSheet.hairlineWidth } as const;
    return (
      <Animated.View style={[StyleSheet.absoluteFill, show]} pointerEvents="none">
        <View style={[tape, { left: -tw * 0.28, transform: [{ rotate: '-34deg' }] }]} />
        <View style={[tape, { right: -tw * 0.28, transform: [{ rotate: '32deg' }] }]} />
      </Animated.View>
    );
  }
  if (theme.key === 'cinema' && w >= 90 && h >= 120) {
    const n = Math.max(3, Math.floor(h / 15));
    const strip = (side: 'left' | 'right') => (
      <View style={[styles.sprocketStrip, side === 'left' ? { left: 0 } : { right: 0 }]}>
        {Array.from({ length: n }, (_, i) => <View key={i} style={styles.sprocket} />)}
      </View>
    );
    return <View style={StyleSheet.absoluteFill} pointerEvents="none">{strip('left')}{strip('right')}</View>;
  }
  if (theme.key === 'editorial' && w >= 110 && h >= 140) {
    return (
      <Animated.View style={[styles.index, show]} pointerEvents="none">
        <Text style={styles.indexText} accessibilityElementsHidden importantForAccessibility="no">{String(idx + 1).padStart(2, '0')}</Text>
      </Animated.View>
    );
  }
  return null;
}

/** Container style of a frame (padding, paper, border, glow, shadow) for a box of w by h. */
export function frameBox(theme: ThemeSpec, pad: number, bottom: number): ViewStyle {
  const f = theme.frame;
  const shadow = theme.key === 'scrapbook' || theme.key === 'retro' ? '0 6px 14px rgba(0,0,0,0.45)' : f.glow ? `0 0 22px 2px ${f.glow}55` : undefined;
  return {
    backgroundColor: f.bg, borderRadius: f.radius, borderWidth: f.borderWidth, borderColor: f.borderColor, paddingTop: pad, paddingHorizontal: pad, paddingBottom: bottom,
    boxShadow: shadow, overflow: f.glow ? 'visible' : 'hidden',
  };
}

const styles = StyleSheet.create({
  bar: { position: 'absolute', left: 0, right: 0, backgroundColor: '#000', justifyContent: 'center' },
  holes: { flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: 8 },
  hole: { width: 9, height: 6, borderRadius: 1.5, backgroundColor: 'rgba(255,255,255,0.16)' },
  edge: { position: 'absolute', top: 0, bottom: 0, width: StyleSheet.hairlineWidth, backgroundColor: 'rgba(255,255,255,0.10)' },
  rule: { position: 'absolute', height: StyleSheet.hairlineWidth * 2, backgroundColor: 'rgba(240,232,216,0.28)' },
  vrule: { position: 'absolute', top: '8.5%', bottom: '6%', width: StyleSheet.hairlineWidth, backgroundColor: 'rgba(240,232,216,0.10)' },
  sprocketStrip: { position: 'absolute', top: 0, bottom: 0, width: 9, backgroundColor: 'rgba(0,0,0,0.72)', justifyContent: 'space-evenly', alignItems: 'center' },
  sprocket: { width: 4, height: 6, borderRadius: 1, backgroundColor: 'rgba(255,255,255,0.45)' },
  index: { position: 'absolute', left: 6, top: 4 },
  indexText: { color: 'rgba(255,255,255,0.9)', fontSize: 11, letterSpacing: 2, fontWeight: '600', textShadowColor: 'rgba(0,0,0,0.7)', textShadowRadius: 3 },
});
