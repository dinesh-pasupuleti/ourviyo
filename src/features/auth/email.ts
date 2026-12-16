export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

/** Pragmatic check (the server is the authority): one @, a dotted domain, no spaces, at most 254 characters. */
export function isValidEmail(raw: string): boolean {
  const e = normalizeEmail(raw);
  return e.length <= 254 && /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(e);
}

/** The app-store review sample account (scripts/ops/demo.py). Not a secret: `.invalid` can never be a real mailbox. */
const REVIEWER_EMAIL = 'review@demo.example.invalid';

/**
 * Whether the sign-in screen asks for a password instead of sending a code. Display only: who may actually get a password
 * session is decided by the database (supabase/migrations/20261215090000_release_controls.sql).
 */
export function usesPasswordSignIn(raw: string): boolean {
  return normalizeEmail(raw) === REVIEWER_EMAIL;
}

/** a***@mail.com (never show the full address back on screen sharing). */
export function maskEmail(raw: string): string {
  const e = normalizeEmail(raw);
  const at = e.indexOf('@');
  return at < 1 ? e : `${e[0]}***${e.slice(at)}`;
}
