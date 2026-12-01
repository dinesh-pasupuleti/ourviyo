export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

/** Pragmatic check (the server is the authority): one @, a dotted domain, no spaces, at most 254 characters. */
export function isValidEmail(raw: string): boolean {
  const e = normalizeEmail(raw);
  return e.length <= 254 && /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(e);
}

/** a***@mail.com (never show the full address back on screen sharing). */
export function maskEmail(raw: string): string {
  const e = normalizeEmail(raw);
  const at = e.indexOf('@');
  return at < 1 ? e : `${e[0]}***${e.slice(at)}`;
}
