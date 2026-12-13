// The platform injects SUPABASE_PUBLISHABLE_KEYS and SUPABASE_SECRET_KEYS as JSON objects keyed by key name. Only the key named
// "default" is used, and only if it has the expected new-format prefix. Anything else is "not configured": callers fail closed.
export function defaultApiKey(raw: string | undefined, prefix: 'sb_publishable_' | 'sb_secret_'): string | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const key = (parsed as Record<string, unknown>).default;
    return typeof key === 'string' && key.startsWith(prefix) ? key : null;
  } catch {
    return null;
  }
}
