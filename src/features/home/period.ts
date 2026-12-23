/** The part of the day in the viewer's own time zone, and the words for it. Pure. */
export type Period = 'morning' | 'afternoon' | 'evening' | 'night';

export const periodFor = (hour: number): Period => (hour >= 5 && hour < 12 ? 'morning' : hour >= 12 && hour < 17 ? 'afternoon' : hour >= 17 && hour < 21 ? 'evening' : 'night');

/** The local hour (0-23) at an instant in an IANA zone; falls back to the device zone when the zone name is not known. */
export function hourIn(tz: string, ms: number): number {
  const read = (zone?: string) => Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', ...(zone ? { timeZone: zone } : {}) }).format(new Date(ms)));
  try {
    const h = read(tz);
    return Number.isFinite(h) ? h % 24 : read();
  } catch {
    return read();
  }
}

export const GREETING: Record<Period, string> = { morning: 'Good morning', afternoon: 'Good afternoon', evening: 'Good evening', night: 'Good night' };

/** One calm line under the greeting; the screen may replace it with something more specific to what is going on. */
export const TAGLINE: Record<Period, string> = {
  morning: 'Another day of little moments with friends.',
  afternoon: 'Keep an eye out for a moment worth sharing.',
  evening: 'Friends are capturing today’s moments.',
  night: 'A great day of memories together.',
};

export const greetingFor = (period: Period, name: string | null): string => `${GREETING[period]}${name ? `, ${name}` : ''}`;
