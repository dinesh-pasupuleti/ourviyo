import { Pressable, StyleSheet } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Layout, Spacing } from '@/constants/theme';

/** Conventional left-aligned back control: chevron plus label, 48 dp touch target. */
export function BackButton({ onPress, label = 'Back', disabled = false }: { onPress: () => void; label?: string; disabled?: boolean }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      hitSlop={Spacing.two}
      style={({ pressed }) => [styles.base, { opacity: disabled ? 0.4 : pressed ? 0.6 : 1 }]}>
      <ThemedText type="heading" themeColor="primary" accessibilityElementsHidden importantForAccessibility="no">
        ‹
      </ThemedText>
      <ThemedText type="bodyStrong" themeColor="primary">
        {label}
      </ThemedText>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: Spacing.one, minHeight: Layout.minTouch, marginLeft: -Spacing.one },
});
