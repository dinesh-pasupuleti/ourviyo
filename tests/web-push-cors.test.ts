// CORS wrapper of sign-images (docs/PWA.md): exact-match allow-list, preflight, headers on error replies, and no change at all when unset.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { withCors } from '../supabase/functions/sign-images/cors.ts';

const APP = 'https://preview.example.invalid';
const call = (list: string | undefined, method: string, origin: string | null, status = 200) =>
  withCors(async () => new Response('{}', { status, headers: { 'Cache-Control': 'no-store' } }), () => list)(
    new Request('https://fn.example.invalid', { method, headers: origin === null ? {} : { Origin: origin } }),
  );
const headers = (r: Response) => Object.fromEntries(r.headers);

test('unset or empty: the handler answers untouched, including OPTIONS', async () => {
  for (const list of [undefined, '', ' , ']) {
    let seen: Request | null = null;
    const answer = new Response('x', { status: 405, headers: { Allow: 'POST' } });
    const req = new Request('https://fn.example.invalid', { method: 'OPTIONS', headers: { Origin: APP } });
    const res = await withCors(async (r) => { seen = r; return answer; }, () => list)(req);
    assert.equal(res, answer);
    assert.equal(seen, req);
    assert.ok(![...res.headers.keys()].some((k) => k.startsWith('access-control') || k === 'vary'));
  }
});

test('preflight from a listed origin is answered without reaching the handler', async () => {
  let reached = false;
  const res = await withCors(async () => { reached = true; return new Response(); }, () => `https://other.example.invalid, ${APP}`)(
    new Request('https://fn.example.invalid', { method: 'OPTIONS', headers: { Origin: APP } }),
  );
  assert.equal(reached, false);
  assert.equal(res.status, 204);
  assert.deepEqual(headers(res), {
    'access-control-allow-headers': 'authorization, apikey, content-type, x-client-info, x-region',
    'access-control-allow-methods': 'POST',
    'access-control-allow-origin': APP,
    'access-control-max-age': '600',
    vary: 'Origin',
  });
});

test('success and every error status carry the origin and Vary', async () => {
  for (const status of [200, 400, 401, 403, 405, 413, 429, 500]) {
    const res = await call(APP, 'POST', APP, status);
    assert.equal(res.status, status);
    assert.equal(res.headers.get('access-control-allow-origin'), APP);
    assert.equal(res.headers.get('vary'), 'Origin');
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.headers.get('access-control-allow-credentials'), null);
  }
});

test('an unexpected exception still produces a readable 500', async () => {
  const logged: unknown[] = [];
  const real = console.error;
  console.error = (...a: unknown[]) => { logged.push(a.join(' ')); };
  try {
    const res = await withCors(async () => { throw new Error('https://secret.example.invalid/token'); }, () => APP)(
      new Request('https://fn.example.invalid', { method: 'POST', headers: { Origin: APP } }),
    );
    assert.equal(res.status, 500);
    assert.equal(res.headers.get('access-control-allow-origin'), APP);
    assert.deepEqual(logged, ['sign-images: error_class=unhandled']);
  } finally {
    console.error = real;
  }
});

test('matching is exact: look-alikes, other schemes, ports, null and a missing Origin get no allow header', async () => {
  for (const origin of [null, 'null', 'http://preview.example.invalid', `${APP}:8443`, `${APP}.evil.example`, 'https://sub.preview.example.invalid', 'https://example.invalid', `${APP}/`]) {
    for (const method of ['POST', 'OPTIONS']) {
      const res = await call(APP, method, origin, method === 'OPTIONS' ? 405 : 200);
      assert.equal(res.headers.get('access-control-allow-origin'), null, `${method} ${origin}`);
      assert.equal(res.headers.get('vary'), 'Origin');
    }
  }
  assert.equal((await call('*', 'POST', APP)).headers.get('access-control-allow-origin'), null, 'no wildcard');
});
