import * as SplashScreen from 'expo-splash-screen';
import { useEffect, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { FadeIn, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';

import { ThemedText } from '@/components/themed-text';
import { Colors, Motion, Spacing } from '@/constants/theme';
import { useReducedMotion } from '@/hooks/use-reduced-motion';
import { useTheme } from '@/hooks/use-theme';
import { HomeAtmosphere, skyTextColor } from '@/features/home/atmosphere';
import { periodFor } from '@/features/home/period.ts';

import { RisingSun } from './sun';

export const LAUNCH_TAGLINE = 'Little moments. Together.';

/**
 * The cold-start screen: the same sky as Home, the sun rising, the wordmark and tagline. It sits ON TOP of the app and never holds anything back:
 * the moment the session is known (`ready`) it fades away over the already-running app, onto the Home background it was drawn from.
 */
export function LaunchScreen({ ready, onDone }: { ready: boolean; onDone: () => void }) {
  const theme = useTheme();
  const reduced = useReducedMotion();
  const dark = theme.background === Colors.dark.background;
  const period = useMemo(() => periodFor(new Date().getHours()), []);
  const ink = skyTextColor(period, dark);
  const opacity = useSharedValue(1);
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    if (!ready) return;
    const ms = reduced ? Motion.reducedFade : Motion.base;
    opacity.set(withTiming(0, { duration: ms }));
    const t = setTimeout(() => {
      setHidden(true);
      onDone();
    }, ms + 40);
    return () => clearTimeout(t);
  }, [ready, reduced, opacity, onDone]);
  const style = useAnimatedStyle(() => ({ opacity: opacity.value }));
  if (hidden) return null;
  return (
    <Animated.View
      pointerEvents={ready ? 'none' : 'auto'}
      onLayout={() => void SplashScreen.hide()}   // our own first frame is on screen: hand over from the native splash
      accessibilityRole="progressbar"
      accessibilityLabel="Ourviyo is opening"
      style={[StyleSheet.absoluteFill, { backgroundColor: theme.background }, style]}
      testID="launch-screen">
      <HomeAtmosphere period={period} hideSun />
      <View style={styles.center}>
        <RisingSun size={150} />
        <Animated.View entering={reduced ? undefined : FadeIn.duration(600)} style={styles.words}>
          <ThemedText type="display" style={{ color: ink.text, letterSpacing: 0.5 }}>ourviyo</ThemedText>
          <ThemedText type="caption" style={{ color: ink.secondary }}>{LAUNCH_TAGLINE}</ThemedText>
        </Animated.View>
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: Spacing.three, paddingBottom: 80 },
  words: { alignItems: 'center', gap: Spacing.one },
});
