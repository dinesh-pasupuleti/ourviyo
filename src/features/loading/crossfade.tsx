import { useEffect, useRef, type ReactNode } from 'react';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';

import { Motion } from '@/constants/theme';
import { useReducedMotion } from '@/hooks/use-reduced-motion';

/** When `id` changes the new content is already in place (nothing waits) and fades up from a soft dip; the first render is never animated. */
export function Crossfade({ id, children, style }: { id: string; children: ReactNode; style?: object }) {
  const reduced = useReducedMotion();
  const opacity = useSharedValue(1);
  const last = useRef(id);
  useEffect(() => {
    if (last.current === id) return;
    last.current = id;
    if (reduced) return;
    opacity.set(0.15);
    opacity.set(withTiming(1, { duration: Motion.base, easing: Easing.out(Easing.quad) }));
  }, [id, reduced, opacity]);
  const anim = useAnimatedStyle(() => ({ opacity: opacity.value }));
  return <Animated.View style={[style, anim]}>{children}</Animated.View>;
}
