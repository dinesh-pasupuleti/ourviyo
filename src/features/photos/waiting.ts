import { formatClock, wall } from './eligibility.ts';

/**
 * A circle the caller joined when nothing of today was left for them (every section ended, or the story was finalized): they start on the next full day. The server says when
 * (get_waiting_circles); the app only words it. Nothing here decides who may upload; the backend still enforces every rule.
 */
export type WaitingCircle = { circleId: string; firstEligibleDate: string; opensAtMs: number; serverNowMs: number };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'] as const;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** External data: rows that do not validate are dropped. */
export function parseWaitingRows(data: unknown): WaitingCircle[] {
  if (!Array.isArray(data)) return [];
  const out: WaitingCircle[] = [];
  for (const r of data as unknown[]) {
    if (!isRecord(r)) continue;
    const { circle_id, first_eligible_date, opens_at, server_now } = r;
    if (typeof circle_id !== 'string' || !UUID.test(circle_id) || typeof first_eligible_date !== 'string' || !DATE.test(first_eligible_date)) continue;
    if (typeof opens_at !== 'string' || typeof server_now !== 'string') continue;
    const opensAtMs = Date.parse(opens_at);
    const serverNowMs = Date.parse(server_now);
    if (!Number.isFinite(opensAtMs) || !Number.isFinite(serverNowMs)) continue;
    out.push({ circleId: circle_id, firstEligibleDate: first_eligible_date, opensAtMs, serverNowMs });
  }
  return out;
}

/** "Tuesday 22 December" from a yyyy-mm-dd calendar date (no zone involved). */
function dateWords(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const at = new Date(Date.UTC(y, m - 1, d));
  return `${WEEKDAYS[at.getUTCDay()]} ${d} ${MONTHS[m - 1]}`;
}

/** The same words on Android, iPhone and the web app: first eligible date and time, in the member's own time zone. */
export function waitingText(w: WaitingCircle, tz: string): { headline: string; detail: string } {
  const at = wall(w.opensAtMs, tz);
  const date = at
    ? dateWords(`${at.getUTCFullYear()}-${String(at.getUTCMonth() + 1).padStart(2, '0')}-${String(at.getUTCDate()).padStart(2, '0')}`)
    : dateWords(w.firstEligibleDate);
  const headline = at ? `You can start adding photos on ${date} at ${formatClock(at)}.` : `You can start adding photos on ${date}.`;
  return { headline, detail: "Today's photo sections had already ended for you when you joined, so you start on the next full day. Times are in your time zone." };
}
