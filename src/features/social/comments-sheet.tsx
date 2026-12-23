import { useEffect, useRef, useState } from 'react';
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
import { COMMENT_PAGE, fetchReactors, fetchReplies, fetchThreads, postComment, postReply, removeComment, REPLY_PAGE, reportComment } from './api.ts';
import { COMMENT_MAX, emojiFor, relativeTime, viewRepliesLabel, type Reactor, type Reply, type Thread } from './model.ts';
import { useKeyboardInset } from './use-keyboard-inset.ts';

type Props = {
  postId: string;
  authorName: string;
  visible: boolean;
  onClose: () => void;
  /** +1 / -1 on the comment count shown behind the sheet (replies count too). */
  onCountChange: (delta: number) => void;
  /** Opened from a notification: the top-level comment whose thread to open. If it is gone, a friendly note says so. */
  focusThread?: string;
};

type Replies = { items: Reply[]; open: boolean; more: boolean; loading: boolean };
type ReplyTarget = { rootId: string; targetId: string; name: string };
const NO_REPLIES: Replies = { items: [], open: false, more: false, loading: false };

/** One comment or reply: avatar, name, time, text and its actions. Replies are indented; a reply to a reply says who it answers. */
function Entry({ avatarSeed, name, at, now, body, answered, highlighted, indent, actions }: {
  avatarSeed: string; name: string; at: number; now: number; body: string; answered?: string | null; highlighted?: boolean; indent?: boolean; actions: React.ReactNode;
}) {
  const theme = useTheme();
  return (
    <View style={[styles.item, indent ? styles.indent : null, highlighted ? { backgroundColor: theme.backgroundElement, borderRadius: Radius.md } : null]} testID={indent ? 'reply-item' : 'comment-item'}>
      <Avatar name={name} seed={avatarSeed} size={indent ? 26 : 32} />
      <View style={styles.flex}>
        <View style={styles.meta}>
          <ThemedText type="bodyStrong">{name}</ThemedText>
          <ThemedText type="caption" themeColor="textSecondary">{relativeTime(at, now)}</ThemedText>
        </View>
        {answered ? <ThemedText type="caption" themeColor="textSecondary">Replying to {answered}</ThemedText> : null}
        <ThemedText type="body">{body}</ThemedText>
        {actions}
      </View>
    </View>
  );
}

/** The bottom sheet of one photo: who reacted, then the comments (newest first) with their replies, and a box to add one. */
export function CommentsSheet({ postId, authorName, visible, onClose, onCountChange, focusThread }: Props) {
  const theme = useTheme();
  const reduced = useReducedMotion();
  const insets = useSafeAreaInsets();
  const { height: winH } = useWindowDimensions();
  const keyboard = useKeyboardInset();
  const [threads, setThreads] = useState<Thread[]>([]);
  const [replies, setReplies] = useState<Record<string, Replies>>({});
  const [reactors, setReactors] = useState<Reactor[]>([]);
  const [more, setMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [gone, setGone] = useState(false);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [reporting, setReporting] = useState<string | null>(null);
  const [replyTo, setReplyTo] = useState<ReplyTarget | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const list = useRef<FlatList<Thread>>(null);
  const progress = useSharedValue(0);

  const patchReplies = (rootId: string, change: (cur: Replies) => Replies) => setReplies((all) => ({ ...all, [rootId]: change(all[rootId] ?? NO_REPLIES) }));

  async function openReplies(rootId: string, after: string | null) {
    patchReplies(rootId, (cur) => ({ ...cur, open: true, loading: true }));
    const r = await fetchReplies(rootId, after);
    if (!r.ok) {
      patchReplies(rootId, (cur) => ({ ...cur, loading: false }));
      return setError(r.failure.message);
    }
    patchReplies(rootId, (cur) => {
      const seen = new Set(cur.items.map((x) => x.id));
      return { items: [...cur.items, ...r.value.filter((x) => !seen.has(x.id))], open: true, more: r.value.length >= REPLY_PAGE, loading: false };
    });
  }

  useEffect(() => {
    if (!visible) return;
    let live = true;
    void Promise.all([fetchThreads(postId, null), fetchReactors(postId)]).then(([c, r]) => {
      if (!live) return;
      setLoading(false);
      setNow(Date.now());
      if (c.ok) {
        setThreads(c.value);
        setMore(c.value.length >= COMMENT_PAGE);
        setError(null);
        if (focusThread) {
          const at = c.value.findIndex((t) => t.id === focusThread);
          if (at < 0) setGone(true);                                   // deleted, hidden or older than the first page: say so, never guess
          else {
            if (c.value[at].replyCount > 0) void openReplies(focusThread, null);
            setTimeout(() => { try { list.current?.scrollToIndex({ index: at, animated: false }); } catch { /* the list is not laid out yet */ } }, 50);
          }
        }
      } else setError(c.failure.message);
      if (r.ok) setReactors(r.value);
    });
    progress.value = reduced ? withTiming(1, { duration: Motion.reducedFade }) : withTiming(1, { duration: Motion.base, easing: Easing.out(Easing.cubic) });
    return () => {
      live = false;
      progress.value = 0;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- opened once per photo; openReplies only uses stable setters
  }, [visible, postId, focusThread, progress, reduced]);

  const sheetStyle = useAnimatedStyle(() => ({ opacity: progress.value, transform: [{ translateY: reduced ? 0 : (1 - progress.value) * 40 }] }));
  const scrimStyle = useAnimatedStyle(() => ({ opacity: progress.value }));

  async function loadMore() {
    const last = threads[threads.length - 1];
    if (!last || !more) return;
    const r = await fetchThreads(postId, new Date(last.createdAtMs).toISOString());
    if (!r.ok) return setError(r.failure.message);
    setThreads((cur) => {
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
    if (replyTo) {
      const target = replyTo;
      const r = await postReply(target.targetId, body);
      setBusy(false);
      if (!r.ok) return setError(r.failure.message);
      setText('');
      setReplyTo(null);
      setNow(Date.now());
      patchReplies(target.rootId, (cur) => ({ ...cur, open: true, items: [...cur.items.filter((x) => x.id !== r.value.id), r.value] }));
      setThreads((cur) => cur.map((t) => (t.id === target.rootId ? { ...t, replyCount: t.replyCount + 1 } : t)));
      onCountChange(1);
      return;
    }
    const r = await postComment(postId, body);
    setBusy(false);
    if (!r.ok) return setError(r.failure.message);
    setText('');
    setNow(Date.now());
    const mine: Thread = { id: r.value.id, userId: r.value.userId, displayName: r.value.displayName, body: r.value.body, createdAtMs: r.value.createdAtMs, mine: true, replyCount: 0, unavailable: false };
    setThreads((cur) => [mine, ...cur.filter((c) => c.id !== mine.id)]);
    onCountChange(1);
  }

  /** A comment that has replies stays as a neutral placeholder so the replies keep their place; anything else disappears. */
  function dropThread(t: Thread) {
    setThreads((cur) => (t.replyCount > 0 ? cur.map((x) => (x.id === t.id ? { ...x, userId: null, displayName: null, body: '', mine: false, unavailable: true } : x)) : cur.filter((x) => x.id !== t.id)));
  }
  function dropReply(rootId: string, replyId: string) {
    patchReplies(rootId, (cur) => ({ ...cur, items: cur.items.filter((x) => x.id !== replyId) }));
    setThreads((cur) => cur.map((t) => (t.id === rootId ? { ...t, replyCount: Math.max(0, t.replyCount - 1) } : t)));
  }

  async function removeThread(t: Thread) {
    const before = threads;
    dropThread(t);
    const r = await removeComment(t.id);
    if (r.ok) onCountChange(-1);
    else {
      setThreads(before);
      setError(r.failure.message);
    }
  }
  async function removeReply(rootId: string, x: Reply) {
    const before = replies[rootId] ?? NO_REPLIES;
    const beforeThreads = threads;
    dropReply(rootId, x.id);
    const r = await removeComment(x.id);
    if (r.ok) onCountChange(-1);
    else {
      patchReplies(rootId, () => before);
      setThreads(beforeThreads);
      setError(r.failure.message);
    }
  }
  async function report(id: string, reason: ReportReason, then: () => void) {
    setReporting(null);
    const r = await reportComment(id, reason);
    if (!r.ok) return setError(r.failure.message);
    then();
    onCountChange(-1);
  }

  const reportBox = (id: string, then: () => void) => (
    <View style={styles.reasons}>
      <ThemedText type="caption" themeColor="textSecondary">Why are you reporting this? It will be hidden from you.</ThemedText>
      {REPORT_REASONS.map((r) => <Button key={r.value} label={r.label} size="sm" variant="secondary" onPress={() => void report(id, r.value, then)} />)}
      <Button label="Cancel" size="sm" variant="ghost" onPress={() => setReporting(null)} />
    </View>
  );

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
          {gone ? <Banner kind="info" message="That comment isn't available any more." /> : null}
          <FlatList
            ref={list}
            data={threads}
            keyExtractor={(c) => c.id}
            style={styles.list}
            keyboardShouldPersistTaps="handled"
            onEndReached={() => void loadMore()}
            onEndReachedThreshold={0.4}
            onScrollToIndexFailed={() => undefined}
            ListEmptyComponent={loading ? <ThemedText type="caption" themeColor="textSecondary" style={styles.empty}>Loading…</ThemedText> : <ThemedText type="body" themeColor="textSecondary" style={styles.empty}>{`No comments yet. Say something nice to ${authorName}.`}</ThemedText>}
            renderItem={({ item }) => {
              const rep = replies[item.id] ?? NO_REPLIES;
              const last = rep.items[rep.items.length - 1];
              return (
                <View>
                  {item.unavailable ? (
                    <View style={styles.item} testID="comment-unavailable">
                      <ThemedText type="caption" themeColor="textSecondary">This comment isn’t available.</ThemedText>
                    </View>
                  ) : (
                    <Entry
                      avatarSeed={item.userId ?? item.id}
                      name={item.displayName ?? 'Member'}
                      at={item.createdAtMs}
                      now={now}
                      body={item.body}
                      highlighted={item.id === focusThread}
                      actions={
                        reporting === item.id ? reportBox(item.id, () => dropThread(item)) : (
                          <View style={styles.actions}>
                            <Button label="Reply" size="sm" variant="ghost" onPress={() => setReplyTo({ rootId: item.id, targetId: item.id, name: item.displayName ?? 'Member' })} />
                            {item.mine ? <Button label="Delete" size="sm" variant="ghost" onPress={() => void removeThread(item)} /> : <Button label="Report" size="sm" variant="ghost" onPress={() => setReporting(item.id)} />}
                          </View>
                        )
                      }
                    />
                  )}
                  {item.replyCount > 0 && !rep.open ? (
                    <View style={styles.indentBox}>
                      <Button label={viewRepliesLabel(item.replyCount, 0)} size="sm" variant="ghost" loading={rep.loading} onPress={() => void openReplies(item.id, null)} />
                    </View>
                  ) : null}
                  {rep.open ? rep.items.map((x) => (
                    <Entry
                      key={x.id}
                      indent
                      avatarSeed={x.userId}
                      name={x.displayName}
                      at={x.createdAtMs}
                      now={now}
                      body={x.body}
                      answered={x.replyToName}
                      actions={
                        reporting === x.id ? reportBox(x.id, () => dropReply(item.id, x.id)) : (
                          <View style={styles.actions}>
                            <Button label="Reply" size="sm" variant="ghost" onPress={() => setReplyTo({ rootId: item.id, targetId: x.id, name: x.displayName })} />
                            {x.mine ? <Button label="Delete" size="sm" variant="ghost" onPress={() => void removeReply(item.id, x)} /> : <Button label="Report" size="sm" variant="ghost" onPress={() => setReporting(x.id)} />}
                          </View>
                        )
                      }
                    />
                  )) : null}
                  {rep.open && rep.more && last ? (
                    <View style={styles.indentBox}>
                      <Button label={viewRepliesLabel(item.replyCount, rep.items.length)} size="sm" variant="ghost" loading={rep.loading} onPress={() => void openReplies(item.id, new Date(last.createdAtMs).toISOString())} />
                    </View>
                  ) : null}
                  {rep.open && rep.items.length > 0 && !rep.more ? (
                    <View style={styles.indentBox}>
                      <Button label="Hide replies" size="sm" variant="ghost" onPress={() => patchReplies(item.id, (cur) => ({ ...cur, open: false }))} />
                    </View>
                  ) : null}
                </View>
              );
            }}
          />
          <View style={[styles.composer, { borderColor: theme.border }]}>
            {replyTo ? (
              <View style={styles.replying} testID="replying-to">
                <ThemedText type="caption" themeColor="textSecondary" style={styles.flex}>Replying to {replyTo.name}</ThemedText>
                <Button label="Cancel" size="sm" variant="ghost" onPress={() => setReplyTo(null)} />
              </View>
            ) : null}
            <TextField
              label={replyTo ? 'Add a reply' : 'Add a comment'}
              value={text}
              onChangeText={(t) => setText(t.slice(0, COMMENT_MAX))}
              multiline
              maxLength={COMMENT_MAX}
              style={styles.input}
            />
            <View style={styles.send}>
              <ThemedText type="caption" themeColor={left <= 20 ? 'danger' : 'textSecondary'} accessibilityLabel={`${left} characters left`}>{left}</ThemedText>
              <Button label={replyTo ? 'Reply' : 'Post'} size="sm" loading={busy} disabled={text.trim().length === 0} onPress={() => void send()} />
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
  indent: { marginLeft: Spacing.five },
  indentBox: { marginLeft: Spacing.five, alignItems: 'flex-start' },
  actions: { flexDirection: 'row', gap: Spacing.one, alignItems: 'center' },
  replying: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  meta: { flexDirection: 'row', alignItems: 'baseline', gap: Spacing.two },
  reasons: { gap: Spacing.one + 2, alignItems: 'flex-start' },
  composer: { borderTopWidth: 1, paddingTop: Spacing.two, gap: Spacing.two },
  input: { minHeight: 44, maxHeight: 120 },
  send: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: Spacing.three },
});
