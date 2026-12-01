import { TIMEZONES } from './timezone-list.ts';

const VALID = new Set<string>(TIMEZONES);

export function isSupportedTimeZone(tz: string | null | undefined): tz is string {
  return typeof tz === 'string' && VALID.has(tz);
}

/**
 * Device zone to propose, or null when detection gave nothing usable (null, a non-IANA string such as "GMT+1",
 * or an unknown name). The caller then shows the manual picker with no preselection. The server revalidates.
 */
export function pickDetectedTimeZone(detected: string | null | undefined): string | null {
  return isSupportedTimeZone(detected) ? detected : null;
}

/** Case-insensitive search over zone names; spaces match underscores ("new york" finds America/New_York). */
export function searchTimeZones(query: string, limit = 50): string[] {
  const q = query.trim().toLowerCase().replace(/\s+/g, '_');
  const list = q === '' ? TIMEZONES : TIMEZONES.filter((z) => z.toLowerCase().includes(q));
  return list.slice(0, limit);
}

export function formatTimeZone(tz: string): string {
  return tz.replace(/_/g, ' ');
}

/** "UTC+5:30" for display; returns null when the runtime cannot format it (never throws). */
export function offsetLabel(tz: string, at: Date = new Date()): string | null {
  try {
    const part = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'shortOffset' }).formatToParts(at).find((p) => p.type === 'timeZoneName');
    return part ? part.value.replace('GMT', 'UTC') : null;
  } catch {
    return null;
  }
}
