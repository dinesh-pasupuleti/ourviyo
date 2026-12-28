// Pure logic of the notification dispatcher (no Deno or network APIs, so node:test covers it). docs/PHASE6_PLAN.md sections 5, 8, 9.
// Guarantees kept here: capture and highlight text is fixed and neutral. A comment or reply notification may name the one person who wrote it and the one
// circle it happened in (both come from `notify_claim_content`, which re-checks access, blocks and membership at the moment of use) and say how many there are;
// it never carries comment text, a caption or a photo. Any doubt falls back to the fixed generic text. The data payload is {v, k, s?, p?, m?, i?, t} only
// (never a URL; p, m and i are the photo, the thread and the exact item a notification opens); a claim is released ONLY when Expo provably accepted nothing;
// an ambiguous outcome is never retried.

import type { WebOutcome, WebTarget } from './webpush.ts';

export type Kind = 'capture' | 'highlight' | 'comment' | 'reply';
export const SOCIAL_KINDS: readonly Kind[] = ['comment', 'reply'];
export type Platform = 'ios' | 'android';

export type Recheck = {
  claim_id: string;
  kind: Kind;
  story_id: string | null;
  post_id?: string | null;             // comment and reply only: set by `notify_claim_targets` when the claim holds exactly one item
  comment_id?: string | null;         // the thread root
  item_id?: string | null;            // the exact comment or reply (absent from an older database: the thread opens instead)
  tag: string;
  tokens: string[];
  platforms: string[];
  ttl_seconds: number;
  web: WebTarget[];                    // Web Push subscriptions (docs/PWA.md); always empty from `notify_recheck`
  user_id: string | null;              // only read from `notify_recheck_targets`, to count how many accounts a refusal affects; never logged
  text?: { title: string; body: string };   // comment and reply only: the descriptive text from `notify_claim_content` (absent: the fixed text)
};

export type ExpoMessage = {
  to: string;
  title: string;
  body: string;
  data: { v: 1; k: Kind; s?: string; p?: string; m?: string; t: string };
  ttl: number;
  priority: 'high' | 'default';
  sound: 'default';
  channelId: 'reminders' | 'highlights' | 'comments';
  collapseId: string;                  // coalesces messages in transit
  tag: string;                         // Android: a newer one replaces an already-shown notification of the same kind
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TAG = /^[0-9a-f]{16}$/;
const TOKEN = /^Expo(nent)?PushToken\[[A-Za-z0-9_-]{10,200}\]$/;
export const MAX_PER_REQUEST = 100;
export const MAX_RECEIPTS_PER_REQUEST = 1000;
export const MAX_PAYLOAD_BYTES = 4096;

// fixed neutral text (First Light voice); nothing here depends on who or what the content is
const TEXT: Record<Kind, { title: string; body: string }> = {
  capture: { title: "Don't miss your moment!", body: 'Your photo window closes in 30 minutes.' },
  highlight: { title: 'Your memories are ready!', body: "Relive yesterday's moments together." },
  comment: { title: 'New comment', body: 'Someone commented on your photo.' },
  reply: { title: 'New reply', body: 'Someone replied to your comment.' },
};
// several comments or replies in one notification: plural wording, no count, and it opens Home
const TEXT_MANY: Record<'comment' | 'reply', { title: string; body: string }> = {
  comment: { title: 'New comments', body: 'You have new comments on your photos.' },
  reply: { title: 'New replies', body: 'You have new replies to your comments.' },
};

/** The fixed text of a notification. `single` is true when it opens one photo (comments and replies only). */
export function notificationText(kind: Kind, single: boolean): { title: string; body: string } {
  return (kind === 'comment' || kind === 'reply') && !single ? TEXT_MANY[kind] : TEXT[kind];
}

export type SocialContent = { item_count: number; post_count: number; actor_name: string | null; circle_name: string | null };

// Control, surrogate, private-use and unassigned characters, and everything that can reorder or hide text (bidi marks, embeddings, isolates, zero-width
// spaces, the word joiner, the byte order mark). The zero-width joiner and variation selectors stay: emoji need them.
const UNSAFE_TEXT = /[\p{Cc}\p{Cs}\p{Co}\p{Cn}\u200B\u200E\u200F\u202A-\u202E\u2060-\u2069\u061C\uFEFF]/gu;

/** A display name or circle name as notification text: no control or direction characters, one line, at most `max` characters (whole code points). Empty gives null. */
export function safeLabel(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const clean = value.replace(UNSAFE_TEXT, ' ').replace(/\s+/g, ' ').trim();
  if (clean === '') return null;
  const points = Array.from(clean);
  return points.length <= max ? clean : `${points.slice(0, max - 1).join('').trimEnd()}\u2026`;
}

/**
 * The text of a comment or reply notification: who and where when exactly one item (its author's name, its circle), otherwise how many. Names and circle
 * names are sanitised here whatever the database returned. null when there is nothing safe to say beyond the fixed text.
 */
export function socialText(kind: 'comment' | 'reply', c: SocialContent): { title: string; body: string } | null {
  if (!Number.isInteger(c.item_count) || c.item_count < 1 || !Number.isInteger(c.post_count) || c.post_count < 1) return null;
  const circle = safeLabel(c.circle_name, 40);
  const where = (cta: string) => (circle ? `In ${circle} \u00B7 ${cta}` : cta);
  if (c.item_count === 1) {
    const name = safeLabel(c.actor_name, 30);
    if (!name) return null;
    return kind === 'comment'
      ? { title: `${name} commented on your photo`, body: where('Tap to join the conversation.') }
      : { title: `${name} replied to your comment`, body: where('Tap to see the reply.') };
  }
  const n = c.item_count > 99 ? '99+' : String(c.item_count);
  if (kind === 'comment') {
    return c.post_count === 1
      ? { title: `${n} new comments on your photo`, body: where('Tap to join the conversation.') }
      : { title: `${n} new comments on your photos`, body: where('Tap to see them.') };
  }
  return { title: `${n} new replies to your comments`, body: where('Tap to see the replies.') };
}

/** The app's deep-link fields for a notification (ids only, never text). */
export function targetFields(r: { kind: Kind; story_id: string | null; post_id?: string | null; comment_id?: string | null; item_id?: string | null }): { s?: string; p?: string; m?: string; i?: string } {
  if (r.kind === 'highlight') return r.story_id ? { s: r.story_id } : {};     // a single story deep-links; several go to Home
  if ((r.kind === 'comment' || r.kind === 'reply') && r.story_id && r.post_id && r.comment_id) return { s: r.story_id, p: r.post_id, m: r.comment_id, ...(r.item_id ? { i: r.item_id } : {}) };
  return {};
}

export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

export function parseClaims(data: unknown): { claim_id: string }[] | null {
  if (!Array.isArray(data)) return null;
  const out: { claim_id: string }[] = [];
  for (const r of data) {
    if (!isRecord(r) || typeof r.claim_id !== 'string' || !UUID.test(r.claim_id)) return null;
    out.push({ claim_id: r.claim_id });
  }
  return out;
}

function parseWebTargets(data: unknown): WebTarget[] | null {
  if (!Array.isArray(data) || data.length > 5) return null;
  const out: WebTarget[] = [];
  for (const w of data) {
    if (!isRecord(w) || typeof w.id !== 'string' || !UUID.test(w.id)) return null;
    if (typeof w.endpoint !== 'string' || typeof w.p256dh !== 'string' || typeof w.auth !== 'string') return null;
    const origin = typeof w.origin === 'string' && /^https:\/\/[a-z0-9]([a-z0-9.-]{0,98}[a-z0-9])?(:[0-9]{1,5})?$/.test(w.origin) ? w.origin : null;   // anything else: the classic payload
    out.push({ id: w.id, endpoint: w.endpoint, p256dh: w.p256dh, auth: w.auth, origin });   // the endpoint itself is checked where it is used, per subscription
  }
  return out;
}

function parseRecheckRow(r: unknown, withWeb: boolean): Recheck | null {
  if (!isRecord(r)) return null;
  const { claim_id, kind, story_id, tag, tokens, platforms, ttl_seconds } = r;
  const web = withWeb ? parseWebTargets(r.web) : [];
  if (web === null) return null;
  const user_id = withWeb && typeof r.user_id === 'string' && UUID.test(r.user_id) ? r.user_id : null;
  if (withWeb && user_id === null) return null;
  if (typeof claim_id !== 'string' || !UUID.test(claim_id)) return null;
  if (kind !== 'capture' && kind !== 'highlight' && kind !== 'comment' && kind !== 'reply') return null;
  if (story_id !== null && (typeof story_id !== 'string' || !UUID.test(story_id))) return null;
  if (typeof tag !== 'string' || !TAG.test(tag)) return null;
  if (!Array.isArray(tokens) || !Array.isArray(platforms) || tokens.length !== platforms.length || tokens.length + web.length === 0 || tokens.length > 5) return null;
  if (!tokens.every((t) => typeof t === 'string' && TOKEN.test(t))) return null;
  if (!platforms.every((p) => p === 'ios' || p === 'android')) return null;
  if (typeof ttl_seconds !== 'number' || !Number.isInteger(ttl_seconds) || ttl_seconds < 60 || ttl_seconds > 86_400) return null;
  return { claim_id, kind, story_id: story_id ?? null, tag, tokens: tokens as string[], platforms: platforms as string[], ttl_seconds, web, user_id };
}

/**
 * One bad row never discards the others: valid rows are returned, and the claim ids of malformed rows (whose tokens were handed out but never
 * used) are returned separately so the caller can release them. null when the answer is not even an array.
 * `withWeb` is true for rows from `notify_recheck_targets`, which carry a `web` list and may have no Expo token at all.
 */
export function parseRecheckRows(data: unknown, withWeb = false): { rows: Recheck[]; badClaimIds: string[] } | null {
  if (!Array.isArray(data)) return null;
  const rows: Recheck[] = [];
  const badClaimIds: string[] = [];
  for (const r of data) {
    const ok = parseRecheckRow(r, withWeb);
    if (ok) rows.push(ok);
    else if (isRecord(r) && typeof r.claim_id === 'string' && UUID.test(r.claim_id)) badClaimIds.push(r.claim_id);
  }
  return { rows, badClaimIds };
}

export function buildMessages(r: Recheck): ExpoMessage[] {
  const target = targetFields(r);
  const text = r.text ?? notificationText(r.kind, target.p !== undefined);
  const data: ExpoMessage['data'] = { v: 1, k: r.kind, t: r.tag, ...target };
  return r.tokens.map((to) => ({
    to,
    title: text.title,
    body: text.body,
    data,
    ttl: r.ttl_seconds,
    priority: r.kind === 'capture' ? ('high' as const) : ('default' as const),   // a reminder is time-sensitive; a highlight, a comment and a reply are not
    sound: 'default' as const,
    channelId: r.kind === 'capture' ? ('reminders' as const) : r.kind === 'highlight' ? ('highlights' as const) : ('comments' as const),
    collapseId: r.kind,                                                          // a rare duplicate replaces instead of stacking
    tag: r.kind,
  }));
}

/**
 * Targets of single-item comment and reply claims (`notify_claim_targets`). One bad row is ignored: that notification then opens Home with
 * plural wording, which is always safe.
 */
export function parseClaimTargets(data: unknown): Map<string, { story_id: string; post_id: string; comment_id: string; item_id: string | null }> {
  const out = new Map<string, { story_id: string; post_id: string; comment_id: string; item_id: string | null }>();
  if (!Array.isArray(data)) return out;
  for (const r of data) {
    if (!isRecord(r)) continue;
    const { claim_id, story_id, post_id, comment_id, item_id } = r;
    if ([claim_id, story_id, post_id, comment_id].every((v) => typeof v === 'string' && UUID.test(v))) {
      out.set(claim_id as string, { story_id: story_id as string, post_id: post_id as string, comment_id: comment_id as string, item_id: typeof item_id === 'string' && UUID.test(item_id) ? item_id : null });
    }
  }
  return out;
}

export type ClaimContent = { target: { story_id: string; post_id: string; comment_id: string; item_id: string | null } | null; text: { title: string; body: string } | null };

/**
 * `notify_claim_content`: for each claim the target (when every item is on one photo) and the descriptive text. A row that does not validate is ignored, and
 * that notification then carries the fixed text and opens Home, which is always safe.
 */
export function parseClaimContent(data: unknown, kinds: ReadonlyMap<string, Kind>): Map<string, ClaimContent> {
  const out = new Map<string, ClaimContent>();
  if (!Array.isArray(data)) return out;
  for (const r of data) {
    if (!isRecord(r) || typeof r.claim_id !== 'string' || !UUID.test(r.claim_id)) continue;
    const kind = kinds.get(r.claim_id);
    if (kind !== 'comment' && kind !== 'reply') continue;
    const ids = [r.story_id, r.post_id, r.comment_id];
    const target = ids.every((v) => typeof v === 'string' && UUID.test(v))
      ? { story_id: r.story_id as string, post_id: r.post_id as string, comment_id: r.comment_id as string, item_id: typeof r.item_id === 'string' && UUID.test(r.item_id) ? r.item_id : null }
      : null;
    const text = typeof r.item_count === 'number' && typeof r.post_count === 'number'
      ? socialText(kind, { item_count: r.item_count, post_count: r.post_count, actor_name: typeof r.actor_name === 'string' ? r.actor_name : null, circle_name: typeof r.circle_name === 'string' ? r.circle_name : null })
      : null;
    out.set(r.claim_id, { target, text });
  }
  return out;
}

export function payloadBytes(messages: readonly ExpoMessage[]): number {
  return new TextEncoder().encode(JSON.stringify(messages)).length;
}

export type SendOutcome =
  | { kind: 'accepted'; tickets: TicketResult[] }      // Expo answered with one ticket per message (ok or error each)
  | { kind: 'not_accepted' }                           // PROVABLY nothing was accepted and a retry is safe (HTTP 429, or 5xx with an errors body and no tickets)
  | { kind: 'credentials' }                            // HTTP 401 or 403: Expo refused the credential, so nothing was accepted; retried after the owner fixes it (and the heartbeat goes red)
  | { kind: 'rejected' }                               // a definitive refusal (400, 401, 403...): never retried
  | { kind: 'ambiguous' };                             // anything else (timeout, connection loss, unreadable answer): NEVER retried

export type TicketResult = { status: 'ok'; ticketId: string } | { status: 'error'; error: string };

export function classifySend(httpStatus: number | null, body: unknown, messageCount: number): SendOutcome {
  if (httpStatus === null) return { kind: 'ambiguous' };                           // no response: the request may have been processed
  const hasData = isRecord(body) && Array.isArray(body.data);
  const hasErrors = isRecord(body) && Array.isArray(body.errors);
  if (httpStatus === 200 && hasData) {
    const arr = (body as { data: unknown[] }).data;
    if (arr.length !== messageCount) return { kind: 'ambiguous' };
    const tickets: TicketResult[] = [];
    for (const t of arr) {
      if (!isRecord(t)) return { kind: 'ambiguous' };
      if (t.status === 'ok' && typeof t.id === 'string' && t.id.length >= 8 && t.id.length <= 80) tickets.push({ status: 'ok', ticketId: t.id });
      else if (t.status === 'error') {
        const d = isRecord(t.details) ? t.details.error : undefined;
        tickets.push({ status: 'error', error: typeof d === 'string' && /^[A-Za-z]{1,40}$/.test(d) ? d : 'Error' });
      } else return { kind: 'ambiguous' };
    }
    return { kind: 'accepted', tickets };
  }
  if (httpStatus === 401 || httpStatus === 403) return hasData ? { kind: 'ambiguous' } : { kind: 'credentials' };
  if (httpStatus === 429 && !hasData) return { kind: 'not_accepted' };             // too many requests: provably refused, whatever the body
  if (httpStatus >= 500 && httpStatus <= 599 && hasErrors && !hasData) return { kind: 'not_accepted' };
  if (httpStatus === 400 || httpStatus === 413) return { kind: 'rejected' };
  return { kind: 'ambiguous' };
}

export type ClaimTotals = {
  accepted: { token: string; ticketId: string }[]; errors: { token: string; error: string }[]; notAccepted: number; rejected: number; ambiguous: number; credential: boolean;
  web: { sub: string; status: 'ok' | 'gone' | 'error' }[];   // Web Push results that the database records
};

/** Ticket or receipt errors that mean OUR credentials are wrong (the owner must act). */
export const CREDENTIAL_ERRORS: ReadonlySet<string> = new Set(['InvalidCredentials', 'MismatchSenderId']);

export function newTotals(): ClaimTotals {
  return { accepted: [], errors: [], notAccepted: 0, rejected: 0, ambiguous: 0, credential: false, web: [] };
}

export function addOutcome(t: ClaimTotals, tokens: readonly string[], o: SendOutcome): void {
  if (o.kind === 'accepted') {
    o.tickets.forEach((r, i) => {
      if (r.status === 'ok') t.accepted.push({ token: tokens[i], ticketId: r.ticketId });
      else {
        t.errors.push({ token: tokens[i], error: r.error });
        if (CREDENTIAL_ERRORS.has(r.error)) t.credential = true;
      }
    });
  } else if (o.kind === 'not_accepted') t.notAccepted += tokens.length;
  else if (o.kind === 'credentials') { t.notAccepted += tokens.length; t.credential = true; }
  else if (o.kind === 'rejected') t.rejected += tokens.length;
  else t.ambiguous += tokens.length;
}

export function addWebOutcome(t: ClaimTotals, subscriptionId: string, o: WebOutcome): void {
  switch (o) {
    case 'ok': t.web.push({ sub: subscriptionId, status: 'ok' }); break;
    case 'gone': t.web.push({ sub: subscriptionId, status: 'gone' }); break;      // the database removes that subscription
    case 'credentials':                                                          // a user can register an endpoint that answers 401/403 for ever: never retried
    case 'rejected': t.web.push({ sub: subscriptionId, status: 'error' }); t.rejected += 1; break;
    case 'not_accepted': t.notAccepted += 1; break;
    case 'ambiguous': t.ambiguous += 1; break;
  }
}

export type Result =
  | { token: string; status: 'ok' | 'error'; ticket_id?: string; error?: string }
  | { sub: string; status: 'ok' | 'gone' | 'error' };

export type Decision = { action: 'release' } | { action: 'complete'; results: Result[]; unconfirmed: boolean };

// RELEASE only when nothing was accepted, nothing is ambiguous and nothing was definitively rejected for a real reason. A dead web
// subscription does not stand in the way of a retry for the account's other devices (it is removed by a later completion).
export function decide(t: ClaimTotals): Decision {
  const anySent = t.accepted.length > 0 || t.ambiguous > 0 || t.web.some((w) => w.status === 'ok');
  if (!anySent && t.notAccepted > 0 && t.rejected === 0 && t.errors.length === 0) return { action: 'release' };
  const results: Result[] = [];
  for (const a of t.accepted) results.push({ token: a.token, status: 'ok', ticket_id: a.ticketId });
  for (const e of t.errors) results.push({ token: e.token, status: 'error', error: e.error });
  results.push(...t.web);
  return { action: 'complete', results, unconfirmed: t.ambiguous > 0 };
}

export type ReceiptResult = { id: string; status: 'ok' | 'error'; error?: string };

export function parseReceipts(body: unknown, ids: readonly string[]): ReceiptResult[] | null {
  if (!isRecord(body) || !isRecord(body.data)) return null;
  const out: ReceiptResult[] = [];
  for (const [ticketId, rec] of Object.entries(body.data)) {
    if (!ids.includes(ticketId) || !isRecord(rec)) continue;
    if (rec.status === 'ok') out.push({ id: ticketId, status: 'ok' });
    else if (rec.status === 'error') {
      const d = isRecord(rec.details) ? rec.details.error : undefined;
      out.push({ id: ticketId, status: 'error', error: typeof d === 'string' && /^[A-Za-z]{1,40}$/.test(d) ? d : 'Error' });
    }
  }
  return out;
}
