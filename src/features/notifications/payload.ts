// Push payloads are external data: validated here before anything reads them. The server sends only {v, k, s?, p?, m?, i?, t} (never a URL, never
// personal text). Comment and reply notifications add ids only (story, photo, comment). A notification is acted on only if its account tag equals this account's own tag; the tag protects ROUTING and the
// foreground handler only (the operating system shows a notification before any app code runs), so keeping a previous account's
// notifications off a new account's device is done on the server by moving or removing tokens (docs/PHASE6_PLAN.md decision 12).

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TAG = /^[0-9a-f]{16}$/;

export type NotificationKind = 'capture' | 'highlight' | 'comment' | 'reply';
export type ParsedNotification =
  | { ok: true; kind: NotificationKind; storyId: string | null; postId: string | null; commentId: string | null; itemId: string | null }
  | { ok: false; reason: 'invalid' | 'other_account' | 'unverified' };

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** `ownTag` is null while this account's tag is unknown: nothing is acted on until it is verified. */
export function parseNotificationData(data: unknown, ownTag: string | null): ParsedNotification {
  if (!isRecord(data) || data.v !== 1) return { ok: false, reason: 'invalid' };
  const { k, s, t, p, m, i } = data;
  if (k !== 'capture' && k !== 'highlight' && k !== 'comment' && k !== 'reply') return { ok: false, reason: 'invalid' };
  if (typeof t !== 'string' || !TAG.test(t)) return { ok: false, reason: 'invalid' };
  if (s !== undefined && (typeof s !== 'string' || !UUID.test(s))) return { ok: false, reason: 'invalid' };
  if (p !== undefined && (typeof p !== 'string' || !UUID.test(p))) return { ok: false, reason: 'invalid' };
  if (m !== undefined && (typeof m !== 'string' || !UUID.test(m))) return { ok: false, reason: 'invalid' };
  if (i !== undefined && (typeof i !== 'string' || !UUID.test(i))) return { ok: false, reason: 'invalid' };
  if (ownTag === null || !TAG.test(ownTag)) return { ok: false, reason: 'unverified' };
  if (t !== ownTag) return { ok: false, reason: 'other_account' };
  const social = k === 'comment' || k === 'reply';
  // a comment or reply opens its photo only when all three ids are present; anything less opens Home
  const full = social && typeof s === 'string' && typeof p === 'string' && typeof m === 'string';
  return {
    ok: true,
    kind: k,
    storyId: (k === 'highlight' || full) && typeof s === 'string' ? s : null,
    postId: full ? p : null,
    commentId: full ? m : null,
    itemId: full && typeof i === 'string' ? i : null,      // the exact comment or reply; absent in notifications sent before this existed
  };
}

export type NotificationRoute = '/' | `/story/${string}` | `/story/${string}/photo/${string}?comment=${string}`;

/**
 * Where a validated notification opens. A capture reminder opens Home (nothing is preselected); a highlight opens its story when one is named;
 * a single comment or reply opens its photo with the thread (the server checks access again, so a photo that is no longer available says so
 * there); several comments or replies open Home.
 */
export function routeForNotification(p: Extract<ParsedNotification, { ok: true }>): NotificationRoute {
  if ((p.kind === 'comment' || p.kind === 'reply') && p.storyId && p.postId && p.commentId) return p.itemId ? `/story/${p.storyId}/photo/${p.postId}?comment=${p.commentId}&item=${p.itemId}` : `/story/${p.storyId}/photo/${p.postId}?comment=${p.commentId}`;
  return p.kind === 'highlight' && p.storyId ? `/story/${p.storyId}` : '/';
}

/** While the app is open nothing is shown as a system banner, list entry, sound or badge: the screens refresh instead. */
export const FOREGROUND_BEHAVIOR = { shouldShowBanner: false, shouldShowList: false, shouldPlaySound: false, shouldSetBadge: false } as const;
