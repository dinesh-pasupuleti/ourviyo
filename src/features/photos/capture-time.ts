/**
 * Reads the ORIGINAL capture time from picker EXIF. It never substitutes another time (file date, selection time, upload
 * time, DateTimeDigitized) and never guesses a time zone. The server is the authority on eligibility; this only turns EXIF
 * into either an exact instant (wall clock plus a real offset) or an offset-less local wall clock for the server to resolve
 * in the circle's frozen zone, or an explicit "missing" / "invalid".
 */
export type CaptureTime =
  | { kind: 'instant'; iso: string; local: string; offsetMinutes: number }
  | { kind: 'local'; local: string }
  | { kind: 'missing' }
  | { kind: 'invalid'; reason: string };

const DT = /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})$/;
const OFFSET = /^([+-])(\d{2}):(\d{2})$/;

function pick(exif: Record<string, unknown>, key: string): unknown {
  if (key in exif) return exif[key];
  for (const nested of ['{Exif}', 'Exif']) {
    const inner = exif[nested];
    if (inner && typeof inner === 'object' && key in (inner as Record<string, unknown>)) return (inner as Record<string, unknown>)[key];
  }
  return undefined;
}

export function parseExifCaptureTime(exif: Record<string, unknown> | null | undefined): CaptureTime {
  if (!exif) return { kind: 'missing' };
  const raw = pick(exif, 'DateTimeOriginal');
  if (raw === undefined || raw === null || raw === '') return { kind: 'missing' };
  if (typeof raw !== 'string') return { kind: 'invalid', reason: 'capture time is not text' };
  const m = DT.exec(raw.trim());
  if (!m) return { kind: 'invalid', reason: 'capture time has an unexpected format' };
  const [y, mo, d, h, mi, s] = m.slice(1).map(Number);
  const wall = Date.UTC(y, mo - 1, d, h, mi, s);
  const back = new Date(wall);
  if (y < 2000 || back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d || back.getUTCHours() !== h || back.getUTCMinutes() !== mi) {
    return { kind: 'invalid', reason: 'capture time is not a real date' };
  }
  const local = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}`;
  const off = pick(exif, 'OffsetTimeOriginal');
  if (off === undefined || off === null || off === '') return { kind: 'local', local };
  if (typeof off !== 'string') return { kind: 'invalid', reason: 'capture time offset is not text' };
  const o = OFFSET.exec(off.trim());
  if (!o) return { kind: 'invalid', reason: 'capture time offset has an unexpected format' };
  const minutes = Number(o[2]) * 60 + Number(o[3]);
  if (Number(o[3]) > 59 || minutes > 14 * 60) return { kind: 'invalid', reason: 'capture time offset is out of range' };
  if (minutes % 15 !== 0) return { kind: 'invalid', reason: 'capture time offset is not a multiple of 15 minutes' };
  const offsetMinutes = o[1] === '-' ? -minutes : minutes;
  const utc = wall - offsetMinutes * 60_000;
  return { kind: 'instant', iso: new Date(utc).toISOString(), local, offsetMinutes };
}

/** Client-side pre-check for an exact instant only (the server repeats it authoritatively). */
export function instantInWindow(iso: string, opensAtMs: number, closesAtMs: number, nowMs: number, skewMs = 120_000): 'ok' | 'too_old' | 'future' | 'after_window' {
  const t = Date.parse(iso);
  if (t > nowMs + skewMs) return 'future';
  if (t < opensAtMs) return 'too_old';
  if (t >= closesAtMs) return 'after_window';
  return 'ok';
}
