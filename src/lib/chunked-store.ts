/**
 * Chunked key-value store for values larger than one secure-store item (a Supabase session is several KB; iOS has
 * historically refused values above about 2 KB).
 *
 * Concurrency: every operation on a key runs through a per-key promise queue, because supabase-js reads the session
 * around each refresh and on every request while a refresh may be writing. Serializing makes a reader unable to observe
 * (or clean up) a half-finished write.
 *
 * Crash safety of setItem (each step is durable before the next):
 *   1. write the `pending` marker {new version, previous version}   2. write the new chunks (versioned keys)
 *   3. switch `meta` (the single atomic commit point)               4. delete the previous chunks, then the marker.
 * A reader trusts only `meta`. On the next operation `sweep` finishes any interrupted write: if `meta` is still the
 * previous version the new chunks are orphans and are deleted; if `meta` already names the new version only the
 * previous chunks and the marker are deleted. Missing or mismatched chunks read as "no value" and are removed.
 */
export interface AsyncKV {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  del(key: string): Promise<void>;
}
type Meta = { v: string; n: number; len: number };
type Pending = Meta & { prev: { v: string; n: number } | null };
const DEFAULT_CHUNK = 600; // characters: at most about 1.8 KB even for 3-byte characters

function parseMeta(raw: string | null): Meta | null {
  if (!raw) return null;
  try {
    const m = JSON.parse(raw) as Partial<Meta>;
    return typeof m.v === 'string' && Number.isInteger(m.n) && Number.isInteger(m.len) && m.n! >= 0 && m.len! >= 0 ? (m as Meta) : null;
  } catch {
    return null;
  }
}
function parsePending(raw: string | null): Pending | null {
  const m = parseMeta(raw);
  if (!m) return null;
  const prev = (JSON.parse(raw as string) as { prev?: { v?: unknown; n?: unknown } | null }).prev;
  return { ...m, prev: prev && typeof prev.v === 'string' && Number.isInteger(prev.n) ? { v: prev.v, n: prev.n as number } : null };
}

export function createChunkedStore(kv: AsyncKV, opts: { chunkSize?: number; newVersion?: () => string } = {}) {
  const size = opts.chunkSize ?? DEFAULT_CHUNK;
  const newVersion = opts.newVersion ?? (() => Date.now().toString(36) + Math.random().toString(36).slice(2, 8));
  const chunkKey = (key: string, v: string, i: number) => `${key}.${v}.${i}`;
  const metaKey = (key: string) => `${key}.meta`;
  const pendingKey = (key: string) => `${key}.pending`;

  const queues = new Map<string, Promise<unknown>>();
  function serialized<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const run = (queues.get(key) ?? Promise.resolve()).then(fn, fn);
    queues.set(key, run.catch(() => undefined));
    return run;
  }

  async function delChunks(key: string, v: string, n: number) {
    for (let i = 0; i < n; i++) await kv.del(chunkKey(key, v, i)).catch(() => undefined);
  }
  /** Finish an interrupted write. Runs inside the queue, so it can never race a live writer in this runtime. */
  async function sweep(key: string) {
    const pend = parsePending(await kv.get(pendingKey(key)).catch(() => null));
    if (!pend) return;
    const meta = parseMeta(await kv.get(metaKey(key)).catch(() => null));
    if (meta && meta.v === pend.v) {
      if (pend.prev) await delChunks(key, pend.prev.v, pend.prev.n); // the switch happened: only the old version is garbage
    } else {
      await delChunks(key, pend.v, pend.n); // the switch did not happen: the new chunks are orphans
    }
    await kv.del(pendingKey(key)).catch(() => undefined);
  }
  async function removeUnsafe(key: string) {
    await sweep(key);
    const meta = parseMeta(await kv.get(metaKey(key)).catch(() => null));
    let failure: unknown = null;
    try {
      await kv.del(metaKey(key)); // meta first: readers see "no value" immediately
    } catch (e) {
      failure = e; // a logout must not report success while the session survives a restart
    }
    if (meta) await delChunks(key, meta.v, meta.n);
    if (failure) throw failure;
  }

  return {
    getItem(key: string): Promise<string | null> {
      return serialized(key, async () => {
        await sweep(key);
        const meta = parseMeta(await kv.get(metaKey(key)));
        if (!meta) return null;
        let out = '';
        for (let i = 0; i < meta.n; i++) {
          const part = await kv.get(chunkKey(key, meta.v, i));
          if (part === null) {
            await removeUnsafe(key); // corrupt: drop it entirely (safe: no writer can be mid-flight inside the queue)
            return null;
          }
          out += part;
        }
        if (out.length !== meta.len) {
          await removeUnsafe(key);
          return null;
        }
        return out;
      });
    },

    setItem(key: string, value: string): Promise<void> {
      return serialized(key, async () => {
        await sweep(key);
        const old = parseMeta(await kv.get(metaKey(key)));
        const v = newVersion();
        const n = Math.ceil(value.length / size);
        const next: Meta = { v, n, len: value.length };
        const pending: Pending = { ...next, prev: old ? { v: old.v, n: old.n } : null };
        await kv.set(pendingKey(key), JSON.stringify(pending));
        try {
          for (let i = 0; i < n; i++) await kv.set(chunkKey(key, v, i), value.slice(i * size, (i + 1) * size));
          await kv.set(metaKey(key), JSON.stringify(next)); // the atomic switch
        } catch (e) {
          await delChunks(key, v, n);
          await kv.del(pendingKey(key)).catch(() => undefined);
          throw e; // the previous value is untouched
        }
        if (old) await delChunks(key, old.v, old.n);
        await kv.del(pendingKey(key)).catch(() => undefined);
      });
    },

    removeItem(key: string): Promise<void> {
      return serialized(key, () => removeUnsafe(key));
    },
  };
}
