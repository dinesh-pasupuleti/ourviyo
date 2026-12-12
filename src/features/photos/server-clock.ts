/**
 * Display time derived from the SERVER clock: server_now (returned with each row) plus the device time elapsed since that
 * answer arrived. A device clock that is simply wrong (fast or slow) therefore has no effect; only elapsed time is taken from
 * the device. Without a server_now (no row) the device clock is the fallback. The server stays authoritative at begin and
 * commit; this only words and times the screen.
 */
export type ClockAnchor = { serverNowMs?: number | null; fetchedAtMs?: number; /** false for a slow answer: fine for display, never used to stamp a camera shot */ precise?: boolean };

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
 * The offset of the most recent server answer, for stamping a camera shot (camera-time.ts). Only numbers are kept: nothing
 * about the user. A stamp may use it only while it is FRESH: learned recently, and the device clock has not jumped since
 * (the wall clock and the monotonic clock must still agree). Otherwise it is unknown (null), never silently 0: a fast
 * device clock could otherwise move a shot into the next section.
 */
export const CLOCK_MAX_AGE_MS = 600_000;
export const CLOCK_MAX_DRIFT_MS = 5_000;

export type Ticks = { wall(): number; mono(): number };
const systemTicks: Ticks = { wall: () => Date.now(), mono: () => performance.now() };

let anchored: { offsetMs: number; wallMs: number; monoMs: number } | null = null;

export function rememberServerClock(anchor: ClockAnchor | undefined, ticks: Ticks = systemTicks): void {
  if (anchor && anchor.precise !== false && typeof anchor.serverNowMs === 'number' && typeof anchor.fetchedAtMs === 'number') {
    anchored = { offsetMs: offset(anchor), wallMs: ticks.wall(), monoMs: ticks.mono() };
  }
}

/** server time minus device time, or null when unknown, too old, or the device clock changed since it was learned. */
export function freshServerOffsetMs(ticks: Ticks = systemTicks): number | null {
  if (!anchored) return null;
  const mono = ticks.mono() - anchored.monoMs;
  const wall = ticks.wall() - anchored.wallMs;
  if (mono < 0 || mono > CLOCK_MAX_AGE_MS || Math.abs(wall - mono) > CLOCK_MAX_DRIFT_MS) return null;
  return anchored.offsetMs;
}

/** Test and sign-out helper. */
export function forgetServerClock(): void {
  anchored = null;
}
