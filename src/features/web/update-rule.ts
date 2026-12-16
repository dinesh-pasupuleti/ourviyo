/** When the iPhone web app may replace itself with a newer build (docs/PWA.md: never during an upload or a draft). */
export type UpdateFacts = { path: string; writesInFlight: number; photoWork: boolean; dialogOpen: boolean; editing: boolean; visible: boolean };

/** Screens that hold nothing a reload could lose. Everything else (adding a photo, forms, sign-in codes) waits. */
const SAFE_PATHS = new Set(['/', '/memories', '/settings']);

export function mayReload(f: UpdateFacts): boolean {
  return f.visible && SAFE_PATHS.has(f.path) && f.writesInFlight === 0 && !f.photoWork && !f.dialogOpen && !f.editing;
}

export function parseVersion(body: unknown): string | null {
  if (typeof body !== 'object' || body === null) return null;
  const v: unknown = Reflect.get(body, 'v');
  return typeof v === 'string' && /^[0-9a-z-]{8,64}$/.test(v) ? v : null;
}
