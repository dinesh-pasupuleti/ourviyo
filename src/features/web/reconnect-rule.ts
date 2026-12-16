/** What the iPhone web app does when the phone says the connection is back. */
import { mayReload, type UpdateFacts } from './update-rule.ts';

export type ReconnectFacts = Omit<UpdateFacts, 'writesInFlight'> & { sessionExpired: boolean };
/** `refresh`: every screen reloads its data, as on returning to the app. `reload`: the page is replaced. */
export type ReconnectAction = 'ignore' | 'refresh' | 'reload';

export function onReconnect(f: ReconnectFacts): ReconnectAction {
  if (!f.visible) return 'ignore';
  // supabase-js remembers a failed token refresh for a minute and sends requests without the session meanwhile (a launch
  // that failed offline even shows the signed-out screen). Only a fresh page retries at once.
  if (f.sessionExpired && mayReload({ ...f, writesInFlight: 0 })) return 'reload';
  return 'refresh';
}

/** True only for a readable stored session whose access token has run out. No session is not an expired one. */
export function storedSessionExpired(raw: string | null, nowMs: number): boolean {
  if (raw === null) return false;
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value !== 'object' || value === null) return false;
    const exp: unknown = Reflect.get(value, 'expires_at');
    return typeof exp === 'number' && exp * 1000 <= nowMs;
  } catch {
    return false;
  }
}
