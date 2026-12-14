import { ActivityIndicator, StyleSheet, View } from 'react-native';
import Animated, { FadeIn } from 'react-native-reanimated';

import { ThemedText } from '@/components/themed-text';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Motion, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

export function Loading({ label = 'Loading' }: { label?: string }) {
  const theme = useTheme();
  return (
    // a short delay: a quick answer never flashes a spinner
    <Animated.View entering={FadeIn.delay(Motion.quick).duration(Motion.quick)} accessibilityRole="progressbar" accessibilityLabel={label} style={styles.center}>
      <ActivityIndicator color={theme.primary} />
      <ThemedText type="caption" themeColor="textSecondary">
        {label}
      </ThemedText>
    </Animated.View>
  );
}

export function ErrorRetry({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <View style={styles.error}>
      <Banner message={message} />
      <Button label="Try again" variant="secondary" onPress={onRetry} />
    </View>
  );
}
const styles = StyleSheet.create({ center: { alignItems: 'center', gap: Spacing.two, padding: Spacing.four }, error: { gap: Spacing.three } });
