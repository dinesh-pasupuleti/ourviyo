// Capture-time construction for the owner-run suites. The server reads a ZONE-LESS local time in the circle's frozen zone,
// so a zone-less value must be the WALL CLOCK OF THAT ZONE. (A UTC wall clock is only right together with offset 0; sending
// it zone-less is correct only for a UTC user, which is how the 2026-12-04 owner run found two broken fixtures.)
// Nothing here depends on the machine's own time zone.

/** Offset of `tz` at an instant, in milliseconds (positive east of UTC). */
export function zoneOffsetMs(tz, atMs) {
  const f = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const p = Object.fromEntries(f.formatToParts(new Date(atMs)).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(atMs / 1000) * 1000;
}

/** 'YYYY-MM-DDTHH:MM:SS' of the UTC wall clock. Only correct when sent WITH offset 0. */
export const utcWallClock = (ms) => new Date(ms).toISOString().slice(0, 19);

/** The zone-less local time of an instant in `tz` (what a library photo without a recorded offset means there). */
export const zoneLessLocal = (ms, tz) => utcWallClock(ms + zoneOffsetMs(tz, ms));

/** A local time with an explicit offset in minutes; the instant is unambiguous whatever the zone. */
export const withOffset = (ms, offsetMinutes) => ({ local: utcWallClock(ms + offsetMinutes * 60_000), offset: offsetMinutes });

/** The instant (whole seconds) a zone-less local time means in `tz` (for fixtures and tests; DST-free zones or instants). */
export function resolveZoneLess(local, tz) {
  const wall = Date.parse(`${local}Z`);
  const guess = wall - zoneOffsetMs(tz, wall);
  return wall - zoneOffsetMs(tz, guess);
}
