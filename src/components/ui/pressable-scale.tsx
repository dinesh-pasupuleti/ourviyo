import { Pressable, type PressableProps, type StyleProp, type ViewStyle } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';

import { Motion } from '@/constants/theme';

/** A Pressable that gives way slightly under the finger. Reduced motion is honoured by Reanimated itself. */
export function PressableScale({ scaleTo = 0.97, wrapperStyle, onPressIn, onPressOut, ...rest }: PressableProps & { scaleTo?: number; wrapperStyle?: StyleProp<ViewStyle> }) {
  const scale = useSharedValue(1);
  const animated = useAnimatedStyle(() => ({ transform: [{ scale: scale.get() }] }));
  return (
    <Animated.View style={[wrapperStyle, animated]}>
      <Pressable
        {...rest}
        onPressIn={(e) => {
          scale.set(withTiming(scaleTo, { duration: Motion.instant }));
          onPressIn?.(e);
        }}
        onPressOut={(e) => {
          scale.set(withTiming(1, { duration: Motion.quick }));
          onPressOut?.(e);
        }}
      />
    </Animated.View>
  );
}
