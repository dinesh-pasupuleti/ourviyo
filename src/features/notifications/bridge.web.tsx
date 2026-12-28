import { useRouter } from 'expo-router';
import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';

import { useAuth } from '@/features/auth/provider';

import { fetchNotificationTag } from './api';
import { emitNotificationArrived } from './events.ts';
import { allowRegistration, forgetLocalRegistration, reportPushEvents, syncPushRegistration } from './native';
import { decideTap, type AuthStatus, type TapDecision } from './tap.ts';
import { parseWorkerMessage, readClickHash } from './web-push/logic.ts';

/** The fragment is a one-time hand-off: it must not stay in the address, where a reload would replay it. */
function dropClickHash(): void {
  if (readClickHash(window.location.hash).found) window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
}

type Target = Extract<TapDecision, { action: 'open' }>['target'];

// Read while the bundle loads, before the router rewrites the address: a notification that had to open the app.
let launchTap: { data: unknown } | null = null;
if (typeof window !== 'undefined') {
  const hash = readClickHash(window.location.hash);
  if (hash.found) {
    launchTap = { data: hash.data };
    dropClickHash();
  }
}

/**
 * The web counterpart of bridge.tsx. It registers this device while a signed-in account has permission, and opens a tapped
 * notification (handed over by public/sw.js) only if it carries THIS account's tag. It never asks for permission.
 */
export function NotificationsBridge() {
  const router = useRouter();
  const { state, route } = useAuth();
  const authStatus: AuthStatus = state.status;
  const userId = state.status === 'signedIn' ? state.userId : null;

  const live = useRef({ authStatus, userId, route });
  const tag = useRef<{ userId: string; value: string } | null>(null);
  const waiting = useRef<{ data: unknown } | null>(launchTap);
  const pending = useRef<{ userId: string; target: Target } | null>(null);
  const handle = useRef<(tap: { data: unknown }) => void>(() => undefined);

  useEffect(() => {
    live.current = { authStatus, userId, route };
  }, [authStatus, userId, route]);

  useEffect(() => {
    handle.current = (tap) => {
      const { authStatus: a, userId: uid, route: rt } = live.current;
      const d = decideTap(a, uid && tag.current?.userId === uid ? tag.current.value : null, tap.data, rt, String(Date.now()));
      if (d.action === 'wait') {
        waiting.current = tap;
        return;
      }
      waiting.current = null;
      launchTap = null;
      if (d.action === 'discard' || d.action === 'ignore') return;
      if (d.action === 'need_tag') {
        if (!uid) return;
        void fetchNotificationTag().then((t) => {
          if (!t.ok || live.current.userId !== uid) return; // the account changed meanwhile: drop it
          tag.current = { userId: uid, value: t.value };
          handle.current(tap);
        });
        return;
      }
      if (d.now && uid) router.navigate(d.target);
      else if (uid) pending.current = { userId: uid, target: d.target };
    };
  }, [router]);

  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    const onMessage = (e: MessageEvent<unknown>) => {
      const m = parseWorkerMessage(e.data);
      if (m?.type === 'arrived') emitNotificationArrived();
      else if (m?.type === 'click') handle.current({ data: m.data });
    };
    navigator.serviceWorker.addEventListener('message', onMessage);
    return () => navigator.serviceWorker.removeEventListener('message', onMessage);
  }, []);

  useEffect(() => {
    // A notification tapped while the app is already running: iOS Declarative Web Push navigates this window to origin/#ovn=..., which changes the fragment
    // of the document that is already loaded (no reload, so the module-level read above never sees it). The same for a page restored from the back-forward cache.
    const timers: ReturnType<typeof setTimeout>[] = [];
    const onHash = () => {
      const hash = readClickHash(window.location.hash);
      if (!hash.found) return;
      dropClickHash();
      handle.current({ data: hash.data });
      timers.push(setTimeout(dropClickHash, 300), setTimeout(dropClickHash, 1200));   // the router may write its own copy of the address back
    };
    window.addEventListener('hashchange', onHash);
    window.addEventListener('pageshow', onHash);
    return () => {
      window.removeEventListener('hashchange', onHash);
      window.removeEventListener('pageshow', onHash);
      timers.forEach(clearTimeout);
    };
  }, []);

  useEffect(() => {
    // the router may have written its own copy of the launch address back
    dropClickHash();
    const t = setTimeout(dropClickHash, 500);
    return () => clearTimeout(t);
  }, [route]);

  useEffect(() => {
    if (pending.current && pending.current.userId !== userId) pending.current = null;
    if (waiting.current && authStatus !== 'initializing') handle.current(waiting.current);
  }, [authStatus, userId]);

  useEffect(() => {
    const p = pending.current;
    if (route === 'app' && p && p.userId === userId) {
      pending.current = null;
      router.navigate(p.target);
    }
  }, [route, userId, router]);

  const hadUser = useRef(false);
  useEffect(() => {
    if (!userId) {
      tag.current = null;
      pending.current = null;
      if (hadUser.current) forgetLocalRegistration();
      hadUser.current = false;
      return;
    }
    hadUser.current = true;
    allowRegistration();
    void syncPushRegistration(userId).then(() => reportPushEvents());
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') void syncPushRegistration(userId).then(() => reportPushEvents());
    });
    return () => sub.remove();
  }, [userId]);

  return null;
}
