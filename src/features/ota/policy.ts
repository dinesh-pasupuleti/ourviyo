/**
 * When an already downloaded over-the-air update may be applied. Pure, so every rule is tested. An update is applied by restarting the
 * app, so it only happens when nothing the person is doing can be lost: on the home screen, in the foreground, with no photo send in
 * flight, no keyboard open and no touch for a while. Anything else defers to the next safe moment; nothing here ever interrupts.
 */
export const CHECK_THROTTLE_MS = 30 * 60_000;   // at most one server check per 30 minutes (launch already checks natively)
export const QUIET_MS = 15_000;                  // no touch, navigation or return to the app for this long
export const MIN_RELOAD_GAP_MS = 30 * 60_000;      // never restart twice within 30 minutes (the same update is never retried at all)
export const HOME_PATH = '/';

export type Attempt = { id: string; at: number };

export type Situation = {
  enabled: boolean;               // expo-updates is on (a release build)
  appActive: boolean;
  pathname: string;
  sendActive: boolean;            // a photo send is begun, uploading, committing or reconciling
  keyboardVisible: boolean;
  pendingId: string | null;       // the downloaded update waiting to be applied
  runningId: string | null;
  lastActivityAt: number;         // last touch, route change or return to the foreground
  now: number;
  lastAttempt: Attempt | null;    // the last restart we asked for (persisted)
};

export type Decision = 'reload' | 'wait' | 'never';

export function decideReload(s: Situation): Decision {
  if (!s.enabled || s.pendingId === null || s.pendingId === s.runningId) return 'never';
  // Loop guard: if we already restarted for this very update and it is still pending, it did not take (for example an emergency launch).
  // Do not try again; a newer update, or the next ordinary app start, resolves it.
  if (s.lastAttempt !== null && s.lastAttempt.id === s.pendingId) return 'never';
  if (s.lastAttempt !== null && s.now - s.lastAttempt.at < MIN_RELOAD_GAP_MS) return 'wait';
  if (!s.appActive || s.pathname !== HOME_PATH || s.sendActive || s.keyboardVisible) return 'wait';
  if (s.now - s.lastActivityAt < QUIET_MS) return 'wait';
  return 'reload';
}

/** Whether to ask the server again now (foreground returns are throttled; a check already running or an update already waiting skips it). */
export function shouldCheck(a: { enabled: boolean; checking: boolean; downloading: boolean; pending: boolean; lastCheckAt: number; now: number }): boolean {
  if (!a.enabled || a.checking || a.downloading || a.pending) return false;
  return a.now - a.lastCheckAt >= CHECK_THROTTLE_MS;
}

/** Send phases that mean work is still going on (idle, done and failed do not). */
export function isSendActive(phases: readonly string[]): boolean {
  return phases.some((p) => p === 'begun' || p === 'uploading_display' || p === 'uploading_thumb' || p === 'committing' || p === 'reconciling');
}

/** The persisted attempt, validated (it comes from storage). */
export function parseAttempt(raw: string | null): Attempt | null {
  if (raw === null) return null;
  try {
    const v: unknown = JSON.parse(raw);
    if (typeof v !== 'object' || v === null) return null;
    const { id, at } = v as { id?: unknown; at?: unknown };
    return typeof id === 'string' && /^[0-9a-f-]{36}$/.test(id) && typeof at === 'number' && Number.isFinite(at) ? { id, at } : null;
  } catch {
    return null;
  }
}
