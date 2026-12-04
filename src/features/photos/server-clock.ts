/**
 * Display time derived from the SERVER clock: server_now (returned with each row) plus the device time elapsed since that
 * answer arrived. A device clock that is simply wrong (fast or slow) therefore has no effect; only elapsed time is taken from
 * the device. Without a server_now (no row) the device clock is the fallback. The server stays authoritative at begin and
 * commit; this only words and times the screen.
 */
export type ClockAnchor = { serverNowMs?: number | null; fetchedAtMs?: number };

const offset = (a: ClockAnchor | undefined): number =>
  a && typeof a.serverNowMs === 'number' && typeof a.fetchedAtMs === 'number' ? a.serverNowMs - a.fetchedAtMs : 0;

/** The server's "now" for this row, given the device time now. */
export function serverNow(anchor: ClockAnchor | undefined, deviceNowMs: number): number {
  return deviceNowMs + offset(anchor);
}

/** The device time at which a server instant will be reached (for timers). */
export function deviceInstant(anchor: ClockAnchor | undefined, serverInstantMs: number): number {
  return serverInstantMs - offset(anchor);
}

/**
 * The offset of the most recent server answer, for stamping a camera shot (camera-time.ts). A bare number: nothing about
 * the user is kept. 0 until any answer carried server_now.
 */
let latestOffsetMs = 0;

export function rememberServerClock(anchor: ClockAnchor | undefined): void {
  if (anchor && typeof anchor.serverNowMs === 'number' && typeof anchor.fetchedAtMs === 'number') latestOffsetMs = offset(anchor);
}

export const latestServerOffsetMs = (): number => latestOffsetMs;
