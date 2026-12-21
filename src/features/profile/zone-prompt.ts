import { offsetMinutes, pickDetectedTimeZone } from './timezones.ts';

/**
 * Whether to offer a changed time zone. Pure: the screen reads the device zone, the saved zone and the remembered "keep" choice.
 * Nothing here changes a zone; only a tap on "Switch" does, through set_timezone, which keeps its own rules (24 hour cooldown,
 * frozen days, windows, reminders and reveal times are all decided by the backend and are untouched).
 */

/** Two zone names behave the same when their UTC offsets agree across the year (Asia/Kolkata and its old name Asia/Calcutta, say). */
export function sameClock(a: string, b: string, now: Date = new Date()): boolean {
  if (a === b) return true;
  const year = now.getUTCFullYear();
  for (const month of [0, 3, 6, 9]) {
    const at = new Date(Date.UTC(year, month, 15, 12));
    const x = offsetMinutes(a, at);
    const y = offsetMinutes(b, at);
    if (x === null || y === null) return false;
    if (x !== y) return false;
  }
  return true;
}

/** The remembered choice is the exact pair the member said to keep, so a different destination asks again but the same one does not nag. */
export const keepKey = (saved: string, device: string): string => `${saved}|${device}`;

/** The device zone to offer, or null when there is nothing to ask (same clock, unusable device zone, or the member already chose to keep this pair). */
export function zoneToOffer(deviceRaw: string | null | undefined, saved: string | null | undefined, kept: string | null, now: Date = new Date()): string | null {
  const device = pickDetectedTimeZone(deviceRaw);
  if (device === null || typeof saved !== 'string' || saved === '') return null;
  if (sameClock(device, saved, now)) return null;
  return kept === keepKey(saved, device) ? null : device;
}
