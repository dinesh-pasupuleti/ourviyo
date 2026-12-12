// Quiet hours are optional and off by default. Times are wall-clock "HH:MM" in 15-minute steps; the server evaluates them in the
// member's own zone for that day. Capture reminders inside the window are dropped (no backlog); highlights wait until it ends.
export const STEP_MINUTES = 15;
export const DEFAULT_QUIET = { start: '22:00', end: '07:00' } as const;

/** Accepts "HH:MM" or the database's "HH:MM:SS"; anything else is null. */
export function parseTime(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const m = /^(\d{2}):(\d{2})(?::00)?$/.exec(v);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  return h < 24 && min < 60 && min % STEP_MINUTES === 0 ? `${m[1]}:${m[2]}` : null;
}

export function stepTime(t: string, deltaSteps: number): string {
  const [h, m] = t.split(':').map(Number);
  const total = (((h * 60 + m + deltaSteps * STEP_MINUTES) % 1440) + 1440) % 1440;
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

export function formatTime(t: string): string {
  const [h, m] = t.split(':').map(Number);
  const suffix = h < 12 ? 'am' : 'pm';
  const hour = h % 12 === 0 ? 12 : h % 12;
  return `${hour}:${String(m).padStart(2, '0')} ${suffix}`;
}

export function windowLabel(start: string, end: string): string {
  return `${formatTime(start)} to ${formatTime(end)}`;
}

/** The server requires a real window (start differs from end). */
export function isValidWindow(start: string, end: string): boolean {
  return parseTime(start) !== null && parseTime(end) !== null && start !== end;
}
