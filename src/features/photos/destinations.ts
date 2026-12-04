import { deadlineText, explainCameraForSection, explainForSection, explainLibraryPhoto, quotaText, timeOfDay, type Advice } from './eligibility.ts';
import { SECTION_ENDED_MESSAGE } from './submission-errors.ts';
import { remainingText, waitingText, type SectionRow } from './sections.ts';
import { deviceInstant, serverNow } from './server-clock.ts';
import type { Expectation } from './submission-machine.ts';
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

/** Extra context for strict sections: today's section rows and the circles still in the quiet period before the first moment. */
export type SectionContext = { sections: readonly SectionRow[]; quietCircles: ReadonlySet<string> };
const NO_SECTIONS: SectionContext = { sections: [], quietCircles: new Set() };

const clock = (ms: number, tz: string): string => timeOfDay(ms, tz) ?? '';

export function buildDestinationRows(
  circles: readonly CircleRef[],
  options: readonly SubmissionOption[],
  mine: readonly Contribution[],
  photo: PhotoInfo,
  deviceNowMs: number,
  tz: string,
  ctx: SectionContext = NO_SECTIONS,
): DestinationRow[] {
  return circles.map((c): DestinationRow => {
    const o = options.find((x) => x.circleId === c.id);
    const nowMs = serverNow(o, deviceNowMs); // this circle's server clock
    const base = { circleId: c.id, name: c.name, advice: null, offerCamera: false, replacePostId: null, note: null };
    if (!o) return { ...base, quota: '', deadline: '', disabledReason: 'Not available right now. Try again in a moment.' };
    if (o.sectionCount !== null) return strictRow(c, o, mine, photo, nowMs, tz, ctx);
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

/** Strict sections: judged against this circle's ACTIVE section only, independently of every other circle. */
function strictRow(c: CircleRef, o: SubmissionOption, mine: readonly Contribution[], photo: PhotoInfo, nowMs: number, tz: string, ctx: SectionContext): DestinationRow {
  const base = { circleId: c.id, name: c.name, advice: null, offerCamera: false, replacePostId: null, note: null };
  const nextText = o.nextSectionStartsAtMs !== null && o.nextSectionStartsAtMs > nowMs ? `The next one opens at ${clock(o.nextSectionStartsAtMs, tz)}.` : 'There are no more moments today.';
  const ss = o.sectionStartsAtMs;
  const se = o.sectionEndsAtMs;
  if (!o.hasWindow) return { ...base, quota: '', deadline: '', disabledReason: "Photos can't be added to this circle right now." };
  // the instant a camera shot was fixed at; null for library photos
  const shotAt = photo.source === 'camera' && photo.capture.kind === 'instant' ? Date.parse(photo.capture.iso) : null;
  const ended = { ...base, offerCamera: true, disabledReason: SECTION_ENDED_MESSAGE };
  if (o.currentSection === null || ss === null || se === null) {
    // nothing is open: a shot from a section that is known to be over says so
    if (shotAt !== null && ctx.sections.some((r) => r.circleId === c.id && shotAt >= r.startsAtMs && shotAt < r.endsAtMs && r.endsAtMs <= nowMs)) return { ...ended, quota: '', deadline: '' };
    if (ctx.quietCircles.has(c.id) && o.nextSectionStartsAtMs !== null) return { ...base, quota: '', deadline: '', disabledReason: `Moments open at ${clock(o.nextSectionStartsAtMs, tz)}.` };
    return { ...base, quota: '', deadline: '', disabledReason: o.nextSectionStartsAtMs !== null && o.nextSectionStartsAtMs > nowMs ? `No moment is open right now. Next moment opens at ${clock(o.nextSectionStartsAtMs, tz)}.` : 'No moment is open right now. There are no more moments today.' };
  }
  const quota = `Moment ${o.currentSection} of ${o.sectionCount}`;
  if (nowMs >= se && shotAt !== null && shotAt < se) return { ...ended, quota, deadline: '' };
  if (nowMs >= se) return { ...base, quota, deadline: '', disabledReason: `This moment closed at ${clock(se, tz)}. ${nextText}` }; // the boundary was crossed while the screen was open
  const deadline = `${clock(ss, tz)} to ${clock(se, tz)}, ${remainingText(se - nowMs)}`;
  // eligibility applies to a replacement too: the photo, from camera or gallery, must belong to this circle's ACTIVE section
  const window = { opensAtMs: ss, closesAtMs: se };
  const advice = photo.source === 'library' ? explainForSection(photo.capture, window, nowMs, tz) : explainCameraForSection(photo.capture, window, nowMs);
  if (!o.sectionAvailable) {
    const row = ctx.sections.find((r) => r.circleId === c.id && r.section === o.currentSection);
    if (row && row.postStatus === 'pending') return { ...base, quota, deadline, disabledReason: waitingText(se, tz) };
    // Replace only when the server says this photo may still be replaced (its original moment is still open)
    const target = mine.filter((m) => m.circleId === c.id && m.localDate === o.localDate && m.section === o.currentSection && m.canReplace).sort((a, b) => b.committedAtMs - a.committedAtMs)[0];
    if (!target) return { ...base, quota, deadline, disabledReason: "You've already shared your photo for this moment in this circle." };
    if (advice && advice.level === 'blocked') return { ...base, quota, deadline, advice, offerCamera: advice.offerCamera, disabledReason: advice.text };
    return { ...base, quota, deadline, advice, replacePostId: target.postId, disabledReason: null, note: 'Sending replaces the photo you already shared in this moment.' };
  }
  if (advice && advice.level === 'blocked') return { ...base, quota, deadline, advice, offerCamera: advice.offerCamera, disabledReason: advice.text };
  return { ...base, quota, deadline, advice, disabledReason: null, note: advice && advice.level === 'info' ? advice.text : null };
}

/** Today's own photos in one circle, oldest first (moment order, then slot). */
export function todaysPhotos(mine: readonly Contribution[], option: SubmissionOption): Contribution[] {
  return mine.filter((m) => m.circleId === option.circleId && m.localDate === option.localDate).sort((a, b) => (a.section ?? a.slot ?? 0) - (b.section ?? b.slot ?? 0));
}

export type TodaySummary =
  | { kind: 'none' }
  | { kind: 'open'; remaining: number; limitTotal: number; closesAtMs: number; circlesOpen: number }
  | { kind: 'full' }
  | { kind: 'closed' };

/** What the Today card says for circles on LEGACY whole-day windows, from the server's options only. */
export function summarizeToday(allOptions: readonly SubmissionOption[], deviceNowMs: number): TodaySummary {
  const options = allOptions.filter((o) => o.sectionCount === null); // strict circles are shown by the section timeline
  if (options.length === 0) return { kind: 'none' };
  const live = options.filter((o) => o.hasWindow && o.closesAtMs > serverNow(o, deviceNowMs));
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

/** Identifies the moment a selection was made for ("legacy" for whole-day windows). */
export function selectionKey(o: SubmissionOption | undefined): string {
  if (!o) return 'none';
  return o.sectionCount === null ? `legacy:${o.localDate}` : `${o.localDate}:${o.currentSection ?? 'closed'}`;
}

/** What the user chose, captured at the moment of choosing and never recomputed. */
export type Selection = { key: string; expected: Expectation | null; endsAtMs: number | null };

export function captureSelection(o: SubmissionOption | undefined): Selection {
  const strict = o && o.sectionCount !== null && o.currentSection !== null;
  return { key: selectionKey(o), expected: strict ? { section: o.currentSection ?? 0, date: o.localDate } : null, endsAtMs: strict ? o.sectionEndsAtMs : null };
}

/**
 * A selection only counts for the moment it was made in: when a boundary is crossed (a new section or day), the choice is
 * dropped, so a photo never moves into a different moment without being chosen again.
 */
export function pruneSelection(selected: ReadonlyMap<string, Selection>, options: readonly SubmissionOption[], deviceNowMs: number): { kept: ReadonlyMap<string, Selection>; dropped: string[] } {
  const dropped = [...selected.entries()]
    .filter(([circleId, s]) => {
      const o = options.find((x) => x.circleId === circleId);
      return selectionKey(o) !== s.key || (s.endsAtMs !== null && serverNow(o, deviceNowMs) >= s.endsAtMs);
    })
    .map(([circleId]) => circleId);
  if (dropped.length === 0) return { kept: selected, dropped };
  return { kept: new Map([...selected].filter(([id]) => !dropped.includes(id))), dropped };
}

const optionInstants = (o: SubmissionOption): (number | null)[] => [o.sectionEndsAtMs, o.nextSectionStartsAtMs, o.hasWindow ? o.closesAtMs : null];

/** DEVICE time of the next instant at which the picker's answers change (a section ends or the next one starts). */
export function nextOptionBoundary(options: readonly SubmissionOption[], deviceNowMs: number): number | null {
  const t = options.flatMap((o) => optionInstants(o).filter((x): x is number => x !== null && x > serverNow(o, deviceNowMs)).map((x) => deviceInstant(o, x)));
  return t.length ? Math.min(...t) : null;
}

/** The end of a section the server's last answer still shows as current although it is over (identifies the re-check). */
export function overdueBoundary(options: readonly SubmissionOption[], deviceNowMs: number): number | null {
  const t = options.filter((o) => o.sectionCount !== null && o.currentSection !== null && o.sectionEndsAtMs !== null && o.sectionEndsAtMs <= serverNow(o, deviceNowMs)).map((o) => o.sectionEndsAtMs ?? 0);
  return t.length ? Math.max(...t) : null;
}
