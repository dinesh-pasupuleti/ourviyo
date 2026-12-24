import { StatusBar } from 'expo-status-bar';
import { memo, useEffect, useMemo } from 'react';
import { Platform, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Animated, { cancelAnimation, Easing, useAnimatedStyle, useSharedValue, withRepeat, withTiming } from 'react-native-reanimated';

import { useReducedMotion } from '@/hooks/use-reduced-motion';

import { hash32 } from '../story/themes.ts';
import { baseColorFor, gradientFor, skyColorAt, splitRgba, type Env } from './environment.ts';
import { useScreenActive } from './use-active.ts';

const rnd = (seed: string) => (hash32(seed) % 10000) / 10000;
/** Where the greeting row ends, from the top of the safe area, until Home has measured it (one line of greeting). */
const HEADER_END = 144;
/** The sun and moon sit in the gap between the greeting row and the first card, this far below the row. */
const GAP_MID = 2;
/** The sun's glow: many faint, close-spaced rings (radius in sun radii, opacity) so no single edge shows. */
const GLOW: readonly (readonly [number, number])[] = [[3, 0.06], [2.6, 0.07], [2.2, 0.08], [1.8, 0.09], [1.45, 0.1]];

/**
 * The phone's own bars sit on top of the scene: the status bar icons must read on it (a dark night scene in light appearance needs light icons), and in the
 * installed web app the browser colours the strip above the page from the theme-color tags, so they follow the sky while Home is showing.
 */
function useSystemBars(env: Env, active: boolean) {
  const top = env.sky[0]![0];
  useEffect(() => {
    if (Platform.OS !== 'web' || !active || typeof document === 'undefined') return;
    const tags = [...document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')];
    const before = tags.map((m) => m.content);
    for (const m of tags) m.content = top;
    return () => tags.forEach((m, i) => { m.content = before[i]!; });
  }, [top, active]);
}

/** Peaks as [left as a share of the width, width as a share of the width, height as a share of the ridge band]. */
const FAR: readonly (readonly [number, number, number])[] = [[-0.14, 0.66, 1], [0.28, 0.5, 0.72], [0.58, 0.62, 0.96], [0.9, 0.4, 0.6]];
const NEAR: readonly (readonly [number, number, number])[] = [[-0.22, 0.72, 0.66], [0.22, 0.46, 0.9], [0.5, 0.7, 0.62], [0.82, 0.5, 0.8]];

/** One ridge: opaque triangles inside ONE translucent group, so where peaks overlap the colour does not double up. */
function Ridge({ color, w, band, peaks, hills }: { color: string; w: number; band: number; peaks: readonly (readonly [number, number, number])[]; hills: boolean }) {
  const { color: rgb, alpha } = splitRgba(color);
  return (
    <View needsOffscreenAlphaCompositing style={[styles.ridgeGroup, { height: band, opacity: alpha }]}>
      {peaks.map(([x, pw, ph], i) => hills
        ? <View key={i} style={{ position: 'absolute', bottom: -band * 0.55, left: x * w, width: pw * w, height: band * (0.55 + ph * 0.75), borderRadius: pw * w, backgroundColor: rgb }} />
        : <View key={i} style={{ position: 'absolute', bottom: 0, left: x * w, width: 0, height: 0, borderLeftWidth: (pw * w) / 2, borderRightWidth: (pw * w) / 2, borderBottomWidth: band * ph, borderLeftColor: 'transparent', borderRightColor: 'transparent', borderBottomColor: rgb }} />)}
    </View>
  );
}

/** Stars twinkle in three groups (three animated styles, not thirty), out of step with each other. */
function Stars({ n, t }: { n: number; t: { value: number } }) {
  const stars = useMemo(() => Array.from({ length: n }, (_, i) => ({ x: rnd(`hx${i}`) * 100, y: 2 + rnd(`hy${i}`) * 28, s: 1.5 + rnd(`hs${i}`) * 2.2, g: i % 3 })), [n]);
  const g0 = useAnimatedStyle(() => ({ opacity: 0.45 + 0.5 * Math.abs(Math.sin(t.value * Math.PI * 2)) }));
  const g1 = useAnimatedStyle(() => ({ opacity: 0.45 + 0.5 * Math.abs(Math.sin(t.value * Math.PI * 2 + 1.1)) }));
  const g2 = useAnimatedStyle(() => ({ opacity: 0.45 + 0.5 * Math.abs(Math.sin(t.value * Math.PI * 2 + 2.2)) }));
  return (
    <>
      {[g0, g1, g2].map((style, g) => (
        <Animated.View key={g} style={[StyleSheet.absoluteFill, style]}>
          {stars.filter((s) => s.g === g).map((s, i) => <View key={i} style={{ position: 'absolute', left: `${s.x}%`, top: `${s.y}%`, width: s.s, height: s.s, borderRadius: s.s, backgroundColor: '#FFF6E0' }} />)}
        </Animated.View>
      ))}
    </>
  );
}

function Cloud({ x, y, scale, color, t, phase }: { x: number; y: number | `${number}%`; scale: number; color: string; t: { value: number }; phase: number }) {
  const drift = useAnimatedStyle(() => ({ transform: [{ translateX: 14 * Math.sin(t.value * Math.PI * 2 + phase) }] }));
  const w = 118 * scale;
  const h = 30 * scale;
  return (
    <Animated.View testID="home-cloud" style={[{ position: 'absolute', left: `${x}%`, top: y, width: w, height: h * 1.7 }, drift]}>
      <View needsOffscreenAlphaCompositing style={{ flex: 1, opacity: splitRgba(color).alpha }}>
        <View style={{ position: 'absolute', bottom: 0, left: 0, width: w, height: h, borderRadius: h, backgroundColor: splitRgba(color).color }} />
        <View style={{ position: 'absolute', bottom: h * 0.45, left: w * 0.16, width: h * 1.25, height: h * 1.25, borderRadius: h, backgroundColor: splitRgba(color).color }} />
        <View style={{ position: 'absolute', bottom: h * 0.5, left: w * 0.42, width: h * 1.6, height: h * 1.6, borderRadius: h, backgroundColor: splitRgba(color).color }} />
      </View>
    </Animated.View>
  );
}

/**
 * The scene behind the whole Home screen, from the status bar to the bottom edge: one gradient sky (a single view painted with a CSS-style
 * gradient, no images), a sun or moon, clouds, stars and distant mountains drawn as plain shapes. Nothing here blurs or loads anything. One slow
 * shared value drives the subtle motion; it stops while the screen is hidden or when the person asked for reduced motion.
 */
export const HomeEnvironment = memo(function HomeEnvironment({ env, headerEnd = HEADER_END }: { env: Env; /** bottom of the greeting row in the scrolling content (the greeting can wrap to two lines) */ headerEnd?: number }) {
  const { width: w, height: h } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const reduced = useReducedMotion();
  const active = useScreenActive();
  useSystemBars(env, active);
  const t = useSharedValue(0);
  useEffect(() => {
    if (reduced || !active) {
      cancelAnimation(t);
      return;
    }
    t.set(withRepeat(withTiming(1, { duration: 12000, easing: Easing.linear }), -1));
    return () => cancelAnimation(t);
  }, [reduced, active, t]);
  const pulse = useAnimatedStyle(() => ({ transform: [{ scale: 1 + 0.04 * Math.sin(t.value * Math.PI * 2) }] }));
  const band = Math.max(110, h * 0.2);
  const sun = env.sun;
  const moonSky = skyColorAt(env, 20);
  return (
    <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={[StyleSheet.absoluteFill, styles.root, { backgroundColor: baseColorFor(env), backgroundImage: gradientFor(env) }]} testID="home-environment">
      {active ? <StatusBar style={env.onDark ? 'light' : 'dark'} /> : null}
      {env.stars > 0 ? <Stars n={env.stars} t={t} /> : null}
      {sun ? (
        <Animated.View style={[styles.orb, { left: sun.x * w - sun.r * 3, top: (sun.header ? insets.top + headerEnd + GAP_MID : sun.y * h) - sun.r * 3, width: sun.r * 6, height: sun.r * 6 }, pulse]}>
          {GLOW.map(([k, o]) => <View key={k} style={{ position: 'absolute', left: sun.r * (3 - k), top: sun.r * (3 - k), width: sun.r * 2 * k, height: sun.r * 2 * k, borderRadius: sun.r * k, backgroundColor: sun.glow, opacity: o }} />)}
          <View style={{ position: 'absolute', left: sun.r * 2, top: sun.r * 2, width: sun.r * 2, height: sun.r * 2, borderRadius: sun.r, backgroundColor: sun.color }} />
        </Animated.View>
      ) : null}
      {env.moon ? (
        <View style={[styles.orb, { left: w * 0.82 - 23, top: insets.top + headerEnd + GAP_MID - 23, width: 46, height: 46 }]}>
          <View style={[styles.fill, { borderRadius: 46, backgroundColor: '#F7EBCB' }]} />
          <View style={{ position: 'absolute', left: 14, top: -4, width: 42, height: 42, borderRadius: 42, backgroundColor: moonSky }} />
        </View>
      ) : null}
      {env.clouds ? (
        <>
          {/* the first two start where the greeting row ends, so they never touch the text, and slip behind the first card; the third is lower down */}
          <Cloud x={6} y={insets.top + headerEnd + 2} scale={0.62} color={env.clouds} t={t} phase={0} />
          <Cloud x={46} y={insets.top + headerEnd + 8} scale={0.5} color={env.clouds} t={t} phase={2.1} />
          <Cloud x={20} y="36%" scale={0.95} color={env.clouds} t={t} phase={4.0} />
        </>
      ) : null}
      {env.ridges.length > 0 ? (
        <View style={[styles.bottom, { height: band }]}>
          <Ridge color={env.ridges[0]!} w={w} band={band} peaks={FAR} hills={env.hills} />
          {env.ridges[1] ? <Ridge color={env.ridges[1]} w={w} band={band * 0.78} peaks={NEAR} hills={env.hills} /> : null}
        </View>
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  root: { overflow: 'hidden' },
  orb: { position: 'absolute' },
  fill: { ...StyleSheet.absoluteFill },
  bottom: { position: 'absolute', left: 0, right: 0, bottom: 0, overflow: 'hidden' },
  ridgeGroup: { position: 'absolute', left: 0, right: 0, bottom: 0, overflow: 'hidden' },
});
