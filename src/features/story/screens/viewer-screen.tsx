import { useRouter } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { FlatList, Platform, Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { GestureDetector } from 'react-native-gesture-handler';
import Animated from 'react-native-reanimated';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';

import { ThemedText } from '@/components/themed-text';
import { Avatar } from '@/components/ui/avatar';
import { Banner } from '@/components/ui/banner';
import { Loading } from '@/components/ui/status-views';
import { Layout, Motion, Spacing } from '@/constants/theme';
import { useSwipeDismiss } from '@/hooks/use-swipe-dismiss';
import { useTheme } from '@/hooks/use-theme';

import { useMyId } from '../../circles/hooks.ts';
import { useSignedUrls } from '../../photos/hooks';
import { RetryImage } from '../../photos/components/retry-image';
import { PhotoActions } from '../../safety/photo-actions';
import { CommentsSheet } from '../../social/comments-sheet';
import { ReactionBar } from '../../social/reaction-bar';
import { usePhotoSocial } from '../../social/use-photo-social';
import { Button } from '@/components/ui/button';
import { collageRows, viewerOrder } from '../collage.ts';
import { ChapterMark, CHAPTER_LABEL, PrivacyCover } from '../components/story-parts';
import { usePrivacyCovered, useStory } from '../hooks.ts';
import type { StoryPost, StoryView } from '../manifest.ts';

/** Fullscreen viewer (docs/STORY_DESIGN.md section 9): paging in collage order, attribution and the full caption. No zoom (P5-D13), no save or share. */
/** `openThread`: opened from a comment or reply notification: the comments sheet opens on that top-level comment's thread; `openItem` is the exact
 *  comment or reply to scroll to and highlight; `openNonce` changes on every tap so a repeated tap reacts again. */
export function ViewerScreen({ storyId, postId, openThread, openItem, openNonce }: { storyId: string; postId: string; openThread?: string; openItem?: string; openNonce?: string }) {
  const theme = useTheme();
  const router = useRouter();
  const { state, reload } = useStory(storyId);
  const covered = usePrivacyCovered();
  const [done, setDone] = useState<string | null>(null);
  const close = useCallback(() => router.back(), [router]);
  const swipe = useSwipeDismiss({ onDismiss: close });
  return (
    <View style={styles.fill}>
    <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: theme.background }, swipe.backdropStyle]} />
    <Animated.View style={[styles.fill, swipe.contentStyle]}>
    <SafeAreaView style={styles.fill}>
      {done ? <Banner kind="success" message={done} /> : null}
      {state.status === 'ready' ? (
        <Pager
          story={state.story}
          startId={postId}
          key={postId}
          openThread={openThread}
          openItem={openItem}
          openNonce={openNonce}
          onClose={close}
          gesture={swipe.gesture}
          onActed={(message) => {
            setDone(message);
            void reload();
          }}
        />
      ) : null}
      {state.status === 'loading' ? <Loading label="Loading photo" /> : null}
      {state.status === 'not_available' || state.status === 'error' ? <Banner kind="info" message="This photo is not available." /> : null}
    </SafeAreaView>
    </Animated.View>
    {covered ? <PrivacyCover dark={false} background={theme.background} /> : null}
    </View>
  );
}

function Pager({ story, startId, openThread, openItem, openNonce, onClose, onActed, gesture }: { story: StoryView; startId: string; openThread?: string; openItem?: string; openNonce?: string; onClose: () => void; onActed: (message: string) => void; gesture: ReturnType<typeof useSwipeDismiss>['gesture'] }) {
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
  const social = usePhotoSocial(useMemo(() => order.map((p) => p.id), [order]));
  const [commentsFor, setCommentsFor] = useState<string | null>(openThread ? startId : null);
  // another notification tapped while this photo is already open: open (or keep open) the comments for it
  const openKey = openThread ? `${startId}|${openItem ?? ''}|${openNonce ?? ''}` : null;
  const [seenKey, setSeenKey] = useState(openKey);
  if (openKey !== seenKey) {
    setSeenKey(openKey);
    if (openKey) setCommentsFor(startId);
  }
  const [socialError, setSocialError] = useState<string | null>(null);
  // Web only: the photo area gets an explicit height = the window minus the safe-area insets, the top bar and the caption panel (both measured, so
  // a longer caption or more buttons shrinks the photo instead of pushing Report and Block off the screen). A horizontal list gives its pages the
  // list's height on a phone, but in the browser a page with only a width collapses to 0 px, and one sized from its own measured height can
  // never shrink again (the screen container there grows with its content).
  const { height: windowHeight } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [topHeight, setTopHeight] = useState(0);
  const [panelHeight, setPanelHeight] = useState(0);
  const photoHeight = Math.max(120, Math.floor(windowHeight - insets.top - insets.bottom - topHeight - panelHeight));
  const current = order[index];
  if (!current) return <Banner kind="info" message="This photo is no longer in the highlight." />;
  const nameOf = (p: StoryPost) => names.get(p.userId) ?? 'A friend';
  const fade = { opacity: chrome ? 1 : 0, transitionProperty: 'opacity' as const, transitionDuration: Motion.quick };

  return (
    <View style={styles.fill}>
      <Animated.View style={[styles.top, fade]} pointerEvents={chrome ? 'auto' : 'none'} onLayout={(e) => setTopHeight(Math.round(e.nativeEvent.layout.height))}>
          <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} style={styles.icon} hitSlop={8}>
            <ThemedText type="heading">✕</ThemedText>
          </Pressable>
          <ThemedText type="caption" themeColor="textSecondary">{`${index + 1} of ${order.length}`}</ThemedText>
          <View style={styles.chapter}>
            <ChapterMark chapter={current.chapter} size={16} />
            <ThemedText type="caption">{CHAPTER_LABEL[current.chapter]}</ThemedText>
          </View>
      </Animated.View>
      <GestureDetector gesture={gesture}>
      <View style={Platform.OS === 'web' ? { height: photoHeight } : styles.fill} collapsable={false}>
      <FlatList
        data={order}
        style={styles.list}
        horizontal
        pagingEnabled
        initialScrollIndex={start}
        getItemLayout={(_, i) => ({ length: width, offset: width * i, index: i })}
        keyExtractor={(p) => p.id}
        showsHorizontalScrollIndicator={false}
        onMomentumScrollEnd={(e) => setPosition(Math.round(e.nativeEvent.contentOffset.x / width))}
        // The browser does not always send "momentum end" (a swipe that lands on a page, a scripted scroll), and the counter, caption and the
        // Report/Block buttons must always belong to the photo that is on screen: follow the scroll position itself.
        onScroll={Platform.OS === 'web' ? (e) => setPosition(Math.round(e.nativeEvent.contentOffset.x / width)) : undefined}
        scrollEventThrottle={32}
        // On a phone only the pages near the one on screen are mounted. In the browser every page stays mounted (at most a few dozen): with
        // pages unmounted, scroll-snapping lands on the wrong page after a fast swipe, because only mounted pages are snap points.
        windowSize={Platform.OS === 'web' ? 41 : 3}
        initialNumToRender={Platform.OS === 'web' ? order.length : 1}
        renderItem={({ item, index: i }) => {
          const small = thumb(item.id);
          const uri = display(item.id) ?? small;
          return (
            <Pressable style={Platform.OS === 'web' ? { width, height: photoHeight } : { width }} onPress={() => setChrome((c) => !c)} accessibilityLabel={`Photo ${i + 1} of ${order.length} by ${nameOf(item)}, ${CHAPTER_LABEL[item.chapter].toLowerCase()}`}>
              <RetryImage postId={item.id} variant="display" uri={uri} placeholderUri={small} fit="contain" recyclingKey={item.id} transition={Motion.base} style={styles.fill} />
            </Pressable>
          );
        }}
      />
      </View>
      </GestureDetector>
      <Animated.View style={fade} pointerEvents={chrome ? 'auto' : 'none'} onLayout={(e) => setPanelHeight(Math.round(e.nativeEvent.layout.height))}>
        <ScrollView style={styles.panel} contentContainerStyle={styles.panelBody}>
          <View style={styles.who}>
            <Avatar name={nameOf(current)} seed={current.userId} size={32} />
            <ThemedText type="bodyStrong" style={styles.fill}>{nameOf(current)}</ThemedText>
            <Button
              label={social.get(current.id).comments > 0 ? `Comments (${social.get(current.id).comments})` : 'Comment'}
              size="sm"
              variant="secondary"
              onPress={() => setCommentsFor(current.id)}
            />
          </View>
          {current.caption ? <ThemedText type="body">{current.caption}</ThemedText> : null}
          {socialError ? <Banner kind="error" message={socialError} /> : null}
          <ReactionBar
            social={social.get(current.id)}
            onReact={(next) => {
              setSocialError(null);
              void social.react(current.id, next).then((m) => m && setSocialError(m));
            }}
          />
          {current.userId !== me ? <PhotoActions key={current.id} postId={current.id} authorId={current.userId} authorName={nameOf(current)} onDone={onActed} /> : null}
        </ScrollView>
      </Animated.View>
      {commentsFor ? (
        <CommentsSheet
          key={commentsFor}
          postId={commentsFor}
          authorName={commentsFor === current.id ? (current.userId === me ? 'you' : nameOf(current)) : 'them'}
          visible
          onClose={() => setCommentsFor(null)}
          onCountChange={(d) => social.bumpComments(commentsFor, d)}
          focusThread={commentsFor === startId ? openThread : undefined}
          focusItem={commentsFor === startId ? openItem : undefined}
          focusNonce={commentsFor === startId ? openNonce : undefined}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  // minHeight 0: a flex child never shrinks below its content by default, so a taller caption panel pushed Report and Block off the screen
  fill: { flex: 1, minHeight: 0 },
  list: { flex: 1, minHeight: 0 },
  top: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: Spacing.two },
  icon: { width: Layout.minTouch, height: Layout.minTouch, alignItems: 'center', justifyContent: 'center' },
  chapter: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two, paddingRight: Spacing.two },
  panel: { maxHeight: 260 },
  panelBody: { padding: Spacing.three, gap: Spacing.two },
  who: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
});
