import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';

import { useAuth } from '@/features/auth/provider';

import { fetchNotificationPrefs, fetchSocialAvailable, setSocialPrefs } from './api';

/**
 * The one-time, lightweight question about comment and reply notifications. Existing push consent does not cover these categories, so it is
 * asked separately: only to someone who already has notifications on, only while the server offers the feature, and only once (either answer is
 * recorded by the server; "Not now" turns nothing on, and Settings can change it later).
 */
export function useSocialAsk(): { visible: boolean; busy: boolean; turnOn: () => Promise<void>; notNow: () => Promise<void> } {
  const { state } = useAuth();
  const userId = state.status === 'signedIn' ? state.userId : null;
  const [loaded, setLoaded] = useState<{ userId: string; offer: boolean } | null>(null);   // keyed by account: another account never sees it
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);

  const load = useCallback(async () => {
    if (!userId) return;
    const [prefs, available] = await Promise.all([fetchNotificationPrefs(userId), fetchSocialAvailable()]);
    setLoaded({ userId, offer: prefs.ok && prefs.value.optedIn && !prefs.value.socialAsked && available.ok && available.value });
  }, [userId]);

  useEffect(() => {
    const first = setTimeout(() => void load(), 0);
    const sub = AppState.addEventListener('change', (s) => { if (s === 'active') void load(); });
    return () => { clearTimeout(first); sub.remove(); };
  }, [load]);

  const answer = useCallback(async (on: boolean) => {
    if (!userId || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      const r = await setSocialPrefs({ comments: on, replies: on });
      if (r.ok) setLoaded({ userId, offer: false });                                   // answered: never shown again; a failure leaves the card so it can be retried
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, [userId]);

  const turnOn = useCallback(() => answer(true), [answer]);
  const notNow = useCallback(() => answer(false), [answer]);
  return { visible: loaded !== null && loaded.userId === userId && loaded.offer, busy, turnOn, notNow };
}
