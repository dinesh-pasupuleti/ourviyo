import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Spacing } from '@/constants/theme';

/** An ownership request addressed to me. Accept and Decline are confirmed by the caller. */
export function IncomingTransferCard({ circleName, fromName, expires, busy, disabled, onAccept, onDecline }: { circleName: string; fromName: string; expires: string; busy: 'accept' | 'decline' | null; disabled: boolean; onAccept: () => void; onDecline: () => void }) {
  return (
    <Card accessibilityLabel={`Ownership request for ${circleName} from ${fromName}`}>
      <ThemedText type="bodyStrong">{`${fromName} asked you to own "${circleName}"`}</ThemedText>
      <ThemedText type="caption" themeColor="textSecondary">{`Nothing changes unless you accept. This request ${expires}.`}</ThemedText>
      <View style={styles.row}>
        <Button label="Accept" size="sm" loading={busy === 'accept'} disabled={disabled} onPress={onAccept} />
        <Button label="Decline" size="sm" variant="secondary" loading={busy === 'decline'} disabled={disabled} onPress={onDecline} />
      </View>
    </Card>
  );
}
const styles = StyleSheet.create({ row: { flexDirection: 'row', gap: Spacing.two, flexWrap: 'wrap' } });
