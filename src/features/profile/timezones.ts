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

/**
 * UTC offset in minutes for a zone at an instant (DST-aware; fractional offsets like +5:30 and +12:45 work), computed
 * by formatting the instant in the zone and comparing it with UTC. It does not depend on the "shortOffset" name
 * format, which Hermes does not return reliably. Returns null if the runtime cannot format the zone.
 */
export function offsetMinutes(tz: string, at: Date = new Date()): number | null {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
    }).formatToParts(at);
    const v = (t: string) => Number(parts.find((p) => p.type === t)?.value);
    const hour = v('hour') === 24 ? 0 : v('hour');
    const asUtc = Date.UTC(v('year'), v('month') - 1, v('day'), hour, v('minute'), v('second'));
    if (!Number.isFinite(asUtc)) return null;
    return Math.round((asUtc - Math.floor(at.getTime() / 1000) * 1000) / 60000);
  } catch {
    return null;
  }
}

/** "UTC+5:30", "UTC-4", "UTC" (zero), never fakes an offset. */
export function formatOffset(mins: number): string {
  if (mins === 0) return 'UTC';
  const sign = mins < 0 ? '-' : '+';
  const abs = Math.abs(mins);
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  return `UTC${sign}${h}${m ? `:${String(m).padStart(2, '0')}` : ''}`;
}

export function offsetLabel(tz: string, at: Date = new Date()): string | null {
  const m = offsetMinutes(tz, at);
  return m === null ? null : formatOffset(m);
}

/** City-level name: "Asia/Kolkata" -> "Kolkata", "America/Argentina/Buenos_Aires" -> "Buenos Aires". */
export function friendlyZoneName(tz: string): string {
  if (tz === 'UTC') return 'UTC';
  const last = tz.split('/').pop() ?? tz;
  return last.replace(/_/g, ' ');
}

/** Two-line summary for display: a friendly name and "UTC+5:30 · Asia/Kolkata". */
export function zoneSummary(tz: string, at: Date = new Date()): { title: string; subtitle: string } {
  const off = offsetLabel(tz, at);
  return { title: friendlyZoneName(tz), subtitle: [off, tz === 'UTC' ? null : formatTimeZone(tz)].filter(Boolean).join(' · ') };
}
