import { useEffect, useRef, useState } from 'react';
import { FlatList, Modal, Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withDelay, withTiming } from 'react-native-reanimated';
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
import { COMMENT_PAGE, fetchReactors, fetchReplies, fetchThreads, locateComment, postComment, postReply, removeComment, REPLY_PAGE, reportComment } from './api.ts';
import { HIGHLIGHT_FADE_MS, HIGHLIGHT_HOLD_MS, planFocus, SCROLL_RETRIES } from './focus.ts';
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
  /** The exact comment or reply to scroll to and highlight (absent in notifications sent before it existed: the thread opens instead). */
  focusItem?: string;
  /** Changes on every tap, so tapping the same notification again while the sheet is open brings the item into view again. */
  focusNonce?: string;
};

type Replies = { items: Reply[]; open: boolean; more: boolean; loading: boolean; earlier: boolean };
type ReplyTarget = { rootId: string; targetId: string; name: string };
const NO_REPLIES: Replies = { items: [], open: false, more: false, loading: false, earlier: false };

/** One comment or reply: avatar, name, time, text and its actions. Replies are indented; a reply to a reply says who it answers. */
function Entry({ avatarSeed, name, at, now, body, answered, highlightKey, indent, actions, id }: {
  avatarSeed: string; name: string; at: number; now: number; body: string; answered?: string | null; highlightKey?: number | null; indent?: boolean; actions: React.ReactNode; id: string;
}) {
  const theme = useTheme();
  const reduced = useReducedMotion();
  // The item a notification pointed at: tinted at once, held for 3 seconds, then faded out (opacity only; a short fade with reduced motion).
  const flash = useSharedValue(0);
  useEffect(() => {
    if (highlightKey == null) return;
    flash.value = 1;
    flash.value = withDelay(HIGHLIGHT_HOLD_MS, withTiming(0, { duration: reduced ? Motion.reducedFade : HIGHLIGHT_FADE_MS, easing: Easing.out(Easing.quad) }));
  }, [highlightKey, reduced, flash]);
  const flashStyle = useAnimatedStyle(() => ({ opacity: flash.value * 0.3 }));
  return (
    <View style={[styles.item, indent ? styles.indent : null]} testID={indent ? 'reply-item' : 'comment-item'} nativeID={`c-${id}`}>
      {highlightKey != null ? <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.flash, { backgroundColor: theme.accent }, flashStyle]} testID="comment-highlight" /> : null}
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
export function CommentsSheet({ postId, authorName, visible, onClose, onCountChange, focusThread, focusItem, focusNonce }: Props) {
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
  // notification focus: what to bring into view, what is highlighted, and the measurements the scroll waits for
  const [ready, setReady] = useState(false);
  const [jumped, setJumped] = useState(false);                         // the list starts at a comment found beyond the first page, not at the newest
  const [hl, setHl] = useState<{ id: string; key: number } | null>(null);
  const [scrollReq, setScrollReq] = useState<{ thread: string; item: string | null } | null>(null);
  const [laidOut, setLaidOut] = useState(false);
  const [tick, setTick] = useState(0);
  const threadsRef = useRef<Thread[]>([]);
  const repliesRef = useRef<Record<string, Replies>>({});
  const reqRef = useRef<{ thread: string; item: string | null } | null>(null);
  const focusRun = useRef(0);
  const hlCount = useRef(0);
  const retries = useRef(0);
  const failed = useRef(false);                                      // the list could not reach the row yet (it is not measured)
  const frame = useRef(0);
  const groupY = useRef(new Map<string, number>());                  // where a thread's replies start inside its row
  const innerY = useRef(new Map<string, number>());                  // where a reply sits inside its thread's replies
  useEffect(() => {                                                  // what the asynchronous focus steps read (they must see the latest lists)
    threadsRef.current = threads;
    repliesRef.current = replies;
    reqRef.current = scrollReq;
  });
  /** Re-runs the scroll once per frame while one is waiting for measurements (rows and replies report their size as they render). */
  const kick = () => {
    if (!reqRef.current || frame.current) return;
    frame.current = requestAnimationFrame(() => { frame.current = 0; setTick((t) => t + 1); });
  };

  const patchReplies = (rootId: string, change: (cur: Replies) => Replies) => setReplies((all) => ({ ...all, [rootId]: change(all[rootId] ?? NO_REPLIES) }));

  async function openReplies(rootId: string, after: string | null, replace = false) {
    patchReplies(rootId, (cur) => ({ ...cur, open: true, loading: true }));
    const r = await fetchReplies(rootId, after);
    if (!r.ok) {
      patchReplies(rootId, (cur) => ({ ...cur, loading: false }));
      return setError(r.failure.message);
    }
    patchReplies(rootId, (cur) => {
      const seen = new Set(cur.items.map((x) => x.id));
      if (replace) return { items: r.value, open: true, more: r.value.length >= REPLY_PAGE, loading: false, earlier: false };
      return { ...cur, items: [...cur.items, ...r.value.filter((x) => !seen.has(x.id))], open: true, more: r.value.length >= REPLY_PAGE, loading: false };
    });
  }

  /** Brings a notification's comment or reply into view: finds it (a lookup, never a page-by-page search), opens its thread, scrolls and highlights. */
  async function focus(thread: string, item: string | null, run: number) {
    const stale = () => focusRun.current !== run;
    setGone(false);
    const here = threadsRef.current.find((t) => t.id === thread);
    const step = planFocus({ threadLoaded: !!here, replyCount: here?.replyCount ?? 0, replyPage: REPLY_PAGE, itemId: item, threadId: thread, loadedReplyIds: (repliesRef.current[thread]?.items ?? []).map((x) => x.id) });
    let root = thread;
    let repliesAfter: string | null = null;
    if (step === 'locate') {
      const l = await locateComment(item ?? thread);
      if (stale()) return;
      if (!l.ok || l.value.postId !== postId) return setGone(true);
      root = l.value.rootId;
      repliesAfter = l.value.repliesAfter;
      if (!threadsRef.current.some((t) => t.id === root)) {
        const r = await fetchThreads(postId, l.value.threadBefore);
        if (stale()) return;
        if (!r.ok || !r.value.some((t) => t.id === root)) return setGone(true);
        setThreads(r.value);
        setMore(r.value.length >= COMMENT_PAGE);
        setJumped(true);
        threadsRef.current = r.value;
      }
    }
    const wantsReply = item !== null && item !== thread;
    const known = (repliesRef.current[root]?.items ?? []).some((x) => x.id === item);
    if (wantsReply && !known) {
      const r = await fetchReplies(root, step === 'locate' ? repliesAfter : null);
      if (stale()) return;
      if (!r.ok || !r.value.some((x) => x.id === item)) {
        setGone(true);
        if (r.ok) patchReplies(root, () => ({ items: r.value, open: true, more: r.value.length >= REPLY_PAGE, loading: false, earlier: step === 'locate' }));
        return;
      }
      patchReplies(root, () => ({ items: r.value, open: true, more: r.value.length >= REPLY_PAGE, loading: false, earlier: step === 'locate' }));
    } else if (item === null && (threadsRef.current.find((t) => t.id === root)?.replyCount ?? 0) > 0 && !repliesRef.current[root]?.open) {
      await openReplies(root, null);                                 // a notification from before the exact id existed: the thread opens, as it always did
      if (stale()) return;
    }
    retries.current = 0;
    setHl({ id: wantsReply ? (item as string) : root, key: ++hlCount.current });
    setScrollReq({ thread: root, item: wantsReply ? item : null });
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
        threadsRef.current = c.value;
        setReady(true);                                                // a notification's target is looked up next (see the focus effect)
      } else setError(c.failure.message);
      if (r.ok) setReactors(r.value);
    });
    progress.value = reduced ? withTiming(1, { duration: Motion.reducedFade }) : withTiming(1, { duration: Motion.base, easing: Easing.out(Easing.cubic) });
    return () => {
      live = false;
      progress.value = 0;
    };
  }, [visible, postId, progress, reduced]);

  // A notification's target: on opening, and again whenever another tap arrives while the sheet is already open.
  useEffect(() => {
    if (!visible || !ready || !focusThread) return;
    const run = ++focusRun.current;
    void focus(focusThread, focusItem ?? null, run);
    const runs = focusRun;
    return () => { runs.current++; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- focus only reads refs and stable setters
  }, [visible, ready, focusThread, focusItem, focusNonce]);

  // Scroll once the list and the rows involved have been measured (never after a fixed delay).
  useEffect(() => {
    if (!scrollReq || !laidOut) return;
    const at = threads.findIndex((t) => t.id === scrollReq.thread);
    if (at < 0) return;
    let extra = 0;
    if (scrollReq.item) {
      const g = groupY.current.get(scrollReq.thread);
      const i = innerY.current.get(scrollReq.item);
      if (g === undefined || i === undefined) return;                  // the reply has not been measured yet: its layout runs this again
      extra = g + i;
    }
    failed.current = false;
    try {
      list.current?.scrollToIndex({ index: at, viewOffset: Spacing.two - extra, animated: !reduced });
    } catch {
      failed.current = true;
    }
    if (failed.current && retries.current++ < SCROLL_RETRIES) kick();            // measured rows report their size, which runs this again
    else setScrollReq(null);
  }, [scrollReq, laidOut, threads, replies, tick, reduced]);

  useEffect(() => () => { if (frame.current) cancelAnimationFrame(frame.current); }, []);

  const sheetStyle = useAnimatedStyle(() => ({ opacity: progress.value, transform: [{ translateY: reduced ? 0 : (1 - progress.value) * 40 }] }));
  const scrimStyle = useAnimatedStyle(() => ({ opacity: progress.value }));

  /** After jumping to an older comment: back to the newest ones. */
  async function showNewest() {
    const r = await fetchThreads(postId, null);
    if (!r.ok) return setError(r.failure.message);
    setThreads(r.value);
    setMore(r.value.length >= COMMENT_PAGE);
    setJumped(false);
    setHl(null);
  }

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
            initialNumToRender={COMMENT_PAGE}
            onLayout={() => setLaidOut(true)}
            onContentSizeChange={kick}
            onScrollToIndexFailed={(info) => {
              // the row is not rendered or measured yet: move near it (which renders it) and try again when it reports its size
              list.current?.scrollToOffset({ offset: Math.max(0, info.averageItemLength * info.index), animated: false });
              failed.current = true;
            }}
            ListHeaderComponent={jumped ? <View style={styles.indentBox}><Button label="Show newest comments" size="sm" variant="ghost" onPress={() => void showNewest()} /></View> : undefined}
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
                      id={item.id}
                      highlightKey={hl?.id === item.id ? hl.key : null}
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
                  {rep.open ? (
                    <View onLayout={(e) => { groupY.current.set(item.id, e.nativeEvent.layout.y); kick(); }}>
                  {rep.earlier ? (
                    <View style={styles.indentBox}>
                      <Button label="Show earlier replies" size="sm" variant="ghost" loading={rep.loading} onPress={() => void openReplies(item.id, null, true)} />
                    </View>
                  ) : null}
                  {rep.items.map((x) => (
                    <View key={x.id} onLayout={(e) => { innerY.current.set(x.id, e.nativeEvent.layout.y); kick(); }}>
                    <Entry
                      id={x.id}
                      highlightKey={hl?.id === x.id ? hl.key : null}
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
                    </View>
                  ))}
                    </View>
                  ) : null}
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
  flash: { borderRadius: Radius.md },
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
