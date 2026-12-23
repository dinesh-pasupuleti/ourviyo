// What to do with a tapped notification, as a pure decision (the bridge only performs it). A launch tap arrives while the session is still being
// restored: it must WAIT, not be thrown away; once the account is known it is checked against this account's tag; for nobody it is discarded.
import { parseNotificationData, routeForNotification, type ParsedNotification } from './payload.ts';

export type AuthStatus = 'initializing' | 'signedOut' | 'signedIn';
export type TapDecision =
  | { action: 'wait' }                                                  // session not restored yet: keep the response
  | { action: 'discard' }                                               // nobody is signed in: drop it
  | { action: 'need_tag' }                                              // signed in, this account's tag is not known yet
  | { action: 'ignore'; reason: Extract<ParsedNotification, { ok: false }>['reason'] }   // malformed or another account's
  | { action: 'open'; target: ReturnType<typeof routeForNotification>; now: boolean };   // now: the app group is mounted; otherwise open it once it is

/** `nonce` makes a repeated tap on the same notification a new address, so an already-open photo reacts to it again. */
export function decideTap(auth: AuthStatus, ownTag: string | null, data: unknown, route: string, nonce?: string): TapDecision {
  if (auth === 'initializing') return { action: 'wait' };
  if (auth === 'signedOut') return { action: 'discard' };
  const parsed = parseNotificationData(data, ownTag);
  if (!parsed.ok) return parsed.reason === 'unverified' ? { action: 'need_tag' } : { action: 'ignore', reason: parsed.reason };
  const target = routeForNotification(parsed);
  return { action: 'open', target: nonce && target.includes('?comment=') ? (`${target}&n=${nonce}` as typeof target) : target, now: route === 'app' };
}

/** Remembers the last few notification ids so one tap never navigates twice (a launch response can be reported more than once). */
export function createSeen(limit = 20): (id: string) => boolean {
  const ids: string[] = [];
  return (id) => {
    if (ids.includes(id)) return true;
    ids.push(id);
    if (ids.length > limit) ids.shift();
    return false;
  };
}
