import { usePathname } from 'expo-router';
import * as Updates from 'expo-updates';
import { useEffect, useRef } from 'react';
import { AppState, Keyboard, useColorScheme } from 'react-native';

import { Colors } from '@/constants/theme';
import { usePhotos } from '@/features/photos/provider';
import { sessionStorage } from '@/lib/storage';

import { lastActivityAt, noteActivity } from './activity.ts';
import { decideReload, isSendActive, parseAttempt, shouldCheck, type Attempt } from './policy.ts';

const ATTEMPT_KEY = 'ourviyo-ota-attempt';
const TICK_MS = 5_000;

/**
 * Keeps the app on the latest over-the-air update without ever surprising the person. The app already checks and downloads on every
 * launch (native, in the background). This adds: a throttled check when the app returns to the foreground, a silent download, and applying a
 * downloaded update at a safe moment (policy.ts). Mounted in the signed-in layout, so it never runs on sign-in, onboarding or when signed out.
 * The session lives in secure storage and survives the restart. Nothing here collects data or shows UI.
 */
type Live = { pathname: string; sendActive: boolean; pending: boolean; pendingId: string | null; runningId: string | null; checking: boolean; downloading: boolean; scheme: 'light' | 'dark' };

export function OtaUpdates() {
  const pathname = usePathname();
  const { send } = usePhotos();
  const { isUpdatePending, isChecking, isDownloading, downloadedUpdate, currentlyRunning } = Updates.useUpdates();

  // the latest values for the timer, which must not restart every render (written after each render, never during it)
  const scheme: 'light' | 'dark' = useColorScheme() === 'dark' ? 'dark' : 'light';
  const live = useRef<Live>({ pathname: '', sendActive: false, pending: false, pendingId: null, runningId: null, checking: false, downloading: false, scheme: 'light' });
  const sendPhases = send.state ? send.state.order.map((id) => send.state?.circles[id].phase ?? 'idle') : [];
  const sendActive = isSendActive(sendPhases);
  const pendingId = downloadedUpdate?.updateId ?? null;
  const runningId = currentlyRunning.updateId ?? null;
  useEffect(() => {
    live.current = { pathname, sendActive, pending: isUpdatePending, pendingId, runningId, checking: isChecking, downloading: isDownloading, scheme };
  });

  const lastCheckAt = useRef(0);            // set when the effect starts: the launch check already counts
  const attempt = useRef<Attempt | null>(null);
  const reloading = useRef(false);

  // navigation counts as activity: a screen that just changed is not a quiet moment
  useEffect(() => {
    noteActivity();
  }, [pathname]);

  useEffect(() => {
    if (!Updates.isEnabled) return;
    lastCheckAt.current = Date.now();
    let alive = true;
    void sessionStorage.getItem(ATTEMPT_KEY).then((raw) => {
      if (alive) attempt.current = parseAttempt(raw);
    }, () => undefined);

    async function check() {
      const l = live.current;
      if (!shouldCheck({ enabled: Updates.isEnabled, checking: l.checking, downloading: l.downloading, pending: l.pending, lastCheckAt: lastCheckAt.current, now: Date.now() })) return;
      lastCheckAt.current = Date.now();
      try {
        const r = await Updates.checkForUpdateAsync();
        if (r.isAvailable) await Updates.fetchUpdateAsync();   // silent; applying is decided separately
      } catch {
        // offline, rate limited or a server hiccup: try again at a later foreground return
      }
    }
    const sub = AppState.addEventListener('change', (s) => {
      if (s !== 'active') return;
      noteActivity();   // just came back: not a quiet moment
      void check();
    });

    const timer = setInterval(() => {
      const l = live.current;
      if (reloading.current || !l.pendingId) return;
      const decision = decideReload({
        enabled: Updates.isEnabled,
        appActive: AppState.currentState === 'active',
        pathname: l.pathname,
        sendActive: l.sendActive,
        keyboardVisible: Keyboard.isVisible(),
        pendingId: l.pendingId,
        runningId: l.runningId,
        lastActivityAt: lastActivityAt(),
        now: Date.now(),
        lastAttempt: attempt.current,
      });
      if (decision !== 'reload') return;
      reloading.current = true;
      const next: Attempt = { id: l.pendingId, at: Date.now() };
      attempt.current = next;
      // Remember the attempt first: if the restart does not take, the same update is not tried again (no restart loop).
      void sessionStorage.setItem(ATTEMPT_KEY, JSON.stringify(next)).catch(() => undefined).then(() =>
        Updates.reloadAsync({ reloadScreenOptions: { backgroundColor: Colors[l.scheme].background, fade: true } }),
      ).catch(() => {
        reloading.current = false;   // could not restart now; the update still applies at the next ordinary start
      });
    }, TICK_MS);

    return () => {
      alive = false;
      sub.remove();
      clearInterval(timer);
    };
  }, []);

  return null;
}

// Touches are noted at the layout (see the layout's onTouchStartCapture), never read or stored beyond a timestamp.
export { noteActivity };
