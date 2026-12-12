import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { Image } from 'expo-image';
import { useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { AccessibilityInfo, Pressable, StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import { cancelAnimation, Easing, runOnJS, useAnimatedReaction, useReducedMotion as useReanimatedReducedMotion, useSharedValue, withTiming } from 'react-native-reanimated';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Avatar } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { LogoMark } from '@/components/ui/logo';
import { Layout, Spacing, StoryMotion, StoryPalette } from '@/constants/theme';
import { useReducedMotion } from '@/hooks/use-reduced-motion';

import { usePhotos } from '../../photos/provider';
import { SceneView, type ImageSource } from '../components/scene-view';
import { CHAPTER_LABEL, PrivacyCover, ProgressSegments, StoryText, TitleCard } from '../components/story-parts';
import { namesLine, storyDateLabel } from '../format.ts';
import { useManualMode, usePrivacyCovered, useStory } from '../hooks.ts';
import { pickTemplate } from '../layouts.ts';
import type { StoryPost, StoryView } from '../manifest.ts';
import { entryTransition, sceneMoves, type Transition } from '../motion.ts';
import { planPreload, signingNeeded } from '../preload.ts';
import { buildTimeline, nextStart, previousStart, previousTarget, restOffset, resumeIndex, stepSummary, type Step, type Timeline } from '../timeline.ts';

const KEEP_AWAKE_TAG = 'ourviyo-story';
const BOX_ASPECT = 0.5;

/** Full-screen cinematic player (docs/STORY_DESIGN.md sections 3-7, 11). Falls back to the collage when there is no usable manifest. */
export function StoryPlayerScreen({ storyId }: { storyId: string }) {
  const router = useRouter();
  const { state, reload } = useStory(storyId);
  const covered = usePrivacyCovered();
  const reducedSync = useReanimatedReducedMotion();
  const manualMode = useManualMode(reducedSync);   // null until the platform answered: the player waits, so manual mode is right from the first frame
  const [resumePost, setResumePost] = useState<string | null>(null);   // the photo on screen, to resume after a revision

  const toCollage = useCallback(() => router.replace({ pathname: '/story/[storyId]/collage', params: { storyId } }), [router, storyId]);
  const story = state.status === 'ready' ? state.story : null;
  useEffect(() => {
    if (story && !story.manifest) toCollage();                     // updating, or an unsupported manifest: browse instead
  }, [story, toCollage]);

  return (
    <View style={styles.fill}>
      {state.status === 'ready' && state.story.manifest && manualMode !== null ? (
        <Player key={state.story.manifest.contentHash} story={state.story} manual={manualMode} resumePost={resumePost} onShow={setResumePost} covered={covered} onBrowse={toCollage} onClose={() => router.back()} onRetry={() => void reload()} />
      ) : (
        <SafeAreaView style={[styles.fill, styles.center]}>
          <LogoMark size={48} scheme="dark" />
          <StoryText type="caption" secondary>
            {state.status === 'not_available' ? 'This highlight is not available.' : state.status === 'error' ? state.failure.message : 'Loading highlight'}
          </StoryText>
          {state.status !== 'ready' || manualMode === null || !state.story.manifest ? (
            <View style={styles.endButtons}>
              {state.status === 'error' ? <Button label="Try again" onPress={() => void reload()} /> : null}
              <Button label="Close" variant="ghost" onPress={() => router.back()} />
            </View>
          ) : null}
        </SafeAreaView>
      )}
      {covered ? <PrivacyCover /> : null}
    </View>
  );
}

type PlayerProps = { story: StoryView; manual: boolean; resumePost: string | null; onShow: (postId: string | null) => void; covered: boolean; onBrowse: () => void; onClose: () => void; onRetry: () => void };

function Player({ story, manual, resumePost, onShow, covered, onBrowse, onClose, onRetry }: PlayerProps) {
  const manifest = story.manifest!;
  const reducedNow = useReanimatedReducedMotion();   // synchronous
  const reducedLive = useReducedMotion();             // follows live changes
  const reduced = reducedNow || reducedLive || manual;   // `manual` was decided before the first frame (P5-D6); Play still available
  const tl: Timeline = useMemo(() => buildTimeline(manifest), [manifest]);
  const posts = useMemo(() => new Map<string, StoryPost>(story.posts.map((p) => [p.id, p])), [story.posts]);
  const names = useMemo(() => new Map(story.contributors.map((c) => [c.userId, c.displayName])), [story.contributors]);
  const nameOf = useCallback((userId: string) => names.get(userId) ?? 'A friend', [names]);
  const nameOfPost = useCallback((postId: string) => nameOf(posts.get(postId)?.userId ?? ''), [nameOf, posts]);

  // per scene step: move (no repetition), template (no repetition), entry and exit transitions
  const plan = useMemo(() => {
    const sceneSteps = tl.steps.map((s, i) => ({ s, i })).filter((x): x is { s: Extract<Step, { kind: 'scene' }>; i: number } => x.s.kind === 'scene');
    const moves = sceneMoves(sceneSteps.map((x) => x.s.scene.variant));
    const meta = new Map<number, { move: number; t: number; enter: Transition; leaveByDip: boolean }>();
    let prevTpl: { layout: string; t: number } | null = null;
    sceneSteps.forEach((x, j) => {
      const prevStep = tl.steps[x.i - 1];
      const prev = prevStep && prevStep.kind === 'scene' ? { k: prevStep.scene.k, chapter: prevStep.chapterIndex } : null;
      const nextStep = tl.steps[x.i + 1];
      const next = nextStep && nextStep.kind === 'scene' ? { k: nextStep.scene.k, chapter: nextStep.chapterIndex } : null;
      const cur = { k: x.s.scene.k, chapter: x.s.chapterIndex };
      const picked = pickTemplate(x.s.scene.layout, x.s.scene.variant, prevTpl);
      prevTpl = picked ? { layout: picked.layout, t: picked.t } : null;
      meta.set(x.i, {
        move: moves[j], t: picked?.t ?? 0, enter: entryTransition(prev, cur, reduced),
        leaveByDip: !(next && entryTransition(cur, next, reduced) === 'dissolve'),
      });
    });
    return meta;
  }, [tl, reduced]);

  // ----- images: thumbnails signed at open; display images signed ahead and prefetched into the MEMORY cache only (P5-D7) -----
  const { urls } = usePhotos();
  const urlVersion = useSyncExternalStore(urls.subscribe, () => urls.version(), () => 0);
  const allIds = useMemo(() => story.posts.map((p) => p.id), [story.posts]);
  const [index, setIndex] = useState(() => Math.max(0, resumeIndex(tl, resumePost)));
  const [prefetched, setPrefetched] = useState<ReadonlySet<string>>(() => new Set());
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const requested = useRef(new Set<string>());
  const preload = useMemo(() => planPreload(tl, index), [tl, index]);

  useEffect(() => {
    void urls.ensure(allIds, 'thumb');
  }, [urls, allIds]);
  useEffect(() => {
    const need = signingNeeded(preload, (id) => urls.get(id, 'display') !== null);
    if (need.length > 0) void urls.ensure(need, 'display');
  }, [urls, preload, urlVersion]);
  // signed URLs live 300 s: refresh what is about to expire (the cache fetches only stale or missing ones), through the server's current authorization
  const signRef = useRef<string[]>([]);
  useEffect(() => {
    signRef.current = preload.sign;
  }, [preload.sign]);
  useEffect(() => {
    // depends only on the cache and the photo list, so scene changes (every 1-20 s) never restart the timer (review C2)
    const t = setInterval(() => {
      void urls.ensure(allIds, 'thumb');
      void urls.ensure(signRef.current, 'display');
    }, 15_000);
    return () => clearInterval(t);
  }, [urls, allIds]);
  useEffect(() => {
    for (const id of preload.load) {
      const u = urls.get(id, 'display');
      if (!u || requested.current.has(id)) continue;
      requested.current.add(id);
      void Image.prefetch(u, { cachePolicy: 'memory' })
        .then((ok) => {
          if (ok) setPrefetched((s) => new Set(s).add(id));
          else requested.current.delete(id);                       // a failed prefetch is retried later, never counted as loaded (review L9)
        })
        .catch(() => requested.current.delete(id));
    }
  }, [preload.load, urls, urlVersion]);
  const sourceOf = useCallback(
    // a stale URL keeps an image that is already on screen mounted until its refresh arrives (review M4)
    (id: string): ImageSource => ({ display: prefetched.has(id) ? (urls.get(id, 'display') ?? urls.last(id, 'display')) : null, thumb: urls.get(id, 'thumb') ?? urls.last(id, 'thumb') }),
    // urlVersion: a refreshed URL re-renders
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [prefetched, urls, urlVersion],
  );
  const onImageError = useCallback((id: string) => setFailed((s) => new Set(s).add(id)), []);

  // ----- the ONE clock -----
  // in manual mode the first step is shown at rest (entry already complete), never as a blank first frame
  const elapsed = useSharedValue((tl.steps[index]?.startMs ?? 0) + (manual && tl.steps[index] ? restOffset(tl.steps[index]) : 0));
  const [playing, setPlaying] = useState(!manual);
  const [held, setHeld] = useState(false);
  const [ended, setEnded] = useState(false);
  const step = tl.steps[index];
  const stepReady = useMemo(() => {
    if (!step || step.kind === 'title') return true;
    // readiness needs a FRESH URL (or an image already decoded): an expired last-known URL keeps a mounted image on screen but is
    // never a reason to start a scene, which would then fail and be skipped instead of waiting (review C2)
    return step.scene.posts.every((id) => failed.has(id) || !posts.has(id) || prefetched.has(id) || urls.get(id, 'thumb') !== null || urls.get(id, 'display') !== null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, failed, posts, prefetched, urls, urlVersion]);
  const running = playing && !held && !covered && stepReady && !ended;

  const starts = useMemo(() => tl.steps.map((s) => s.startMs), [tl]);
  const total = tl.totalMs;
  useAnimatedReaction(
    () => {
      const t = elapsed.value;
      let lo = 0;
      let hi = starts.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (starts[mid] <= t) lo = mid;
        else hi = mid - 1;
      }
      return t >= total ? -1 : lo;
    },
    (cur, prev) => {
      if (cur === prev) return;
      if (cur === -1) runOnJS(setEnded)(true);
      else runOnJS(setIndex)(cur);
    },
    [starts, total],
  );

  // `from` is passed explicitly after a seek: a write from the JS thread is queued to the UI runtime, so reading it back could return the old value (review M5)
  const arm = useCallback((from?: number) => {
    const start = from ?? elapsed.get();
    elapsed.set(withTiming(total, { duration: Math.max(0, total - start), easing: Easing.linear }));
  }, [elapsed, total]);
  const pendingFrom = useRef<number | null>(null);   // the seek target, consumed when the clock starts (replay: review C3)
  useEffect(() => {
    if (running) {
      arm(pendingFrom.current ?? undefined);
      pendingFrom.current = null;
    } else cancelAnimation(elapsed);
  }, [running, arm, elapsed]);

  // keep the screen on only while really playing in the foreground (P5-D8)
  useEffect(() => {
    if (running) void activateKeepAwakeAsync(KEEP_AWAKE_TAG).catch(() => undefined);
    else void deactivateKeepAwake(KEEP_AWAKE_TAG).catch(() => undefined);
  }, [running]);
  useEffect(() => () => void deactivateKeepAwake(KEEP_AWAKE_TAG).catch(() => undefined), []);

  // remember what is on screen (to resume after a revision) and announce manual steps
  useEffect(() => {
    if (step?.kind === 'scene') onShow(step.scene.posts[0] ?? null);
    if (manual && step) AccessibilityInfo.announceForAccessibility(stepSummary(step, nameOfPost, (c) => CHAPTER_LABEL[c]));
  }, [step, manual, nameOfPost, onShow]);
  useEffect(() => {
    if (ended) AccessibilityInfo.announceForAccessibility('End of highlight');
  }, [ended]);

  /** Moves the clock; manual stepping shows the step at rest (its entry already complete); playing re-arms the clock. */
  const seek = (ms: number, keepPlaying = true) => {
    cancelAnimation(elapsed);
    const target = Math.max(0, Math.min(total, ms));
    if (target >= total) {
      elapsed.set(total);
      setEnded(true);
      return;
    }
    setEnded(false);
    const i = starts.findIndex((s, k) => s <= target && (k + 1 >= starts.length || starts[k + 1] > target));
    const at = manual || !playing ? target + (tl.steps[i] ? restOffset(tl.steps[i]) : 0) : target;
    elapsed.set(at);
    pendingFrom.current = at;
    setIndex(Math.max(0, i));
    if (keepPlaying && running) {
      arm(at);
      pendingFrom.current = null;
    }
  };

  // a scene with no usable photo on this device is skipped (deferred: never a state update inside the effect itself)
  const unusable = step?.kind === 'scene' && step.scene.posts.every((id) => failed.has(id) || !posts.has(id));
  const skipTo = step && unusable ? nextStart(tl, step.startMs) : null;
  const seekRef = useRef(seek);
  useEffect(() => {
    seekRef.current = seek;
  });
  useEffect(() => {
    if (skipTo === null) return;
    const t = setTimeout(() => seekRef.current(skipTo), 0);
    return () => clearTimeout(t);
  }, [skipTo]);

  // stalled: nothing to show for 10 s on this step
  const [stallIndex, setStallIndex] = useState<number | null>(null);
  useEffect(() => {
    if (stepReady) return;
    const t = setTimeout(() => setStallIndex(index), StoryMotion.stalledAfter);
    return () => clearTimeout(t);
  }, [stepReady, index]);
  const stalled = !stepReady && stallIndex === index;

  const skipTitles = (ms: number, dir: 1 | -1): number => {
    let t = ms;
    for (let guard = 0; guard < 8; guard++) {
      const i = starts.findIndex((s, k) => s <= t && (k + 1 >= starts.length || starts[k + 1] > t));
      if (i < 0 || tl.steps[i].kind !== 'title' || !(manual || reduced)) return t;
      t = dir === 1 ? nextStart(tl, t) : previousStart(tl, t, 0);
      if (t >= total) return t;
    }
    return t;
  };
  const next = () => seek(skipTitles(nextStart(tl, elapsed.get()), 1));
  const previous = () => seek(skipTitles(previousTarget(tl, index, manual || !playing, elapsed.get(), ended), -1));
  const replay = () => {
    seek(0, false);
    setPlaying(!manual);
  };

  // ----- layout: a fixed 1:2 box fitted into the stage -----
  const [stage, setStage] = useState({ width: 0, height: 0 });
  const onStage = (e: LayoutChangeEvent) => setStage({ width: e.nativeEvent.layout.width, height: e.nativeEvent.layout.height });
  const boxW = Math.min(stage.width, stage.height * BOX_ASPECT);
  const box = { width: boxW, height: boxW / BOX_ASPECT };

  const dateLine = `${storyDateLabel(story.localDate)} · ${story.circleName}`;
  const chapterLine = (ci: number) => {
    if (ci === 0) return dateLine;
    const ids = manifest.chapters[ci]?.scenes.flatMap((s) => s.posts) ?? [];
    return namesLine(ids.map(nameOfPost));
  };
  const renderStep = (i: number) => {
    const s = tl.steps[i];
    if (!s) return null;
    if (s.kind === 'title') return <TitleCard key={`t${i}`} elapsed={elapsed} startMs={s.startMs} ms={s.ms} chapter={s.chapter} line={chapterLine(s.chapterIndex)} reduced={reduced} />;
    const m = plan.get(i);
    return (
      <SceneView
        key={`s${i}`} scene={s.scene} startMs={s.startMs} elapsed={elapsed} box={box} posts={posts} nameOf={nameOf} sourceOf={sourceOf} failed={failed}
        onImageError={onImageError} templateIndex={m?.t ?? 0} move={m?.move ?? 0} enter={m?.enter ?? 'dip'} leaveByDip={m?.leaveByDip ?? true} reduced={reduced}
        overlayChapter={s.overlayTitle || (reduced && i > 0 && tl.steps[i - 1]?.kind === 'title') ? s.chapter : null}
      />
    );
  };

  const summary = step ? stepSummary(step, nameOfPost, (c) => CHAPTER_LABEL[c]) : '';
  const progressIndex = manual ? (step?.chapterIndex ?? 0) : null;
  const contributors = story.contributors.map((c) => c.displayName);

  return (
    <SafeAreaView style={styles.fill} edges={['top', 'bottom', 'left', 'right']}>
      <View style={styles.chrome}>
        <ProgressSegments elapsed={elapsed} chapters={tl.chapters} manualIndex={ended ? tl.chapters.length : progressIndex} />
        <View style={styles.row}>
          <StoryText type="caption" secondary numberOfLines={1} style={styles.flex}>{dateLine}</StoryText>
          {!ended ? (
            <Pressable accessibilityRole="button" accessibilityLabel={playing ? 'Pause highlight' : 'Play highlight'} hitSlop={8} style={styles.icon} onPress={() => setPlaying((p) => !p)}>
              <StoryText type="heading">{playing ? '❚❚' : '▶'}</StoryText>
            </Pressable>
          ) : null}
          <Pressable accessibilityRole="button" accessibilityLabel="Close highlight" hitSlop={8} style={styles.icon} onPress={onClose}>
            <StoryText type="heading">✕</StoryText>
          </Pressable>
        </View>
      </View>

      <View style={styles.stage} onLayout={onStage}>
        {ended ? (
          <EndCard story={story} names={contributors} onReplay={replay} onBrowse={onBrowse} onClose={onClose} />
        ) : (
          <Pressable
            style={styles.fill}
            accessible
            accessibilityRole="adjustable"
            accessibilityLabel={summary}
            accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
            onAccessibilityAction={(e) => (e.nativeEvent.actionName === 'increment' ? next() : previous())}
            delayLongPress={StoryMotion.holdToPause}
            onLongPress={() => setHeld(true)}
            onPressOut={() => setHeld(false)}
            onPress={(e) => (e.nativeEvent.locationX < stage.width / 3 ? previous() : next())}>
            <View style={[styles.box, { width: box.width, height: box.height }]} pointerEvents="none">
              {box.width > 0 ? (
                <>
                  {renderStep(index)}
                  {renderStep(index + 1)}
                </>
              ) : null}
            </View>
            {!stepReady ? (
              <View style={styles.loading} pointerEvents="none">
                <StoryText type="micro" secondary>{stalled ? 'Still loading. Check your connection.' : 'Loading'}</StoryText>
              </View>
            ) : null}
          </Pressable>
        )}
        {stalled ? (
          <View style={styles.stalled}>
            <Button label="Retry" onPress={() => { setFailed(new Set()); requested.current.clear(); onRetry(); }} />
            <Button label="Browse photos" variant="secondary" onPress={onBrowse} />
          </View>
        ) : null}
      </View>
    </SafeAreaView>
  );
}

function EndCard({ story, names, onReplay, onBrowse, onClose }: { story: StoryView; names: string[]; onReplay: () => void; onBrowse: () => void; onClose: () => void }) {
  const day = storyDateLabel(story.localDate).split(' ')[0];
  return (
    <View style={[styles.fill, styles.center, styles.endCard]}>
      <LogoMark size={48} scheme="dark" />
      <StoryText type="title" accessibilityRole="header">{`${day} in ${story.circleName}`}</StoryText>
      <StoryText type="caption" secondary>{`${story.posts.length} photo${story.posts.length === 1 ? '' : 's'} by ${namesLine(names)}`}</StoryText>
      <View style={styles.avatars}>
        {story.contributors.slice(0, 6).map((c) => <Avatar key={c.userId} name={c.displayName} seed={c.userId} size={32} scheme="dark" />)}
        {story.contributors.length > 6 ? <StoryText type="micro" secondary>{`+${story.contributors.length - 6}`}</StoryText> : null}
      </View>
      <View style={styles.endButtons}>
        <Button label="Replay" onPress={onReplay} accessibilityLabel="Replay highlight" />
        <Button label="Browse photos" variant="secondary" onPress={onBrowse} />
        <Button label="Close" variant="ghost" onPress={onClose} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: StoryPalette.storyCanvas },
  flex: { flex: 1 },
  center: { alignItems: 'center', justifyContent: 'center', gap: Spacing.three },
  chrome: { height: Spacing.six, paddingHorizontal: Spacing.two, paddingTop: Spacing.two, gap: Spacing.one },
  row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  icon: { width: Layout.minTouch, height: Layout.minTouch, alignItems: 'center', justifyContent: 'center' },
  stage: { flex: 1, marginHorizontal: Spacing.two, marginBottom: Spacing.three },
  box: { alignSelf: 'center' },
  loading: { position: 'absolute', top: Spacing.two, alignSelf: 'center' },
  stalled: { position: 'absolute', bottom: Spacing.four, left: 0, right: 0, alignItems: 'center', gap: Spacing.two },
  endCard: { paddingHorizontal: Spacing.four },
  avatars: { flexDirection: 'row', alignItems: 'center', gap: Spacing.one },
  endButtons: { alignSelf: 'stretch', maxWidth: 320, width: '100%', gap: Spacing.two, marginTop: Spacing.three },
});
