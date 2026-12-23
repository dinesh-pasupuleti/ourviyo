import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { BackButton } from '@/components/ui/back-button';
import { PressableScale } from '@/components/ui/pressable-scale';
import { Screen } from '@/components/ui/screen';
import { Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

import data from './licenses.generated.json';
import { parseLicenses } from './licenses.ts';

const ENTRIES = parseLicenses(data);

/** Settings, About, Open source licenses: every component built into the app, with its license text. */
export function LicensesScreen({ onBack }: { onBack: () => void }) {
  const theme = useTheme();
  const [open, setOpen] = useState<string | null>(null);
  return (
    <Screen>
      <BackButton onPress={onBack} />
      <ThemedText type="title">Open source licenses</ThemedText>
      <ThemedText themeColor="textSecondary">
        Ourviyo is built with the open source software below, including the on-device content-screening model. Each is used under its own license. Tap a name to read it.
      </ThemedText>
      <ThemedText type="caption" themeColor="textSecondary">{`${ENTRIES.length} components`}</ThemedText>
      {ENTRIES.map((e) => {
        const key = `${e.name}@${e.version}`;
        const expanded = open === key;
        return (
          <View key={key} style={[styles.card, { backgroundColor: theme.backgroundElement, borderColor: theme.border }]}>
            <PressableScale
              accessibilityRole="button"
              accessibilityLabel={`${e.name}, ${e.license} license`}
              accessibilityState={{ expanded }}
              onPress={() => setOpen(expanded ? null : key)}
              style={styles.head}>
              <ThemedText type="bodyStrong">{e.name}</ThemedText>
              <ThemedText type="caption" themeColor="textSecondary">{`${e.version} · ${e.license}`}</ThemedText>
            </PressableScale>
            {expanded ? (
              <View style={styles.body}>
                {e.url ? <ThemedText type="caption" themeColor="textSecondary" selectable>{e.url}</ThemedText> : null}
                <ThemedText type="caption" selectable>{e.text}</ThemedText>
              </View>
            ) : null}
          </View>
        );
      })}
    </Screen>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: Radius.md, borderWidth: 1 },
  head: { padding: Spacing.three, gap: 2, minHeight: 48 },
  body: { paddingHorizontal: Spacing.three, paddingBottom: Spacing.three, gap: Spacing.two },
});
