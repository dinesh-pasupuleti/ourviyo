/**
 * Turnstile is the only third-party script of the web app, and a script stays in a page until the page goes. So a signed-in
 * session is moved to a fresh page as soon as the challenge is no longer needed. Returns where to load, or null to stay.
 */
export type ChallengePage = { scriptLoaded: boolean; signedIn: boolean; challengeOpen: boolean; path: string };

/** Account deletion asks for a challenge while signed in and continues by itself after the code: it is never interrupted. */
const HOLD = new Set(['/delete-account', '/deleting']);
const SIGNED_OUT_ONLY = new Set(['/email', '/verify']);

export function freshPageTarget(p: ChallengePage): string | null {
  if (!p.scriptLoaded || !p.signedIn || p.challengeOpen || HOLD.has(p.path)) return null;
  return SIGNED_OUT_ONLY.has(p.path) ? '/' : p.path;
}
