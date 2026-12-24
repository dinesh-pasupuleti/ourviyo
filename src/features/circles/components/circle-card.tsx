import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { PressableScale } from '@/components/ui/pressable-scale';
import { Layout, Radius, Spacing } from '@/constants/theme';
import { useSceneShadow } from '@/hooks/theme-patch';
import { useTheme } from '@/hooks/use-theme';

import { describeLimits } from '../limit-text.ts';
import { memberCountLabel } from '../members.ts';
import { MEMBER_CAP, type CircleSummary } from '../types.ts';
import { Chip } from './chip';

export function CircleCard({ circle, isOwner, onPress }: { circle: CircleSummary; isOwner: boolean; onPress: () => void }) {
  const theme = useTheme();
  const shadow = useSceneShadow();
  const limits = describeLimits(circle.currentPhotoLimit, circle.pendingLimit);
  return (
    <PressableScale
      scaleTo={0.98}
      accessibilityRole="button"
      accessibilityLabel={`${circle.name}, ${isOwner ? 'you are the owner' : 'you are a member'}, ${memberCountLabel(circle.memberCount, MEMBER_CAP)}, ${limits}`}
      onPress={onPress}
      style={({ pressed }) => [styles.card, { backgroundColor: pressed ? theme.backgroundSelected : theme.backgroundElement, borderColor: theme.border }, shadow]}>
      <View style={styles.head}>
        <ThemedText type="heading" style={styles.name} numberOfLines={2}>
          {circle.name}
        </ThemedText>
        <Chip label={isOwner ? 'Owner' : 'Member'} strong={isOwner} />
      </View>
      <ThemedText type="caption" themeColor="textSecondary">
        {memberCountLabel(circle.memberCount, MEMBER_CAP)}
      </ThemedText>
      <ThemedText type="caption" themeColor="textSecondary">
        {limits}
      </ThemedText>
    </PressableScale>
  );
}
const styles = StyleSheet.create({
  card: { minHeight: Layout.minTouch, borderWidth: 1, borderRadius: Radius.md, padding: Spacing.three, gap: Spacing.one },
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: Spacing.two },
  name: { flex: 1 },
});
