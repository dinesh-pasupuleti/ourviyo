import { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { cancelAnimation, Easing, useAnimatedStyle, useSharedValue, withRepeat, withSequence, withTiming, type SharedValue } from 'react-native-reanimated';

import { Motion } from '@/constants/theme';
import { useReducedMotion } from '@/hooks/use-reduced-motion';

import { useForeground } from './foreground.ts';

const GOLD = '#FFC27A';
const RAY_ANGLES = [-75, -50, -25, 0, 25, 50, 75] as const;

/**
 * The Ourviyo sun rising over a horizon. Plain views and one Reanimated value, no images. Alone it rises once and then breathes softly;
 * pass `rise` (0 to 1) to drive it by hand, as the pull-to-refresh does. With reduced motion it simply stands there; it stops when the app is in the background.
 */
export function RisingSun({ size = 120, rise: external, riseMs = 900 }: { size?: number; rise?: SharedValue<number>; riseMs?: number }) {
  const reduced = useReducedMotion();
  const foreground = useForeground();
  const own = useSharedValue(external || reduced ? 1 : 0);
  const pulse = useSharedValue(0);
  const rise = external ?? own;
  useEffect(() => {
    if (external) return;
    if (reduced) {
      own.set(1);
      return;
    }
    own.set(withTiming(1, { duration: riseMs, easing: Easing.out(Easing.cubic) }));
  }, [external, reduced, own, riseMs]);
  useEffect(() => {
    if (reduced || !foreground) {
      cancelAnimation(pulse);
      pulse.set(0);
      return;
    }
    pulse.set(withRepeat(withSequence(withTiming(1, { duration: 1400, easing: Easing.inOut(Easing.sin) }), withTiming(0, { duration: 1400, easing: Easing.inOut(Easing.sin) })), -1));
    return () => cancelAnimation(pulse);
  }, [reduced, foreground, pulse]);

  const R = size * 0.2;
  const horizon = size * 0.5;
  const cy = horizon - R * 0.25;
  const travel = R * 1.25 + 8;
  const W = size * 1.8;            // room around the sun so its glow is not cut off at the sides or the top
  const pad = size * 0.4;
  const group = useAnimatedStyle(() => ({ transform: [{ translateY: (1 - rise.value) * travel }] }));
  const glow = useAnimatedStyle(() => ({ transform: [{ scale: 1 + 0.05 * pulse.value }], opacity: 0.9 + 0.1 * pulse.value }));
  const rays = useAnimatedStyle(() => ({ opacity: Math.max(0, (rise.value - 0.45) / 0.55) * (0.55 + 0.45 * pulse.value) }));
  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ width: W, height: pad + horizon + 3, overflow: 'hidden' }}>
      <Animated.View style={[{ position: 'absolute', left: W / 2, top: pad + cy, width: 0, height: 0 }, group]}>
        <Animated.View style={[StyleSheet.absoluteFill, rays]}>
          {RAY_ANGLES.map((a) => (
            <View key={a} style={{ position: 'absolute', left: 0, top: 0, width: 0, height: 0, transform: [{ rotate: `${a}deg` }] }}>
              <View style={{ position: 'absolute', left: -1.5, top: -(R + 7 + size * 0.09), width: 3, height: size * 0.09, borderRadius: 2, backgroundColor: GOLD }} />
            </View>
          ))}
        </Animated.View>
        <Animated.View style={[{ position: 'absolute', left: -R, top: -R, width: R * 2, height: R * 2, borderRadius: R, backgroundColor: GOLD, boxShadow: `0 0 ${size * 0.3}px ${size * 0.1}px rgba(255,194,122,0.45)` }, glow]} />
      </Animated.View>
      <View style={{ position: 'absolute', left: (W - size * 0.76) / 2, width: size * 0.76, top: pad + horizon, height: 2, borderRadius: 1, backgroundColor: GOLD, opacity: 0.8 }} />
    </View>
  );
}

export const SUN_FADE_MS = Motion.base;
