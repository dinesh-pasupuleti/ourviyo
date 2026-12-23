import { StyleSheet } from 'react-native';
import Animated, { useAnimatedStyle, type SharedValue } from 'react-native-reanimated';

import { RisingSun } from './sun';

/** The pull-to-refresh indicator: the sun climbs as the list is pulled down, then rises and breathes while the refresh runs. */
export function PullSun({ progress, refreshing }: { progress: SharedValue<number>; refreshing: boolean }) {
  const style = useAnimatedStyle(() => ({ opacity: refreshing ? 1 : progress.value, transform: [{ translateY: refreshing ? 0 : (1 - progress.value) * -18 }] }));
  return (
    <Animated.View pointerEvents="none" style={[styles.wrap, style]} testID="pull-sun">
      {refreshing ? <RisingSun key="spin" size={72} riseMs={500} /> : <RisingSun key="pull" size={72} rise={progress} />}
    </Animated.View>
  );
}

const styles = StyleSheet.create({ wrap: { position: 'absolute', top: 4, left: 0, right: 0, alignItems: 'center', zIndex: 5 } });
