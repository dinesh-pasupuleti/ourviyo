import { timeOfDay } from './eligibility.ts';

/**
 * View model for strict time sections (docs/PHASE4_PLAN.md 0.8). Pure: server rows (get_today_sections) plus the device
 * clock produce what the Today card shows. The device clock only decides what is DISPLAYED; the server stays authoritative
 * at begin and commit, so a skewed clock can at worst show a section as open or ended a little early or late.
 * Intervals are half-open: a section is active when start <= now < end.
 */
export type ServerSectionState = 'upcoming' | 'open' | 'used' | 'missed' | 'unavailable';
export type SectionRow = {
  circleId: string;
  localDate: string;
  section: number;
  sectionCount: number;
  startsAtMs: number;
  endsAtMs: number;
  state: ServerSectionState;
  postId: string | null;
  postStatus: string | null;
};

const SECTION_STATES: readonly string[] = ['upcoming', 'open', 'used', 'missed', 'unavailable'];
const isSectionState = (v: unknown): v is ServerSectionState => typeof v === 'string' && SECTION_STATES.includes(v);
const instant = (v: unknown): number | null => {
  const t = typeof v === 'string' ? Date.parse(v) : Number.NaN;
  return Number.isFinite(t) ? t : null;
};
const text = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);

/** Validates get_today_sections rows at the boundary; anything malformed is dropped rather than guessed. */
export function parseSectionRows(data: readonly unknown[]): SectionRow[] {
  const out: SectionRow[] = [];
  for (const r of data) {
    if (typeof r !== 'object' || r === null) continue;
    const field = (k: string): unknown => Reflect.get(r, k);
    const circleId = text(field('circle_id'));
    const localDate = text(field('local_date'));
    const section = field('section');
    const count = field('section_count');
    const start = instant(field('starts_at'));
    const end = instant(field('ends_at'));
    const state = field('state');
    if (!circleId || !localDate || typeof section !== 'number' || typeof count !== 'number' || !(section >= 1) || !(count >= section)) continue;
    if (start === null || end === null || end <= start || !isSectionState(state)) continue;
    out.push({ circleId, localDate, section, sectionCount: count, startsAtMs: start, endsAtMs: end, state, postId: text(field('post_id')), postStatus: text(field('post_status')) });
  }
  return out;
}

export type DisplayState = 'upcoming' | 'active' | 'uploading' | 'shared' | 'missed' | 'unavailable';

export type SectionView = {
  section: number;
  sectionCount: number;
  startsAtMs: number;
  endsAtMs: number;
  /** "10:30 AM to 3:00 PM" in the viewer's zone ("" when the zone cannot be resolved). */
  window: string;
  state: DisplayState;
  /** Plain-language state, always shown next to the icon (never colour alone). */
  label: string;
  postId: string | null;
  /** True only for the active, unused section. */
  canAdd: boolean;
};

export type CircleDay = {
  circleId: string;
  localDate: string;
  sectionCount: number;
  /** Sections shown as full rows. */
  rows: SectionView[];
  /** 6-section days collapse ended sections into this compact strip. */
  past: SectionView[];
  active: SectionView | null;
  /** "1 h 12 min left" while a section is active. */
  activeRemaining: string | null;
  /** "Next moment opens at 3:00 PM". */
  nextOpens: string | null;
  /** "Moments open at 6:00 AM" before the first section of the day. */
  quiet: string | null;
  /** "2 of 4 moments shared". */
  progress: string;
  shared: number;
  /** One calm line summarising the state. */
  headline: string;
  /** Earliest future boundary (a start or an end), so the screen can update itself; null when none is left. */
  refreshAtMs: number | null;
};

export function displayState(row: SectionRow, nowMs: number): DisplayState {
  if (row.postStatus === 'ready' || row.state === 'used') return 'shared';
  if (row.state === 'unavailable') return 'unavailable';
  if (row.state === 'missed' || nowMs >= row.endsAtMs) return 'missed';
  if (row.postStatus === 'pending') return 'uploading';
  return nowMs < row.startsAtMs ? 'upcoming' : 'active';
}

/** "1 h 12 min left", "45 min left", "Less than a minute left". Rounds up so it never shows 0 while time remains. */
export function remainingText(ms: number): string {
  if (ms <= 0) return 'Ended';
  const mins = Math.ceil(ms / 60_000);
  if (ms < 60_000) return 'Less than a minute left';
  if (mins < 60) return `${mins} min left`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m === 0 ? `${h} h left` : `${h} h ${m} min left`;
}

const LABEL: Record<DisplayState, string> = {
  upcoming: 'Upcoming',
  active: 'Open now',
  uploading: 'Sending your photo',
  shared: 'Shared',
  missed: 'Missed',
  unavailable: 'Not available today',
};

const clock = (ms: number, tz: string): string => timeOfDay(ms, tz) ?? '';

function view(row: SectionRow, nowMs: number, tz: string): SectionView {
  const state = displayState(row, nowMs);
  const a = clock(row.startsAtMs, tz);
  const b = clock(row.endsAtMs, tz);
  return {
    section: row.section,
    sectionCount: row.sectionCount,
    startsAtMs: row.startsAtMs,
    endsAtMs: row.endsAtMs,
    window: a && b ? `${a} to ${b}` : '',
    state,
    label: LABEL[state],
    postId: row.postId,
    canAdd: state === 'active',
  };
}

export function buildCircleDay(rowsIn: readonly SectionRow[], nowMs: number, tz: string): CircleDay | null {
  const rows = [...rowsIn].sort((x, y) => x.section - y.section);
  const first = rows[0];
  if (!first) return null;
  const views = rows.map((r) => view(r, nowMs, tz));
  const real = views.filter((v) => v.state !== 'unavailable');
  const shared = real.filter((v) => v.state === 'shared').length;
  const progress = `${shared} of ${real.length} ${real.length === 1 ? 'moment' : 'moments'} shared`;
  const active = views.find((v) => v.state === 'active' || v.state === 'uploading') ?? null;
  const upcoming = real.filter((v) => v.state === 'upcoming').sort((x, y) => x.startsAtMs - y.startsAtMs);
  const next = upcoming[0] ?? null;
  const started = real.some((v) => v.startsAtMs <= nowMs);
  const quiet = !started && next ? `Moments open at ${clock(next.startsAtMs, tz)}` : null;
  const nextOpens = next && started ? `Next moment opens at ${clock(next.startsAtMs, tz)}` : null;
  const activeRemaining = active ? remainingText(active.endsAtMs - nowMs) : null;
  const headline = quiet ?? (active ? (active.state === 'uploading' ? 'Your photo is being sent' : `Moment ${active.section} is open: ${activeRemaining}`) : (nextOpens ?? "Today's moments have ended"));
  const compact = first.sectionCount >= 6;
  const isPast = (v: SectionView) => compact && v.endsAtMs <= nowMs && v.state !== 'uploading' && v.state !== 'active';
  const boundaries = rows.filter((r) => r.state !== 'unavailable').flatMap((r) => [r.startsAtMs, r.endsAtMs]).filter((t) => t > nowMs);
  return {
    circleId: first.circleId,
    localDate: first.localDate,
    sectionCount: first.sectionCount,
    rows: views.filter((v) => !isPast(v)),
    past: views.filter(isPast),
    active,
    activeRemaining,
    nextOpens,
    quiet,
    progress,
    shared,
    headline,
    refreshAtMs: boundaries.length ? Math.min(...boundaries) : null,
  };
}

/** Groups server rows by circle (keeping the given circle order) and builds each day. */
export function buildDays(rows: readonly SectionRow[], circleOrder: readonly string[], nowMs: number, tz: string): CircleDay[] {
  const out: CircleDay[] = [];
  for (const id of circleOrder) {
    const day = buildCircleDay(rows.filter((r) => r.circleId === id), nowMs, tz);
    if (day) out.push(day);
  }
  return out;
}

/** The earliest refresh instant across circles (null when there is nothing to wait for). */
export function nextRefreshAt(days: readonly CircleDay[]): number | null {
  const t = days.map((d) => d.refreshAtMs).filter((x): x is number => x !== null);
  return t.length ? Math.min(...t) : null;
}

/** The section view that is active for a circle right now, for destination rules. */
export function activeSection(rows: readonly SectionRow[], nowMs: number): SectionRow | null {
  return rows.find((r) => displayState(r, nowMs) === 'active' || displayState(r, nowMs) === 'uploading') ?? null;
}

/** "This moment closed at 10:30 AM. The next one opens at 3:00 PM." Parts that are unknown are left out. */
export function sectionClosedText(endedAtMs: number | null, nextStartsAtMs: number | null, nowMs: number, tz: string): string {
  const ended = endedAtMs === null ? '' : clock(endedAtMs, tz);
  const first = ended ? `This moment closed at ${ended}.` : 'This moment has closed.';
  const next = nextStartsAtMs !== null && nextStartsAtMs > nowMs ? clock(nextStartsAtMs, tz) : '';
  return next ? `${first} The next one opens at ${next}.` : first;
}

type MomentItem = { circleId: string; localDate: string; section: number | null; canReplace: boolean; canRemove: boolean };

const rowFor = (item: MomentItem, rows: readonly SectionRow[]): SectionRow | undefined =>
  rows.find((r) => r.circleId === item.circleId && r.localDate === item.localDate && r.section === item.section);

/** "Moment 2, 10:30 AM to 3:00 PM"; the window is only known for today's sections. Null for legacy whole-day photos. */
export function momentLabel(item: MomentItem, rows: readonly SectionRow[], tz: string): string | null {
  if (item.section === null) return null;
  const r = rowFor(item, rows);
  const a = r ? clock(r.startsAtMs, tz) : '';
  const b = r ? clock(r.endsAtMs, tz) : '';
  return a && b ? `Moment ${item.section}, ${a} to ${b}` : `Moment ${item.section}`;
}

export const MOMENT_ENDED_TEXT = 'This moment has ended; you can still delete it permanently.';
export const DELETE_NOTE = 'Deleting does not reopen a moment that has ended.';

/**
 * What can be done with one of my photos. The server's can_replace and can_remove are the authority; the device clock can
 * only take an action AWAY once the photo's own section has ended since the list was loaded.
 */
export function momentActions(item: MomentItem, rows: readonly SectionRow[], nowMs: number): { canReplace: boolean; canRemove: boolean; explanation: string | null } {
  const r = item.section === null ? undefined : rowFor(item, rows);
  const ended = r !== undefined && nowMs >= r.endsAtMs;
  const canReplace = item.canReplace && !ended;
  const canRemove = item.canRemove && !ended;
  const explanation = !canReplace && !canRemove ? (item.section === null ? 'The time to change this photo has passed; you can still delete it permanently.' : MOMENT_ENDED_TEXT) : null;
  return { canReplace, canRemove, explanation };
}
