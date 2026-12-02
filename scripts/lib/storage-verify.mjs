// Pure, fail-closed verification logic shared by the owner-run Storage scripts (photos-e2e.mjs, storage-probe.mjs) and their unit tests.
// No I/O and no side effects at import time: every network call is injected (`get`), every clock is injected (`now`, `sleep`).
// Why it exists (found 2026-12-02): a plain GET of /storage/v1/object/authenticated/... is cacheable. Storage's cache-purge webhooks completed
// up to about 5 minutes AFTER an object was removed, so a stale cached 200 was reported as "present" while the database and the directory
// listings said the object was gone. ORIGIN truth now comes from a cache-busted GET plus the metadata (info) endpoint; the plain GET is kept
// only as informational evidence of a stale cache. An empty listing alone is NEVER proof of deletion, and unknown is always a failure.
import { randomBytes } from 'node:crypto';

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// the immutable object path pattern of private.post_paths: circle/date/user/post/(display|thumb).webp
export const PATH_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/\d{4}-\d{2}-\d{2}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/(display|thumb)\.webp$/;
const COLUMN_RE = /^[a-z_][a-z0-9_]*(\.[a-z_][a-z0-9_]*)?$/;

/**
 * SQL predicate over a text column: the value is in one of the circles (path segment 1), equals one of the paths, or belongs to one of the
 * users (path segment 3). Every element is validated against a strict pattern before it is interpolated; an empty scope or any invalid
 * element THROWS (a vacuous predicate must never pass, and nothing unvalidated reaches SQL).
 */
export function scopePred(column, scope) {
  if (typeof column !== 'string' || !COLUMN_RE.test(column)) throw new Error('scopePred: invalid column');
  if (!scope || typeof scope !== 'object') throw new Error('scopePred: empty scope');
  const list = (name, re) => {
    const xs = scope[name] ?? [];
    if (!Array.isArray(xs)) throw new Error(`scopePred: ${name} must be an array`);
    for (const x of xs) if (typeof x !== 'string' || !re.test(x)) throw new Error(`scopePred: invalid ${name} element`);
    return xs;
  };
  const circles = list('circles', UUID_RE), paths = list('paths', PATH_RE), users = list('users', UUID_RE);
  if (circles.length + paths.length + users.length === 0) throw new Error('scopePred: empty scope');
  const arr = (xs) => `array[${xs.map((x) => `'${x}'`).join(',')}]::text[]`;
  const parts = [];
  if (circles.length) parts.push(`split_part(${column}, '/', 1) = any(${arr(circles)})`);
  if (paths.length) parts.push(`${column} = any(${arr(paths)})`);
  if (users.length) parts.push(`split_part(${column}, '/', 3) = any(${arr(users)})`);
  return `(${parts.join(' or ')})`;
}

const NOT_FOUND_BODY = /not[ _-]?found/i;
function saidNotFound(x) {
  if (!x || (x.status !== 404 && x.status !== 400)) return false;
  let j = null; try { j = JSON.parse(x.bodyText ?? ''); } catch { /* not JSON */ }
  if (j && typeof j === 'object') return String(j.statusCode) === '404' || NOT_FOUND_BODY.test(`${j.error ?? ''} ${j.message ?? ''}`);
  return false;   // a bare 400/404 without a Storage not-found body (gateway error page, wrong route) is NOT proof of absence
}

/**
 * Classify one object from three responses, each { status, headers, bodyText }:
 *   plain  = ordinary GET (cacheable; informational only), busted = GET with ?cb=<random> and Cache-Control: no-cache, info = metadata endpoint.
 * 'present' if the origin says 200 (and nothing explicitly contradicts it); 'absent' ONLY if BOTH origin answers are an explicit Storage
 * not-found; a disagreement or anything else is 'unknown' (a failure) with a reason. staleCache is evidence, not a failure.
 */
export function classifyOrigin({ plain, busted, info }) {
  const b200 = busted?.status === 200, i200 = info?.status === 200;
  const bNf = saidNotFound(busted), iNf = saidNotFound(info);
  let state, reason = null;
  if (b200 && i200) state = 'present';
  else if ((b200 && iNf) || (i200 && bNf)) { state = 'unknown'; reason = `conflict: cache-busted GET=${busted?.status} metadata=${info?.status}`; }
  else if (b200 || i200) state = 'present';
  else if (bNf && iNf) state = 'absent';
  else { state = 'unknown'; reason = `unclassified: cache-busted GET=${busted?.status ?? 'none'} metadata=${info?.status ?? 'none'}`; }
  const out = { state, reason, busted: busted?.status ?? null, info: info?.status ?? null, plain: plain?.status ?? null };
  if (state === 'absent' && plain?.status === 200) {
    const h = plain.headers ?? {};
    out.staleCache = { plainStatus: 200, cacheStatus: h['cf-cache-status'] ?? h['x-cache'] ?? null, age: h.age ?? null, cacheControl: h['cache-control'] ?? null };
  }
  return out;
}

/**
 * Origin probe for one path with an injected `get(method, path, headers) -> { status, headers, bodyText }`.
 * The plain GET is only performed (as evidence) when the origin says the object is gone.
 */
export async function originProbe(get, path, { random = () => randomBytes(8).toString('hex') } = {}) {
  const enc = path.split('/').map(encodeURIComponent).join('/');
  const base = `/storage/v1/object/authenticated/photos/${enc}`;
  const bust = { 'Cache-Control': 'no-cache' };
  const busted = await get('GET', `${base}?cb=${random()}`, bust);
  const info = await get('GET', `/storage/v1/object/info/authenticated/photos/${enc}?cb=${random()}`, bust);
  const none = { status: 0, headers: {}, bodyText: '' };
  let r = classifyOrigin({ plain: none, busted, info });
  if (r.state === 'absent') r = classifyOrigin({ plain: await get('GET', base, {}), busted, info });
  return r;
}

/** Human-readable CONFLICTS between the evidence sources (Storage origin, listings, database); empty when they agree. */
export function describeConflicts({ presentCount = 0, unknownConflictCount = 0, staleCount = 0, listedCount = 0, dbObjs = null, dbDead = null, staleExample = null }) {
  const out = [];
  if (presentCount > 0 && dbObjs === 0) out.push(`CONFLICT: the origin check says ${presentCount} path(s) are present but the database has storage.objects rows=0 -> origin and database disagree; investigate (this is NOT explained by a stale cache, the check is cache-busted)`);
  if (presentCount === 0 && dbObjs !== null && dbObjs > 0) out.push(`CONFLICT: the origin check says every path is gone but the database still has storage.objects rows=${dbObjs}`);
  if (listedCount > 0 && dbObjs === 0) out.push(`CONFLICT: directory listings show ${listedCount} object(s) but the database has storage.objects rows=0`);
  if (listedCount === 0 && dbObjs !== null && dbObjs > 0) out.push(`CONFLICT: directory listings are empty but the database has storage.objects rows=${dbObjs} (an empty listing alone is never proof of deletion)`);
  if (unknownConflictCount > 0) out.push(`CONFLICT: ${unknownConflictCount} path(s) where the cache-busted GET and the metadata endpoint disagree (unknown = failure)`);
  if (dbDead !== null && dbDead > 0) out.push(`DEAD cleanup queue rows=${dbDead}`);
  if (staleCount > 0) out.push(`INFO (not a failure): ${staleCount} path(s) where the plain cacheable GET still answered 200 but the origin says absent -> stale cache${staleExample ? ` (cf-cache-status=${staleExample.cacheStatus}, age=${staleExample.age}, cache-control=${staleExample.cacheControl})` : ''}`);
  return out;
}

/**
 * Settle one expectation. The deadline is measured from the deletion TRIGGER (not from registration). `poll()` runs at least once even if the
 * first poll starts after the deadline. At the deadline ONE final fresh verification (`finalPoll`, which must do a new API round and a new
 * database check) decides; only if it fails too is the expectation failed, with the full evidence. A pass at any point is reported with its
 * true elapsed time since the trigger. poll/finalPoll return { ok, evidence }; a thrown error is a failed poll, never an abort.
 */
export async function settleExpectation({ label, triggeredAt, limitMs, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), intervalMs = 5000, poll, finalPoll = poll }) {
  const deadline = triggeredAt + limitMs;
  const safe = async (fn) => { try { const r = await fn(); return { ok: r?.ok === true, evidence: r?.evidence ?? null }; } catch (e) { return { ok: false, evidence: { error: String(e?.message ?? e).slice(0, 160) } }; } };
  let last = await safe(poll);
  while (!last.ok && now() < deadline) {
    await sleep(Math.min(intervalMs, Math.max(0, deadline - now())));
    last = await safe(poll);
  }
  if (last.ok) return { label, passed: true, final: false, elapsedMs: now() - triggeredAt, limitMs, evidence: last.evidence };
  const fin = await safe(finalPoll);
  return { label, passed: fin.ok, final: true, elapsedMs: now() - triggeredAt, limitMs, evidence: fin.evidence, lastPollEvidence: last.evidence };
}

/** Run every cleanup step in its own try/catch; a throwing step never stops the later ones. steps: [{ name, fn }]. */
export async function runAllCleanupSteps(steps) {
  const outcomes = [];
  for (const s of steps) {
    try {
      const value = await s.fn();
      outcomes.push({ name: s.name, ok: !(value && typeof value === 'object' && value.ok === false), value, error: null });
    } catch (e) {
      outcomes.push({ name: s.name, ok: false, value: null, error: String(e?.message ?? e).slice(0, 160) });
    }
  }
  return outcomes;
}

/**
 * Parse the output of `supabase logs ... --output-format json` into [{ ts (ms or null), text }]. Accepts a JSON array, an object with a
 * result/rows/data array, or JSON lines. Unparseable input yields null (the caller reports "log evidence unavailable").
 */
export function parseLogEntries(raw) {
  const t = String(raw ?? '').trim();
  if (!t) return null;
  const toTs = (v) => {
    if (typeof v === 'number') return v > 1e14 ? Math.floor(v / 1000) : v > 1e11 ? v : v * 1000;   // microseconds, milliseconds, seconds
    if (typeof v === 'string') { const n = Date.parse(v); return Number.isFinite(n) ? n : null; }
    return null;
  };
  const one = (e) => {
    if (typeof e === 'string') return { ts: null, text: e };
    if (!e || typeof e !== 'object') return null;
    return { ts: toTs(e.timestamp ?? e.time ?? e.ts), text: JSON.stringify(e) };
  };
  let value;
  try { value = JSON.parse(t); } catch {
    const lines = t.split('\n').map((l) => l.trim()).filter(Boolean);
    const rows = [];
    for (const l of lines) { try { const e = one(JSON.parse(l)); if (e) rows.push(e); } catch { return null; } }
    return rows;
  }
  const arr = Array.isArray(value) ? value : [value?.result, value?.rows, value?.data, value?.logs].find(Array.isArray);
  return arr ? arr.map(one).filter(Boolean) : null;
}
/** Count entries whose text matches each pattern (and sum the first capture group of `sum` patterns). Counts only; never returns text. */
export function countLog(entries, patterns) {
  const out = {};
  for (const [k, re] of Object.entries(patterns)) out[k] = entries.filter((e) => re.test(e.text)).length;
  return out;
}
export function sumLog(entries, re) {
  let n = 0;
  for (const e of entries) { const m = re.exec(e.text); if (m) n += Number(m[1]) || 0; }
  return n;
}
