import { useRouter } from 'expo-router';
import { useCallback } from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ErrorRetry, Loading } from '@/components/ui/status-views';
import { Spacing } from '@/constants/theme';

import { PhotoImage } from '../components/photo-image';
import { SectionTimeline } from '../components/section-timeline';
import { nextOptionBoundary, summarizeToday } from '../destinations.ts';
import { deadlineText, timeLeftText } from '../eligibility.ts';
import { useMyCircles, useMyContributions, useSectionClock, useSignedUrls, useSubmissionOptions, useTodaySections, useViewerTimeZone } from '../hooks.ts';
import { buildDays, nextRefreshAt } from '../sections.ts';

/**
 * Today on the home screen: one section timeline per circle (strict time sections) and a short summary for any circle still
 * on a legacy whole-day window. Everything comes from the server; the device clock only words countdowns, and the screen
 * asks again at the next boundary and when the app returns to the foreground.
 */
export function TodayCard() {
  const router = useRouter();
  const tz = useViewerTimeZone();
  const circles = useMyCircles();
  const options = useSubmissionOptions();
  const sections = useTodaySections();
  const mine = useMyContributions();

  const rows = sections.resource.status === 'ready' ? sections.resource.data : [];
  const opts = options.resource.status === 'ready' ? options.resource.data : [];
  const list = circles.resource.status === 'ready' ? circles.resource.data : [];
  const fetchedAt = Math.max(sections.resource.status === 'ready' ? sections.resource.at : 0, options.resource.status === 'ready' ? options.resource.at : 0);
  const order = list.map((c) => c.id);
  const boundaries = [nextRefreshAt(buildDays(rows, order, fetchedAt, tz)), nextOptionBoundary(opts, fetchedAt)].filter((t): t is number => t !== null);
  const { refetch: refetchSections } = sections;
  const { refetch: refetchOptions } = options;
  const { reload } = mine;
  const refresh = useCallback(() => {
    void refetchSections();
    void refetchOptions();
    void reload();
  }, [refetchSections, refetchOptions, reload]);
  const clockNow = useSectionClock(boundaries.length ? Math.min(...boundaries) : null, refresh);
  const now = Math.max(clockNow, fetchedAt);
  const days = buildDays(rows, order, now, tz);

  const legacyIds = new Set(opts.filter((o) => o.sectionCount === null).map((o) => o.circleId));
  const legacy = summarizeToday(opts, now);
  const legacyPhotos = mine.state.items.filter((m) => legacyIds.has(m.circleId) && opts.some((o) => o.circleId === m.circleId && o.localDate === m.localDate)).slice(0, 6);
  const shownIds = [...days.flatMap((d) => [...d.rows, ...d.past]).filter((v) => v.state === 'shared' && v.postId).map((v) => v.postId ?? ''), ...legacyPhotos.map((m) => m.postId)];
  const url = useSignedUrls(shownIds, 'thumb');
  const add = () => router.push('/add-photo');

  if (sections.resource.status === 'loading' || options.resource.status === 'loading') return <Loading label="Checking today" />;
  if (sections.resource.status === 'error') return <ErrorRetry message={sections.resource.failure.message} onRetry={refresh} />;
  if (options.resource.status === 'error') return <ErrorRetry message={options.resource.failure.message} onRetry={refresh} />;

  return (
    <View style={styles.stack}>
      <ThemedText type="heading">Today</ThemedText>
      {days.map((d) => (
        <SectionTimeline key={d.circleId} circleName={list.find((c) => c.id === d.circleId)?.name ?? 'Circle'} day={d} urlFor={url} onAdd={add} />
      ))}
      {legacy.kind !== 'none' ? (
        <Card>
          <ThemedText themeColor="textSecondary">
            {legacy.kind === 'open'
              ? `${legacy.remaining} ${legacy.remaining === 1 ? 'photo' : 'photos'} left across ${legacy.circlesOpen} ${legacy.circlesOpen === 1 ? 'circle' : 'circles'}. ${deadlineText(legacy.closesAtMs, now, tz)}. ${timeLeftText(legacy.closesAtMs, now)}.`
              : legacy.kind === 'full'
                ? "You've added all your photos for today."
                : "Photos can't be added right now."}
          </ThemedText>
          {legacyPhotos.length > 0 ? (
            <View style={styles.thumbs}>
              {legacyPhotos.map((m) => (
                <PhotoImage key={m.postId} uri={url(m.postId)} label={`Your photo in ${m.circleName}`} style={styles.thumb} />
              ))}
            </View>
          ) : null}
          {legacy.kind === 'open' ? <Button label="Add a photo" onPress={add} /> : null}
        </Card>
      ) : null}
      {days.length === 0 && legacy.kind === 'none' ? <ThemedText themeColor="textSecondary">There are no moments to show right now.</ThemedText> : null}
      <Button label="My photos" variant="secondary" onPress={() => router.push('/my-photos')} />
    </View>
  );
}

const styles = StyleSheet.create({
  stack: { gap: Spacing.three },
  thumbs: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
  thumb: { width: 64, height: 64 },
});
