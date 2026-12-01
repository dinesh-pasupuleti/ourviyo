import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Layout, Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

export type Option = { value: number; label: string };

/** A small single-choice group (radio semantics, 48 dp targets). */
export function OptionChooser({ label, options, value, onChange, disabled = false }: { label: string; options: readonly Option[]; value: number; onChange: (v: number) => void; disabled?: boolean }) {
  const theme = useTheme();
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={label} style={styles.group}>
      <ThemedText type="caption" themeColor="textSecondary">
        {label}
      </ThemedText>
      <View style={styles.row}>
        {options.map((o) => {
          const selected = o.value === value;
          return (
            <Pressable
              key={o.value}
              accessibilityRole="radio"
              accessibilityLabel={o.label}
              accessibilityState={{ selected, disabled }}
              disabled={disabled}
              onPress={() => onChange(o.value)}
              style={[styles.option, { borderColor: selected ? theme.primary : theme.borderStrong, backgroundColor: selected ? theme.backgroundSelected : theme.backgroundElement, borderWidth: selected ? 2 : 1.5, opacity: disabled ? 0.4 : 1 }]}>
              <ThemedText type="bodyStrong" themeColor={selected ? 'primary' : 'text'}>
                {o.label}
              </ThemedText>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}
const styles = StyleSheet.create({
  group: { gap: Spacing.two },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
  option: { minHeight: Layout.minTouch, minWidth: 72, paddingHorizontal: Spacing.three, borderRadius: Radius.md, alignItems: 'center', justifyContent: 'center' },
});
