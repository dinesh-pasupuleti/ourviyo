import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Button } from '@/components/ui/button';
import { Radius, Spacing } from '@/constants/theme';
import { useSceneShadow } from '@/hooks/theme-patch';
import { useTheme } from '@/hooks/use-theme';

import { useSocialAsk } from './use-social-ask';

/** A gentle, one-time card: comments and replies are new, so notifications for them are asked separately and are off until chosen. */
export function SocialAskCard() {
  const theme = useTheme();
  const shadow = useSceneShadow();
  const { visible, busy, turnOn, notNow } = useSocialAsk();
  if (!visible) return null;
  return (
    <View style={[styles.card, { backgroundColor: theme.backgroundElement, borderColor: theme.border }, shadow]} testID="social-ask-card">
      <ThemedText type="bodyStrong">Hear about comments?</ThemedText>
      <ThemedText type="caption" themeColor="textSecondary">
        We can tell you when someone comments on your photo or replies to your comment. Notifications never show names or what was written. You can change this any time in Settings.
      </ThemedText>
      <View style={styles.row}>
        <Button label="Turn on" size="sm" loading={busy} onPress={() => void turnOn()} />
        <Button label="Not now" size="sm" variant="ghost" disabled={busy} onPress={() => void notNow()} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderWidth: 1, borderRadius: Radius.lg, padding: Spacing.four, gap: Spacing.two },
  row: { flexDirection: 'row', gap: Spacing.two },
});
