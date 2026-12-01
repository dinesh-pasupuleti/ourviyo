const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "Tue 3 Dec" for a calendar date 'YYYY-MM-DD' (a date label, not an instant: no time zone conversion). */
export function formatShareDate(isoDate: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!m) return isoDate;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return `${DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}
export const photoLimitLabel = (n: number): string => `${n} photo${n === 1 ? '' : 's'} a day`;

/** One line describing the current limit and any scheduled change. */
export function describeLimits(current: number, pending: { photo_limit: number; effective_from_date: string } | null): string {
  if (!pending || pending.photo_limit === current) return `${photoLimitLabel(current)} per person`;
  return `${photoLimitLabel(current)} per person now; changes to ${photoLimitLabel(pending.photo_limit)} from ${formatShareDate(pending.effective_from_date)}`;
}
