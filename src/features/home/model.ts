const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export type Participant = { userId: string; name: string; posted: boolean; me: boolean };
export type Participation = { circleId: string; localDate: string; people: Participant[] };

/** Who of the circle has shared on a day (never what). Anything malformed is refused whole. */
export function parseParticipation(raw: unknown): Participation | null {
  if (!isRecord(raw) || typeof raw.circle_id !== 'string' || !UUID.test(raw.circle_id) || typeof raw.local_date !== 'string' || !DATE.test(raw.local_date) || !Array.isArray(raw.members)) return null;
  const people: Participant[] = [];
  for (const m of raw.members.slice(0, 25)) {
    if (!isRecord(m) || typeof m.user_id !== 'string' || !UUID.test(m.user_id) || typeof m.posted !== 'boolean') return null;
    people.push({ userId: m.user_id, name: typeof m.display_name === 'string' && m.display_name ? m.display_name.slice(0, 60) : 'A friend', posted: m.posted, me: m.me === true });
  }
  if (new Set(people.map((p) => p.userId)).size !== people.length) return null;
  return { circleId: raw.circle_id, localDate: raw.local_date, people };
}

export type CircleStat = { circleId: string; circleName: string; photoTotal: number; createdOn: string };
export function parseMilestoneRows(raw: unknown): CircleStat[] {
  if (!Array.isArray(raw)) return [];
  const out: CircleStat[] = [];
  for (const r of raw) {
    if (!isRecord(r) || typeof r.circle_id !== 'string' || !UUID.test(r.circle_id) || typeof r.circle_name !== 'string') continue;
    const total = r.photo_total;
    if (typeof total !== 'number' || !Number.isInteger(total) || total < 0 || typeof r.created_on !== 'string' || !DATE.test(r.created_on)) continue;
    out.push({ circleId: r.circle_id, circleName: r.circle_name.slice(0, 80), photoTotal: total, createdOn: r.created_on });
  }
  return out;
}

/** "5 of 7 posted today": the count and the plain-words line. */
export function participationLine(p: readonly Participant[]): { posted: number; total: number; text: string } {
  const posted = p.filter((x) => x.posted).length;
  const total = p.length;
  const text = total <= 1 ? (posted ? 'You posted today. Invite a friend to share the day.' : 'Invite a friend to share the day with you.')
    : posted === 0 ? `Nobody has posted yet today (${total} in this circle).` : `${posted} of ${total} posted today.`;
  return { posted, total, text };
}
