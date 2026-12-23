import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { Image } from 'expo-image';
import { useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { AccessibilityInfo, Pressable, StyleSheet, useWindowDimensions, View, type LayoutChangeEvent } from 'react-native';
import { GestureDetector } from 'react-native-gesture-handler';
import Animated, { cancelAnimation, Easing, runOnJS, useAnimatedReaction, useAnimatedStyle, useReducedMotion as useReanimatedReducedMotion, useSharedValue, withTiming } from 'react-native-reanimated';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Avatar } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { LogoMark } from '@/components/ui/logo';
import { Layout, Motion, Spacing, StoryMotion, StoryPalette } from '@/constants/theme';
import { useReducedMotion } from '@/hooks/use-reduced-motion';
import { useSwipeDismiss } from '@/hooks/use-swipe-dismiss';
import { selectionFeedback } from '@/lib/haptics';

import { usePhotos } from '../../photos/provider';
import { SceneView, type ImageSource } from '../components/scene-view';
import { ThemeBackdrop, fontFamily } from '../components/theme-layers';
import { MysteryGate } from '../../mystery/components/mystery-gate';
import { UnwrapGift } from '../components/unwrap-gift';
import { THEMES, collageFrom, collageGrid, themeFor, type ThemeSpec } from '../themes.ts';
import { markStoryOpened } from '../api.ts';
import { markUnwrapped, wasUnwrapped } from '../unwrap-seen';
import { CHAPTER_LABEL, PrivacyCover, ProgressSegments, StoryText, TitleCard } from '../components/story-parts';
import { weekLabel } from '../../social/model.ts';
import { namesLine, storyDateLabel } from '../format.ts';
import { useManualMode, usePrivacyCovered, useStory } from '../hooks.ts';
import { pickTemplate } from '../layouts.ts';
import type { StoryPost, StoryView } from '../manifest.ts';
import { entryTransition, sceneMoves, type Transition } from '../motion.ts';
import { planPreload, signingNeeded } from '../preload.ts';
import { buildTimeline, nextStart, sceneDwellMs, previousStart, previousTarget, restOffset, resumeIndex, stepSummary, type Step, type Timeline } from '../timeline.ts';

const KEEP_AWAKE_TAG = 'ourviyo-story';
const BOX_ASPECT = 0.5;
const TAP_SLOP = 12;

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

  // a daily memory opens with: unwrap (first time on this device) -> the mystery question (once per person, circle and day, on any device) -> playback.
  // Weekly rewinds and Browse photos skip all of it, and so does a replay (the question is gone for the day once answered or skipped)
  const needGate = !!story && !!story.manifest && !story.rewind;
  const gateId = story?.storyId ?? null;
  const [gate, setGate] = useState<{ id: string; stage: 'unwrap' | 'mystery' | 'play' } | null>(null);
  useEffect(() => {
    if (!needGate || !gateId) return;
    let live = true;
    void wasUnwrapped(gateId).then((seen) => {
      if (live) setGate({ id: gateId, stage: seen ? 'mystery' : 'unwrap' });
    });
    return () => {
      live = false;
    };
  }, [needGate, gateId]);
  const gateKnown = !needGate || gate?.id === gateId;
  const stage = needGate && gate?.id === gateId ? gate.stage : 'play';
  const endUnwrap = useCallback(() => {
    if (gateId) void markUnwrapped(gateId);
    setGate(gateId ? { id: gateId, stage: 'mystery' } : null);
  }, [gateId]);
  const endMystery = useCallback(() => setGate(gateId ? { id: gateId, stage: 'play' } : null), [gateId]);

  const close = useCallback(() => router.back(), [router]);
  const sideways = useRef<((direction: 1 | -1) => void) | null>(null);   // set by the player once there is something to step through
  const step = useCallback((direction: 1 | -1) => sideways.current?.(direction), []);
  const setStepper = useCallback((fn: (direction: 1 | -1) => void) => {
    sideways.current = fn;
  }, []);
  const swipe = useSwipeDismiss({ onDismiss: close, onSideways: step });

  return (
    <View style={styles.root}>
      <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.backdrop, swipe.backdropStyle]} />
      <GestureDetector gesture={swipe.gesture}>
      <Animated.View style={[styles.root, swipe.contentStyle]}>
      {state.status === 'ready' && state.story.manifest && manualMode !== null && gateKnown && stage === 'unwrap' ? (
        <UnwrapGift circleName={state.story.circleName} dateLine={storyDateLabel(state.story.localDate)} photoCount={state.story.posts.length} reduced={reducedSync || manualMode} onDone={endUnwrap} />
      ) : state.status === 'ready' && state.story.manifest && manualMode !== null && gateKnown && stage === 'mystery' ? (
        <MysteryGate key={state.story.storyId} circleId={state.story.circleId} storyId={state.story.storyId} onDone={endMystery} />
      ) : state.status === 'ready' && state.story.manifest && manualMode !== null && gateKnown ? (
        <Player key={state.story.manifest.contentHash} story={state.story} manual={manualMode} resumePost={resumePost} onShow={setResumePost} covered={covered} onBrowse={toCollage} onClose={close} onRetry={() => void reload()} setStepper={setStepper} />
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
      </Animated.View>
      </GestureDetector>
      {covered ? <PrivacyCover /> : null}
    </View>
  );
}

type PlayerProps = { story: StoryView; manual: boolean; resumePost: string | null; onShow: (postId: string | null) => void; covered: boolean; onBrowse: () => void; onClose: () => void; onRetry: () => void; setStepper: (fn: (direction: 1 | -1) => void) => void };

function Player({ story, manual, resumePost, onShow, covered, onBrowse, onClose, onRetry, setStepper }: PlayerProps) {
  const manifest = story.manifest!;
  // entering the playback is what opens a daily memory (not finishing it): the Home card then shows the photo and Browse photos, on every device.
  // One retry after a short wait; if the server never takes it the card stays sealed, which is harmless.
  const openedId = story.rewind ? null : story.storyId;
  useEffect(() => {
    if (!openedId) return;
    let live = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    void markStoryOpened(openedId).then((ok) => {
      if (!ok && live) retry = setTimeout(() => void markStoryOpened(openedId), 4000);
    });
    return () => {
      live = false;
      if (retry) clearTimeout(retry);
    };
  }, [openedId]);
  const reducedNow = useReanimatedReducedMotion();   // synchronous
  const reducedLive = useReducedMotion();             // follows live changes
  const reduced = reducedNow || reducedLive || manual;   // `manual` was decided before the first frame (P5-D6); Play still available
  const posts = useMemo(() => new Map<string, StoryPost>(story.posts.map((p) => [p.id, p])), [story.posts]);
  // the day's theme: the same for every member and every replay (a pure function of circle and day)
  const theme = useMemo(() => THEMES[themeFor(story.circleId, story.localDate, story.rewind ? 'rewind' : '')], [story.circleId, story.localDate, story.rewind]);
  // a scene with captions stays long enough to read the longest one (after the photos have come in)
  const tl: Timeline = useMemo(() => buildTimeline(manifest, (scene) => sceneDwellMs(scene.posts.map((id) => posts.get(id)?.caption ?? null))), [manifest, posts]);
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
  const [thumbsReady, setThumbsReady] = useState<ReadonlySet<string>>(() => new Set());
  const requestedThumbs = useRef(new Set<string>());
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
  useEffect(() => {
    // thumbnails too, so a scene never starts on an empty frame (STORY_DESIGN 7.4)
    for (const id of preload.load) {
      const u = urls.get(id, 'thumb');
      if (!u || requestedThumbs.current.has(id)) continue;
      requestedThumbs.current.add(id);
      void Image.prefetch(u, { cachePolicy: 'memory' })
        .then((ok) => {
          if (ok) setThumbsReady((s) => new Set(s).add(id));
          else requestedThumbs.current.delete(id);
        })
        .catch(() => requestedThumbs.current.delete(id));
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
  const [graceIndex, setGraceIndex] = useState<number | null>(null);   // after a short wait a fresh URL is enough to start
  const step = tl.steps[index];
  const stepReady = useMemo(() => {
    if (!step || step.kind === 'title') return true;
    // readiness needs a FRESH URL (or an image already decoded): an expired last-known URL keeps a mounted image on screen but is
    // never a reason to start a scene, which would then fail and be skipped instead of waiting (review C2)
    return step.scene.posts.every((id) => failed.has(id) || !posts.has(id) || prefetched.has(id) || thumbsReady.has(id) || (graceIndex === index && (urls.get(id, 'thumb') !== null || urls.get(id, 'display') !== null)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, index, failed, posts, prefetched, thumbsReady, graceIndex, urls, urlVersion]);
  useEffect(() => {
    if (stepReady) return;
    const t = setTimeout(() => setGraceIndex(index), 1500);
    return () => clearTimeout(t);
  }, [stepReady, index]);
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
  // Instagram-style: previous always goes back one frame (the first frame starts over); it never just restarts a frame that has played a while
  const previous = () => seek(skipTitles(previousTarget(tl, index, true, elapsed.get(), ended), -1));
  const replay = () => {
    seek(0, false);
    setPlaying(!manual);
  };

  // ----- controls: hidden after a few quiet seconds of playback (STORY_DESIGN 7.1); never in manual mode or while paused -----
  const [activity, setActivity] = useState(0);
  const [hiddenAt, setHiddenAt] = useState(-1);
  const canHide = running && !manual;
  useEffect(() => {
    if (!canHide) return;
    const t = setTimeout(() => setHiddenAt(activity), StoryMotion.chromeHideAfter);
    return () => clearTimeout(t);
  }, [canHide, activity]);
  const chromeHidden = !ended && !manual && (held || (canHide && hiddenAt === activity));
  const poke = () => setActivity((n) => n + 1);
  const touchStart = useRef<{ x: number; y: number } | null>(null);   // a touch that travelled is a swipe, never also a tap
  const goNext = () => {
    poke();
    if (!ended) next();
  };
  const goPrevious = () => {
    poke();
    previous();
  };
  useEffect(() => {
    setStepper((direction) => {
      selectionFeedback();
      (direction === 1 ? goNext : goPrevious)();
    });
  });
  const togglePlay = () => {
    selectionFeedback();
    poke();
    setPlaying((p) => !p);
  };

  // ----- layout: a fixed 1:2 box fitted into the stage -----
  const { width: windowWidth } = useWindowDimensions();
  const [stage, setStage] = useState({ width: 0, height: 0 });
  const onStage = (e: LayoutChangeEvent) => setStage({ width: e.nativeEvent.layout.width, height: e.nativeEvent.layout.height });
  const boxW = Math.min(stage.width, stage.height * BOX_ASPECT);
  const box = { width: boxW, height: boxW / BOX_ASPECT };

  const dateLine = `${story.rewind ? `Weekly rewind · ${weekLabel(story.localDate)}` : storyDateLabel(story.localDate)} · ${story.circleName}`;
  const chapterLine = (ci: number) => {
    if (ci === 0) return dateLine;
    const ids = manifest.chapters[ci]?.scenes.flatMap((s) => s.posts) ?? [];
    return namesLine(ids.map(nameOfPost));
  };
  const renderStep = (i: number) => {
    const s = tl.steps[i];
    if (!s) return null;
    if (s.kind === 'title') return <TitleCard key={`t${i}`} elapsed={elapsed} startMs={s.startMs} ms={s.ms} chapter={s.chapter} line={chapterLine(s.chapterIndex)} reduced={reduced} theme={theme} />;
    const m = plan.get(i);
    return (
      <SceneView
        key={`s${i}`} scene={s.scene} startMs={s.startMs} elapsed={elapsed} box={box} posts={posts} nameOf={nameOf} sourceOf={sourceOf} failed={failed}
        theme={theme} onImageError={onImageError} templateIndex={m?.t ?? 0} move={m?.move ?? 0} enter={m?.enter ?? 'dip'} leaveByDip={m?.leaveByDip ?? true} reduced={reduced}
        overlayChapter={s.overlayTitle || (reduced && i > 0 && tl.steps[i - 1]?.kind === 'title') ? s.chapter : null}
      />
    );
  };

  const summary = step ? stepSummary(step, nameOfPost, (c) => CHAPTER_LABEL[c]) : '';
  const progressIndex = manual ? (step?.chapterIndex ?? 0) : null;
  const contributors = story.contributors.map((c) => c.displayName);

  return (
    <SafeAreaView style={[styles.fill, { backgroundColor: theme.canvas }]} edges={['top', 'bottom', 'left', 'right']}>
      <ThemeBackdrop theme={theme} elapsed={elapsed} reduced={reduced} />
      <Pressable style={styles.chrome} onPress={poke} accessible={false}>
        <ProgressSegments elapsed={elapsed} chapters={tl.chapters} manualIndex={ended ? tl.chapters.length : progressIndex} />
        <Animated.View style={[styles.row, { opacity: chromeHidden ? 0 : 1, transitionProperty: 'opacity', transitionDuration: Motion.base }]} pointerEvents={chromeHidden ? 'none' : 'auto'}>
          <StoryText type="caption" secondary numberOfLines={1} style={styles.flex}>{dateLine}</StoryText>
          {!ended ? (
            <Pressable accessibilityRole="button" accessibilityLabel={playing ? 'Pause highlight' : 'Play highlight'} hitSlop={8} style={styles.icon} onPress={togglePlay}>
              <StoryText type="heading">{playing ? '❚❚' : '▶'}</StoryText>
            </Pressable>
          ) : null}
          <Pressable accessibilityRole="button" accessibilityLabel="Close highlight" hitSlop={8} style={styles.icon} onPress={onClose}>
            <StoryText type="heading">✕</StoryText>
          </Pressable>
        </Animated.View>
      </Pressable>

      <View style={styles.stage} onLayout={onStage}>
        {ended ? (
          <EndCard story={story} names={contributors} theme={theme} sourceOf={sourceOf} failed={failed} reduced={reduced} stage={stage} onReplay={replay} onBrowse={onBrowse} onClose={onClose} />
        ) : (
          <Pressable
            style={[styles.fill, styles.clear]}
            accessible
            accessibilityRole="adjustable"
            accessibilityLabel={summary}
            accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
            onAccessibilityAction={(e) => (e.nativeEvent.actionName === 'increment' ? goNext() : goPrevious())}
            delayLongPress={StoryMotion.holdToPause}
            onLongPress={() => setHeld(true)}
            onPressIn={(e) => {
              touchStart.current = { x: e.nativeEvent.pageX, y: e.nativeEvent.pageY };
            }}
            onPressOut={() => setHeld(false)}
            onPress={(e) => {
              const from = touchStart.current;
              touchStart.current = null;
              if (from && Math.hypot(e.nativeEvent.pageX - from.x, e.nativeEvent.pageY - from.y) > TAP_SLOP) return;
              // by position on the screen (pageX): locationX is relative to whatever view took the touch, and missing in some browsers
              if (e.nativeEvent.pageX < windowWidth / 3) goPrevious();
              else goNext();
            }}>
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
            <Button label="Retry" onPress={() => { urls.invalidate(allIds, 'thumb'); urls.invalidate(allIds, 'display'); setFailed(new Set()); requested.current.clear(); requestedThumbs.current.clear(); onRetry(); }} />
            <Button label="Browse photos" variant="secondary" onPress={onBrowse} />
          </View>
        ) : null}
      </View>
    </SafeAreaView>
  );
}

function EndCard({ story, names, theme, sourceOf, failed, reduced, stage, onReplay, onBrowse, onClose }: { story: StoryView; names: string[]; theme: ThemeSpec; sourceOf: (id: string) => ImageSource; failed: ReadonlySet<string>; reduced: boolean; stage: { width: number; height: number }; onReplay: () => void; onBrowse: () => void; onClose: () => void }) {
  const day = story.rewind ? 'Your week' : storyDateLabel(story.localDate).split(' ')[0];
  const ids = useMemo(() => story.posts.filter((p) => !failed.has(p.id)).map((p) => p.id), [story.posts, failed]);
  const area = { width: Math.max(0, Math.min(stage.width - Spacing.four * 2, 340)), height: Math.max(0, Math.min(stage.height * 0.3, 240)) };
  return (
    <View style={[styles.fill, styles.clear, styles.center, styles.endCard]}>
      {area.width > 0 && ids.length > 0 ? <FinalCollage ids={ids} theme={theme} sourceOf={sourceOf} reduced={reduced} width={area.width} height={area.height} /> : <LogoMark size={48} scheme="dark" />}
      <StoryText type="title" accessibilityRole="header" style={{ fontFamily: fontFamily(theme.title.font), fontStyle: theme.title.italic ? 'italic' : 'normal', letterSpacing: theme.title.spacing, textAlign: 'center' }}>{`${day} in ${story.circleName}`}</StoryText>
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

/** The day's photos fly together into one collage (in photo order, at most 30), in the day's theme style. A still collage under reduced motion. */
function FinalCollage({ ids, theme, sourceOf, reduced, width, height }: { ids: string[]; theme: ThemeSpec; sourceOf: (id: string) => ImageSource; reduced: boolean; width: number; height: number }) {
  const progress = useSharedValue(reduced ? 1 : 0);
  useEffect(() => {
    if (reduced) {
      progress.set(1);
      return;
    }
    progress.set(withTiming(1, { duration: 2200, easing: Easing.linear }));
    return () => cancelAnimation(progress);
  }, [reduced, progress]);
  const grid = useMemo(() => collageGrid(ids.length, width, height, 4), [ids.length, width, height]);
  return (
    <View style={{ width, height }} accessible accessibilityRole="image" accessibilityLabel={`Collage of ${ids.length} photo${ids.length === 1 ? '' : 's'}`}>
      {grid.cell.map((c, i) => {
        const id = ids[i];
        return id ? <CollageTile key={id} id={id} i={i} n={grid.cell.length} cell={c} theme={theme} src={sourceOf(id)} progress={progress} width={width} height={height} /> : null;
      })}
    </View>
  );
}

function CollageTile({ id, i, n, cell, theme, src, progress, width, height }: { id: string; i: number; n: number; cell: { x: number; y: number; w: number; h: number }; theme: ThemeSpec; src: ImageSource; progress: { value: number }; width: number; height: number }) {
  const from = useMemo(() => collageFrom(theme.key, id, width, height), [theme.key, id, width, height]);
  const stagger = n > 1 ? (i / (n - 1)) * 0.45 : 0;
  const key = theme.key;
  const style = useAnimatedStyle(() => {
    const t = Math.min(1, Math.max(0, (progress.value - stagger) / 0.55));
    const e = 1 - (1 - t) * (1 - t) * (1 - t);
    const k = 1 - e;
    return { opacity: 1 - k * (1 - from.op) * (key === 'cinema' || key === 'editorial' ? 1 : 0.6), transform: [{ perspective: 800 }, { translateX: from.tx * k }, { translateY: from.ty * k }, { rotate: `${from.rot * k}deg` }, { rotateY: `${from.rotY * k}deg` }, { scale: from.scale + (1 - from.scale) * e }] };
  });
  const uri = src.thumb ?? src.display;
  return (
    <Animated.View style={[{ position: 'absolute', left: cell.x, top: cell.y, width: cell.w, height: cell.h, borderRadius: Math.min(theme.frame.radius, 6), overflow: 'hidden', borderWidth: theme.frame.borderWidth ? 1 : 0, borderColor: theme.frame.borderColor, backgroundColor: theme.frame.bg === 'transparent' ? 'rgba(255,255,255,0.06)' : theme.frame.bg, padding: theme.frame.padRatio > 0 ? 2 : 0 }, style]}>
      {uri ? <Image source={{ uri }} cachePolicy="memory" contentFit="cover" style={StyleSheet.absoluteFill} accessible={false} /> : null}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: StoryPalette.storyCanvas },
  root: { flex: 1 },
  clear: { backgroundColor: 'transparent' },
  backdrop: { backgroundColor: StoryPalette.storyCanvas },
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
