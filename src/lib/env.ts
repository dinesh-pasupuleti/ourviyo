/**
 * Validated client configuration. Only the project URL and a PUBLIC client key may ever be in the app.
 * A service-role or secret key is refused outright (defense in depth: it would grant full database access).
 */
export type EnvResult = { ok: true; url: string; anonKey: string } | { ok: false; reason: string };

function jwtRole(key: string): string | null {
  const parts = key.split('.');
  if (parts.length !== 3) return null;
  try {
    const b64 = parts[1]!.replace(/-/g, '+').replace(/_/g, '/');
    const json = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
    const role = (JSON.parse(json) as { role?: unknown }).role;
    return typeof role === 'string' ? role : null;
  } catch {
    return null;
  }
}

export function readEnv(raw: { url?: string | undefined; key?: string | undefined }): EnvResult {
  const url = (raw.url ?? '').trim();
  const key = (raw.key ?? '').trim();
  if (!url || !key) return { ok: false, reason: 'Missing EXPO_PUBLIC_SUPABASE_URL or EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY (copy .env.example to .env.local).' };
  if (!/^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?\/?$/i.test(url)) return { ok: false, reason: 'EXPO_PUBLIC_SUPABASE_URL must be an https URL.' };
  if (/\s/.test(key) || key.length < 20) return { ok: false, reason: 'EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY does not look like a client key.' };
  if (key.startsWith('sb_secret_') || jwtRole(key) === 'service_role') {
    return { ok: false, reason: 'A secret or service-role key must never be used in the app. Use the publishable key.' };
  }
  return { ok: true, url: url.replace(/\/$/, ''), anonKey: key };
}

/** Expo inlines EXPO_PUBLIC_* only for literal `process.env.NAME` references. */
export function getEnv(): EnvResult {
  // the legacy name is read only until every .env.local and EAS environment carries the publishable key
  return readEnv({ url: process.env.EXPO_PUBLIC_SUPABASE_URL, key: process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY || process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY });
}
