import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';

import { useAuth } from '@/features/auth/provider';

import { fetchNotificationPrefs, fetchSocialAvailable, setNotificationToggles, setPushOptIn, setQuietHours, setSocialPrefs, type NotificationPrefs } from './api';
import type { PermissionState } from './ask-state.ts';
import { getPermission, openSystemSettings, requestPermission, syncPushRegistration } from './native';
import { DEFAULT_QUIET, isValidWindow, stepTime } from './quiet-hours.ts';

export type SettingsState = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; prefs: NotificationPrefs; permission: PermissionState; socialAvailable: boolean };

/** State and actions of the notification settings. Every change is saved at once; a failed save restores the previous value and says so. */
export function useNotificationSettings() {
  const { state: auth } = useAuth();
  const userId = auth.status === 'signedIn' ? auth.userId : null;
  const [raw, setState] = useState<{ userId: string; value: SettingsState } | null>(null);   // keyed by account: another account never sees it
  const state: SettingsState = useMemo(() => (raw && raw.userId === userId ? raw.value : { status: 'loading' }), [raw, userId]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const seq = useRef(0);
  const busyRef = useRef(false);

  const load = useCallback(async () => {
    if (!userId) return;
    const mine = ++seq.current;
    const [prefs, permission, social] = await Promise.all([fetchNotificationPrefs(userId), getPermission(), fetchSocialAvailable()]);
    if (mine !== seq.current) return;
    setState({ userId, value: prefs.ok ? { status: 'ready', prefs: prefs.value, permission, socialAvailable: social.ok && social.value } : { status: 'error', message: prefs.failure.message } });
  }, [userId]);
  useEffect(() => {
    const sub = AppState.addEventListener('change', (st) => { if (st === 'active' && !busyRef.current) void load(); });   // back from the phone's settings: re-read the permission
    return () => sub.remove();
  }, [load]);
  useEffect(() => {
    void load();
    return () => { seq.current = -1; };
  }, [load]);

  const apply = useCallback(async (next: NotificationPrefs, save: () => Promise<{ ok: boolean; message?: string }>) => {
    if (state.status !== 'ready' || busyRef.current) return;
    busyRef.current = true;
    if (userId) setState({ userId, value: { ...state, prefs: next } });
    setBusy(true);
    setMessage(null);
    try {
      const res = await save();
      if (!res.ok) {
        setMessage(res.message ?? "That didn't save. Please try again.");
        await load();                                                                      // show what the server really has, never a guess
      }
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, [state, load, userId]);

  const toggle = useCallback((which: 'captureReminders' | 'highlightReady', value: boolean) => {
    if (state.status !== 'ready' || !userId) return;
    void apply({ ...state.prefs, [which]: value }, async () => {
      const r = await setNotificationToggles({ [which]: value });
      return r.ok ? { ok: true } : { ok: false, message: r.failure.message };
    });
  }, [state, userId, apply]);

  const toggleSocial = useCallback((which: 'comments' | 'replies', value: boolean) => {
    if (state.status !== 'ready' || !userId) return;
    void apply({ ...state.prefs, [which]: value, socialAsked: true }, async () => {
      const r = await setSocialPrefs({ [which]: value });
      return r.ok ? { ok: true } : { ok: false, message: r.failure.message };
    });
  }, [state, userId, apply]);

  const saveWindow = useCallback((start: string | null, end: string | null) => {
    if (state.status !== 'ready') return;
    void apply({ ...state.prefs, quietStart: start, quietEnd: end }, async () => {
      const r = await setQuietHours(start, end);
      return r.ok ? { ok: true } : { ok: false, message: r.failure.message };
    });
  }, [state, apply]);

  const setQuiet = useCallback((on: boolean) => saveWindow(on ? DEFAULT_QUIET.start : null, on ? DEFAULT_QUIET.end : null), [saveWindow]);
  const nudge = useCallback((which: 'start' | 'end', delta: number) => {
    if (state.status !== 'ready' || !state.prefs.quietStart || !state.prefs.quietEnd) return;
    const start = which === 'start' ? stepTime(state.prefs.quietStart, delta) : state.prefs.quietStart;
    const end = which === 'end' ? stepTime(state.prefs.quietEnd, delta) : state.prefs.quietEnd;
    if (!isValidWindow(start, end)) return;                                              // a window needs two different times
    saveWindow(start, end);
  }, [state, saveWindow]);

  const enableNotifications = useCallback(async () => {
    if (!userId || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      const current = state.status === 'ready' ? state.permission : 'undetermined';
      const permission = current === 'granted' ? 'granted' : await requestPermission();   // from a deliberate tap only; already granted (older Android, a previous account) needs no prompt
      let optedIn = false;
      if (permission === 'granted') {
        optedIn = (await setPushOptIn(true)).ok;                                   // the in-app opt-in: the server delivers nothing without it
        if (optedIn) await syncPushRegistration(userId);
      }
      setState((cur) => (cur && cur.userId === userId && cur.value.status === 'ready' ? { userId, value: { ...cur.value, permission, prefs: { ...cur.value.prefs, optedIn: optedIn || cur.value.prefs.optedIn } } } : cur));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, [userId, state]);

  const disableNotifications = useCallback(async () => {
    if (!userId || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      const r = await setPushOptIn(false);
      if (!r.ok) setMessage(r.failure.message);
      await load();
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, [userId, load]);

  return { state, busy, message, toggle, toggleSocial, setQuiet, nudge, enableNotifications, disableNotifications, openSystemSettings, reload: load };
}
