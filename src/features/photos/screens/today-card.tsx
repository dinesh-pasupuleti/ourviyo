import { useRouter } from 'expo-router';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Banner } from '@/components/ui/banner';
import { Spacing } from '@/constants/theme';

import { PhotoImage } from '../components/photo-image';
import { summarizeToday } from '../destinations.ts';
import { deadlineText, timeLeftText } from '../eligibility.ts';
import { useMyContributions, useSignedUrls, useSubmissionOptions, useViewerTimeZone } from '../hooks.ts';

/** Home card: add a photo, how many are left, the deadline and my own thumbnails for today. Everything shown comes from the server. */
export function TodayCard() {
  const router = useRouter();
  const tz = useViewerTimeZone();
  const options = useSubmissionOptions();
  const mine = useMyContributions();
  const rows = options.resource.status === 'ready' ? options.resource.data : null;
  const now = options.resource.status === 'ready' ? options.resource.at : 0;
  const today = rows ? [...new Map(mine.state.items.filter((m) => rows.some((o) => o.circleId === m.circleId && o.localDate === m.localDate)).map((m) => [m.postId, m])).values()] : [];
  const shown = today.slice(0, 6);
  const url = useSignedUrls(shown.map((m) => m.postId), 'thumb');

  if (options.resource.status === 'loading') return null;
  if (options.resource.status === 'error') return <Banner kind="info" message="We couldn't check today's photo status. Pull to refresh or try again in a moment." />;
  const summary = summarizeToday(rows ?? [], now);
  if (summary.kind === 'none') return null;

  const title = 'Today';
  const body =
    summary.kind === 'open'
      ? `${summary.remaining} ${summary.remaining === 1 ? 'photo' : 'photos'} left across ${summary.circlesOpen} ${summary.circlesOpen === 1 ? 'circle' : 'circles'}. ${deadlineText(summary.closesAtMs, now, tz)}. ${timeLeftText(summary.closesAtMs, now)}.`
      : summary.kind === 'full'
        ? "You've added all your photos for today. You can still replace or remove them in My photos."
        : "Photos can't be added right now. The deadline may have passed, or a new day hasn't started yet.";

  return (
    <Card accessibilityLabel={`${title}. ${body}`}>
      <ThemedText type="heading">{title}</ThemedText>
      <ThemedText themeColor="textSecondary">{body}</ThemedText>
      {shown.length > 0 ? (
        <View style={styles.thumbs}>
          {shown.map((m) => (
            <PhotoImage key={m.postId} uri={url(m.postId)} label={`Your photo in ${m.circleName}`} style={styles.thumb} />
          ))}
        </View>
      ) : null}
      <Button label="Add a photo" size="lg" disabled={summary.kind !== 'open'} onPress={() => router.push('/add-photo')} />
      <Button label="My photos" variant="secondary" onPress={() => router.push('/my-photos')} />
    </Card>
  );
}

const styles = StyleSheet.create({
  thumbs: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
  thumb: { width: 64, height: 64 },
});
