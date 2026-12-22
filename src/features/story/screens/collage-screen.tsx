import { useRouter } from 'expo-router';
import { useMemo, useState, type ReactNode } from 'react';
import { FlatList, Pressable, StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ThemedText } from '@/components/themed-text';
import { Avatar } from '@/components/ui/avatar';
import { BackButton } from '@/components/ui/back-button';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { ErrorRetry, Loading } from '@/components/ui/status-views';
import { Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

import { RetryImage } from '../../photos/components/retry-image';
import { useSignedUrls } from '../../photos/hooks';
import { collageRows, type CollageRow } from '../collage.ts';
import { ChapterMark, CHAPTER_LABEL, PrivacyCover } from '../components/story-parts';
import { weekLabel } from '../../social/model.ts';
import { namesLine, storyDateLabel } from '../format.ts';
import { usePrivacyCovered, useStory } from '../hooks.ts';
import type { StoryPost, StoryView } from '../manifest.ts';

const GAP = Spacing.one;

/** Interactive daily collage (docs/STORY_DESIGN.md section 8): every photo, grouped by chapter; also the fallback while updating. */
export function CollageScreen({ storyId }: { storyId: string }) {
  const router = useRouter();
  const theme = useTheme();
  const { state, reload } = useStory(storyId);
  const covered = usePrivacyCovered();
  return (
    <SafeAreaView style={[styles.fill, { backgroundColor: theme.background }]}>
      <View style={styles.top}>
        <BackButton onPress={() => router.back()} />
      </View>
      {state.status === 'loading' ? <Loading label="Loading photos" /> : null}
      {state.status === 'error' ? <ErrorRetry message={state.failure.message} onRetry={() => void reload()} /> : null}
      {state.status === 'not_available' ? <Banner kind="info" message="This highlight is not available." /> : null}
      {state.status === 'ready' ? <Collage story={state.story} onPlay={() => router.replace({ pathname: '/story/[storyId]', params: { storyId } })} onOpen={(postId) => router.push({ pathname: '/story/[storyId]/photo/[postId]', params: { storyId, postId } })} /> : null}
      {covered ? <PrivacyCover dark={false} background={theme.background} /> : null}
    </SafeAreaView>
  );
}

function Collage({ story, onPlay, onOpen }: { story: StoryView; onPlay: () => void; onOpen: (postId: string) => void }) {
  const theme = useTheme();
  const rows = useMemo(() => collageRows(story.posts, story.manifest?.collageOrder ?? null), [story]);
  const thumb = useSignedUrls(story.posts.map((p) => p.id), 'thumb');
  const names = useMemo(() => new Map(story.contributors.map((c) => [c.userId, c.displayName])), [story.contributors]);
  const nameOf = (userId: string) => names.get(userId) ?? 'A friend';
  const unsupported = !story.updating && story.manifest === null && story.manifestProblem !== null;

  const tile = (p: StoryPost, size: number, style?: object) => (
    <Pressable
      key={p.id}
      accessibilityRole="button"
      accessibilityLabel={`Photo by ${nameOf(p.userId)}, ${CHAPTER_LABEL[p.chapter].toLowerCase()}${p.caption ? `. Caption: ${p.caption}` : ''}`}
      accessibilityHint="Opens full screen"
      onPress={() => onOpen(p.id)}
      style={({ pressed }) => [styles.tile, { width: size, height: size, backgroundColor: theme.backgroundElement, opacity: pressed ? 0.85 : 1 }, style]}>
      <RetryImage postId={p.id} variant="thumb" uri={thumb(p.id)} recyclingKey={p.id} transition={180} compact style={StyleSheet.absoluteFill} />
      <View style={styles.tileAvatar}>
        <Avatar name={nameOf(p.userId)} seed={p.userId} size={20} />
      </View>
      {p.caption ? <ThemedText type="micro" style={styles.captionGlyph}>❝</ThemedText> : null}
    </Pressable>
  );

  const renderRow = ({ item }: { item: CollageRow }) => <Row item={item} tile={tile} />;
  return (
    <FlatList
      data={rows}
      keyExtractor={(r) => r.key}
      renderItem={renderRow}
      contentContainerStyle={styles.list}
      initialNumToRender={6}
      windowSize={5}
      removeClippedSubviews
      ListHeaderComponent={
        <View style={styles.header}>
          <ThemedText type="title">{story.rewind ? `Weekly rewind · ${weekLabel(story.localDate)}` : storyDateLabel(story.localDate)}</ThemedText>
          <ThemedText type="body" themeColor="textSecondary">{story.circleName}</ThemedText>
          <ThemedText type="caption" themeColor="textSecondary">{`${story.posts.length} photo${story.posts.length === 1 ? '' : 's'} by ${namesLine(story.contributors.map((c) => c.displayName))}`}</ThemedText>
          {story.updating ? <Banner kind="info" message="This highlight is updating after a change. The story will be back shortly." /> : null}
          {unsupported ? <Banner kind="info" message="Update Ourviyo to play this story. You can still browse every photo." /> : null}
          {story.manifest ? <Button label={story.rewind ? 'Play Rewind' : 'Play story'} onPress={onPlay} /> : null}
        </View>
      }
    />
  );
}

function Row({ item, tile }: { item: CollageRow; tile: (p: StoryPost, size: number, style?: object) => ReactNode }) {
  const [width, setWidth] = useWidth();
  const cell = Math.floor((width - GAP * 2) / 3);
  if (item.kind === 'header') {
    return (
      <View style={styles.section} onLayout={setWidth}>
        <ChapterMark chapter={item.chapter} size={16} />
        <ThemedText type="heading">{CHAPTER_LABEL[item.chapter]}</ThemedText>
        <ThemedText type="micro" themeColor="textSecondary">{`${item.count} photo${item.count === 1 ? '' : 's'}`}</ThemedText>
      </View>
    );
  }
  return (
    <View style={styles.row} onLayout={setWidth}>
      {width === 0 ? null : item.kind === 'single' ? (
        tile(item.post, cell * 2 + GAP)
      ) : item.kind === 'halves' ? (
        item.posts.map((p) => tile(p, Math.floor((width - GAP) / 2)))
      ) : item.kind === 'triple' ? (
        item.posts.map((p) => tile(p, cell))
      ) : (
        <View style={[styles.feature, item.side === 'right' && styles.reverse]}>
          {tile(item.big, cell * 2 + GAP)}
          <View style={styles.stack}>{item.small.map((p) => tile(p, cell))}</View>
        </View>
      )}
    </View>
  );
}

function useWidth(): [number, (e: LayoutChangeEvent) => void] {
  const [w, setW] = useState(0);
  return [w, (e) => setW(Math.round(e.nativeEvent.layout.width))];
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  top: { paddingHorizontal: Spacing.three },
  list: { paddingHorizontal: Spacing.three, paddingBottom: Spacing.five, gap: GAP },
  header: { gap: Spacing.two, paddingBottom: Spacing.three },
  section: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two, paddingTop: Spacing.four, paddingBottom: Spacing.two },
  row: { flexDirection: 'row', gap: GAP },
  feature: { flexDirection: 'row', gap: GAP },
  reverse: { flexDirection: 'row-reverse' },
  stack: { gap: GAP },
  tile: { borderRadius: Radius.sm, overflow: 'hidden' },
  tileAvatar: { position: 'absolute', left: 4, bottom: 4 },
  captionGlyph: { position: 'absolute', right: 6, bottom: 4 },
});
