/**
 * In-memory cache of short-lived signed image URLs. Never persisted, never logged. Each URL is valid 300 s; an entry is
 * treated as stale 30 s before its expiry (REFRESH_MARGIN_MS). Requests are batched (at most 50 ids), de-duplicated while
 * in flight, and `clear()` (sign-out, account deletion, session end) drops every entry and discards answers that were
 * still in flight.
 */
export type Variant = 'display' | 'thumb';
export type SignedBatch = { urls: Record<string, string>; ttlMs: number };
export type FetchResult = { ok: true; value: SignedBatch } | { ok: false; retryAfterMs: number };
export type UrlCacheDeps = { fetchUrls(postIds: string[], variant: Variant): Promise<FetchResult>; now(): number };

export const REFRESH_MARGIN_MS = 30_000;
export const MAX_BATCH = 50;

export type UrlCache = {
  /** The URL if it is still fresh, otherwise null. */
  get(postId: string, variant: Variant): string | null;
  /** The most recent URL even when it is stale (so an image already on screen is not unmounted before its refresh arrives); null after clear(). */
  last(postId: string, variant: Variant): string | null;
  /** Ensures fresh URLs for these posts (fetching only what is missing or stale). */
  ensure(postIds: readonly string[], variant: Variant): Promise<void>;
  /** Earliest time (ms) at which one of these entries becomes stale, or null if none is cached. */
  nextRefreshAt(postIds: readonly string[], variant: Variant): number | null;
  /** Earliest time (ms) at which a photo that has NO usable URL (a failed or refused request) may be asked for again, or null if none is waiting. */
  nextRetryAt(postIds: readonly string[], variant: Variant): number | null;
  /** Forgets these photos' URLs and any wait, so the next ensure() asks again at once (a person pressed Retry). */
  invalidate(postIds: readonly string[], variant: Variant): void;
  clear(): void;
  subscribe(listener: () => void): () => void;
  size(): number;
  /** Increases on every change (for subscribers that re-read). */
  version(): number;
};

export function createUrlCache(deps: UrlCacheDeps): UrlCache {
  const entries = new Map<string, { url: string; staleAt: number }>();
  const lastKnown = new Map<string, string>();
  const inFlight = new Set<string>();
  const blockedUntil = new Map<string, number>();
  const listeners = new Set<() => void>();
  let generation = 0;
  let version = 0;
  const key = (id: string, v: Variant) => `${v}:${id}`;
  const notify = () => {
    version++;
    listeners.forEach((l) => l());
  };

  const fresh = (id: string, v: Variant): boolean => {
    const e = entries.get(key(id, v));
    return !!e && deps.now() < e.staleAt;
  };

  return {
    get: (id, v) => (fresh(id, v) ? (entries.get(key(id, v))?.url ?? null) : null),
    last: (id, v) => lastKnown.get(key(id, v)) ?? null,
    nextRefreshAt(ids, v) {
      let min: number | null = null;
      for (const id of ids) {
        const e = entries.get(key(id, v));
        if (e && (min === null || e.staleAt < min)) min = e.staleAt;
      }
      return min;
    },
    nextRetryAt(ids, v) {
      const now = deps.now();
      let min: number | null = null;
      for (const id of ids) {
        if (fresh(id, v)) continue;
        const b = blockedUntil.get(key(id, v));
        if (b !== undefined && b > now && (min === null || b < min)) min = b;
      }
      return min;
    },
    invalidate(ids, v) {
      for (const id of ids) {
        entries.delete(key(id, v));
        lastKnown.delete(key(id, v));
        blockedUntil.delete(key(id, v));
      }
      notify();
    },
    async ensure(ids, v) {
      const now = deps.now();
      const need = [...new Set(ids)].filter((id) => !fresh(id, v) && !inFlight.has(key(id, v)) && (blockedUntil.get(key(id, v)) ?? 0) <= now);
      for (let i = 0; i < need.length; i += MAX_BATCH) {
        const batch = need.slice(i, i + MAX_BATCH);
        const gen = generation;
        batch.forEach((id) => inFlight.add(key(id, v)));
        let res: FetchResult;
        try {
          res = await deps.fetchUrls(batch, v);
        } catch {
          res = { ok: false, retryAfterMs: 30_000 };
        }
        if (gen !== generation) return; // cleared while waiting: drop the answer
        batch.forEach((id) => inFlight.delete(key(id, v)));
        const at = deps.now();
        if (!res.ok) {
          batch.forEach((id) => blockedUntil.set(key(id, v), at + res.retryAfterMs));
          continue;
        }
        for (const id of batch) {
          const url = res.value.urls[id];
          if (typeof url === 'string' && url !== '') {
            entries.set(key(id, v), { url, staleAt: at + Math.min(res.value.ttlMs, MAX_TTL_MS) - REFRESH_MARGIN_MS });
            lastKnown.set(key(id, v), url);
          }
          else {
            blockedUntil.set(key(id, v), at + 30_000); // not authorized or gone: do not hammer the function
            entries.delete(key(id, v));
            lastKnown.delete(key(id, v));              // a refusal ends our use of the old URL too (review C4)
          }
        }
        notify();
      }
    },
    clear() {
      generation++;
      entries.clear();
      lastKnown.clear();
      inFlight.clear();
      blockedUntil.clear();
      notify();
    },
    subscribe(l) {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    size: () => entries.size,
    version: () => version,
  };
}

export const MAX_TTL_MS = 300_000;

/** Host of an https URL (no credentials), lower-cased, or null. Avoids the URL class, whose accessors are limited in React Native. */
export function httpsHostOf(url: string): string | null {
  const m = /^https:\/\/([a-z0-9.-]+)(?::\d+)?(?:[/?#]|$)/i.exec(url);
  return m ? m[1].toLowerCase() : null;
}

/**
 * Validates the sign-images response at the boundary: every URL must be https AND on the backend host (`allowedHost`, taken
 * from the app's own configuration; null rejects everything), and the cache lifetime never exceeds the server's 300 s.
 */
export function parseSigned(data: unknown, allowedHost: string | null): SignedBatch | null {
  if (typeof data !== 'object' || data === null) return null;
  const urls: unknown = Reflect.get(data, 'urls');
  if (typeof urls !== 'object' || urls === null || Array.isArray(urls)) return null;
  const host = allowedHost ? allowedHost.toLowerCase() : null;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(urls)) {
    if (typeof v === 'string' && host !== null && httpsHostOf(v) === host) out[k] = v;
  }
  const exp: unknown = Reflect.get(data, 'expires_in');
  const ttl = typeof exp === 'number' && exp > 0 ? Math.min(exp * 1000, MAX_TTL_MS) : MAX_TTL_MS;
  return { urls: out, ttlMs: ttl };
}
