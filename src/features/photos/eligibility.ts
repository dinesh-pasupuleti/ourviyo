import { offsetMinutes } from '../profile/timezones.ts';
import { instantInWindow, type CaptureTime } from './capture-time.ts';
import { SECTION_ENDED_MESSAGE } from './submission-errors.ts';

/**
 * ADVISORY explanations only. The server (begin_submission) is authoritative for every eligibility rule; nothing here
 * decides whether a photo is accepted. These helpers only explain what is likely to happen, in plain language, using
 * server-provided window times (opens_at / closes_at from get_submission_options), never the device clock as authority.
 */
export type Advice = { level: 'ok' | 'info' | 'blocked'; text: string; offerCamera: boolean };
export type Window = { opensAtMs: number; closesAtMs: number };

const CAMERA_HINT = 'Take a new photo with the camera instead.';

export function explainLibraryPhoto(capture: CaptureTime, window: Window | null, nowMs: number): Advice {
  switch (capture.kind) {
    case 'instant': {
      if (!window) return { level: 'info', text: 'We will check when this photo was taken when you send it.', offerCamera: false };
      const r = instantInWindow(capture.iso, window.opensAtMs, window.closesAtMs, nowMs);
      if (r === 'ok') return { level: 'ok', text: 'This photo was taken within the time allowed for this circle.', offerCamera: false };
      if (r === 'future') return { level: 'blocked', text: "This photo's time is in the future. Check your phone's date and time, or take a new photo with the camera.", offerCamera: true };
      if (r === 'too_old') return { level: 'blocked', text: `This photo was taken before today's window for this circle. Only photos taken today can be added from your library. ${CAMERA_HINT}`, offerCamera: true };
      return { level: 'blocked', text: `This photo was taken after the deadline for this circle. ${CAMERA_HINT}`, offerCamera: true };
    }
    case 'local':
      return { level: 'info', text: 'We will check when this photo was taken when you send it.', offerCamera: false };
    case 'missing':
      return { level: 'blocked', text: `This photo has no capture time, so we can't tell if it was taken today. ${CAMERA_HINT}`, offerCamera: true };
    case 'invalid':
      return { level: 'blocked', text: `We couldn't read when this photo was taken. ${CAMERA_HINT}`, offerCamera: true };
  }
}

/**
 * Gallery photo against ONE circle's ACTIVE section (strict sections). Exact instants are checked here for explanation only;
 * a local time without an offset is left to the server; the camera is always offered as the alternative when blocked.
 */
export function explainForSection(capture: CaptureTime, section: Window, nowMs: number, tz: string): Advice {
  if (capture.kind === 'instant') {
    const r = instantInWindow(capture.iso, section.opensAtMs, section.closesAtMs, nowMs);
    if (r === 'ok') return { level: 'ok', text: 'This photo was taken during the current moment.', offerCamera: false };
    if (r === 'future') return { level: 'blocked', text: "This photo's time is in the future. Check your phone's date and time, or take a new photo with the camera.", offerCamera: true };
    const start = timeOfDay(section.opensAtMs, tz);
    if (r === 'too_old') return { level: 'blocked', text: `This photo was taken before the current moment began${start ? ` (${start})` : ''}. ${CAMERA_HINT}`, offerCamera: true };
    return { level: 'blocked', text: `This photo was taken after the current moment ended. ${CAMERA_HINT}`, offerCamera: true };
  }
  return explainLibraryPhoto(capture, section, nowMs);
}

const SECTION_ENDED: Advice = { level: 'blocked', text: SECTION_ENDED_MESSAGE, offerCamera: true };

/**
 * Camera shot against ONE circle's ACTIVE section: the instant fixed at capture (server clock) must lie inside it. A shot
 * from an earlier section never counts for a later one, whenever the circle is chosen.
 */
export function explainCameraForSection(capture: CaptureTime, section: Window, nowMs: number): Advice {
  if (capture.kind !== 'instant') return SECTION_ENDED; // a camera photo always carries an instant; fail closed
  const r = instantInWindow(capture.iso, section.opensAtMs, section.closesAtMs, nowMs);
  if (r === 'ok') return { level: 'ok', text: 'This photo was taken during the current moment.', offerCamera: false };
  if (r === 'future') return { level: 'blocked', text: "This photo's time is in the future. Check your phone's date and time, or take a new photo with the camera.", offerCamera: true };
  return SECTION_ENDED;
}

/** "3 of 4 left", "Last one left", "No photos left today". `used` counts the photos already sent in that circle today. */
export function quotaText(limit: number, used: number): string {
  const left = Math.max(0, limit - used);
  if (left === 0) return 'No photos left today';
  if (left === 1 && limit === 1) return '1 photo left today';
  return `${left} of ${limit} left`;
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;

/** Wall clock in a zone as UTC-fields of a shifted instant (DST-aware via the existing offset helper; no shortOffset). */
export function wall(ms: number, tz: string): Date | null {
  const off = offsetMinutes(tz, new Date(ms));
  return off === null ? null : new Date(ms + off * 60_000);
}
const dayNumber = (d: Date): number => Math.floor(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) / 86_400_000);

export function formatClock(d: Date): string {
  const h = d.getUTCHours();
  const m = d.getUTCMinutes();
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

/** "8:00 AM tomorrow", "8:00 AM today", "8:00 AM Friday" in the viewer's zone; null when the zone cannot be resolved. */
export function deadlineClock(closesAtMs: number, nowMs: number, tz: string): string | null {
  const at = wall(closesAtMs, tz);
  const now = wall(nowMs, tz);
  if (!at || !now) return null;
  const diff = dayNumber(at) - dayNumber(now);
  const day = diff === 0 ? 'today' : diff === 1 ? 'tomorrow' : diff > 1 && diff < 7 ? WEEKDAYS[at.getUTCDay()] : `${WEEKDAYS[at.getUTCDay()]} ${at.getUTCMonth() + 1}/${at.getUTCDate()}`;
  return `${formatClock(at)} ${day}`;
}

export function deadlineText(closesAtMs: number, nowMs: number, tz: string): string {
  if (closesAtMs <= nowMs) return 'The deadline has passed';
  const c = deadlineClock(closesAtMs, nowMs, tz);
  return c ? `Photos can be added until ${c}` : 'Photos can be added until the deadline';
}

/** "45 minutes left", "2 hours 5 minutes left", "Less than a minute left". Advisory countdown only. */
export function timeLeftText(closesAtMs: number, nowMs: number): string {
  const mins = Math.floor((closesAtMs - nowMs) / 60_000);
  if (closesAtMs <= nowMs) return 'The deadline has passed';
  if (mins < 1) return 'Less than a minute left';
  if (mins < 60) return `${mins} ${mins === 1 ? 'minute' : 'minutes'} left`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  const hours = `${h} ${h === 1 ? 'hour' : 'hours'}`;
  return m === 0 ? `${hours} left` : `${hours} ${m} ${m === 1 ? 'minute' : 'minutes'} left`;
}

/** "9:41 AM" in the viewer's zone, or null when the zone cannot be resolved. */
export function timeOfDay(ms: number, tz: string): string | null {
  const w = wall(ms, tz);
  return w ? formatClock(w) : null;
}

/** "2026-12-01" for an instant in the viewer's zone, or null when the zone cannot be resolved. */
export function localDateIn(ms: number, tz: string): string | null {
  const w = wall(ms, tz);
  return w ? `${w.getUTCFullYear()}-${String(w.getUTCMonth() + 1).padStart(2, '0')}-${String(w.getUTCDate()).padStart(2, '0')}` : null;
}
