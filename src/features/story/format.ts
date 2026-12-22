/** Display helpers for story dates and contributor lists. Pure (Intl only): unit-tested. */

/** "Thursday 10 December" for a calendar date label (the story date is a label, not an instant: formatted in UTC). */
export function storyDateLabel(localDate: string, opts: { weekday?: boolean; year?: boolean } = {}): string {
  const [y, m, d] = localDate.split('-').map(Number);
  if (!y || !m || !d) return localDate;
  const date = new Date(Date.UTC(y, m - 1, d));
  return new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', weekday: opts.weekday === false ? undefined : 'long', day: 'numeric', month: 'long', year: opts.year ? 'numeric' : undefined }).format(date).replace(',', '');
}

/** "December 2026" for a month row (`YYYY-MM-01`). */
export function monthLabel(month: string): string {
  const [y, m] = month.split('-').map(Number);
  if (!y || !m) return month;
  return new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', month: 'long', year: 'numeric' }).format(new Date(Date.UTC(y, m - 1, 1)));
}

/** "Asha", "Asha and Ben", "Asha, Ben and 2 others". */
export function namesLine(names: readonly string[], max = 2): string {
  const unique = [...new Set(names.filter((n) => n.length > 0))];
  if (unique.length === 0) return '';
  if (unique.length === 1) return unique[0];
  if (unique.length <= max + 1 && unique.length <= 3) return `${unique.slice(0, -1).join(', ')} and ${unique[unique.length - 1]}`;
  const rest = unique.length - max;
  return `${unique.slice(0, max).join(', ')} and ${rest} other${rest === 1 ? '' : 's'}`;
}

/** "Yesterday in Family" when the story date is the day before the viewer's local today, else "Thursday in Family". */
export function highlightTitle(localDate: string, circleName: string, todayLocal: string): string {
  const day = (s: string) => Date.UTC(Number(s.slice(0, 4)), Number(s.slice(5, 7)) - 1, Number(s.slice(8, 10)));
  const diff = Math.round((day(todayLocal) - day(localDate)) / 86_400_000);
  const when = diff === 1 ? 'Yesterday' : diff === 0 ? 'Today' : storyDateLabel(localDate).split(' ')[0];
  return `${when} in ${circleName}`;
}

/** "Arrives at 7:30 PM" (or "tomorrow at ...") for the circle's ONE shared reveal instant, shown in the viewer's own time zone. */
export function arrivesLabel(revealAtMs: number, nowMs: number, timeZone: string): string {
  const time = new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: '2-digit' }).format(new Date(revealAtMs));
  const dayOf = (ms: number) => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
  return dayOf(revealAtMs) === dayOf(nowMs) ? `Arrives at ${time}` : `Arrives tomorrow at ${time}`;
}
