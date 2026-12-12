// Push payloads are external data: validated here before anything reads them. The server sends only {v, k, s?, t} (never a URL, never
// personal text). A notification is acted on only if its account tag equals this account's own tag; the tag protects ROUTING and the
// foreground handler only (the operating system shows a notification before any app code runs), so keeping a previous account's
// notifications off a new account's device is done on the server by moving or removing tokens (docs/PHASE6_PLAN.md decision 12).

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TAG = /^[0-9a-f]{16}$/;

export type NotificationKind = 'capture' | 'highlight';
export type ParsedNotification =
  | { ok: true; kind: NotificationKind; storyId: string | null }
  | { ok: false; reason: 'invalid' | 'other_account' | 'unverified' };

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** `ownTag` is null while this account's tag is unknown: nothing is acted on until it is verified. */
export function parseNotificationData(data: unknown, ownTag: string | null): ParsedNotification {
  if (!isRecord(data) || data.v !== 1) return { ok: false, reason: 'invalid' };
  const { k, s, t } = data;
  if (k !== 'capture' && k !== 'highlight') return { ok: false, reason: 'invalid' };
  if (typeof t !== 'string' || !TAG.test(t)) return { ok: false, reason: 'invalid' };
  if (s !== undefined && (typeof s !== 'string' || !UUID.test(s))) return { ok: false, reason: 'invalid' };
  if (ownTag === null || !TAG.test(ownTag)) return { ok: false, reason: 'unverified' };
  if (t !== ownTag) return { ok: false, reason: 'other_account' };
  return { ok: true, kind: k, storyId: k === 'highlight' && typeof s === 'string' ? s : null };
}

/** Where a validated notification opens. A capture reminder opens Home (nothing is preselected); a highlight opens its story when one is named. */
export function routeForNotification(p: Extract<ParsedNotification, { ok: true }>): '/' | `/story/${string}` {
  return p.kind === 'highlight' && p.storyId ? `/story/${p.storyId}` : '/';
}

/** While the app is open nothing is shown as a system banner, list entry, sound or badge: the screens refresh instead. */
export const FOREGROUND_BEHAVIOR = { shouldShowBanner: false, shouldShowList: false, shouldPlaySound: false, shouldSetBadge: false } as const;
