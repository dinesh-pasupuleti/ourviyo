import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';

import { useAuth } from '@/features/auth/provider';

import { afterFirstShare, afterNotNow, EMPTY_ASK, parseAskStore, serializeAskStore, shouldOfferAsk, type AskStore, type PermissionState } from './ask-state.ts';
import { fetchNotificationPrefs, setPushOptIn } from './api';
import { emitAskChanged, subscribeAskChanged } from './events.ts';
import { getPermission, readAskStore, requestPermission, syncPushRegistration, writeAskStore } from './native';

/** Records, once, that this person has shared a photo: the first moment the notification ask makes sense. Quiet on any failure. */
export async function markFirstShare(userId: string): Promise<void> {
  const store = parseAskStore(await readAskStore(userId));
  if (store.firstShareAt !== null) return;
  await writeAskStore(userId, serializeAskStore(afterFirstShare(store, Date.now())));
  emitAskChanged();                                                                        // Home is still mounted underneath: let it show the ask now
}

/** The contextual ask card on Home: offered only after a first share, never at launch, snoozed after "Not now". */
export function useNotificationAsk(): { visible: boolean; busy: boolean; turnOn: () => Promise<void>; notNow: () => Promise<void> } {
  const { state } = useAuth();
  const userId = state.status === 'signedIn' ? state.userId : null;
  type Loaded = { userId: string; store: AskStore; permission: PermissionState; optedIn: boolean; now: number };
  const [loaded, setLoaded] = useState<Loaded | null>(null);                           // keyed by account: another account never sees it
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const mine = loaded && loaded.userId === userId ? loaded : null;
  const store = mine?.store ?? EMPTY_ASK;
  const permission = mine?.permission ?? 'unavailable';
  const optedIn = mine?.optedIn ?? true;                                                  // unknown means "do not offer"
  const now = mine?.now ?? 0;                                                            // set when loaded or changed (never read during render)

  const load = useCallback(async () => {
    if (!userId) return;
    const [raw, p, prefs] = await Promise.all([readAskStore(userId), getPermission(), fetchNotificationPrefs(userId)]);
    setLoaded({ userId, store: parseAskStore(raw), permission: p, optedIn: prefs.ok ? prefs.value.optedIn : true, now: Date.now() });
  }, [userId]);

  useEffect(() => {
    const first = setTimeout(() => void load(), 0);
    const sub = AppState.addEventListener('change', (s) => { if (s === 'active') void load(); });
    const off = subscribeAskChanged(() => void load());
    return () => { clearTimeout(first); sub.remove(); off(); };
  }, [load]);

  const turnOn = useCallback(async () => {
    if (!userId || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      const p = permission === 'granted' ? 'granted' : await requestPermission();         // the system prompt appears only here, from a deliberate tap
      let opted = false;
      if (p === 'granted') {
        opted = (await setPushOptIn(userId, true)).ok;                                       // the in-app opt-in: without it the server delivers nothing
        if (opted) await syncPushRegistration(userId);
      }
      let next = store;
      if (p === 'undetermined') {
        next = afterNotNow(store, Date.now());
        await writeAskStore(userId, serializeAskStore(next));
      }
      setLoaded({ userId, store: next, permission: p, optedIn: opted, now: Date.now() });
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, [userId, store, permission]);

  const notNow = useCallback(async () => {
    if (!userId) return;
    const next = afterNotNow(store, Date.now());
    setLoaded({ userId, store: next, permission, optedIn, now: Date.now() });
    await writeAskStore(userId, serializeAskStore(next));
  }, [userId, store, permission, optedIn]);

  return { visible: userId !== null && now > 0 && shouldOfferAsk(permission, optedIn, store, now), busy, turnOn, notNow };
}
