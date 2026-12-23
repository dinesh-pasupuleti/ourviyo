import { createContext, useContext, useEffect, type ReactNode } from 'react';
import { StyleSheet, View, type DimensionValue } from 'react-native';
import Animated, { cancelAnimation, Easing, useAnimatedStyle, useSharedValue, withRepeat, withTiming, type SharedValue } from 'react-native-reanimated';

import { ThemedText } from '@/components/themed-text';
import { Colors, Radius, Spacing } from '@/constants/theme';
import { useReducedMotion } from '@/hooks/use-reduced-motion';
import { useTheme } from '@/hooks/use-theme';

import { useForeground, useSlowHint } from './foreground.ts';

const PulseContext = createContext<SharedValue<number> | null>(null);

/** One warm pulse shared by every placeholder inside it (a single animation, however many blocks). Still with reduced motion; paused in the background. */
export function SkeletonGroup({ children, label }: { children: ReactNode; label: string }) {
  const reduced = useReducedMotion();
  const foreground = useForeground();
  const pulse = useSharedValue(0);
  useEffect(() => {
    if (reduced || !foreground) {
      cancelAnimation(pulse);
      pulse.set(0);
      return;
    }
    pulse.set(withRepeat(withTiming(1, { duration: 1300, easing: Easing.inOut(Easing.sin) }), -1, true));
    return () => cancelAnimation(pulse);
  }, [reduced, foreground, pulse]);
  return (
    <PulseContext.Provider value={pulse}>
      <View accessibilityRole="progressbar" accessibilityLabel={label} style={styles.group}>
        {children}
      </View>
    </PulseContext.Provider>
  );
}

export function SkeletonBlock({ w = '100%', h = 14, radius = Radius.sm, round = false }: { w?: DimensionValue; h?: number; radius?: number; round?: boolean }) {
  const theme = useTheme();
  const pulse = useContext(PulseContext);
  const dark = theme.background === Colors.dark.background;
  const base = dark ? 'rgba(255,214,170,0.10)' : 'rgba(184,120,80,0.14)';
  const style = useAnimatedStyle(() => ({ opacity: pulse ? 0.55 + 0.45 * pulse.value : 0.8 }));
  return <Animated.View accessibilityElementsHidden importantForAccessibility="no" style={[{ width: round ? h : w, height: h, borderRadius: round ? h / 2 : radius, backgroundColor: base }, style]} />;
}

function SkeletonCard({ children }: { children: ReactNode }) {
  const theme = useTheme();
  return <View style={[styles.card, { backgroundColor: theme.backgroundElement, borderColor: theme.border }]}>{children}</View>;
}

/** A small card of placeholder lines, for a section that is still loading. */
export function SkeletonSection({ label, lines = 2 }: { label: string; lines?: number }) {
  return (
    <SkeletonGroup label={label}>
      <SkeletonCard>
        <SkeletonBlock w="45%" h={16} />
        {Array.from({ length: lines }, (_, i) => <SkeletonBlock key={i} w={i === lines - 1 ? '70%' : '100%'} h={12} />)}
      </SkeletonCard>
    </SkeletonGroup>
  );
}

/** The Home layout in outline: today's capture card, the friends of the circle, the circle cards. Replaced in place by the real content. */
export function HomeSkeleton({ loading = true }: { loading?: boolean }) {
  const slow = useSlowHint(loading);
  return (
    <View style={styles.stack} testID="home-skeleton">
      <SkeletonGroup label="Loading your circles">
        <SkeletonCard>
          <SkeletonBlock w="38%" h={16} />
          <SkeletonBlock w="62%" h={12} />
          <SkeletonBlock h={8} radius={Radius.pill} />
          <SkeletonBlock h={48} radius={Radius.pill} />
        </SkeletonCard>
        <View style={styles.universe}>
          <SkeletonBlock h={150} round />
          <SkeletonBlock w="46%" h={12} />
        </View>
        {[0, 1].map((i) => (
          <SkeletonCard key={i}>
            <View style={styles.row}>
              <SkeletonBlock h={44} round />
              <View style={styles.rowText}>
                <SkeletonBlock w="55%" h={16} />
                <SkeletonBlock w="35%" h={12} />
              </View>
            </View>
          </SkeletonCard>
        ))}
      </SkeletonGroup>
      {slow ? <ThemedText type="caption" themeColor="textSecondary" style={styles.slow} accessibilityLiveRegion="polite">Taking longer than usual. Still trying…</ThemedText> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  group: { gap: Spacing.three },
  stack: { gap: Spacing.three },
  card: { borderWidth: 1, borderRadius: Radius.md, padding: Spacing.three, gap: Spacing.two },
  universe: { alignItems: 'center', gap: Spacing.two, paddingVertical: Spacing.two },
  row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three },
  rowText: { flex: 1, gap: Spacing.two },
  slow: { textAlign: 'center' },
});
