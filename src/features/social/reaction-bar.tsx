import { useEffect } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withSequence, withSpring, withTiming } from 'react-native-reanimated';

import { ThemedText } from '@/components/themed-text';
import { Layout, Motion, Radius, Spacing } from '@/constants/theme';
import { useReducedMotion } from '@/hooks/use-reduced-motion';
import { useTheme } from '@/hooks/use-theme';
import { selectionFeedback } from '@/lib/haptics';

import { REACTIONS, type PhotoSocial, type ReactionKey } from './model.ts';

function Pill({ k, emoji, label, count, selected, reduced, onPress }: { k: ReactionKey; emoji: string; label: string; count: number; selected: boolean; reduced: boolean; onPress: () => void }) {
  const theme = useTheme();
  const scale = useSharedValue(1);
  useEffect(() => {
    if (selected && !reduced) scale.value = withSequence(withTiming(1.22, { duration: Motion.instant }), withSpring(1, { damping: 9, stiffness: 220 }));
  }, [selected, reduced, scale]);
  const style = useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }));
  return (
    <Pressable
      onPress={() => {
        selectionFeedback();
        onPress();
      }}
      accessibilityRole="button"
      accessibilityLabel={`${label}${count > 0 ? `, ${count}` : ''}`}
      accessibilityState={{ selected }}
      testID={`react-${k}`}
      hitSlop={4}
      style={[styles.pill, { backgroundColor: selected ? theme.backgroundSelected : theme.backgroundElement, borderColor: selected ? theme.primary : theme.border }]}
    >
      <Animated.Text style={[styles.emoji, style]} accessibilityElementsHidden importantForAccessibility="no">{emoji}</Animated.Text>
      {count > 0 ? <ThemedText type="caption" themeColor={selected ? 'text' : 'textSecondary'}>{count}</ThemedText> : null}
    </Pressable>
  );
}

/** The six reactions in a row. Tapping your own again removes it; tapping another changes it (one per member and photo). */
export function ReactionBar({ social, onReact }: { social: PhotoSocial; onReact: (next: ReactionKey | null) => void }) {
  const reduced = useReducedMotion();
  return (
    <View style={styles.row} accessibilityRole="toolbar" accessibilityLabel="Reactions">
      {REACTIONS.map((r) => (
        <Pill key={r.key} k={r.key} emoji={r.emoji} label={r.label} count={social.counts[r.key] ?? 0} selected={social.mine === r.key} reduced={reduced} onPress={() => onReact(social.mine === r.key ? null : r.key)} />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.one + 2 },
  pill: { flexDirection: 'row', alignItems: 'center', gap: Spacing.one, minHeight: Layout.minTouch - 12, paddingHorizontal: Spacing.two, borderRadius: Radius.pill, borderWidth: 1.5 },
  emoji: { fontSize: 18 },
});
