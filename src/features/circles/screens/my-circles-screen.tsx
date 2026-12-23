import { useRouter } from 'expo-router';
import { useCallback } from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Avatar } from '@/components/ui/avatar';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { DawnBackdrop } from '@/components/ui/dawn-backdrop';
import { EmptyState } from '@/components/ui/empty-state';
import { Screen } from '@/components/ui/screen';
import { ErrorRetry, Loading } from '@/components/ui/status-views';
import { Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { useAuth } from '@/features/auth/provider';

import { acceptOwnershipTransfer, declineOwnershipTransfer } from '../api.ts';
import { CircleCard } from '../components/circle-card';
import { IncomingTransferCard } from '../components/incoming-transfer-card';
import { confirmAcceptTransfer, confirmDeclineTransfer } from '../confirmations.ts';
import { useIncomingTransfers, useMyCircles, useMyId } from '../hooks.ts';
import { describeExpiry, mapAcceptOutcome } from '../transfer.ts';
import { useActionRunner } from '../use-action-runner.ts';
import { NotificationAskCard } from '@/features/notifications/ask-card';
import { ZonePrompt } from '@/features/profile/zone-prompt-card';
import { TodayCard } from '@/features/photos/screens/today-card';
import { MysteryCard } from '@/features/mystery/components/mystery-card';
import { HighlightCards } from '@/features/story/components/highlight-cards';
import { useServiceStatus } from '../../service/provider.tsx';
import { retentionNotice } from '../../service/status.ts';

const NO_NAMES: ReadonlyMap<string, string> = new Map();   // member names are not loaded on Home: the arriving card shows a count

const STEPS = [
  ['Share through the day', 'Add a few photos to the circles you choose.'],
  ['Wait for the reveal', "You can always see your own photos. Your friends' photos stay hidden until the story opens."],
  ['Open it together', "The story opens for everyone at the same moment: the first 6 AM after the last member's day has ended. You see the time in your own time zone."],
] as const;

export function MyCirclesScreen() {
  const router = useRouter();
  const theme = useTheme();
  const me = useMyId();
  const { state } = useAuth();
  const profile = state.status === 'signedIn' && state.profile.kind === 'ready' ? state.profile.profile : null;
  const circles = useMyCircles();
  const incoming = useIncomingTransfers();
  const { refetch: refetchCircles } = circles;
  const { refetch: refetchIncoming } = incoming;
  const refetchBoth = useCallback(async () => {
    await Promise.all([refetchCircles(), refetchIncoming()]);
  }, [refetchCircles, refetchIncoming]);
  const { busy, notice, perform } = useActionRunner(refetchBoth);

  const requests = incoming.resource.status === 'ready' ? incoming.resource.data : [];
  const now = incoming.resource.status === 'ready' ? incoming.resource.at : 0;
  const list = circles.resource.status === 'ready' ? circles.resource.data : null;

  const { status: service } = useServiceStatus();
  const keep = service ? retentionNotice(service, (ms) => new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'long' })) : null;

  return (
    <Screen refreshable backdrop={<DawnBackdrop height={220} />}>
      <View style={styles.top}>
        <ThemedText type="heading">Hello{profile ? `, ${profile.display_name}` : ''}</ThemedText>
        {profile ? <Avatar name={profile.display_name} seed={profile.id} /> : null}
      </View>
      {notice ? <Banner kind={notice.kind} message={notice.text} /> : null}
      {keep ? <Banner kind={keep.kind} message={keep.message} /> : null}
      {keep ? <Button label="Save my photos" variant="secondary" size="sm" onPress={() => router.push('/my-photos')} /> : null}
      {incoming.resource.status === 'error' ? <Banner kind="info" message="We couldn't check for ownership requests just now." /> : null}
      {requests.map((r) => (
        <IncomingTransferCard
          key={r.request_id}
          circleName={r.circle_name}
          fromName={r.from_display_name}
          expires={describeExpiry(r.expires_at, now)}
          busy={busy === `${r.request_id}:accept` ? 'accept' : busy === `${r.request_id}:decline` ? 'decline' : null}
          disabled={busy !== null}
          onAccept={() =>
            confirmAcceptTransfer(r.circle_name, r.from_display_name, () => void perform(`${r.request_id}:accept`, () => acceptOwnershipTransfer(r.request_id), { onSuccess: (o) => mapAcceptOutcome(o, r.circle_name) }))
          }
          onDecline={() =>
            confirmDeclineTransfer(r.circle_name, r.from_display_name, () => void perform(`${r.request_id}:decline`, () => declineOwnershipTransfer(r.request_id), { success: 'Request declined.' }))
          }
        />
      ))}
      {circles.resource.status === 'loading' ? <Loading label="Loading your circles" /> : null}
      {circles.resource.status === 'error' ? <ErrorRetry message={circles.resource.failure.message} onRetry={() => void circles.refetch()} /> : null}
      {list && list.length === 0 ? (
        <>
          <EmptyState title="Your circles will live here" body="A circle is a small private group of close friends. Once you belong to one, its shared days and past memories appear on this screen.">
            <Button label="Create a circle" onPress={() => router.push('/circles/new')} />
            <Button label="Join with a code" variant="secondary" onPress={() => router.push('/circles/join')} />
          </EmptyState>
          <View style={styles.steps}>
            {STEPS.map(([title, body], i) => (
              <View key={title} style={[styles.step, { backgroundColor: theme.backgroundElement, borderColor: theme.border }]}>
                <ThemedText type="bodyStrong">{`${i + 1}. ${title}`}</ThemedText>
                <ThemedText type="caption" themeColor="textSecondary">
                  {body}
                </ThemedText>
              </View>
            ))}
          </View>
        </>
      ) : null}
      <ZonePrompt />
      {list && list.length > 0 ? (
        <>
          <HighlightCards circles={list} names={NO_NAMES} />
          <MysteryCard />
          <TodayCard />
          <NotificationAskCard />
          <View style={styles.list}>
            {list.map((c) => (
              <CircleCard key={c.id} circle={c} isOwner={c.ownerId === me} onPress={() => router.push(`/circles/${c.id}`)} />
            ))}
          </View>
          <View style={styles.actions}>
            <Button label="Create a circle" onPress={() => router.push('/circles/new')} />
            <Button label="Join with a code" variant="secondary" onPress={() => router.push('/circles/join')} />
          </View>
        </>
      ) : null}
      <Button label="Settings" variant="ghost" onPress={() => router.push('/settings')} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  top: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  list: { gap: Spacing.three },
  actions: { gap: Spacing.two },
  steps: { gap: Spacing.two },
  step: { borderWidth: 1, borderRadius: Radius.md, padding: Spacing.three, gap: 2 },
});
