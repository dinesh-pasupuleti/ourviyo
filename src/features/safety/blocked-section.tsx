import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Spacing } from '@/constants/theme';

import { useActionRunner } from '../circles/use-action-runner.ts';
import { useResource } from '../circles/use-resource.ts';
import { fetchBlockedMembers, unblockMember } from './api.ts';
import { useBlockChange } from './use-block-change.ts';

/** Settings block: the people this account has blocked, with a way back. */
export function BlockedSection() {
  const { resource, refetch } = useResource(fetchBlockedMembers);
  const { busy, notice, perform } = useActionRunner(refetch);
  const runBlockChange = useBlockChange();
  return (
    <View style={styles.block}>
      <ThemedText type="caption" themeColor="textSecondary">Blocked people</ThemedText>
      {notice ? <Banner kind={notice.kind} message={notice.text} /> : null}
      {resource.status === 'error' ? <ThemedText type="caption" themeColor="textSecondary">{resource.failure.message}</ThemedText> : null}
      {resource.status === 'ready' && resource.data.length === 0 ? <ThemedText type="caption" themeColor="textSecondary">You haven&apos;t blocked anyone.</ThemedText> : null}
      {resource.status === 'ready'
        ? resource.data.map((p) => (
            <View key={p.userId} style={styles.row}>
              <ThemedText type="bodyStrong">{p.displayName}</ThemedText>
              <Button label="Unblock" size="sm" variant="secondary" loading={busy === p.userId} disabled={busy !== null} onPress={() => void perform(p.userId, () => runBlockChange(() => unblockMember(p.userId)), { success: `${p.displayName} is unblocked.` })} />
            </View>
          ))
        : null}
    </View>
  );
}

const styles = StyleSheet.create({ block: { gap: Spacing.two }, row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: Spacing.three } });
