import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { BackButton } from '@/components/ui/back-button';
import { Screen } from '@/components/ui/screen';
import { Spacing } from '@/constants/theme';

import type { LegalDoc } from './content.ts';

export function LegalScreen({ doc, onBack }: { doc: LegalDoc; onBack: () => void }) {
  return (
    <Screen>
      <BackButton onPress={onBack} />
      <ThemedText type="title">{doc.title}</ThemedText>
      <ThemedText type="caption" themeColor="textSecondary">{`Last updated: ${doc.updated}`}</ThemedText>
      {doc.sections.map((s) => (
        <View key={s.heading} style={styles.section}>
          <ThemedText type="heading">{s.heading}</ThemedText>
          {s.body.map((p) => (
            <ThemedText key={p}>{p}</ThemedText>
          ))}
        </View>
      ))}
    </Screen>
  );
}
const styles = StyleSheet.create({ section: { gap: Spacing.two } });
