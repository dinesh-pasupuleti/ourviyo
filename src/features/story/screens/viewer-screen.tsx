import { Image } from 'expo-image';
import { useRouter } from 'expo-router';
import { useMemo, useState } from 'react';
import { FlatList, Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ThemedText } from '@/components/themed-text';
import { Avatar } from '@/components/ui/avatar';
import { Banner } from '@/components/ui/banner';
import { Loading } from '@/components/ui/status-views';
import { Layout, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

import { useMyId } from '../../circles/hooks.ts';
import { useSignedUrls } from '../../photos/hooks';
import { PhotoActions } from '../../safety/photo-actions';
import { collageRows, viewerOrder } from '../collage.ts';
import { ChapterMark, CHAPTER_LABEL, PrivacyCover } from '../components/story-parts';
import { usePrivacyCovered, useStory } from '../hooks.ts';
import type { StoryPost, StoryView } from '../manifest.ts';

/** Fullscreen viewer (docs/STORY_DESIGN.md section 9): paging in collage order, attribution and the full caption. No zoom (P5-D13), no save or share. */
export function ViewerScreen({ storyId, postId }: { storyId: string; postId: string }) {
  const theme = useTheme();
  const router = useRouter();
  const { state, reload } = useStory(storyId);
  const covered = usePrivacyCovered();
  const [done, setDone] = useState<string | null>(null);
  return (
    <SafeAreaView style={[styles.fill, { backgroundColor: theme.background }]}>
      {done ? <Banner kind="success" message={done} /> : null}
      {state.status === 'ready' ? (
        <Pager
          story={state.story}
          startId={postId}
          onClose={() => router.back()}
          onActed={(message) => {
            setDone(message);
            void reload();
          }}
        />
      ) : null}
      {state.status === 'loading' ? <Loading label="Loading photo" /> : null}
      {state.status === 'not_available' || state.status === 'error' ? <Banner kind="info" message="This photo is not available." /> : null}
      {covered ? <PrivacyCover dark={false} background={theme.background} /> : null}
    </SafeAreaView>
  );
}

function Pager({ story, startId, onClose, onActed }: { story: StoryView; startId: string; onClose: () => void; onActed: (message: string) => void }) {
  const me = useMyId();
  const { width } = useWindowDimensions();
  const order = useMemo(() => viewerOrder(collageRows(story.posts, story.manifest?.collageOrder ?? null)), [story]);
  const start = Math.max(0, order.findIndex((p) => p.id === startId));
  const [position, setPosition] = useState(start);
  const index = Math.min(position, Math.max(0, order.length - 1));                 // a photo can leave while the viewer is open
  const near = useMemo(() => order.slice(Math.max(0, index - 1), index + 2).map((p) => p.id), [order, index]);
  const display = useSignedUrls(near, 'display');
  const thumb = useSignedUrls(order.map((p) => p.id), 'thumb');
  const names = useMemo(() => new Map(story.contributors.map((c) => [c.userId, c.displayName])), [story.contributors]);
  const [chrome, setChrome] = useState(true);
  const current = order[index];
  if (!current) return <Banner kind="info" message="This photo is no longer in the highlight." />;
  const nameOf = (p: StoryPost) => names.get(p.userId) ?? 'A friend';

  return (
    <View style={styles.fill}>
      {chrome ? (
        <View style={styles.top}>
          <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} style={styles.icon} hitSlop={8}>
            <ThemedText type="heading">✕</ThemedText>
          </Pressable>
          <ThemedText type="caption" themeColor="textSecondary">{`${index + 1} of ${order.length}`}</ThemedText>
          <View style={styles.chapter}>
            <ChapterMark chapter={current.chapter} size={16} />
            <ThemedText type="caption">{CHAPTER_LABEL[current.chapter]}</ThemedText>
          </View>
        </View>
      ) : null}
      <FlatList
        data={order}
        horizontal
        pagingEnabled
        initialScrollIndex={start}
        getItemLayout={(_, i) => ({ length: width, offset: width * i, index: i })}
        keyExtractor={(p) => p.id}
        showsHorizontalScrollIndicator={false}
        onMomentumScrollEnd={(e) => setPosition(Math.round(e.nativeEvent.contentOffset.x / width))}
        windowSize={3}
        initialNumToRender={1}
        renderItem={({ item, index: i }) => {
          const uri = display(item.id) ?? thumb(item.id);
          return (
            <Pressable style={{ width }} onPress={() => setChrome((c) => !c)} accessibilityLabel={`Photo ${i + 1} of ${order.length} by ${nameOf(item)}, ${CHAPTER_LABEL[item.chapter].toLowerCase()}`}>
              {uri ? <Image source={{ uri }} cachePolicy="memory" contentFit="contain" transition={280} style={styles.fill} accessible={false} /> : null}
            </Pressable>
          );
        }}
      />
      {chrome ? (
        <ScrollView style={styles.panel} contentContainerStyle={styles.panelBody}>
          <View style={styles.who}>
            <Avatar name={nameOf(current)} seed={current.userId} size={32} />
            <ThemedText type="bodyStrong">{nameOf(current)}</ThemedText>
          </View>
          {current.caption ? <ThemedText type="body">{current.caption}</ThemedText> : null}
          {current.userId !== me ? <PhotoActions key={current.id} postId={current.id} authorId={current.userId} authorName={nameOf(current)} onDone={onActed} /> : null}
        </ScrollView>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  top: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: Spacing.two },
  icon: { width: Layout.minTouch, height: Layout.minTouch, alignItems: 'center', justifyContent: 'center' },
  chapter: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two, paddingRight: Spacing.two },
  panel: { maxHeight: 260 },
  panelBody: { padding: Spacing.three, gap: Spacing.two },
  who: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
});
