import { useWindowDimensions } from 'react-native';
import { usePanGesture } from 'react-native-gesture-handler';
import { Extrapolation, interpolate, runOnJS, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from 'react-native-reanimated';

import { Motion } from '@/constants/theme';

const CLOSE_DISTANCE = 80;                              // on top of the 16 dp it takes to start
const FLING = 800;
const SIDE_DISTANCE = 40;                               // on top of the 24 dp it takes to start
const AXIS_LOCK = 6;
const SIDE_START: [number, number] = [-24, 24];
const SIDE_FAIL: [number, number] = [-20, 20];

/**
 * Full-screen gestures (docs/STORY_DESIGN.md 7.2 and 9): drag down to close, with the content following the finger, and
 * optionally swipe sideways to step. Under reduced motion the swipes still work but nothing follows the finger.
 */
export function useSwipeDismiss({ onDismiss, onSideways }: { onDismiss: () => void; onSideways?: (direction: 1 | -1) => void }) {
  const { height } = useWindowDimensions();
  const reduced = useReducedMotion();
  const x = useSharedValue(0);
  const y = useSharedValue(0);
  const axis = useSharedValue(0);                       // 0 undecided, 1 down, 2 sideways
  const sideways = onSideways !== undefined;

  const gesture = usePanGesture({
    activeOffsetY: 16,                                  // downward only
    failOffsetY: -24,
    activeOffsetX: sideways ? SIDE_START : undefined,    // no spread here: the worklets plugin cannot transform it
    failOffsetX: sideways ? undefined : SIDE_FAIL,
    onActivate: () => {
      'worklet';
      axis.set(0);
    },
    onUpdate: (e) => {
      'worklet';
      // travel is measured from activation and starts at zero, so the direction is taken from the first real movement
      if (axis.get() === 0 && Math.max(Math.abs(e.translationX), Math.abs(e.translationY)) > AXIS_LOCK) axis.set(sideways && Math.abs(e.translationX) > Math.abs(e.translationY) ? 2 : 1);
      if (reduced) return;
      if (axis.get() === 1) y.set(Math.max(0, e.translationY));
      else if (axis.get() === 2) x.set(e.translationX * 0.25);
    },
    onDeactivate: (e) => {
      'worklet';
      const down = axis.get() === 1 || (axis.get() === 0 && (!sideways || Math.abs(e.translationY) > Math.abs(e.translationX)));
      axis.set(0);
      if (down && !e.canceled && (e.translationY > CLOSE_DISTANCE || e.velocityY > FLING)) {
        if (reduced) runOnJS(onDismiss)();
        else {
          y.set(withTiming(height, { duration: Motion.quick }, (done) => {
            if (done) runOnJS(onDismiss)();
          }));
        }
        return;
      }
      if (!down && !e.canceled && onSideways && Math.abs(e.translationX) > SIDE_DISTANCE) runOnJS(onSideways)(e.translationX < 0 ? 1 : -1);
      x.set(withTiming(0, { duration: Motion.base }));
      y.set(withTiming(0, { duration: Motion.base }));
    },
  });

  const contentStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: x.get() }, { translateY: y.get() }, { scale: interpolate(y.get(), [0, 300], [1, 0.94], Extrapolation.CLAMP) }],
  }));
  const backdropStyle = useAnimatedStyle(() => ({ opacity: interpolate(y.get(), [0, height * 0.6], [1, 0], Extrapolation.CLAMP) }));
  return { gesture, contentStyle, backdropStyle };
}
