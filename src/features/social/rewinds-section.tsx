import { useRouter } from 'expo-router';
import { ScrollView, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Button } from '@/components/ui/button';
import { Elevation, Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

import { RetryImage } from '../photos/components/retry-image';
import { useSignedUrls } from '../photos/hooks';
import { useResource } from '../circles/use-resource.ts';
import { fetchRewinds } from './api.ts';
import { weekLabel } from './model.ts';

/** "Weekly rewinds": one cinematic recap per completed Monday to Sunday week, newest first. Shown only when there is at least one. */
export function RewindsSection({ circleId }: { circleId: string | null }) {
  const router = useRouter();
  const theme = useTheme();
  const { resource } = useResource(() => fetchRewinds(circleId));
  const rows = resource.status === 'ready' ? resource.data : [];
  const covers = useSignedUrls(rows.map((r) => r.coverPostId).filter((x): x is string => !!x), 'thumb');
  if (rows.length === 0) return null;
  return (
    <View style={styles.wrap} testID="rewinds-section">
      <ThemedText type="heading" style={styles.title}>Weekly rewinds</ThemedText>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.row}>
        {rows.map((r) => {
          const label = weekLabel(r.weekStart);
          const cover = r.coverPostId ? covers(r.coverPostId) : null;
          return (
            <View key={r.rewindId} style={[styles.card, Elevation.card, { backgroundColor: theme.backgroundElement, borderColor: theme.border }]} testID="rewind-card">
              <View style={[styles.cover, { backgroundColor: theme.backgroundSelected }]}>
                {r.coverPostId ? <RetryImage postId={r.coverPostId} variant="thumb" uri={cover} recyclingKey={r.rewindId} transition={180} compact style={StyleSheet.absoluteFill} /> : null}
              </View>
              <View style={styles.text}>
                <ThemedText type="bodyStrong">{label}</ThemedText>
                {circleId ? null : <ThemedText type="caption" themeColor="textSecondary">{r.circleName}</ThemedText>}
                <ThemedText type="micro" themeColor="textSecondary">{`${r.momentCount} moment${r.momentCount === 1 ? '' : 's'} from ${r.photoTotal} photos`}</ThemedText>
              </View>
              <Button label="Play Rewind" size="sm" accessibilityLabel={`Play Rewind, ${label}, ${r.circleName}`} onPress={() => router.push({ pathname: '/story/[storyId]', params: { storyId: r.rewindId } })} />
              <Button label="Browse Photos" size="sm" variant="secondary" accessibilityLabel={`Browse Photos, ${label}, ${r.circleName}`} onPress={() => router.push({ pathname: '/story/[storyId]/collage', params: { storyId: r.rewindId } })} />
            </View>
          );
        })}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: Spacing.two, paddingBottom: Spacing.three },
  title: { paddingHorizontal: Spacing.three },
  row: { paddingHorizontal: Spacing.three, gap: Spacing.three },
  card: { width: 220, borderRadius: Radius.lg, borderWidth: 1, padding: Spacing.two + 2, gap: Spacing.two },
  cover: { height: 120, borderRadius: Radius.md, overflow: 'hidden' },
  text: { gap: 2 },
});
