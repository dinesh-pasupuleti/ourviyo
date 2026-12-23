/** Pure helpers for reactions, comments, streaks and rewinds: parsing server answers, labels, countdown wording. Unit-tested. */

export const REACTIONS = [
  { key: 'heart', emoji: '❤️', label: 'Love' },
  { key: 'laugh', emoji: '😂', label: 'Funny' },
  { key: 'fire', emoji: '🔥', label: 'Fire' },
  { key: 'love', emoji: '😍', label: 'Adore' },
  { key: 'wow', emoji: '😮', label: 'Wow' },
  { key: 'tear', emoji: '🥹', label: 'Touched' },
] as const;
export type ReactionKey = (typeof REACTIONS)[number]['key'];
export const COMMENT_MAX = 200;

const KEYS: readonly string[] = REACTIONS.map((r) => r.key);
export const isReactionKey = (v: unknown): v is ReactionKey => typeof v === 'string' && KEYS.includes(v);
export const emojiFor = (k: ReactionKey): string => REACTIONS.find((r) => r.key === k)?.emoji ?? '';

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isUuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const name = (v: unknown): string => (typeof v === 'string' && v.trim() ? v.slice(0, 80) : 'Member');
const ms = (v: unknown): number => {
  const t = typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isFinite(t) ? t : 0;
};

export type PhotoSocial = { counts: Partial<Record<ReactionKey, number>>; mine: ReactionKey | null; comments: number };
export const EMPTY_SOCIAL: PhotoSocial = { counts: {}, mine: null, comments: 0 };

export function reactionTotal(s: PhotoSocial): number {
  let n = 0;
  for (const k of KEYS) n += s.counts[k as ReactionKey] ?? 0;
  return n;
}

/** post id -> social summary. Unknown reaction keys and malformed rows are dropped. */
export function parseSocialRows(raw: unknown): Map<string, PhotoSocial> {
  const out = new Map<string, PhotoSocial>();
  if (!Array.isArray(raw)) return out;
  for (const row of raw) {
    if (!isRecord(row) || !isUuid(row.post_id)) continue;
    const counts: Partial<Record<ReactionKey, number>> = {};
    if (isRecord(row.reactions)) {
      for (const [k, v] of Object.entries(row.reactions)) {
        if (isReactionKey(k) && typeof v === 'number' && Number.isInteger(v) && v > 0 && v < 100_000) counts[k] = v;
      }
    }
    const c = row.comment_count;
    out.set(row.post_id, { counts, mine: isReactionKey(row.mine) ? row.mine : null, comments: typeof c === 'number' && Number.isInteger(c) && c >= 0 ? c : 0 });
  }
  return out;
}

export type Reactor = { userId: string; displayName: string; reaction: ReactionKey };
export function parseReactors(raw: unknown): Reactor[] {
  if (!Array.isArray(raw)) return [];
  const out: Reactor[] = [];
  for (const r of raw) {
    if (isRecord(r) && isUuid(r.user_id) && isReactionKey(r.reaction)) out.push({ userId: r.user_id, displayName: name(r.display_name), reaction: r.reaction });
  }
  return out;
}

export type Comment = { id: string; userId: string; displayName: string; body: string; createdAtMs: number; mine: boolean };
export function parseComment(r: unknown): Comment | null {
  if (!isRecord(r) || !isUuid(r.id) || !isUuid(r.user_id) || typeof r.body !== 'string' || r.body.length === 0 || r.body.length > COMMENT_MAX) return null;
  return { id: r.id, userId: r.user_id, displayName: name(r.display_name), body: r.body, createdAtMs: ms(r.created_at), mine: r.mine === true };
}
export function parseComments(raw: unknown): Comment[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: Comment[] = [];
  for (const r of raw) {
    const c = parseComment(r);
    if (c && !seen.has(c.id)) {
      seen.add(c.id);
      out.push(c);
    }
  }
  return out;
}

/**
 * A top-level comment as the threaded list returns it. `unavailable` is the neutral placeholder (deleted, hidden, blocked or reported): it has
 * no author, no name and no text, whatever the reason, so it never reveals a block. It exists only to hold replies that stay visible.
 */
export type Thread = { id: string; userId: string | null; displayName: string | null; body: string; createdAtMs: number; mine: boolean; replyCount: number; unavailable: boolean };
export const REPLY_MAX_VISIBLE = 5000;
export function parseThread(r: unknown): Thread | null {
  if (!isRecord(r) || !isUuid(r.id) || typeof r.body !== 'string' || r.body.length > COMMENT_MAX) return null;
  const unavailable = r.unavailable === true;
  const rc = typeof r.reply_count === 'number' && Number.isInteger(r.reply_count) && r.reply_count >= 0 && r.reply_count < REPLY_MAX_VISIBLE ? r.reply_count : 0;
  if (unavailable) return { id: r.id, userId: null, displayName: null, body: '', createdAtMs: ms(r.created_at), mine: false, replyCount: rc, unavailable: true };
  if (!isUuid(r.user_id) || r.body.length === 0) return null;
  return { id: r.id, userId: r.user_id, displayName: name(r.display_name), body: r.body, createdAtMs: ms(r.created_at), mine: r.mine === true, replyCount: rc, unavailable: false };
}
export function parseThreads(raw: unknown): Thread[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: Thread[] = [];
  for (const r of raw) {
    const t = parseThread(r);
    if (t && !seen.has(t.id)) {
      seen.add(t.id);
      out.push(t);
    }
  }
  return out;
}

/** One reply: the comment it sits under is the thread; `replyToName` is set only when it answers another reply whose author this viewer may see. */
export type Reply = { id: string; userId: string; displayName: string; body: string; createdAtMs: number; mine: boolean; replyToName: string | null };
export function parseReply(r: unknown): Reply | null {
  if (!isRecord(r) || !isUuid(r.id) || !isUuid(r.user_id) || typeof r.body !== 'string' || r.body.length === 0 || r.body.length > COMMENT_MAX) return null;
  return { id: r.id, userId: r.user_id, displayName: name(r.display_name), body: r.body, createdAtMs: ms(r.created_at), mine: r.mine === true, replyToName: typeof r.reply_to_name === 'string' && r.reply_to_name.trim() ? r.reply_to_name.slice(0, 80) : null };
}
export function parseReplies(raw: unknown): Reply[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: Reply[] = [];
  for (const r of raw) {
    const c = parseReply(r);
    if (c && !seen.has(c.id)) {
      seen.add(c.id);
      out.push(c);
    }
  }
  return out;
}
/** "View 1 reply", "View 4 replies" (more still to load: "View more replies"). */
export function viewRepliesLabel(total: number, shown: number): string {
  if (shown > 0) return 'View more replies';
  return total === 1 ? 'View 1 reply' : `View ${total} replies`;
}

/** "just now", "5 min ago", "3 h ago", "Yesterday", "12 Dec". */
export function relativeTime(thenMs: number, nowMs: number): string {
  const s = Math.max(0, Math.round((nowMs - thenMs) / 1000));
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min ago`;
  if (s < 86_400) return `${Math.round(s / 3600)} h ago`;
  if (s < 172_800) return 'Yesterday';
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' }).format(new Date(thenMs));
}

export type Streak = { current: number; longest: number; todayComplete: boolean; lastCompleteDate: string | null };
export function parseStreak(raw: unknown): Streak | null {
  const r = Array.isArray(raw) ? raw[0] : raw;
  if (!isRecord(r)) return null;
  const { current_streak: c, longest_streak: l, today_complete: t, last_complete_date: d } = r;
  if (typeof c !== 'number' || typeof l !== 'number' || !Number.isInteger(c) || !Number.isInteger(l) || c < 0 || l < c) return null;
  return { current: c, longest: l, todayComplete: t === true, lastCompleteDate: typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null };
}

export const MILESTONES = [3, 7, 14, 30, 50, 100, 200, 365] as const;
/** The milestone this streak has reached and has not been celebrated yet (the highest one at or below `current`), else null. */
export function milestoneToCelebrate(current: number, celebrated: number): number | null {
  let hit: number | null = null;
  for (const m of MILESTONES) if (current >= m && m > celebrated) hit = m;
  return hit;
}
export const streakLine = (n: number): string => (n === 1 ? '1 day' : `${n} days`);

export type RewindRow = { rewindId: string; circleId: string; circleName: string; weekStart: string; photoTotal: number; momentCount: number; coverPostId: string | null };
export function parseRewindRows(raw: unknown): RewindRow[] {
  if (!Array.isArray(raw)) return [];
  const out: RewindRow[] = [];
  for (const r of raw) {
    if (!isRecord(r) || !isUuid(r.rewind_id) || !isUuid(r.circle_id) || typeof r.week_start !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(r.week_start)) continue;
    const pt = typeof r.photo_total === 'number' ? r.photo_total : 0;
    const mc = typeof r.moment_count === 'number' ? r.moment_count : 0;
    out.push({ rewindId: r.rewind_id, circleId: r.circle_id, circleName: typeof r.circle_name === 'string' ? r.circle_name.slice(0, 80) : '', weekStart: r.week_start, photoTotal: pt, momentCount: mc, coverPostId: isUuid(r.cover_post_id) ? r.cover_post_id : null });
  }
  return out;
}

/** "14–20 December" or "28 December – 3 January" for the week starting on `weekStart` (a calendar label, not an instant). */
export function weekLabel(weekStart: string): string {
  const [y, m, d] = weekStart.split('-').map(Number);
  if (!y || !m || !d) return weekStart;
  const a = new Date(Date.UTC(y, m - 1, d));
  const b = new Date(Date.UTC(y, m - 1, d + 6));
  const f = (x: Date, month: boolean) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: month ? 'long' : undefined }).format(x);
  return a.getUTCMonth() === b.getUTCMonth() ? `${f(a, false)}–${f(b, true)}` : `${f(a, true)} – ${f(b, true)}`;
}

/** Countdown wording: "5 h 12 min", "12 min", "45 s". Rounds minutes up so it never reads 0 while still waiting. */
export function countdownParts(remainingMs: number): { text: string; nextTickMs: number } {
  const r = Math.max(0, remainingMs);
  if (r <= 0) return { text: 'now', nextTickMs: 0 };
  const sec = Math.ceil(r / 1000);
  if (sec <= 90) return { text: `${sec} s`, nextTickMs: r % 1000 || 1000 };
  const totalMin = Math.ceil(sec / 60);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  const text = h > 0 ? (m === 0 ? `${h} h` : `${h} h ${m} min`) : `${m} min`;
  // the text next changes when the displayed minute rolls over, or when the seconds phase (the last 90 s) begins
  const shown = Math.ceil(r / 60_000);
  const toMinute = r - (shown - 1) * 60_000;
  const toSeconds = r - 90_000;
  return { text, nextTickMs: Math.max(250, toSeconds > 0 ? Math.min(toMinute, toSeconds) : toMinute) };
}

/** Where a comment or reply sits, from `locate_comment`. The two cursors are the server's own timestamps (kept as text, microseconds and all) that
 *  make the ordinary paged lists begin at the item. */
export type Location = { postId: string; rootId: string; isReply: boolean; threadBefore: string; repliesAfter: string | null };
const ISO = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}(:?\d{2})?)$/;
export function parseLocation(raw: unknown): Location | null {
  if (!isRecord(raw) || !isUuid(raw.post_id) || !isUuid(raw.root_id) || typeof raw.is_reply !== 'boolean') return null;
  if (typeof raw.thread_before !== 'string' || !ISO.test(raw.thread_before)) return null;
  if (raw.is_reply && (typeof raw.replies_after !== 'string' || !ISO.test(raw.replies_after))) return null;
  return { postId: raw.post_id, rootId: raw.root_id, isReply: raw.is_reply, threadBefore: raw.thread_before, repliesAfter: raw.is_reply ? (raw.replies_after as string) : null };
}
