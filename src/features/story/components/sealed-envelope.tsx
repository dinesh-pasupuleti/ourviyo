import { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { cancelAnimation, Easing, useAnimatedStyle, useSharedValue, withRepeat, withSequence, withTiming } from 'react-native-reanimated';

import { LogoMark } from '@/components/ui/logo';
import { Radius } from '@/constants/theme';
import { useReducedMotion } from '@/hooks/use-reduced-motion';

const GOLD = '#E8C27A';

/** A sealed envelope in place of the cover photo of a memory that has not been opened yet: no spoiler, a slow glow and a faint shimmer (still when motion is reduced). */
export function SealedEnvelope({ size = 96, intense = false, dim = false, framed = true }: { size?: number; intense?: boolean; dim?: boolean; framed?: boolean }) {
  const reduced = useReducedMotion();
  const t = useSharedValue(0);
  useEffect(() => {
    if (reduced) return;
    t.set(withRepeat(withSequence(withTiming(1, { duration: 1900, easing: Easing.inOut(Easing.sin) }), withTiming(0, { duration: 1900, easing: Easing.inOut(Easing.sin) })), -1));
    return () => cancelAnimation(t);
  }, [reduced, t]);
  const glow = useAnimatedStyle(() => ({ opacity: (dim ? 0.08 : intense ? 0.5 : 0.25) + (dim ? 0.05 : 0.3) * t.value, transform: [{ scale: 0.95 + (intense ? 0.18 : 0.1) * t.value }] }));
  const env = useAnimatedStyle(() => ({ transform: [{ translateY: -1.5 * t.value }] }));
  const shimmer = useAnimatedStyle(() => ({ opacity: 0.18 * t.value, transform: [{ translateX: (t.value - 0.5) * size * 0.9 }, { rotate: '18deg' }] }));
  const w = size * 0.72;
  const h = w * 0.68;
  return (
    <View style={[styles.box, { width: size, height: size }, framed ? null : styles.bare, dim ? { opacity: 0.8 } : null]} accessible={false} importantForAccessibility="no-hide-descendants" testID="sealed-envelope">
      <Animated.View style={[styles.glow, framed ? null : styles.halo, { width: size * 0.8, height: size * 0.8, borderRadius: size }, glow]} />
      <Animated.View style={[{ width: w, height: h }, env]}>
        <View style={[styles.body, { borderRadius: size * 0.07 }]}>
          <View style={[styles.fold, { left: -w * 0.18, bottom: -w * 0.2, width: w * 0.7, height: w * 0.7 }]} />
          <View style={[styles.fold, { right: -w * 0.18, bottom: -w * 0.2, width: w * 0.7, height: w * 0.7 }]} />
          <Animated.View style={[styles.shimmer, { width: size * 0.16 }, shimmer]} />
        </View>
        <View style={[styles.flap, { borderLeftWidth: w / 2, borderRightWidth: w / 2, borderTopWidth: h * 0.58 }]} />
        <View style={[styles.seal, { width: size * 0.26, height: size * 0.26, borderRadius: size, top: h * 0.58 - size * 0.13 }]}><LogoMark size={size * 0.16} scheme="dark" /></View>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  box: { alignItems: 'center', justifyContent: 'center', borderRadius: Radius.md, backgroundColor: '#2A2118', overflow: 'hidden' },
  halo: { backgroundColor: 'rgba(232,194,122,0.06)', boxShadow: '0 0 46px 26px rgba(232,170,110,0.34)' },
  bare: { backgroundColor: 'transparent', overflow: 'visible' },
  glow: { position: 'absolute', backgroundColor: 'rgba(232,194,122,0.45)', boxShadow: '0 0 28px 14px rgba(232,194,122,0.30)' },
  body: { ...StyleSheet.absoluteFill, backgroundColor: '#F1E6CF', borderWidth: 1, borderColor: 'rgba(232,194,122,0.7)', overflow: 'hidden' },
  fold: { position: 'absolute', backgroundColor: 'rgba(0,0,0,0.05)', transform: [{ rotate: '45deg' }] },
  shimmer: { position: 'absolute', top: -10, bottom: -10, left: '40%', backgroundColor: '#FFFFFF' },
  flap: { position: 'absolute', top: 0, left: 0, width: 0, height: 0, borderLeftColor: 'transparent', borderRightColor: 'transparent', borderTopColor: '#E6D6B4' },
  seal: { position: 'absolute', alignSelf: 'center', backgroundColor: GOLD, alignItems: 'center', justifyContent: 'center' },
});
