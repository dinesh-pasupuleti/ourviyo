import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';

import type { Result } from '../auth/api';
import { useAuth } from '../auth/provider';
import type { AuthFailure } from '../auth/errors.ts';
import { useMyCircles } from '../circles/hooks.ts';
import { useResource } from '../circles/use-resource.ts';
import { createRecheckBudget, startBoundaryTimers, type BoundaryPlan, type Timers } from './boundary-refresh.ts';
import { getScheduleNotices, getSubmissionOptions, getTodaySections, getWaitingCircles, listMyContributions } from './api.ts';
import { subscribeRefresh } from '@/lib/refresh';
import { usePhotos } from './provider.tsx';
import { rememberServerClock, type ClockAnchor } from './server-clock.ts';
import type { Variant } from './signed-url-cache.ts';
import type { Contribution, ContributionCursor } from './types.ts';

/** The viewer's time zone for wording deadlines (from their profile; falls back to UTC only if the profile is not ready). */
export function useViewerTimeZone(): string {
  const { state } = useAuth();
  return state.status === 'signedIn' && state.profile.kind === 'ready' ? state.profile.profile.timezone : 'UTC';
}

/** Keeps the latest server clock offset, which stamps the next camera shot. */
function anchorClock<T extends ClockAnchor>(res: Result<T[]>): Result<T[]> {
  if (res.ok) rememberServerClock(res.value[0]);
  return res;
}

/** Fetches the options once so the server clock is known (used around the camera). */
export async function syncServerClock(): Promise<void> {
  await anchorClock(await getSubmissionOptions());
}

export function useSubmissionOptions() {
  const { changeToken } = usePhotos();
  const load = useCallback(async () => anchorClock(await getSubmissionOptions()), []);
  const r = useResource(load);
  const { refetch } = r;
  useEffect(() => {
    if (changeToken > 0) void refetch();
  }, [changeToken, refetch]);
  return r;
}

/** Circles the member joined after their day was frozen, with when they open. Asked again with the sections, and when one opens. */
export function useWaitingCircles() {
  const { changeToken } = usePhotos();
  const r = useResource(getWaitingCircles);
  const { refetch } = r;
  useEffect(() => {
    if (changeToken > 0) void refetch();
  }, [changeToken, refetch]);
  return r;
}

/** Open days that still follow the zone the member had before changing it. Asked again with the sections. */
export function useScheduleNotices() {
  const { changeToken } = usePhotos();
  const r = useResource(getScheduleNotices);
  const { refetch } = r;
  useEffect(() => {
    if (changeToken > 0) void refetch();
  }, [changeToken, refetch]);
  return r;
}

export function useTodaySections() {
  const { changeToken } = usePhotos();
  const load = useCallback(async () => anchorClock(await getTodaySections()), []);
  const r = useResource(load);
  const { refetch } = r;
  useEffect(() => {
    if (changeToken > 0) void refetch();
  }, [changeToken, refetch]);
  return r;
}

const deviceTimers: Timers = {
  now: () => Date.now(),
  setTimeout(fn, ms) {
    const t = setTimeout(fn, ms);
    return () => clearTimeout(t);
  },
  setInterval(fn, ms) {
    const t = setInterval(fn, ms);
    return () => clearInterval(t);
  },
};

/**
 * Device time for the section screens (rows turn it into server time): advances every minute, at the next boundary and on
 * return to the foreground. Timers exist ONLY while the screen is focused, so a covered screen never polls. At a boundary
 * `onBoundary` asks the server again, with a bounded re-check (see boundary-refresh.ts). `answer` changes with each reply.
 */
export function useSectionClock(plan: BoundaryPlan, answer: number, onBoundary: () => void): number {
  const [now, setNow] = useState(() => Date.now());
  const [budget] = useState(createRecheckBudget);
  const callback = useRef(onBoundary);
  useEffect(() => {
    callback.current = onBoundary;
  }, [onBoundary]);
  const { refreshAtMs, overdueBoundary } = plan;
  useFocusEffect(
    useCallback(() => {
      const tick = () => setNow(Date.now());
      const stop = startBoundaryTimers({ refreshAtMs, overdueBoundary }, budget, deviceTimers, tick, () => callback.current());
      const sub = AppState.addEventListener('change', (s) => {
        if (s !== 'active') return;
        budget.reset();
        tick();
      });
      return () => {
        stop();
        sub.remove();
      };
      // `answer` restarts the timers after every server reply, so an unchanged overdue boundary is re-checked (within its budget)
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [refreshAtMs, overdueBoundary, answer, budget]),
  );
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
      const off = subscribeRefresh(reload);
      return () => {
        sub.remove();
        off();
      };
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
 * expiry, cleared on sign-out). Returns a lookup function; null means "not available yet". While a refresh is on its way the
 * previous URL is kept so a picture on screen does not blink (a refusal or sign-out removes it from the cache).
 */
export function useSignedUrls(postIds: readonly string[], variant: Variant): (postId: string) => string | null {
  const { urls } = usePhotos();
  const key = postIds.join(',');
  const version = useSyncExternalStore(urls.subscribe, () => urls.version(), () => 0);
  // Focus-aware: a covered screen keeps no refresh timer (it asks again when it is shown).
  useFocusEffect(
    useCallback(() => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      let alive = true;
      const run = () => {
        void urls.ensure(postIds, variant).then(() => {
          if (!alive) return;
          // ask again when a URL goes stale, and also when a photo that could not be signed (a failed or refused request) may be asked for
          // again: without the second timer one failed request left the photo blank for good
          const refresh = urls.nextRefreshAt(postIds, variant);
          const retry = urls.nextRetryAt(postIds, variant);
          const at = refresh === null ? retry : retry === null ? refresh : Math.min(refresh, retry);
          if (at !== null) timer = setTimeout(run, Math.max(1000, at - Date.now()));
        });
      };
      if (postIds.length > 0) run();
      return () => {
        alive = false;
        if (timer) clearTimeout(timer);
      };
      // `key` stands for the list of ids (a new array on every render)
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [urls, key, variant]),
  );
  return useCallback((id: string) => urls.get(id, variant) ?? urls.last(id, variant), [urls, variant, version]); // eslint-disable-line react-hooks/exhaustive-deps
}
