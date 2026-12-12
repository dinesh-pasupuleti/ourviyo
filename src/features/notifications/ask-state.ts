// The contextual notification ask (never at launch). It is offered only after the person has shared a first photo, while the account has not opted in
// (system permission undetermined, or already granted by the OS or a previous account), at most 3 times, and never again for 14 days after "Not now". Per account and per device.
export type PermissionState = 'granted' | 'denied' | 'undetermined' | 'unavailable';
export type AskStore = { firstShareAt: number | null; snoozedUntil: number | null; declines: number };

export const EMPTY_ASK: AskStore = { firstShareAt: null, snoozedUntil: null, declines: 0 };
const SNOOZE_MS = 14 * 24 * 60 * 60 * 1000;
export const MAX_DECLINES = 3;

/**
 * Offered after a first share, while this ACCOUNT has not opted in: either the system permission is still undetermined (the prompt follows a tap),
 * or it is already granted (Android 12 and older grant it by themselves; a previous account on this device may have granted it): then "Turn on" only records
 * the opt-in. Without the opt-in the server never delivers to this account.
 */
export function shouldOfferAsk(permission: PermissionState, optedIn: boolean, s: AskStore, now: number): boolean {
  if (optedIn) return false;
  if (permission !== 'undetermined' && permission !== 'granted') return false;
  if (s.firstShareAt === null) return false;
  if (s.declines >= MAX_DECLINES) return false;
  return s.snoozedUntil === null || now >= s.snoozedUntil;
}

export function afterFirstShare(s: AskStore, now: number): AskStore {
  return s.firstShareAt === null ? { ...s, firstShareAt: now } : s;
}

export function afterNotNow(s: AskStore, now: number): AskStore {
  return { ...s, snoozedUntil: now + SNOOZE_MS, declines: Math.min(s.declines + 1, MAX_DECLINES) };
}

export function parseAskStore(raw: string | null): AskStore {
  if (!raw) return EMPTY_ASK;
  try {
    const v: unknown = JSON.parse(raw);
    if (typeof v !== 'object' || v === null) return EMPTY_ASK;
    const r = v as Record<string, unknown>;
    const num = (x: unknown): number | null => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? x : null);
    const declines = typeof r.declines === 'number' && Number.isInteger(r.declines) && r.declines >= 0 ? Math.min(r.declines, MAX_DECLINES) : 0;
    return { firstShareAt: num(r.firstShareAt), snoozedUntil: num(r.snoozedUntil), declines };
  } catch {
    return EMPTY_ASK;
  }
}

export function serializeAskStore(s: AskStore): string {
  return JSON.stringify(s);
}
