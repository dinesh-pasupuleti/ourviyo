import { useEffect, useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { cancelAnimation, Easing, useAnimatedStyle, useSharedValue, withRepeat, withTiming } from 'react-native-reanimated';

import { Colors } from '@/constants/theme';
import { useReducedMotion } from '@/hooks/use-reduced-motion';
import { useTheme } from '@/hooks/use-theme';

import { hash32 } from '../story/themes.ts';
import type { Period } from './period.ts';
import { useScreenActive } from './use-active.ts';

type Sky = { stops: [string, string, string]; ridge: string; ridge2: string };
// light mode: soft, sunlit skies that melt into the cream page; dark mode: the same skies at night-time depth, melting into the dark page
const LIGHT: Record<Period, Sky> = {
  morning: { stops: ['#F6B98A', '#FBDDBD', '#FBF6EF'], ridge: 'rgba(180,90,60,0.22)', ridge2: 'rgba(150,70,60,0.16)' },
  afternoon: { stops: ['#F7D58F', '#FBE8C3', '#FBF6EF'], ridge: 'rgba(190,130,50,0.20)', ridge2: 'rgba(160,100,40,0.14)' },
  evening: { stops: ['#E48A72', '#F3B895', '#FBF1E4'], ridge: 'rgba(120,50,70,0.28)', ridge2: 'rgba(90,40,70,0.20)' },
  night: { stops: ['#2D3163', '#5E5683', '#F1E6EA'], ridge: 'rgba(20,20,50,0.40)', ridge2: 'rgba(30,25,60,0.30)' },
};
const DARK: Record<Period, Sky> = {
  morning: { stops: ['#8C5237', '#4A2E22', '#17120F'], ridge: 'rgba(20,10,5,0.45)', ridge2: 'rgba(20,10,5,0.30)' },
  afternoon: { stops: ['#7A5C2A', '#43321C', '#17120F'], ridge: 'rgba(20,10,5,0.45)', ridge2: 'rgba(20,10,5,0.30)' },
  evening: { stops: ['#8E3E4E', '#4D2638', '#17120F'], ridge: 'rgba(15,5,15,0.50)', ridge2: 'rgba(15,5,15,0.35)' },
  night: { stops: ['#0F1536', '#1E2350', '#17120F'], ridge: 'rgba(5,5,20,0.55)', ridge2: 'rgba(5,5,20,0.40)' },
};

/** Text colour that reads on the sky: ink on the pale daytime skies, light on the deep ones. */
export function skyTextColor(period: Period, dark: boolean): { text: string; secondary: string } {
  if (dark || period === 'night') return { text: '#FFF3E6', secondary: '#FFF3E6' };
  return { text: Colors.light.text, secondary: 'rgba(42,33,28,0.78)' };
}

const mix = (a: string, b: string, t: number): string => {
  const ch = (h: string, i: number) => parseInt(h.slice(i, i + 2), 16);
  return `#${[1, 3, 5].map((i) => Math.round(ch(a, i) + (ch(b, i) - ch(a, i)) * t).toString(16).padStart(2, '0')).join('')}`;
};
const rnd = (seed: string) => (hash32(seed) % 10000) / 10000;

function Star({ x, y, s, phase, t }: { x: number; y: number; s: number; phase: number; t: { value: number } }) {
  const st = useAnimatedStyle(() => ({ opacity: 0.35 + 0.55 * Math.abs(Math.sin(t.value * Math.PI * 2 + phase)) }));
  return <Animated.View style={[{ position: 'absolute', left: `${x}%`, top: `${y}%`, width: s, height: s, borderRadius: s, backgroundColor: '#FFF6E0' }, st]} />;
}

/** The sky behind the greeting: sunrise, warm daylight, sunset or a starry night, in the viewer's own local time. One slow shared value drives it; it stops when the screen is hidden. */
export function HomeAtmosphere({ period, height = 230, hideSun = false }: { period: Period; height?: number; hideSun?: boolean }) {
  const theme = useTheme();
  const reduced = useReducedMotion();
  const active = useScreenActive();
  const dark = theme.background === Colors.dark.background;
  const sky = (dark ? DARK : LIGHT)[period];
  const t = useSharedValue(0);
  useEffect(() => {
    if (reduced || !active) {
      cancelAnimation(t);
      return;
    }
    t.set(withRepeat(withTiming(1, { duration: 9000, easing: Easing.linear }), -1));
    return () => cancelAnimation(t);
  }, [reduced, active, t]);
  const bands = 18;
  const colors = useMemo(() => Array.from({ length: bands }, (_, i) => { const u = i / (bands - 1); return u < 0.55 ? mix(sky.stops[0], sky.stops[1], u / 0.55) : mix(sky.stops[1], sky.stops[2], (u - 0.55) / 0.45); }), [sky]);
  const stars = useMemo(() => Array.from({ length: 16 }, (_, i) => ({ x: rnd(`sx${i}`) < 0.5 ? 4 + rnd(`sy${i}`) * 30 : 50 + rnd(`sx${i}`) * 44, y: 3 + rnd(`sy${i}`) * 22, s: 1.5 + rnd(`ss${i}`) * 2, phase: rnd(`sp${i}`) * 6.28 })), []);
  const sunPos = period === 'morning' ? { right: '16%' as const, top: height * 0.5 } : period === 'afternoon' ? { right: '20%' as const, top: height * 0.1 } : period === 'evening' ? { right: '14%' as const, top: height * 0.5 } : { right: '14%' as const, top: height * 0.12 };
  const glow = useAnimatedStyle(() => ({ transform: [{ scale: 1 + 0.06 * Math.sin(t.value * Math.PI * 2) }], opacity: 0.85 + 0.15 * Math.sin(t.value * Math.PI * 2) }));
  const night = period === 'night';
  const sunColor = period === 'evening' ? '#FF9A62' : period === 'afternoon' ? '#FFE08A' : '#FFC27A';
  return (
    <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={[styles.wrap, { height }]}>
      {colors.map((c, i) => <View key={i} style={{ flex: 1, backgroundColor: c }} />)}
      {night ? stars.map((s, i) => <Star key={i} {...s} t={t} />) : null}
      {hideSun ? null : <Animated.View style={[styles.sun, sunPos, glow, night ? { backgroundColor: '#F7EBCB', boxShadow: '0 0 28px 10px rgba(247,235,203,0.35)' } : { backgroundColor: sunColor, boxShadow: `0 0 46px 22px ${sunColor}66` }]}>
        {night ? <View style={[styles.bite, { backgroundColor: sky.stops[0] }]} /> : null}
      </Animated.View>}
      <View style={[styles.ridge, { borderBottomColor: sky.ridge, left: '-18%', borderLeftWidth: 190, borderRightWidth: 190, borderBottomWidth: 78 }]} />
      <View style={[styles.ridge, { borderBottomColor: sky.ridge2, left: '34%', borderLeftWidth: 210, borderRightWidth: 210, borderBottomWidth: 62 }]} />
      <View style={[styles.fade, { backgroundColor: theme.background }]} />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { position: 'absolute', top: 0, left: 0, right: 0, overflow: 'hidden' },
  sun: { position: 'absolute', width: 40, height: 40, borderRadius: 40, overflow: 'hidden' },
  bite: { position: 'absolute', width: 36, height: 36, borderRadius: 36, left: 12, top: -4 },
  ridge: { position: 'absolute', bottom: 0, width: 0, height: 0, borderLeftColor: 'transparent', borderRightColor: 'transparent' },
  fade: { position: 'absolute', left: 0, right: 0, bottom: 0, height: 1, opacity: 0 },
});
