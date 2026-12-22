import assert from 'node:assert/strict';
import { test } from 'node:test';

import { classifyRpcError, classifyUploadError } from '../src/features/photos/rpc-errors.ts';
import { createUrlCache, MAX_BATCH, REFRESH_MARGIN_MS, type FetchResult, type Variant } from '../src/features/photos/signed-url-cache.ts';
import { newRequestId } from '../src/features/photos/uuid.ts';

function setup(respond?: (ids: string[], v: Variant) => FetchResult) {
  let now = 1_000_000;
  const calls: string[][] = [];
  const cache = createUrlCache({
    now: () => now,
    async fetchUrls(ids, v) {
      calls.push(ids);
      return respond ? respond(ids, v) : { ok: true, value: { urls: Object.fromEntries(ids.map((i) => [i, `https://x/${i}`])), ttlMs: 300_000 } };
    },
  });
  return { cache, calls, advance: (ms: number) => void (now += ms) };
}

test('urls are served until 30 s before expiry, then refreshed', async () => {
  const { cache, calls, advance } = setup();
  await cache.ensure(['a'], 'thumb');
  assert.equal(cache.get('a', 'thumb'), 'https://x/a');
  assert.equal(cache.get('a', 'display'), null);
  advance(300_000 - REFRESH_MARGIN_MS - 1);
  assert.equal(cache.get('a', 'thumb'), 'https://x/a');
  await cache.ensure(['a'], 'thumb');
  assert.equal(calls.length, 1); // still fresh: no new call
  advance(2);
  assert.equal(cache.get('a', 'thumb'), null);
  await cache.ensure(['a'], 'thumb');
  assert.equal(calls.length, 2);
  assert.equal(cache.nextRefreshAt(['a'], 'thumb'), 1_000_000 + (300_000 - REFRESH_MARGIN_MS + 1) + (300_000 - REFRESH_MARGIN_MS));
  assert.equal(cache.nextRefreshAt(['zzz'], 'thumb'), null);
});

test('requests are batched at 50 ids and de-duplicated', async () => {
  const { cache, calls } = setup();
  const ids = Array.from({ length: 120 }, (_, i) => `p${i}`);
  await cache.ensure([...ids, ...ids], 'thumb');
  assert.deepEqual(calls.map((c) => c.length), [MAX_BATCH, MAX_BATCH, 20]);
  assert.equal(cache.size(), 120);
});

test('concurrent ensure for the same ids does not double-fetch', async () => {
  const { cache, calls } = setup();
  await Promise.all([cache.ensure(['a'], 'thumb'), cache.ensure(['a'], 'thumb')]);
  assert.equal(calls.length, 1);
});

test('clear (sign-out) drops everything and discards answers still in flight', async () => {
  let resolve: ((r: FetchResult) => void) | null = null;
  const cache = createUrlCache({ now: () => 0, fetchUrls: () => new Promise<FetchResult>((r) => (resolve = r)) });
  const pending = cache.ensure(['a'], 'thumb');
  cache.clear();
  resolve?.({ ok: true, value: { urls: { a: 'https://x/a' }, ttlMs: 300_000 } });
  await pending;
  assert.equal(cache.get('a', 'thumb'), null);
  assert.equal(cache.size(), 0);
  const s = setup();
  await s.cache.ensure(['a', 'b'], 'display');
  s.cache.clear();
  assert.equal(s.cache.size(), 0);
  assert.equal(s.cache.get('a', 'display'), null);
});

test('rate limits and missing urls back off instead of hammering', async () => {
  const limited = setup(() => ({ ok: false, retryAfterMs: 60_000 }));
  await limited.cache.ensure(['a'], 'thumb');
  await limited.cache.ensure(['a'], 'thumb');
  assert.equal(limited.calls.length, 1);
  limited.advance(60_001);
  await limited.cache.ensure(['a'], 'thumb');
  assert.equal(limited.calls.length, 2);
  const gone = setup((ids) => ({ ok: true, value: { urls: {}, ttlMs: 300_000 } }));
  await gone.cache.ensure(['a'], 'thumb');
  await gone.cache.ensure(['a'], 'thumb');
  assert.equal(gone.calls.length, 1);
});

test('subscribers are notified and can unsubscribe', async () => {
  const { cache } = setup();
  let n = 0;
  const off = cache.subscribe(() => n++);
  await cache.ensure(['a'], 'thumb');
  assert.equal(n, 1);
  off();
  cache.clear();
  assert.equal(n, 1);
});

test('rpc errors: raised codes are definite, network and gateway errors are ambiguous', () => {
  assert.deepEqual(classifyRpcError({ message: 'window_closed', code: 'P0001' }, 400), { ok: false, kind: 'server', code: 'window_closed' });
  assert.deepEqual(classifyRpcError({ message: 'not_authorized', code: '42501' }, 403), { ok: false, kind: 'server', code: 'not_authorized' });
  assert.deepEqual(classifyRpcError({ message: 'TypeError: Network request failed' }, 0), { ok: false, kind: 'ambiguous' });
  assert.deepEqual(classifyRpcError({ message: 'Failed to fetch' }), { ok: false, kind: 'ambiguous' });
  assert.deepEqual(classifyRpcError({ message: 'upstream request timeout' }, 504), { ok: false, kind: 'ambiguous' });
  assert.deepEqual(classifyRpcError({ message: '<html>Bad gateway</html>' }, 502), { ok: false, kind: 'ambiguous' });
  assert.deepEqual(classifyRpcError({ message: 'weird text with spaces' }, 400), { ok: false, kind: 'server', code: 'unknown' });
  assert.deepEqual(classifyRpcError(undefined), { ok: false, kind: 'ambiguous' });
});

test('upload errors: 409 exists, policy denial, rejection, network', () => {
  assert.deepEqual(classifyUploadError({ statusCode: '409', message: 'The resource already exists' }), { kind: 'exists' });
  assert.deepEqual(classifyUploadError({ message: 'Duplicate' }), { kind: 'exists' });
  assert.deepEqual(classifyUploadError({ statusCode: '403', message: 'new row violates row-level security policy' }), { kind: 'denied' });
  assert.deepEqual(classifyUploadError({ status: 401, message: 'x' }), { kind: 'denied' });
  assert.deepEqual(classifyUploadError({ statusCode: '413', message: 'Payload too large' }), { kind: 'rejected' });
  assert.deepEqual(classifyUploadError(new TypeError('Network request failed')), { kind: 'network' });
  assert.deepEqual(classifyUploadError({ statusCode: '500', message: 'oops' }), { kind: 'network' });
});

test('request ids look like v4 uuids and differ', () => {
  const re = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  let x = 0.123;
  const rnd = () => ((x = (x * 9301 + 0.49297) % 1), x);
  const a = newRequestId(rnd);
  const b = newRequestId(rnd);
  assert.match(a, re);
  assert.match(b, re);
  assert.notEqual(a, b);
  assert.match(newRequestId(), re);
});

test('the last known URL survives expiry (an image on screen stays mounted) but never survives clear (review M4)', async () => {
  const { cache, advance } = setup();
  await cache.ensure(['a'], 'display');
  advance(400_000);
  assert.equal(cache.get('a', 'display'), null, 'stale: not served as fresh');
  assert.equal(cache.last('a', 'display'), 'https://x/a', 'but the last known URL is still available');
  assert.equal(cache.last('a', 'thumb'), null);
  cache.clear();
  assert.equal(cache.last('a', 'display'), null, 'sign-out or access change forgets everything');
});

test('a signing refusal drops the last known URL too (review C4)', async () => {
  let refuse = false;
  const { cache, advance } = setup((ids) => (refuse ? { ok: true, value: { urls: {}, ttlMs: 300_000 } } : { ok: true, value: { urls: Object.fromEntries(ids.map((i) => [i, `https://x/${i}`])), ttlMs: 300_000 } }));
  await cache.ensure(['a'], 'display');
  assert.equal(cache.last('a', 'display'), 'https://x/a');
  advance(400_000);
  refuse = true;
  await cache.ensure(['a'], 'display');
  assert.equal(cache.get('a', 'display'), null);
  assert.equal(cache.last('a', 'display'), null, 'not authorized any more: the old URL is no longer used');
});

test('a failed request is retried by the hook timer: nextRetryAt reports when, and a fresh URL clears it', async () => {
  let fail = true;
  const { cache, advance } = setup((ids) => (fail ? { ok: false, retryAfterMs: 15_000 } : { ok: true, value: { urls: Object.fromEntries(ids.map((i) => [i, `https://x/${i}`])), ttlMs: 300_000 } }));
  assert.equal(cache.nextRetryAt(['a'], 'display'), null); // nothing asked yet
  await cache.ensure(['a'], 'display');
  assert.equal(cache.get('a', 'display'), null);
  assert.equal(cache.nextRetryAt(['a'], 'display'), 1_000_000 + 15_000);
  assert.equal(cache.nextRefreshAt(['a'], 'display'), null); // no URL: the refresh timer alone would never fire again
  advance(15_001);
  assert.equal(cache.nextRetryAt(['a'], 'display'), null); // the wait is over: ask again
  fail = false;
  await cache.ensure(['a'], 'display');
  assert.equal(cache.get('a', 'display'), 'https://x/a');
  assert.equal(cache.nextRetryAt(['a'], 'display'), null);
});

test('invalidate (Retry) drops the URL and the wait so the next ensure asks at once', async () => {
  let n = 0;
  const { cache, calls } = setup((ids) => (n++ === 0 ? { ok: false, retryAfterMs: 60_000 } : { ok: true, value: { urls: Object.fromEntries(ids.map((i) => [i, `https://x/${i}`])), ttlMs: 300_000 } }));
  await cache.ensure(['a'], 'thumb');
  await cache.ensure(['a'], 'thumb');
  assert.equal(calls.length, 1); // still waiting out the backoff
  cache.invalidate(['a'], 'thumb');
  await cache.ensure(['a'], 'thumb');
  assert.equal(calls.length, 2);
  assert.equal(cache.get('a', 'thumb'), 'https://x/a');
  cache.invalidate(['a'], 'thumb');
  assert.equal(cache.get('a', 'thumb'), null);
  assert.equal(cache.last('a', 'thumb'), null); // an old URL is not shown after Retry
});
