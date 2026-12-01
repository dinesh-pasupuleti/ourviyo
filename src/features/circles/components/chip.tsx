import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

/** Small label. Meaning is carried by the text, not the color. */
export function Chip({ label, strong = false }: { label: string; strong?: boolean }) {
  const theme = useTheme();
  return (
    <View style={[styles.box, { backgroundColor: strong ? theme.primary : theme.backgroundSelected }]}>
      <ThemedText type="micro" themeColor={strong ? 'onPrimary' : 'textSecondary'}>
        {label}
      </ThemedText>
    </View>
  );
}
const styles = StyleSheet.create({ box: { borderRadius: Radius.pill, paddingHorizontal: Spacing.two, paddingVertical: Spacing.half, alignSelf: 'flex-start' } });
