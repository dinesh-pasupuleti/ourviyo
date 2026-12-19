// The device layer of notifications for the iPhone web app: the same interface as native.ts, on Web Push and the service worker
// in public/sw.js. Endpoints and keys are never logged or shown.
import { Alert } from 'react-native';

import { readBrowserFacts, isAppleMobile } from '@/features/web/platform';

import type { PermissionState } from './ask-state.ts';
import { REFRESH_MS } from './registration.ts';
import { registerWebPushSubscription, recordWebPushEvents, unregisterWebPushSubscription } from './web-push/api';
import { parsePushEvent } from './web-push/events.ts';
import { parseSubscription, parseVapidKey, webPushSupported } from './web-push/logic.ts';

const ASK_PREFIX = 'ourviyo.notif.ask.';
const askKey = (userId: string) => ASK_PREFIX + userId;

/** The ask history is keyed by account id: nothing of it stays behind for the next person who uses this browser. */
function removeAskKeys(): void {
  try {
    for (const key of Object.keys(window.localStorage)) if (key.startsWith(ASK_PREFIX)) window.localStorage.removeItem(key);
  } catch {
    // storage is unavailable: there is nothing to remove
  }
}
const VAPID = parseVapidKey(process.env.EXPO_PUBLIC_VAPID_PUBLIC_KEY);

function computeSupport(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  const facts = readBrowserFacts();
  return webPushSupported({ hasServiceWorker: 'serviceWorker' in navigator, hasPushManager: 'PushManager' in window, hasNotification: 'Notification' in window, appleMobile: isAppleMobile(facts), standalone: facts.standalone, vapidKey: VAPID });
}
export const pushSupported = computeSupport();

function within<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timed out')), ms);
    work.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

let worker: Promise<ServiceWorkerRegistration> | null = null;
function registration(): Promise<ServiceWorkerRegistration> {
  worker ??= within(
    navigator.serviceWorker.register('/sw.js').then(() => navigator.serviceWorker.ready),
    15_000,
  ).catch((e: unknown) => {
    worker = null;
    throw e;
  });
  return worker;
}

function permissionNow(): PermissionState {
  if (!pushSupported) return 'unavailable';
  return Notification.permission === 'granted' ? 'granted' : Notification.permission === 'denied' ? 'denied' : 'undetermined';
}

export async function getPermission(): Promise<PermissionState> {
  return permissionNow();
}

/** Shows the system prompt. Only called from a deliberate tap: the request is the first thing that happens, before any await. */
export async function requestPermission(): Promise<PermissionState> {
  if (!pushSupported || !VAPID) return 'unavailable';
  try {
    const answer = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission;
    if (answer !== 'granted') return answer === 'denied' ? 'denied' : 'undetermined';
    // subscribe while the tap is still fresh; registering it with the account happens in syncPushRegistration
    const reg = await registration();
    if (!(await reg.pushManager.getSubscription())) await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: VAPID });
    return 'granted';
  } catch {
    return 'unavailable';
  }
}

/** A web page cannot open the phone's Settings app, so this says where the switch is. */
export function openSystemSettings(): void {
  Alert.alert('Turn on notifications', 'Open the Settings app on your iPhone, choose Notifications, then Ourviyo, and turn on Allow Notifications.');
}

let last: { userId: string; endpoint: string; at: number } | null = null;
let chain: Promise<unknown> = Promise.resolve();
let generation = 0;
let blocked = false; // set at sign-out; cleared when the next account appears: nothing registers in between

export function allowRegistration(): void {
  blocked = false;
}

type SyncResult = 'registered' | 'skipped' | 'denied' | 'unavailable' | 'failed';

/** Registers this device for `userId` when permission is already granted (never prompts). Serialized, so two triggers never race. */
export function syncPushRegistration(userId: string): Promise<SyncResult> {
  const gen = generation;
  const run = async (): Promise<SyncResult> => {
    if (blocked || gen !== generation) return 'skipped';
    if (!pushSupported || !VAPID) return 'unavailable';
    if (permissionNow() !== 'granted') return 'denied';
    if (last && last.userId === userId && Date.now() - last.at < REFRESH_MS) return 'skipped';
    try {
      let subscription: PushSubscription | null;
      try {
        const reg = await registration();
        subscription = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: VAPID }));
      } catch {
        return 'unavailable';
      }
      const fields = parseSubscription(subscription.toJSON());
      if (!fields) return 'failed';
      if (blocked || gen !== generation) return 'skipped';
      const res = await registerWebPushSubscription(fields);
      if (!res.ok) return 'failed';
      if (blocked || gen !== generation) return 'skipped';
      last = { userId, endpoint: fields.endpoint, at: Date.now() };
      return 'registered';
    } catch {
      return 'failed';
    }
  };
  const p = chain.then(run, run);
  chain = p.catch(() => undefined);
  return p;
}

async function currentSubscription(): Promise<PushSubscription | null> {
  if (!pushSupported) return null;
  try {
    const reg = await within(navigator.serviceWorker.getRegistration('/'), 3000);
    return reg ? await within(reg.pushManager.getSubscription(), 3000) : null;
  } catch {
    return null;
  }
}

/** Called BEFORE the session ends: tells the server this device no longer belongs to the account, then drops the subscription. Best effort, bounded. */
export async function unregisterThisDevice(): Promise<void> {
  blocked = true;
  generation += 1;
  last = null;
  removeAskKeys();
  await within(chain, 3000).catch(() => undefined);
  const subscription = await currentSubscription();
  if (!subscription) return;
  await within(unregisterWebPushSubscription(subscription.endpoint), 3000).catch(() => undefined);
  // even if the server could not be told, the push service stops accepting messages for this endpoint
  await within(subscription.unsubscribe(), 3000).catch(() => undefined);
}

/** The session ended without a chance to call the server: the subscription is dropped on the device. */
export function forgetLocalRegistration(): void {
  blocked = true;
  generation += 1;
  last = null;
  removeAskKeys();
  const gen = generation;
  void currentSubscription().then((s) => {
    if (s && gen === generation && blocked) void s.unsubscribe().catch(() => undefined);
  });
}

/**
 * Sends what the service worker kept about arriving pushes (claim id, stage, clock) to the server, then forgets it. Only while signed in,
 * and only once the server has taken it, so nothing is lost on a failed call. Never throws.
 */
export async function reportPushEvents(): Promise<void> {
  try {
    if (!pushSupported || typeof indexedDB === 'undefined') return;
    const db = await new Promise<IDBDatabase | null>((resolve) => {
      const open = indexedDB.open('ourviyo-push', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('events', { autoIncrement: true });
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => resolve(null);
    });
    if (!db) return;
    try {
      const kept = await new Promise<{ key: IDBValidKey; value: unknown }[]>((resolve) => {
        const rows: { key: IDBValidKey; value: unknown }[] = [];
        const cursor = db.transaction('events', 'readonly').objectStore('events').openCursor();
        cursor.onsuccess = () => {
          const c = cursor.result;
          if (c && rows.length < 30) {
            rows.push({ key: c.key, value: c.value as unknown });
            c.continue();
          } else resolve(rows);
        };
        cursor.onerror = () => resolve(rows);
      });
      if (kept.length === 0) return;
      const events = kept.flatMap((k) => parsePushEvent(k.value) ?? []);
      if (events.length > 0 && !(await recordWebPushEvents(events)).ok) return;   // kept for the next time
      await new Promise<void>((resolve) => {
        const tx = db.transaction('events', 'readwrite');
        for (const k of kept) tx.objectStore('events').delete(k.key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      });
    } finally {
      db.close();
    }
  } catch {
    // diagnostics must never disturb the app
  }
}

export async function readAskStore(userId: string): Promise<string | null> {
  try {
    return window.localStorage.getItem(askKey(userId));
  } catch {
    return null;
  }
}
export async function writeAskStore(userId: string, value: string): Promise<void> {
  try {
    window.localStorage.setItem(askKey(userId), value);
  } catch {
    // the ask simply repeats later
  }
}
