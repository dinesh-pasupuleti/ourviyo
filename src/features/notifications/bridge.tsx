import { useRouter } from 'expo-router';
import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';

import { useAuth } from '@/features/auth/provider';

import { fetchNotificationTag } from './api';
import { emitNotificationArrived } from './events.ts';
import { allowRegistration, forgetLocalRegistration, loadNotifications, syncPushRegistration } from './native';
import { FOREGROUND_BEHAVIOR } from './payload.ts';
import { createSeen, decideTap, type AuthStatus } from './tap.ts';

type Response = import('expo-notifications').NotificationResponse;
type Target = Extract<ReturnType<typeof decideTap>, { action: 'open' }>['target'];

/**
 * Mounted once, inside the auth provider. It (1) keeps the system from showing banners while the app is open and refreshes visible content
 * instead, (2) registers this device whenever a signed-in account already has permission (also before onboarding, so a device can change hands),
 * and (3) opens a tapped notification only if it carries THIS account's tag. A tap that launches the app waits for the session to be restored.
 * It never asks for permission and never navigates to anything a payload names except the two fixed destinations in routeForNotification.
 */
export function NotificationsBridge() {
  const router = useRouter();
  const { state, route } = useAuth();
  const authStatus: AuthStatus = state.status;
  const userId = state.status === 'signedIn' ? state.userId : null;

  const live = useRef({ authStatus, userId, route });
  const tag = useRef<{ userId: string; value: string } | null>(null);
  const waiting = useRef<Response | null>(null);                                         // a tap that arrived before the session was known
  const pending = useRef<{ userId: string; target: Target } | null>(null);               // accepted, opened once the app group is available
  const seen = useRef(createSeen());
  const nm = useRef<Awaited<ReturnType<typeof loadNotifications>>>(null);
  const handle = useRef<(r: Response) => void>(() => undefined);

  useEffect(() => { live.current = { authStatus, userId, route }; }, [authStatus, userId, route]);

  useEffect(() => {
    handle.current = (response: Response) => {
      const N = nm.current;
      if (!N || response.actionIdentifier !== N.DEFAULT_ACTION_IDENTIFIER) return;         // only a plain tap on the notification itself
      const { authStatus: a, userId: uid, route: rt } = live.current;
      const d = decideTap(a, uid && tag.current?.userId === uid ? tag.current.value : null, response.notification.request.content.data, rt, String(Date.now()));
      if (d.action === 'wait') { waiting.current = response; return; }                    // kept: NOT cleared, so the restored session can decide
      N.clearLastNotificationResponse();
      waiting.current = null;
      if (d.action === 'discard' || d.action === 'ignore') return;
      if (d.action === 'need_tag') {
        if (!uid) return;
        void fetchNotificationTag().then((t) => {
          if (!t.ok || live.current.userId !== uid) return;                                // the account changed meanwhile: drop it
          tag.current = { userId: uid, value: t.value };
          handle.current(response);
        });
        return;
      }
      if (seen.current(response.notification.request.identifier)) return;                  // one tap, one navigation
      if (d.now && uid) router.navigate(d.target);
      else if (uid) pending.current = { userId: uid, target: d.target };
    };
  }, [router]);

  // foreground behaviour and incoming/tapped events
  useEffect(() => {
    let off: (() => void) | null = null;
    let alive = true;
    void loadNotifications().then((N) => {
      if (!N || !alive) return;
      nm.current = N;
      N.setNotificationHandler({ handleNotification: async () => FOREGROUND_BEHAVIOR });
      const received = N.addNotificationReceivedListener(() => emitNotificationArrived());
      const tapped = N.addNotificationResponseReceivedListener((r) => handle.current(r));
      const launch = N.getLastNotificationResponse();
      if (launch) handle.current(launch);
      off = () => { received.remove(); tapped.remove(); };
    });
    return () => { alive = false; off?.(); };
  }, []);

  // the session became known (or changed): decide a waiting launch tap; drop anything meant for another account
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

  // registration: on sign-in and on every return to the foreground, while an account is signed in
  const hadUser = useRef(false);
  useEffect(() => {
    if (!userId) {
      tag.current = null;
      pending.current = null;
      if (hadUser.current) forgetLocalRegistration();                                    // an account just ended (sign-out, revoked session): forget local state
      hadUser.current = false;
      return;
    }
    hadUser.current = true;
    allowRegistration();
    void syncPushRegistration(userId);
    const sub = AppState.addEventListener('change', (s) => { if (s === 'active') void syncPushRegistration(userId); });
    return () => sub.remove();
  }, [userId]);

  return null;
}
