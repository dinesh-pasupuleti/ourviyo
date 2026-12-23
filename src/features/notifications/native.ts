// The one place that touches expo-notifications (loaded lazily, so Android Expo Go, where remote push does not exist, never imports it).
// Nothing here talks to Supabase except through ./api.ts. Tokens are never logged and never shown.
import Constants from 'expo-constants';
import * as SecureStore from 'expo-secure-store';
import { Linking, Platform } from 'react-native';

import { registerPushToken, unregisterPushToken } from './api';
import type { PermissionState } from './ask-state.ts';
import { isPushSupported, looksLikeExpoToken, platformOf, REFRESH_MS, shouldRegister, type Registration } from './registration.ts';

type NotificationsModule = typeof import('expo-notifications');
const SECURE: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
const TOKEN_KEY = 'ourviyo.push.token';
const askKey = (userId: string) => `ourviyo.notif.ask.${userId}`;

export const pushSupported = isPushSupported(Platform.OS, Constants.executionEnvironment ?? null);   // emulators are allowed: a failed token fetch just means unavailable

let loaded: Promise<NotificationsModule | null> | null = null;
/** The module, or null where push does not exist. Loaded once. */
export function loadNotifications(): Promise<NotificationsModule | null> {
  if (!pushSupported) return Promise.resolve(null);
  loaded ??= import('expo-notifications').catch(() => null);
  return loaded;
}

async function ensureChannels(N: NotificationsModule): Promise<void> {
  if (Platform.OS !== 'android') return;
  // All channels must exist before the permission prompt and before a token is requested (Android 13+). The names are what people see in system settings.
  await N.setNotificationChannelAsync('reminders', { name: 'Photo reminders', importance: N.AndroidImportance.HIGH, lockscreenVisibility: N.AndroidNotificationVisibility.PRIVATE });
  await N.setNotificationChannelAsync('highlights', { name: 'Highlights ready', importance: N.AndroidImportance.HIGH, lockscreenVisibility: N.AndroidNotificationVisibility.PRIVATE });
  await N.setNotificationChannelAsync('comments', { name: 'Comments and replies', importance: N.AndroidImportance.DEFAULT, lockscreenVisibility: N.AndroidNotificationVisibility.PRIVATE });   // created in JavaScript, so it reaches existing installs by over-the-air update
}

export async function getPermission(): Promise<PermissionState> {
  const N = await loadNotifications();
  if (!N) return 'unavailable';
  try {
    const p = await N.getPermissionsAsync();
    return p.granted ? 'granted' : p.canAskAgain ? 'undetermined' : 'denied';
  } catch {
    return 'unavailable';
  }
}

/** Shows the system prompt (only call this from a deliberate tap, never at launch). */
export async function requestPermission(): Promise<PermissionState> {
  const N = await loadNotifications();
  if (!N) return 'unavailable';
  try {
    await ensureChannels(N);
    const p = await N.requestPermissionsAsync();
    return p.granted ? 'granted' : p.canAskAgain ? 'undetermined' : 'denied';
  } catch {
    return 'unavailable';
  }
}

export function openSystemSettings(): void {
  void Linking.openSettings().catch(() => undefined);
}

function projectId(): string | null {
  const fromExtra: unknown = Constants.expoConfig?.extra?.eas?.projectId;
  const fromEas = Constants.easConfig?.projectId;
  const id = typeof fromExtra === 'string' ? fromExtra : typeof fromEas === 'string' ? fromEas : null;
  return id && id.length > 0 ? id : null;
}

let last: Registration | null = null;
let chain: Promise<unknown> = Promise.resolve();
let generation = 0;
let blocked = false;       // set at sign-out; cleared when the next account appears: nothing registers in between (an in-flight foreground trigger included)

/** The app has a signed-in account again: registration may run. */
export function allowRegistration(): void {
  blocked = false;
}

type SyncResult = 'registered' | 'skipped' | 'denied' | 'unavailable' | 'failed';

/**
 * Registers this device for `userId` when permission is already granted (never prompts). Serialized, so two triggers never race.
 * Returns what happened; failures are quiet (the next foreground tries again).
 */
/** Web only (the iPhone web app reports what its service worker did with a push); nothing to report on a native build. */
export async function reportPushEvents(): Promise<void> {}

export function syncPushRegistration(userId: string): Promise<SyncResult> {
  const gen = generation;
  const run = async (): Promise<SyncResult> => {
    if (blocked || gen !== generation) return 'skipped';
    if (last && last.userId === userId && Date.now() - last.at < REFRESH_MS) return 'skipped';   // before any network call
    try {
      const N = await loadNotifications();
      const platform = platformOf(Platform.OS);
      const pid = projectId();
      if (!N || !platform || !pid) return 'unavailable';
      if ((await getPermission()) !== 'granted') return 'denied';
      await ensureChannels(N);
      let token: string;
      try {
        token = (await N.getExpoPushTokenAsync({ projectId: pid })).data;
      } catch {
        return 'unavailable';
      }
      if (!looksLikeExpoToken(token)) return 'failed';
      if (blocked || gen !== generation) return 'skipped';                                 // signed out meanwhile
      if (!shouldRegister(last, userId, token, Date.now())) return 'skipped';
      // remember the token BEFORE the call, so a sign-out that races it can still unregister exactly this device
      try { await SecureStore.setItemAsync(TOKEN_KEY, token, SECURE); } catch { /* the server still has it; unregister at sign-out is best effort */ }
      const res = await registerPushToken(token, platform);
      if (!res.ok) return 'failed';
      if (blocked || gen !== generation) return 'skipped';
      last = { userId, token, at: Date.now() };
      return 'registered';
    } catch {
      return 'failed';
    }
  };
  const p = chain.then(run, run);
  chain = p.catch(() => undefined);
  return p;
}

/** Called BEFORE the session ends: tells the server this device no longer belongs to the account. Best effort, bounded to a few seconds. */
export async function unregisterThisDevice(): Promise<void> {
  blocked = true;
  generation += 1;
  last = null;
  await Promise.race([chain.catch(() => undefined), new Promise<void>((resolve) => setTimeout(resolve, 3000))]);   // let an in-flight registration finish and store its token
  let token: string | null = null;
  try { token = await SecureStore.getItemAsync(TOKEN_KEY, SECURE); } catch { token = null; }
  try { await SecureStore.deleteItemAsync(TOKEN_KEY, SECURE); } catch { /* ignore */ }
  if (!token || !looksLikeExpoToken(token)) return;
  await Promise.race([unregisterPushToken(token), new Promise<void>((resolve) => setTimeout(resolve, 3000))]);
}

/** The session ended without a chance to call the server (revoked, expired): forget local state. The server stops using the token with the session. */
export function forgetLocalRegistration(): void {
  blocked = true;
  generation += 1;
  last = null;
  void SecureStore.deleteItemAsync(TOKEN_KEY, SECURE).catch(() => undefined);
}

export async function readAskStore(userId: string): Promise<string | null> {
  try { return await SecureStore.getItemAsync(askKey(userId), SECURE); } catch { return null; }
}
export async function writeAskStore(userId: string, value: string): Promise<void> {
  try { await SecureStore.setItemAsync(askKey(userId), value, SECURE); } catch { /* the ask simply repeats later */ }
}
