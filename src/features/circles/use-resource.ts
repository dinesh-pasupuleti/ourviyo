import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';

import type { Result } from '../auth/api';
import { subscribeRefresh } from '@/lib/refresh';

import { subscribeNotificationArrived } from '../notifications/events.ts';
import type { AuthFailure } from '../auth/errors.ts';

export type Resource<T> = { status: 'loading' } | { status: 'ready'; data: T; at: number; stale?: AuthFailure } | { status: 'error'; failure: AuthFailure };

/**
 * Loads data into component state (never a module-level cache, so nothing outlives the screen, sign-out or revoked
 * access). `at` is the device time of the answer, used only to word relative dates. Refetches whenever the screen gains focus and whenever the app returns to the foreground while focused.
 * The last answer wins; answers arriving after unmount are dropped.
 */
export function useResource<T>(load: () => Promise<Result<T>>): { resource: Resource<T>; refetch: () => Promise<void> } {
  const [resource, setResource] = useState<Resource<T>>({ status: 'loading' });
  const loadRef = useRef(load);
  const seq = useRef(0);
  useEffect(() => {
    loadRef.current = load;
  }, [load]);
  useEffect(
    () => () => {
      seq.current = -1; // unmounted: ignore late answers
    },
    [],
  );
  const refetch = useCallback(async () => {
    if (seq.current < 0) seq.current = 0;
    const mine = ++seq.current;
    const res = await loadRef.current();
    if (mine !== seq.current) return;
    // A failed refresh never throws away what is already on screen: the content stays, marked `stale`, until an answer arrives.
    setResource((prev) => (res.ok ? { status: 'ready', data: res.value, at: Date.now() } : prev.status === 'ready' ? { ...prev, stale: res.failure } : { status: 'error', failure: res.failure }));
  }, []);
  useFocusEffect(
    useCallback(() => {
      void refetch();
      const sub = AppState.addEventListener('change', (s) => {
        if (s === 'active') void refetch();
      });
      const offArrived = subscribeNotificationArrived(() => void refetch());   // a notification arrived while the app is open (no banner is shown): refresh what is visible
      const offRefresh = subscribeRefresh(refetch);
      return () => {
        sub.remove();
        offArrived();
        offRefresh();
      };
    }, [refetch]),
  );
  return { resource, refetch };
}
