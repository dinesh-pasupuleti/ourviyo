import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';

import { useAuth } from '../auth/provider';
import type { AuthFailure } from '../auth/errors.ts';
import { useMyCircles } from '../circles/hooks.ts';
import { useResource } from '../circles/use-resource.ts';
import { getSubmissionOptions, getTodaySections, listMyContributions } from './api.ts';
import { usePhotos } from './provider.tsx';
import type { Variant } from './signed-url-cache.ts';
import type { Contribution, ContributionCursor } from './types.ts';

/** The viewer's time zone for wording deadlines (from their profile; falls back to UTC only if the profile is not ready). */
export function useViewerTimeZone(): string {
  const { state } = useAuth();
  return state.status === 'signedIn' && state.profile.kind === 'ready' ? state.profile.profile.timezone : 'UTC';
}

export function useSubmissionOptions() {
  const { changeToken } = usePhotos();
  const load = useCallback(() => getSubmissionOptions(), []);
  const r = useResource(load);
  const { refetch } = r;
  useEffect(() => {
    if (changeToken > 0) void refetch();
  }, [changeToken, refetch]);
  return r;
}

export function useTodaySections() {
  const { changeToken } = usePhotos();
  const load = useCallback(() => getTodaySections(), []);
  const r = useResource(load);
  const { refetch } = r;
  useEffect(() => {
    if (changeToken > 0) void refetch();
  }, [changeToken, refetch]);
  return r;
}

const MAX_TIMEOUT = 2_147_000_000;

/**
 * The device time used to word countdowns: advances every minute, at the next section boundary and when the app returns to
 * the foreground. At a boundary `onBoundary` is called so the server is asked again. Timers are cleared on unmount; nothing
 * relies on them while backgrounded (the foreground event recomputes).
 */
export function useSectionClock(refreshAtMs: number | null, onBoundary: () => void): number {
  const [now, setNow] = useState(() => Date.now());
  const callback = useRef(onBoundary);
  useEffect(() => {
    callback.current = onBoundary;
  }, [onBoundary]);
  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 60_000);
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') setNow(Date.now());
    });
    return () => {
      clearInterval(tick);
      sub.remove();
    };
  }, []);
  useEffect(() => {
    if (refreshAtMs === null) return;
    const timer = setTimeout(() => {
      setNow(Date.now());
      callback.current();
    }, Math.min(MAX_TIMEOUT, Math.max(0, refreshAtMs - Date.now()) + 250));
    return () => clearTimeout(timer);
  }, [refreshAtMs]);
  return now;
}

export { useMyCircles };

export type ContributionsState = { status: 'loading' | 'ready' | 'error'; items: Contribution[]; hasMore: boolean; loadingMore: boolean; failure: AuthFailure | null };

/** My own photos, newest first, loaded a page at a time (includes older days). Reloads on focus, on foreground and after a send. */
export function useMyContributions() {
  const { changeToken } = usePhotos();
  const [state, setState] = useState<ContributionsState>({ status: 'loading', items: [], hasMore: false, loadingMore: false, failure: null });
  const cursor = useRef<ContributionCursor | null>(null);
  const seq = useRef(0);

  const reload = useCallback(async () => {
    const mine = ++seq.current;
    const res = await listMyContributions(null);
    if (mine !== seq.current) return;
    if (!res.ok) return setState((s) => ({ ...s, status: s.items.length ? 'ready' : 'error', failure: res.failure, loadingMore: false }));
    cursor.current = res.value.next;
    setState({ status: 'ready', items: res.value.items, hasMore: res.value.next !== null, loadingMore: false, failure: null });
  }, []);

  const loadMore = useCallback(async () => {
    const at = cursor.current;
    if (!at) return;
    const mine = ++seq.current;
    setState((s) => ({ ...s, loadingMore: true }));
    const res = await listMyContributions(at);
    if (mine !== seq.current) return;
    if (!res.ok) return setState((s) => ({ ...s, loadingMore: false, failure: res.failure }));
    cursor.current = res.value.next;
    setState((s) => ({ status: 'ready', items: [...s.items, ...res.value.items.filter((n) => !s.items.some((o) => o.postId === n.postId))], hasMore: res.value.next !== null, loadingMore: false, failure: null }));
  }, []);

  useEffect(() => () => void (seq.current = Number.MAX_SAFE_INTEGER), []);
  useFocusEffect(
    useCallback(() => {
      void reload();
      const sub = AppState.addEventListener('change', (s) => {
        if (s === 'active') void reload();
      });
      return () => sub.remove();
    }, [reload]),
  );
  useEffect(() => {
    // A send finished: the list is stale. The state update happens after the network answer, not synchronously.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (changeToken > 0) void reload();
  }, [changeToken, reload]);
  return { state, reload, loadMore };
}

/**
 * Signed URLs for these posts, from the in-memory cache (fetched through the sign-images function, refreshed 30 s before
 * expiry, cleared on sign-out). Returns a lookup function; null means "not available yet".
 */
export function useSignedUrls(postIds: readonly string[], variant: Variant): (postId: string) => string | null {
  const { urls } = usePhotos();
  const key = postIds.join(',');
  const version = useSyncExternalStore(urls.subscribe, () => urls.version(), () => 0);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let alive = true;
    const run = () => {
      void urls.ensure(postIds, variant).then(() => {
        if (!alive) return;
        const at = urls.nextRefreshAt(postIds, variant);
        if (at !== null) timer = setTimeout(run, Math.max(1000, at - Date.now()));
      });
    };
    if (postIds.length > 0) run();
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [urls, key, variant]);
  return useCallback((id: string) => urls.get(id, variant), [urls, variant, version]); // eslint-disable-line react-hooks/exhaustive-deps
}
