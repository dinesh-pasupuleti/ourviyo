import { useMemo, useState } from 'react';
import { FlatList, Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Button } from '@/components/ui/button';
import { TextField } from '@/components/ui/text-field';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

import { searchTimeZones, zoneSummary } from './timezones.ts';

/** Searchable list of supported IANA zones (manual fallback when detection is unusable). */
export function TimeZonePicker({ selected, onSelect, onCancel }: { selected: string | null; onSelect: (tz: string) => void; onCancel: () => void }) {
  const theme = useTheme();
  const [query, setQuery] = useState('');
  const results = useMemo(() => searchTimeZones(query, 60), [query]);
  return (
    <View style={styles.wrap}>
      <TextField label="Search city or region" value={query} onChangeText={setQuery} autoCapitalize="none" autoCorrect={false} autoFocus />
      <FlatList
        data={results}
        keyExtractor={(z) => z}
        keyboardShouldPersistTaps="handled"
        style={styles.list}
        ListEmptyComponent={<ThemedText themeColor="textSecondary">No matching time zone. Try a nearby city.</ThemedText>}
        renderItem={({ item }) => {
          const on = item === selected;
          const sum = zoneSummary(item);
          return (
            <Pressable
              accessibilityRole="radio"
              accessibilityState={{ selected: on }}
              accessibilityLabel={`${sum.title}, ${sum.subtitle}`}
              onPress={() => onSelect(item)}
              style={({ pressed }) => [styles.row, { borderBottomColor: theme.border, backgroundColor: pressed ? theme.backgroundSelected : 'transparent' }]}>
              <View style={styles.flex}>
                <ThemedText type={on ? 'bodyStrong' : 'body'}>{sum.title}</ThemedText>
                <ThemedText type="caption" themeColor="textSecondary">
                  {sum.subtitle}
                </ThemedText>
              </View>
              {on ? <ThemedText type="bodyStrong" themeColor="primary">✓</ThemedText> : null}
            </Pressable>
          );
        }}
      />
      <Button label="Cancel" variant="ghost" size="sm" onPress={onCancel} />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: Spacing.three, flex: 1, minHeight: 360 },
  list: { maxHeight: 360 },
  flex: { flex: 1 },
  row: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: Spacing.two, borderBottomWidth: StyleSheet.hairlineWidth, paddingHorizontal: Spacing.one },
});
