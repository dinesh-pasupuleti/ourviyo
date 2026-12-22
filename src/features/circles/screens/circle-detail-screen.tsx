import { useRouter } from 'expo-router';
import { useCallback } from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { BackButton } from '@/components/ui/back-button';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Screen } from '@/components/ui/screen';
import { ErrorRetry, Loading } from '@/components/ui/status-views';
import { Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

import { blockMember, fetchBlockedMembers, unblockMember } from '../../safety/api.ts';
import { useBlockChange } from '../../safety/use-block-change.ts';
import { confirmBlock } from '../../safety/confirmations.ts';
import { acceptOwnershipTransfer, cancelOwnershipTransfer, declineOwnershipTransfer, leaveCircle } from '../api.ts';
import { Chip } from '../components/chip';
import { MemberRow } from '../components/member-row';
import { confirmAcceptTransfer, confirmCancelTransfer, confirmDeclineTransfer, confirmLeave } from '../confirmations.ts';
import { useCircleDetail, useMyId } from '../hooks.ts';
import { describeLimits } from '../limit-text.ts';
import { memberCountLabel, sortMembers } from '../members.ts';
import { mapAcceptOutcome, transferView } from '../transfer.ts';
import { MEMBER_CAP } from '../types.ts';
import { useActionRunner } from '../use-action-runner.ts';
import { StreakCard } from '../../social/streak-card';
import { useResource } from '../use-resource.ts';

export function CircleDetailScreen({ circleId }: { circleId: string }) {
  const router = useRouter();
  const theme = useTheme();
  const me = useMyId();
  const { resource, refetch } = useCircleDetail(circleId);
  const blocked = useResource(fetchBlockedMembers);
  const runBlockChange = useBlockChange();
  const reloadBlocked = blocked.refetch;
  const reload = useCallback(async () => {
    await Promise.all([refetch(), reloadBlocked()]);
  }, [refetch, reloadBlocked]);
  const { busy, notice, perform } = useActionRunner(reload);
  const toHome = () => router.replace('/');

  if (resource.status === 'loading') return <Screen><Loading label="Loading circle" /></Screen>;
  if (resource.status === 'error') {
    return (
      <Screen>
        <BackButton onPress={toHome} label="My circles" />
        <ErrorRetry message={resource.failure.message} onRetry={() => void refetch()} />
      </Screen>
    );
  }
  if (!resource.data) {
    return (
      <Screen centered>
        <EmptyState title="This circle isn't available" body="It may have been deleted, or you may no longer have access to it.">
          <Button label="Back to my circles" onPress={toHome} />
        </EmptyState>
      </Screen>
    );
  }

  const { circle, members, transfer } = resource.data;
  const isOwner = circle.ownerId === me;
  const view = transferView(transfer, resource.at);
  const lock = busy !== null;
  const blockedIds = new Set(blocked.resource.status === 'ready' ? blocked.resource.data.map((p) => p.userId) : []);

  return (
    <Screen>
      <BackButton onPress={toHome} label="My circles" />
      <View style={styles.head}>
        <ThemedText type="title">{circle.name}</ThemedText>
        <Chip label={isOwner ? 'You are the owner' : 'Member'} strong={isOwner} />
        <ThemedText themeColor="textSecondary">{memberCountLabel(members.length, MEMBER_CAP)}</ThemedText>
        <ThemedText themeColor="textSecondary">{describeLimits(circle.currentPhotoLimit, circle.pendingLimit)}</ThemedText>
      </View>
      {notice ? <Banner kind={notice.kind} message={notice.text} /> : null}
      <StreakCard circleId={circleId} memberCount={members.length} />

      {view.kind === 'incoming' ? (
        <Card>
          <ThemedText type="bodyStrong">{`${view.fromName} asked you to own this circle`}</ThemedText>
          <ThemedText type="caption" themeColor="textSecondary">{`Nothing changes unless you accept. This request ${view.expires}.`}</ThemedText>
          <View style={styles.row}>
            <Button
              label="Accept"
              size="sm"
              loading={busy === 'accept'}
              disabled={lock}
              onPress={() => confirmAcceptTransfer(circle.name, view.fromName, () => void perform('accept', () => acceptOwnershipTransfer(view.requestId), { onSuccess: (o) => mapAcceptOutcome(o, circle.name) }))}
            />
            <Button
              label="Decline"
              size="sm"
              variant="secondary"
              loading={busy === 'decline'}
              disabled={lock}
              onPress={() => confirmDeclineTransfer(circle.name, view.fromName, () => void perform('decline', () => declineOwnershipTransfer(view.requestId), { success: 'Request declined.' }))}
            />
          </View>
        </Card>
      ) : null}
      {view.kind === 'outgoing' && isOwner ? (
        <Card>
          <ThemedText type="bodyStrong">{`Waiting for ${view.toName} to accept ownership`}</ThemedText>
          <ThemedText type="caption" themeColor="textSecondary">{`You stay the owner until they accept. This request ${view.expires}.`}</ThemedText>
          <Button
            label="Cancel request"
            size="sm"
            variant="dangerQuiet"
            loading={busy === 'cancel'}
            disabled={lock}
            onPress={() => confirmCancelTransfer(view.toName, () => void perform('cancel', () => cancelOwnershipTransfer(circleId), { success: 'Ownership request cancelled.' }))}
          />
        </Card>
      ) : null}

      <View style={styles.section}>
        <ThemedText type="heading">Members</ThemedText>
        {sortMembers(members, me).map((m) => (
          <MemberRow key={m.user_id} member={m} isMe={m.user_id === me}>
            {m.user_id === me ? null : blockedIds.has(m.user_id) ? (
              <Button label="Unblock" size="sm" variant="secondary" loading={busy === m.user_id} disabled={lock} onPress={() => void perform(m.user_id, () => runBlockChange(() => unblockMember(m.user_id)), { success: 'Unblocked.' })} />
            ) : (
              <Button
                label="Block"
                size="sm"
                variant="ghost"
                loading={busy === m.user_id}
                disabled={lock}
                onPress={() => confirmBlock(m.display_name || 'this member', () => void perform(m.user_id, () => runBlockChange(() => blockMember(m.user_id)), { success: 'Blocked. You no longer see each other\u2019s photos.' }))}
              />
            )}
          </MemberRow>
        ))}
      </View>

      {isOwner ? (
        <View style={styles.section}>
          <Button label="Invite people" onPress={() => router.push(`/circles/${circleId}/invite`)} disabled={lock} />
          <Button label="Circle settings" variant="secondary" onPress={() => router.push(`/circles/${circleId}/settings`)} disabled={lock} />
        </View>
      ) : null}

      <View accessibilityLabel="Daily photos and stories will appear here" style={[styles.placeholder, { borderColor: theme.borderStrong }]}>
        <ThemedText themeColor="textSecondary" style={styles.center}>
          Daily photos and stories will appear here
        </ThemedText>
      </View>

      {isOwner ? (
        <ThemedText type="caption" themeColor="textSecondary">
          To leave this circle, first hand it to another member or delete it in Circle settings.
        </ThemedText>
      ) : (
        <Button
          label="Leave circle"
          variant="dangerQuiet"
          loading={busy === 'leave'}
          disabled={lock}
          onPress={() => confirmLeave(circle.name, () => void perform('leave', () => leaveCircle(circleId), { leaving: true, onSuccess: () => toHome() }))}
        />
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  head: { gap: Spacing.two },
  section: { gap: Spacing.three },
  row: { flexDirection: 'row', gap: Spacing.two, flexWrap: 'wrap' },
  placeholder: { borderWidth: 1.5, borderStyle: 'dashed', borderRadius: Radius.md, padding: Spacing.five, alignItems: 'center' },
  center: { textAlign: 'center' },
});
