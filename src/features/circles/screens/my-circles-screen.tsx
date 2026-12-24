import { useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Avatar } from '@/components/ui/avatar';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { PressableScale } from '@/components/ui/pressable-scale';
import { Screen } from '@/components/ui/screen';
import { ErrorRetry } from '@/components/ui/status-views';
import { useOnline } from '@/features/loading/foreground.ts';
import { HomeSkeleton } from '@/features/loading/skeleton';
import { useTheme } from '@/hooks/use-theme';
import { Colors, Radius, Spacing } from '@/constants/theme';
import { baseColorFor, environmentFor, patchFor } from '@/features/home/environment.ts';
import { HomeEnvironment } from '@/features/home/home-environment';
import { ThemePatchContext } from '@/hooks/theme-patch';
import { CelebrationCard } from '@/features/home/celebration-card';
import { CircleFocus } from '@/features/home/circle-focus';
import { MemoryVault } from '@/features/home/memory-vault';
import { greetingFor, hourIn, periodFor, TAGLINE } from '@/features/home/period.ts';
import { useViewerTimeZone } from '@/features/photos/hooks';
import { useAuth } from '@/features/auth/provider';

import { acceptOwnershipTransfer, declineOwnershipTransfer } from '../api.ts';
import { CircleCard } from '../components/circle-card';
import { IncomingTransferCard } from '../components/incoming-transfer-card';
import { confirmAcceptTransfer, confirmDeclineTransfer } from '../confirmations.ts';
import { useIncomingTransfers, useMyCircles, useMyId } from '../hooks.ts';
import { describeExpiry, mapAcceptOutcome } from '../transfer.ts';
import { useActionRunner } from '../use-action-runner.ts';
import { NotificationAskCard } from '@/features/notifications/ask-card';
import { SocialAskCard } from '@/features/notifications/social-ask-card';
import { ZonePrompt } from '@/features/profile/zone-prompt-card';
import { TodayCard } from '@/features/photos/screens/today-card';
import { useServiceStatus } from '../../service/provider.tsx';
import { retentionNotice } from '../../service/status.ts';

const STEPS = [
  ['Share through the day', 'Add a few photos to the circles you choose.'],
  ['Wait for the reveal', "You can always see your own photos. Your friends' photos stay hidden until the story opens."],
  ['Open it together', "The story opens for everyone at the same moment: the first 6 AM after the last member's day has ended. You see the time in your own time zone."],
] as const;

export function MyCirclesScreen() {
  const router = useRouter();
  const theme = useTheme();
  const me = useMyId();
  const [focusId, setFocusId] = useState<string | null>(null);
  const tz = useViewerTimeZone();
  const [hourNow, setHourNow] = useState(() => hourIn(tz, Date.now()));
  useEffect(() => {
    const i = setInterval(() => setHourNow(hourIn(tz, Date.now())), 60_000);
    return () => clearInterval(i);
  }, [tz]);
  const period = periodFor(hourNow);
  const dark = theme.background === Colors.dark.background;
  const env = environmentFor(period, dark);
  const patch = patchFor(env);
  const [headerEnd, setHeaderEnd] = useState(144);      // where the greeting row ends, so the sun and clouds sit just below it however the greeting wraps
  const ink = { text: env.text, secondary: env.textSecondary };
  const { state } = useAuth();
  const profile = state.status === 'signedIn' && state.profile.kind === 'ready' ? state.profile.profile : null;
  const circles = useMyCircles();
  const incoming = useIncomingTransfers();
  const online = useOnline();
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
    <ThemePatchContext.Provider value={patch}>
    <Screen refreshable surface={baseColorFor(env)} backdrop={<HomeEnvironment env={env} headerEnd={headerEnd} />}>
      <View style={styles.top} onLayout={(e) => { const end = Math.round(e.nativeEvent.layout.y + e.nativeEvent.layout.height); setHeaderEnd((was) => (was === end ? was : end)); }}>
        <View style={styles.greet} accessibilityRole="header">
          <ThemedText type="title" style={{ color: ink.text }} testID="greeting">{greetingFor(period, profile?.display_name ?? null)}</ThemedText>
          <ThemedText type="caption" style={{ color: ink.secondary }} testID="tagline">{list && list.length === 0 ? 'Start a circle with the people you love.' : TAGLINE[period]}</ThemedText>
        </View>
        {profile ? (
          <PressableScale onPress={() => router.push('/settings')} accessibilityRole="button" accessibilityLabel="Profile and settings" accessibilityHint="Opens your profile, picture and settings" hitSlop={8} style={styles.profileBtn} testID="home-profile-button">
            <Avatar name={profile.display_name} seed={profile.id} size={48} />
          </PressableScale>
        ) : null}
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
      {!online || (circles.resource.status === 'ready' && circles.resource.stale) ? (
        <View style={styles.stale}>
          <Banner kind="info" message={!online ? "You're offline. Showing what we last loaded; it updates when you're back." : "We couldn't refresh just now. Showing what we last loaded."} />
          {online ? <Button label="Try again" variant="secondary" size="sm" onPress={() => void refetchBoth()} /> : null}
        </View>
      ) : null}
      {circles.resource.status === 'loading' ? <HomeSkeleton /> : null}
      {circles.resource.status === 'error' ? <ErrorRetry message={circles.resource.failure.message} onRetry={() => void circles.refetch()} /> : null}
      {list && list.length === 0 ? (
        <>
          <EmptyState title="Your circles will live here" body="A circle is a small private group of close friends. Once you belong to one, its shared days and past memories appear on this screen.">
            <Button label="Create a circle" onPress={() => router.push('/circles/new')} />
            <Button label="Join with a code" variant="secondary" onPress={() => router.push('/circles/join')} />
          </EmptyState>
          <View style={styles.steps}>
            {STEPS.map(([title, body], i) => (
              <View key={title} style={[styles.step, { backgroundColor: env.card, borderColor: env.border }]}>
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
          <CelebrationCard circles={list} tz={tz} />
          <MemoryVault circles={list} />
          <CircleFocus circles={list} me={me} picked={focusId} onPick={setFocusId} />
          <TodayCard focusCircleId={focusId ?? list[0]?.id ?? null} />
          <NotificationAskCard />
          <SocialAskCard />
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
    </ThemePatchContext.Provider>
  );
}

const styles = StyleSheet.create({
  top: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: Spacing.three, minHeight: 120, paddingTop: Spacing.two },
  greet: { flex: 1, gap: 2 },
  profileBtn: { width: 52, height: 52, borderRadius: 26, alignItems: 'center', justifyContent: 'center' },
  list: { gap: Spacing.three },
  stale: { gap: Spacing.two },
  actions: { gap: Spacing.two },
  steps: { gap: Spacing.two },
  step: { borderWidth: 1, borderRadius: Radius.md, padding: Spacing.three, gap: 2 },
});
