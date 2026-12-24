import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Button } from '@/components/ui/button';
import { Radius, Spacing } from '@/constants/theme';
import { useSceneShadow } from '@/hooks/theme-patch';
import { useTheme } from '@/hooks/use-theme';

import { useNotificationAsk } from './use-ask';

/** A gentle, dismissible card (never a launch-time prompt). The system permission prompt appears only when "Turn on" is tapped. */
export function NotificationAskCard() {
  const theme = useTheme();
  const shadow = useSceneShadow();
  const { visible, busy, turnOn, notNow } = useNotificationAsk();
  if (!visible) return null;
  return (
    <View style={[styles.card, { backgroundColor: theme.backgroundElement, borderColor: theme.border }, shadow]}>
      <ThemedText type="bodyStrong">Want a nudge?</ThemedText>
      <ThemedText type="caption" themeColor="textSecondary">
        We can remind you when a photo window is about to close, and tell you when your friends’ highlights are ready. Notifications never show names or photos.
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
