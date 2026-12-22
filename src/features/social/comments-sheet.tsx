import { useEffect, useState } from 'react';
import { FlatList, Modal, Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ThemedText } from '@/components/themed-text';
import { Avatar } from '@/components/ui/avatar';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { TextField } from '@/components/ui/text-field';
import { Layout, Motion, Radius, Spacing } from '@/constants/theme';
import { useReducedMotion } from '@/hooks/use-reduced-motion';
import { useTheme } from '@/hooks/use-theme';

import { REPORT_REASONS, type ReportReason } from '../safety/reasons.ts';
import { COMMENT_PAGE, fetchComments, fetchReactors, postComment, removeComment, reportComment } from './api.ts';
import { COMMENT_MAX, emojiFor, relativeTime, type Comment, type Reactor } from './model.ts';
import { useKeyboardInset } from './use-keyboard-inset.ts';

type Props = {
  postId: string;
  authorName: string;
  visible: boolean;
  onClose: () => void;
  /** +1 / -1 on the comment count shown behind the sheet. */
  onCountChange: (delta: number) => void;
};

/** The bottom sheet of one photo: who reacted, then the comments (newest first), and a box to add one. */
export function CommentsSheet({ postId, authorName, visible, onClose, onCountChange }: Props) {
  const theme = useTheme();
  const reduced = useReducedMotion();
  const insets = useSafeAreaInsets();
  const { height: winH } = useWindowDimensions();
  const keyboard = useKeyboardInset();
  const [comments, setComments] = useState<Comment[]>([]);
  const [reactors, setReactors] = useState<Reactor[]>([]);
  const [more, setMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [reporting, setReporting] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const progress = useSharedValue(0);

  useEffect(() => {
    if (!visible) return;
    let live = true;
    void Promise.all([fetchComments(postId, null), fetchReactors(postId)]).then(([c, r]) => {
      if (!live) return;
      setLoading(false);
      setNow(Date.now());
      if (c.ok) {
        setComments(c.value);
        setMore(c.value.length >= COMMENT_PAGE);
        setError(null);
      } else setError(c.failure.message);
      if (r.ok) setReactors(r.value);
    });
    progress.value = reduced ? withTiming(1, { duration: Motion.reducedFade }) : withTiming(1, { duration: Motion.base, easing: Easing.out(Easing.cubic) });
    return () => {
      live = false;
      progress.value = 0;
    };
  }, [visible, postId, progress, reduced]);

  const sheetStyle = useAnimatedStyle(() => ({ opacity: progress.value, transform: [{ translateY: reduced ? 0 : (1 - progress.value) * 40 }] }));
  const scrimStyle = useAnimatedStyle(() => ({ opacity: progress.value }));

  async function loadMore() {
    const last = comments[comments.length - 1];
    if (!last || !more) return;
    const r = await fetchComments(postId, new Date(last.createdAtMs).toISOString());
    if (!r.ok) return setError(r.failure.message);
    setComments((cur) => {
      const seen = new Set(cur.map((c) => c.id));
      return [...cur, ...r.value.filter((c) => !seen.has(c.id))];
    });
    setMore(r.value.length >= COMMENT_PAGE);
  }

  async function send() {
    const body = text.trim();
    if (!body || busy) return;
    setBusy(true);
    setError(null);
    const r = await postComment(postId, body);
    setBusy(false);
    if (!r.ok) return setError(r.failure.message);
    setText('');
    setNow(Date.now());
    setComments((cur) => [r.value, ...cur.filter((c) => c.id !== r.value.id)]);
    onCountChange(1);
  }

  async function remove(c: Comment) {
    const before = comments;
    setComments((cur) => cur.filter((x) => x.id !== c.id));
    const r = await removeComment(c.id);
    if (r.ok) onCountChange(-1);
    else {
      setComments(before);
      setError(r.failure.message);
    }
  }

  async function report(c: Comment, reason: ReportReason) {
    setReporting(null);
    const r = await reportComment(c.id, reason);
    if (!r.ok) return setError(r.failure.message);
    setComments((cur) => cur.filter((x) => x.id !== c.id));
    onCountChange(-1);
  }

  const maxHeight = Math.max(260, winH - keyboard - insets.top - Spacing.four);
  const bottomPad = keyboard > 0 ? Spacing.two : Math.max(insets.bottom, Spacing.three);
  const left = COMMENT_MAX - text.length;

  return (
    <Modal visible={visible} transparent animationType="none" onRequestClose={onClose} statusBarTranslucent supportedOrientations={['portrait', 'landscape']}>
      <View style={[styles.root, { paddingBottom: keyboard }]} testID="comments-sheet">
        <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: theme.overlay }, scrimStyle]}>
          <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel="Close comments" />
        </Animated.View>
        <Animated.View style={[styles.sheet, { backgroundColor: theme.background, maxHeight, paddingBottom: bottomPad, borderColor: theme.border }, sheetStyle]}>
          <View style={styles.grab} accessibilityElementsHidden importantForAccessibility="no"><View style={[styles.grabBar, { backgroundColor: theme.border }]} /></View>
          <View style={styles.head}>
            <ThemedText type="heading" style={styles.flex}>Comments</ThemedText>
            <Pressable onPress={onClose} accessibilityRole="button" accessibilityLabel="Close" style={styles.close} hitSlop={8}><ThemedText type="bodyStrong">Done</ThemedText></Pressable>
          </View>
          {reactors.length > 0 ? (
            <View style={styles.reactors} accessibilityLabel="Who reacted">
              {reactors.map((r) => (
                <View key={r.userId} style={[styles.chip, { backgroundColor: theme.backgroundElement, borderColor: theme.border }]}>
                  <ThemedText type="caption">{emojiFor(r.reaction)} {r.displayName}</ThemedText>
                </View>
              ))}
            </View>
          ) : null}
          {error ? <Banner kind="error" message={error} /> : null}
          <FlatList
            data={comments}
            keyExtractor={(c) => c.id}
            style={styles.list}
            keyboardShouldPersistTaps="handled"
            onEndReached={() => void loadMore()}
            onEndReachedThreshold={0.4}
            ListEmptyComponent={loading ? <ThemedText type="caption" themeColor="textSecondary" style={styles.empty}>Loading…</ThemedText> : <ThemedText type="body" themeColor="textSecondary" style={styles.empty}>No comments yet. Say something kind about {authorName === 'you' ? 'your photo' : `${authorName}'s photo`}.</ThemedText>}
            renderItem={({ item }) => (
              <View style={styles.item} testID="comment-item">
                <Avatar name={item.displayName} seed={item.userId} size={32} />
                <View style={styles.flex}>
                  <View style={styles.meta}>
                    <ThemedText type="bodyStrong">{item.displayName}</ThemedText>
                    <ThemedText type="caption" themeColor="textSecondary">{relativeTime(item.createdAtMs, now)}</ThemedText>
                  </View>
                  <ThemedText type="body">{item.body}</ThemedText>
                  {item.mine ? (
                    <Button label="Delete" size="sm" variant="ghost" onPress={() => void remove(item)} />
                  ) : reporting === item.id ? (
                    <View style={styles.reasons}>
                      <ThemedText type="caption" themeColor="textSecondary">Why are you reporting this comment? It will be hidden from you.</ThemedText>
                      {REPORT_REASONS.map((r) => <Button key={r.value} label={r.label} size="sm" variant="secondary" onPress={() => void report(item, r.value)} />)}
                      <Button label="Cancel" size="sm" variant="ghost" onPress={() => setReporting(null)} />
                    </View>
                  ) : (
                    <Button label="Report" size="sm" variant="ghost" onPress={() => setReporting(item.id)} />
                  )}
                </View>
              </View>
            )}
          />
          <View style={[styles.composer, { borderColor: theme.border }]}>
            <TextField
              label="Add a comment"
              value={text}
              onChangeText={(t) => setText(t.slice(0, COMMENT_MAX))}
              multiline
              maxLength={COMMENT_MAX}
              style={styles.input}
            />
            <View style={styles.send}>
              <ThemedText type="caption" themeColor={left <= 20 ? 'danger' : 'textSecondary'} accessibilityLabel={`${left} characters left`}>{left}</ThemedText>
              <Button label="Post" size="sm" loading={busy} disabled={text.trim().length === 0} onPress={() => void send()} />
            </View>
          </View>
        </Animated.View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, justifyContent: 'flex-end' },
  sheet: { borderTopLeftRadius: Radius.lg, borderTopRightRadius: Radius.lg, borderWidth: 1, borderBottomWidth: 0, paddingHorizontal: Spacing.three, gap: Spacing.two, width: '100%', maxWidth: 640, alignSelf: 'center' },
  grab: { alignItems: 'center', paddingTop: Spacing.two },
  grabBar: { width: 40, height: 4, borderRadius: 2 },
  head: { flexDirection: 'row', alignItems: 'center' },
  close: { minHeight: Layout.minTouch, justifyContent: 'center' },
  flex: { flex: 1 },
  reactors: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.one + 2 },
  chip: { borderRadius: Radius.pill, borderWidth: 1, paddingHorizontal: Spacing.two, paddingVertical: Spacing.one },
  list: { flexGrow: 0, minHeight: 80 },
  empty: { paddingVertical: Spacing.four, textAlign: 'center' },
  item: { flexDirection: 'row', gap: Spacing.two + 2, paddingVertical: Spacing.two },
  meta: { flexDirection: 'row', alignItems: 'baseline', gap: Spacing.two },
  reasons: { gap: Spacing.one + 2, alignItems: 'flex-start' },
  composer: { borderTopWidth: 1, paddingTop: Spacing.two, gap: Spacing.two },
  input: { minHeight: 44, maxHeight: 120 },
  send: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: Spacing.three },
});
