import { deadlineText, explainLibraryPhoto, quotaText, type Advice } from './eligibility.ts';
import type { CaptureTime } from './capture-time.ts';
import type { Contribution, SubmissionOption } from './types.ts';

/**
 * Builds the destination picker rows. Everything here is ADVISORY (the server decides at begin and commit); it only
 * explains, disables obviously impossible choices and finds the replacement target. Nothing is ever preselected.
 */
export type CircleRef = { id: string; name: string };
export type DestinationRow = {
  circleId: string;
  name: string;
  quota: string;
  deadline: string;
  advice: Advice | null;
  /** null when selectable. */
  disabledReason: string | null;
  offerCamera: boolean;
  /** Set when the circle is full but the server lets the user replace their most recent photo here. */
  replacePostId: string | null;
  note: string | null;
};

export type PhotoInfo = { source: 'camera' | 'library'; capture: CaptureTime };

export function buildDestinationRows(circles: readonly CircleRef[], options: readonly SubmissionOption[], mine: readonly Contribution[], photo: PhotoInfo, nowMs: number, tz: string): DestinationRow[] {
  return circles.map((c): DestinationRow => {
    const o = options.find((x) => x.circleId === c.id);
    const base = { circleId: c.id, name: c.name, advice: null, offerCamera: false, replacePostId: null, note: null };
    if (!o) return { ...base, quota: '', deadline: '', disabledReason: 'Not available right now. Try again in a moment.' };
    const quota = quotaText(o.photoLimit, o.used);
    if (!o.hasWindow) return { ...base, quota, deadline: '', disabledReason: "Photos can't be added to this circle right now." };
    const deadline = deadlineText(o.closesAtMs, nowMs, tz);
    if (o.closesAtMs <= nowMs) return { ...base, quota, deadline, disabledReason: 'The deadline for this circle has passed.' };
    const advice = photo.source === 'library' ? explainLibraryPhoto(photo.capture, { opensAtMs: o.opensAtMs, closesAtMs: o.closesAtMs }, nowMs) : null;
    if (advice && advice.level === 'blocked') return { ...base, quota, deadline, advice, offerCamera: advice.offerCamera, disabledReason: advice.text };
    if (o.remaining <= 0) {
      const target = mine
        .filter((m) => m.circleId === c.id && m.localDate === o.localDate && m.canReplace)
        .sort((a, b) => b.committedAtMs - a.committedAtMs)[0];
      if (!target) return { ...base, quota, deadline, advice, disabledReason: "You've added all your photos for today in this circle." };
      return { ...base, quota, deadline, advice, replacePostId: target.postId, disabledReason: null, note: 'Sending replaces your most recent photo in this circle.' };
    }
    return { ...base, quota, deadline, advice, disabledReason: null, note: advice && advice.level === 'info' ? advice.text : null };
  });
}

/** Today's own photos in one circle, oldest first (slot order). */
export function todaysPhotos(mine: readonly Contribution[], option: SubmissionOption): Contribution[] {
  return mine.filter((m) => m.circleId === option.circleId && m.localDate === option.localDate).sort((a, b) => a.slot - b.slot);
}

export type TodaySummary =
  | { kind: 'none' }
  | { kind: 'open'; remaining: number; limitTotal: number; closesAtMs: number; circlesOpen: number }
  | { kind: 'full' }
  | { kind: 'closed' };

/** What the Today card should say, from the server's options only. */
export function summarizeToday(options: readonly SubmissionOption[], nowMs: number): TodaySummary {
  if (options.length === 0) return { kind: 'none' };
  const live = options.filter((o) => o.hasWindow && o.closesAtMs > nowMs);
  if (live.length === 0) return { kind: 'closed' };
  const open = live.filter((o) => o.remaining > 0);
  if (open.length === 0) return { kind: 'full' };
  return {
    kind: 'open',
    remaining: open.reduce((n, o) => n + o.remaining, 0),
    limitTotal: open.reduce((n, o) => n + o.photoLimit, 0),
    closesAtMs: Math.min(...open.map((o) => o.closesAtMs)),
    circlesOpen: open.length,
  };
}

export function dayLabel(localDate: string, todayLocalDate: string | null): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(localDate);
  if (!m) return localDate;
  const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (todayLocalDate) {
    const n = /^(\d{4})-(\d{2})-(\d{2})$/.exec(todayLocalDate);
    if (n) {
      const diff = Math.round((Date.UTC(Number(n[1]), Number(n[2]) - 1, Number(n[3])) - t) / 86_400_000);
      if (diff === 0) return 'Today';
      if (diff === 1) return 'Yesterday';
    }
  }
  const names = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;
  return `${names[new Date(t).getUTCDay()]} ${Number(m[2])}/${Number(m[3])}/${m[1]}`;
}

export type Confirmation = { title: string; message: string; confirmLabel: string; destructive: true };

/** True when sending would replace (and so delete) an existing photo in at least one chosen circle. */
export const needsReplaceConfirmation = (rows: readonly { replacePostId: string | null }[]): boolean => rows.some((r) => r.replacePostId !== null);

function joinNames(names: readonly string[]): string {
  return names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** Calm wording naming the circles; null when nothing would be replaced. Shown through confirmAction before anything is sent. */
export function replaceConfirmation(rows: readonly { name: string; replacePostId: string | null }[]): Confirmation | null {
  const names = rows.filter((r) => r.replacePostId !== null).map((r) => r.name);
  if (names.length === 0) return null;
  return {
    title: 'Replace a photo?',
    message: `This replaces a photo you already added in ${joinNames(names)}. Once the new photo is sent, the old one is deleted from ${names.length === 1 ? 'that circle' : 'those circles'}. Your other circles are not affected.`,
    confirmLabel: 'Replace photo',
    destructive: true,
  };
}
