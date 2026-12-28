import { useRouter } from 'expo-router';
import { useCallback, useEffect, useRef } from 'react';
import { AccessibilityInfo, Platform, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ErrorRetry } from '@/components/ui/status-views';
import { SkeletonSection } from '@/features/loading/skeleton';
import { Spacing } from '@/constants/theme';

import { RetryImage } from '../components/retry-image';
import { SectionTimeline } from '../components/section-timeline';
import { nextOptionBoundary, overdueBoundary, summarizeToday } from '../destinations.ts';
import { deadlineText, timeLeftText } from '../eligibility.ts';
import { useMyCircles, useMyContributions, useScheduleNotices, useSectionClock, useSignedUrls, useSubmissionOptions, useTodaySections, useViewerTimeZone, useWaitingCircles } from '../hooks.ts';
import { boundaryAnnouncement, buildDays, nextRefreshAt } from '../sections.ts';
import { serverNow } from '../server-clock.ts';
import { scheduleNoticeText, waitingText } from '../waiting.ts';

/**
 * Today on the home screen: one section timeline per circle (strict time sections) and a short summary for any circle still
 * on a legacy whole-day window. Everything comes from the server; the device clock only words countdowns, and the screen
 * asks again at the next boundary and when the app returns to the foreground.
 */
export function TodayCard({ focusCircleId = null }: { focusCircleId?: string | null } = {}) {
  const router = useRouter();
  const tz = useViewerTimeZone();
  const circles = useMyCircles();
  const options = useSubmissionOptions();
  const sections = useTodaySections();
  const mine = useMyContributions();
  const waitingRes = useWaitingCircles();
  const noticeRes = useScheduleNotices();

  const rows = sections.resource.status === 'ready' ? sections.resource.data : [];
  const opts = options.resource.status === 'ready' ? options.resource.data : [];
  const list = circles.resource.status === 'ready' ? circles.resource.data : [];
  const fetchedAt = Math.max(sections.resource.status === 'ready' ? sections.resource.at : 0, options.resource.status === 'ready' ? options.resource.at : 0);
  const waiting = waitingRes.resource.status === 'ready' ? waitingRes.resource.data : [];
  const notices = noticeRes.resource.status === 'ready' ? noticeRes.resource.data : [];
  const order = list.map((c) => c.id);
  const boundaries = [nextRefreshAt(buildDays(rows, order, fetchedAt, tz)), nextOptionBoundary(opts, fetchedAt), ...waiting.map((w) => w.opensAtMs), ...notices.map((n) => n.closesAtMs)].filter((t): t is number => t !== null);
  const { refetch: refetchSections } = sections;
  const { refetch: refetchOptions } = options;
  const { refetch: refetchWaiting } = waitingRes;
  const { refetch: refetchNotices } = noticeRes;
  const { reload } = mine;
  const refresh = useCallback(() => {
    void refetchSections();
    void refetchOptions();
    void refetchWaiting();
    void refetchNotices();
    void reload();
  }, [refetchSections, refetchOptions, refetchWaiting, refetchNotices, reload]);
  const clockNow = useSectionClock({ refreshAtMs: boundaries.length ? Math.min(...boundaries) : null, overdueBoundary: overdueBoundary(opts, fetchedAt) }, fetchedAt, refresh);
  const now = Math.max(clockNow, fetchedAt);
  const days = buildDays(rows, order, now, tz);

  const legacyIds = new Set(opts.filter((o) => o.sectionCount === null).map((o) => o.circleId));
  const legacy = summarizeToday(opts, now);
  const legacyNow = serverNow(opts.find((o) => o.sectionCount === null), now);
  const legacyPhotos = mine.state.items.filter((m) => legacyIds.has(m.circleId) && opts.some((o) => o.circleId === m.circleId && o.localDate === m.localDate)).slice(0, 6);
  const shownIds = [...days.flatMap((d) => [...d.rows, ...d.past]).filter((v) => v.state === 'shared' && v.postId).map((v) => v.postId ?? ''), ...legacyPhotos.map((m) => m.postId)];
  const url = useSignedUrls(shownIds, 'thumb');
  const add = () => router.push('/add-photo');

  // iOS has no live regions: say a changed state line out loud (Android uses the live region on that line).
  const heard = useRef<ReadonlyMap<string, string>>(new Map());
  const stateKey = days.map((d) => `${d.circleId}:${d.headline}`).join('|');
  useEffect(() => {
    const message = boundaryAnnouncement(heard.current, days, new Map(list.map((c) => [c.id, c.name])));
    heard.current = new Map(days.map((d) => [d.circleId, d.headline]));
    if (message && Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(message);
    // only a changed state line matters, not the objects rebuilt on every render
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stateKey]);

  if (sections.resource.status === 'loading' || options.resource.status === 'loading') return <SkeletonSection label="Checking today" lines={2} />;
  if (sections.resource.status === 'error') return <ErrorRetry message={sections.resource.failure.message} onRetry={refresh} />;
  if (options.resource.status === 'error') return <ErrorRetry message={options.resource.failure.message} onRetry={refresh} />;

  return (
    <View style={styles.stack}>
      <ThemedText type="heading">Today’s moments</ThemedText>
      {days.map((d) => (
        <SectionTimeline key={d.circleId} circleName={list.find((c) => c.id === d.circleId)?.name ?? 'Circle'} day={d} urlFor={url} onAdd={d.circleId === focusCircleId ? undefined : add} />
      ))}
      {legacy.kind !== 'none' ? (
        <Card>
          <ThemedText themeColor="textSecondary">
            {legacy.kind === 'open'
              ? `${legacy.remaining} ${legacy.remaining === 1 ? 'photo' : 'photos'} left across ${legacy.circlesOpen} ${legacy.circlesOpen === 1 ? 'circle' : 'circles'}. ${deadlineText(legacy.closesAtMs, legacyNow, tz)}. ${timeLeftText(legacy.closesAtMs, legacyNow)}.`
              : legacy.kind === 'full'
                ? "You've added all your photos for today."
                : "Photos can't be added right now."}
          </ThemedText>
          {legacyPhotos.length > 0 ? (
            <View style={styles.thumbs}>
              {legacyPhotos.map((m) => (
                <RetryImage key={m.postId} postId={m.postId} variant="thumb" uri={url(m.postId)} label={`Your photo in ${m.circleName}`} compact rounded style={styles.thumb} />
              ))}
            </View>
          ) : null}
          {legacy.kind === 'open' && opts.some((o) => o.sectionCount === null && o.circleId !== focusCircleId && o.hasWindow && o.remaining > 0 && o.closesAtMs > legacyNow) ? <Button label="Add a photo" onPress={add} /> : null}
        </Card>
      ) : null}
      {waiting.map((w) => {
        const text = waitingText(w, tz);
        return (
          <Card key={w.circleId}>
            <ThemedText type="heading">{list.find((c) => c.id === w.circleId)?.name ?? 'Circle'}</ThemedText>
            <ThemedText type="bodyStrong" accessibilityLiveRegion="polite">{text.headline}</ThemedText>
            <ThemedText themeColor="textSecondary">{text.detail}</ThemedText>
          </Card>
        );
      })}
      {notices.map((n) => {
        const text = scheduleNoticeText(n, tz);
        return (
          <Card key={`schedule-${n.circleId}`}>
            <ThemedText type="bodyStrong">{list.find((c) => c.id === n.circleId)?.name ?? 'Circle'}</ThemedText>
            <ThemedText type="bodyStrong" accessibilityLiveRegion="polite">{text.headline}</ThemedText>
            <ThemedText themeColor="textSecondary">{text.detail}</ThemedText>
          </Card>
        );
      })}
      {days.length === 0 && legacy.kind === 'none' && waiting.length === 0 ? <ThemedText themeColor="textSecondary">There are no moments to show right now.</ThemedText> : null}
      <Button label="My photos" variant="secondary" onPress={() => router.push('/my-photos')} />
    </View>
  );
}

const styles = StyleSheet.create({
  stack: { gap: Spacing.three },
  thumbs: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
  thumb: { width: 64, height: 64 },
});
