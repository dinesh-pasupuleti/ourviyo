const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const UPLOAD = /^[0-9a-f-]{36}\/[0-9a-f-]{36}\.webp$/;
export const BUILTIN_COUNT = 20;

export type AvatarValue = { kind: 'initials' } | { kind: 'builtin'; id: number } | { kind: 'upload'; path: string };

/** What a profile's avatar_path means. Anything unexpected is treated as "no picture" (initials), never rendered. */
export function parseAvatarPath(raw: unknown): AvatarValue {
  if (typeof raw !== 'string') return { kind: 'initials' };
  const b = /^builtin:(\d{1,2})$/.exec(raw);
  if (b) {
    const id = Number(b[1]);
    return id >= 1 && id <= BUILTIN_COUNT ? { kind: 'builtin', id } : { kind: 'initials' };
  }
  return UPLOAD.test(raw) ? { kind: 'upload', path: raw } : { kind: 'initials' };
}

export const isUserId = (v: string): boolean => UUID.test(v);

export function parseAvatarRows(raw: unknown): Map<string, AvatarValue> {
  const out = new Map<string, AvatarValue>();
  if (!Array.isArray(raw)) return out;
  for (const r of raw) {
    if (typeof r !== 'object' || r === null) continue;
    const id: unknown = Reflect.get(r, 'user_id');
    if (typeof id === 'string' && UUID.test(id)) out.set(id, parseAvatarPath(Reflect.get(r, 'avatar_path')));
  }
  return out;
}

export function parseUrlMap(raw: unknown): Map<string, string> {
  const out = new Map<string, string>();
  if (typeof raw !== 'object' || raw === null) return out;
  const urls: unknown = Reflect.get(raw, 'urls');
  if (typeof urls !== 'object' || urls === null) return out;
  for (const [k, v] of Object.entries(urls)) if (UUID.test(k) && typeof v === 'string' && v.startsWith('https://')) out.set(k, v);
  return out;
}

/** The part of the image shown in the round preview, and the matching square in the SOURCE image's pixels. Pure. */
export type CropView = { zoom: number; dx: number; dy: number };
export type CropRect = { x: number; y: number; size: number };
export const MAX_ZOOM = 4;

export function clampView(w: number, h: number, view: number, v: CropView): CropView {
  const zoom = Math.min(MAX_ZOOM, Math.max(1, v.zoom));
  const scale = (view / Math.min(w, h)) * zoom;
  const maxX = Math.max(0, (w * scale - view) / 2);
  const maxY = Math.max(0, (h * scale - view) / 2);
  return { zoom, dx: Math.min(maxX, Math.max(-maxX, v.dx)), dy: Math.min(maxY, Math.max(-maxY, v.dy)) };
}

export function cropRect(w: number, h: number, view: number, v: CropView): CropRect {
  const c = clampView(w, h, view, v);
  const scale = (view / Math.min(w, h)) * c.zoom;
  const size = Math.min(Math.min(w, h), view / scale);
  const x = (w * scale / 2 - view / 2 - c.dx) / scale;
  const y = (h * scale / 2 - view / 2 - c.dy) / scale;
  return { x: Math.min(w - size, Math.max(0, x)), y: Math.min(h - size, Math.max(0, y)), size };
}
