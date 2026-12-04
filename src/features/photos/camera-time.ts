import type { CaptureTime } from './capture-time.ts';
import { freshServerOffsetMs } from './server-clock.ts';

/**
 * Capture-event time of a SYSTEM CAMERA shot (docs/PHASE4_PLAN.md 0.11). A shot belongs to the section it was taken in, so
 * the time is fixed when the camera returns and never again: not when circles are chosen, not when a request is sent.
 *
 * The camera's own EXIF time is used when it lies inside the camera session (opened - 2 min to returned + 2 min); otherwise
 * the moment the camera was OPENED, the earliest possible shot time, so a photo of an earlier section can never pass (a
 * photo shot just after a boundary in a camera opened before it may be refused). The result is corrected ONCE by the known
 * server-clock offset.
 *
 * NOT tamper-proof: the device clock, EXIF and the value sent to the server are all under the user's control. This is
 * best-effort eligibility, not proof of when a photo was taken.
 */
export const CAMERA_TOLERANCE_MS = 120_000;
const DAY_MS = 86_400_000;

export type CameraSession = { openedAtMs: number; returnedAtMs: number };

/** Minutes EAST of UTC that the device zone has at an instant. */
export type DeviceOffset = (atMs: number) => number;

export type CaptureClock = {
  /** Device time. */
  now(): number;
  /** A monotonic reading, used to notice the device clock changing while the camera is open. */
  mono?(): number;
  /** server time minus device time; null when it is unknown or stale (a shot is then not stamped from a guess). */
  serverOffsetMs(): number | null;
  deviceOffsetMinutes: DeviceOffset;
};

/** The device clock may disagree with the monotonic clock by at most this during one camera session (smaller jumps cannot move a shot by more than that). */
export const SESSION_MAX_DRIFT_MS = 5_000;

export const systemCaptureClock: CaptureClock = {
  now: () => Date.now(),
  mono: () => performance.now(),
  serverOffsetMs: freshServerOffsetMs,
  deviceOffsetMinutes: (atMs) => -new Date(atMs).getTimezoneOffset(),
};

/**
 * The instants EXIF can mean. With a recorded offset there is exactly one. Without one the wall clock is read in the device
 * zone as it was around that time: none inside a DST gap, two inside a DST fold (earliest first).
 */
export function exifInstants(exif: CaptureTime, deviceOffset: DeviceOffset): number[] {
  if (exif.kind === 'instant') return [Date.parse(exif.iso)];
  if (exif.kind !== 'local') return [];
  const wall = Date.parse(`${exif.local}Z`);
  if (!Number.isFinite(wall)) return [];
  const offsets = new Set([deviceOffset(wall - DAY_MS), deviceOffset(wall + DAY_MS)]);
  return [...offsets]
    .map((minutes) => ({ minutes, at: wall - minutes * 60_000 }))
    .filter((c) => deviceOffset(c.at) === c.minutes)
    .map((c) => c.at)
    .sort((a, b) => a - b);
}

/**
 * Picks the DEVICE-clock instant of a camera result. With a session: a consistent EXIF instant, else the opening time.
 * Without one (the app was killed, so neither bound is known): only an EXIF instant that is not in the future, else null.
 */
export function selectCameraInstant(exif: CaptureTime, session: CameraSession | null, deviceNowMs: number, deviceOffset: DeviceOffset): number | null {
  const from = session ? session.openedAtMs - CAMERA_TOLERANCE_MS : Number.NEGATIVE_INFINITY;
  const to = session ? session.returnedAtMs : deviceNowMs; // a shot cannot be taken after the camera returned
  const consistent = exifInstants(exif, deviceOffset).find((t) => t >= from && t <= to);
  return consistent ?? session?.openedAtMs ?? null;
}

/** An instant as the UTC wall clock with offset 0, in whole seconds (rounded DOWN: never later than the shot). */
export function utcCapture(atMs: number): CaptureTime {
  const iso = new Date(Math.floor(atMs / 1000) * 1000).toISOString();
  return { kind: 'instant', iso, local: iso.slice(0, 19), offsetMinutes: 0 };
}

/** The capture value stored on a camera photo: selected in device time, then moved onto the server clock, once. */
export function cameraCapture(exif: CaptureTime, session: CameraSession, clock: CaptureClock, serverOffsetMs: number): CaptureTime {
  const at = selectCameraInstant(exif, session, session.returnedAtMs, clock.deviceOffsetMinutes) ?? session.openedAtMs;
  return utcCapture(at + serverOffsetMs);
}
