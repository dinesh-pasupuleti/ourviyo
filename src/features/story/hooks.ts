import { useFocusEffect } from 'expo-router';
import { Image } from 'expo-image';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, AppState } from 'react-native';

import type { AuthFailure } from '../auth/errors.ts';
import { subscribeRefresh } from '@/lib/refresh';

import { usePhotos } from '../photos/provider';
import { decideManual, MANUAL_WAIT_MS } from './manual-mode.ts';
import { getHighlightStatus, getOpenedStories, getStory, listMemories, listMemoryMonths, type MemoriesCursor } from './api.ts';
import { compareRevisions, type HighlightStatus, type MemoryRow, type MonthRow, type RevisionChange, type StoryView } from './manifest.ts';

export type StoryState =
  | { status: 'loading' }
  | { status: 'ready'; story: StoryView; change: RevisionChange | null }
  | { status: 'not_available' }
  | { status: 'error'; failure: AuthFailure };

/** Clears app-controlled image content (memory cache and signed URLs) when access or content changed (P5-D7). */
function useForgetImages() {
  const { urls } = usePhotos();
  return useCallback(() => {
    urls.clear();
    void Image.clearMemoryCache();
  }, [urls]);
}

/**
 * Loads a story and keeps it current while open (requirement 7): refetches when the app returns to the foreground, every 60 s
 * while focused, and on demand. A revision that removed photos or a denial clears the image caches; `change` tells the screen
 * what happened so it can resume safely or fall back to the collage.
 */
export function useStory(storyId: string | null) {
  const [state, setState] = useState<StoryState>({ status: 'loading' });
  const current = useRef<StoryView | null>(null);
  const generation = useRef(0);
  const forget = useForgetImages();

  const load = useCallback(async () => {
    if (!storyId) return setState({ status: 'not_available' });
    const gen = ++generation.current;
    const r = await getStory(storyId);
    if (gen !== generation.current) return;          // an older answer never replaces a newer one, and nothing lands after blur or unmount (review L1)
    if (!r.ok) {
      if (r.failure.kind === 'not_available') {
        if (current.current) forget();                                // access ended while open: drop what we hold
        current.current = null;
        setState({ status: 'not_available' });
      } else if (!current.current) setState({ status: 'error', failure: r.failure.failure });
      return;
    }
    const before = current.current;
    const change = before ? compareRevisions(before, r.value) : null;
    if (change === 'photos_removed') forget();   // photos disappeared under us: drop app-controlled caches (P5-D7). Never for a mere "updating" poll: that would blank the open collage every minute (review C1)
    if (before && change === 'same') return;      // nothing changed: keep the same object (no re-announcement, no timeline rebuild; review C7)
    current.current = r.value;
    setState({ status: 'ready', story: r.value, change });
  }, [storyId, forget]);

  useFocusEffect(
    useCallback(() => {
      void load();
      const timer = setInterval(() => void load(), 60_000);
      const sub = AppState.addEventListener('change', (s) => s === 'active' && void load());
      return () => {
        clearInterval(timer);
        sub.remove();
        generation.current++;                         // late answers after leaving are ignored
      };
    }, [load]),
  );
  return { state, reload: load };
}

export function useHighlightStatus() {
  const [rows, setRows] = useState<HighlightStatus[]>([]);
  // the daily memories this person has already opened; when that cannot be read, none count as opened (the safe side: no spoiler)
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set());
  const load = useCallback(async () => {
    const r = await getHighlightStatus();
    if (!r.ok) return;
    const o = await getOpenedStories(r.value.flatMap((x) => (x.state === 'ready' ? [x.storyId] : [])));
    setOpened(o.ok ? o.value : new Set());
    setRows(r.value);
  }, []);
  useFocusEffect(
    useCallback(() => {
      void load();
      const sub = AppState.addEventListener('change', (s) => s === 'active' && void load());
      const off = subscribeRefresh(load);
      return () => {
        sub.remove();
        off();
      };
    }, [load]),
  );
  // refresh exactly when the next "arriving" highlight is due (the viewer's own reveal time), so the card flips to ready
  useEffect(() => {
    const due = rows.filter((r) => r.state === 'arriving').map((r) => r.revealAtMs).sort((a, b) => a - b)[0];
    if (due === undefined) return;
    const t = setTimeout(() => void load(), Math.max(15_000, due - Date.now() + 2000));   // never faster than every 15 s, even with a skewed device clock (review L5)
    return () => clearTimeout(t);
  }, [rows, load]);
  return { rows, opened, reload: load };
}

export type MemoriesState = { status: 'loading' | 'ready' | 'error'; rows: MemoryRow[]; months: MonthRow[]; next: MemoriesCursor | null; loadingMore: boolean; failure: AuthFailure | null };

export function useMemories(circleId: string | null) {
  const [state, setState] = useState<MemoriesState>({ status: 'loading', rows: [], months: [], next: null, loadingMore: false, failure: null });
  const generation = useRef(0);
  const nextRef = useRef<MemoriesCursor | null>(null);
  const moreRef = useRef(false);
  const reload = useCallback(async (from: MemoriesCursor | null = null) => {
    const gen = ++generation.current;
    moreRef.current = false;                           // a reload supersedes a paging request in flight (review C8)
    setState((s) => ({ ...s, status: s.rows.length && !from ? s.status : 'loading' }));
    const [page, months] = await Promise.all([listMemories(circleId, from), listMemoryMonths(circleId)]);
    if (gen !== generation.current) return;
    if (!page.ok) return setState((s) => ({ ...s, status: 'error', failure: page.failure }));
    nextRef.current = page.value.next;
    moreRef.current = false;
    setState({ status: 'ready', rows: page.value.rows, months: months.ok ? months.value : [], next: page.value.next, loadingMore: false, failure: null });
  }, [circleId]);
  const loadMore = useCallback(async () => {
    const gen = generation.current;
    const cursor = nextRef.current;
    if (!cursor || moreRef.current) return;           // refs, not state updaters: the cursor is read synchronously (review L3)
    moreRef.current = true;
    setState((s) => ({ ...s, loadingMore: true }));
    const page = await listMemories(circleId, cursor);
    if (gen !== generation.current) return;
    moreRef.current = false;
    if (page.ok) nextRef.current = page.value.next;
    setState((s) => (page.ok ? { ...s, rows: [...s.rows, ...page.value.rows], next: page.value.next, loadingMore: false } : { ...s, loadingMore: false }));
  }, [circleId]);
  useFocusEffect(
    useCallback(() => {
      void reload();
      // back in the foreground, or a block/unblock elsewhere: ask the server again (what is hidden or restored may have changed)
      const sub = AppState.addEventListener('change', (s) => s === 'active' && void reload());
      const off = subscribeRefresh(() => reload());
      return () => {
        sub.remove();
        off();
      };
    }, [reload]),
  );
  return { state, reload, loadMore };
}

export { useAppCovered as usePrivacyCovered } from '@/hooks/use-app-covered';

/** Whether a screen reader is on. `null` until the platform has answered. */
export function useScreenReader(): boolean | null {
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => {
    let alive = true;
    AccessibilityInfo.isScreenReaderEnabled().then((v) => alive && setOn(v)).catch(() => alive && setOn(false));
    const sub = AccessibilityInfo.addEventListener('screenReaderChanged', setOn);
    return () => {
      alive = false;
      sub.remove();
    };
  }, []);
  return on;
}

/**
 * Manual mode for the player (P5-D6): `null` until the screen-reader and reduce-motion answers are known (the player waits, so it can
 * never autoplay for these users), `true` after a short timeout if an answer never arrives (the safe choice).
 */
export function useManualMode(reducedSync: boolean): boolean | null {
  const screenReader = useScreenReader();
  const [reduceMotion, setReduceMotion] = useState<boolean | null>(null);
  const [timedOut, setTimedOut] = useState(false);
  useEffect(() => {
    let alive = true;
    AccessibilityInfo.isReduceMotionEnabled().then((v) => alive && setReduceMotion(v)).catch(() => alive && setReduceMotion(false));
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', (v) => setReduceMotion(v));
    const t = setTimeout(() => setTimedOut(true), MANUAL_WAIT_MS);
    return () => {
      alive = false;
      sub.remove();
      clearTimeout(t);
    };
  }, []);
  return decideManual({ screenReader, reduceMotion, reducedSync, timedOut });
}
