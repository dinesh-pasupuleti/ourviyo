import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createChunkedStore, type AsyncKV } from '../src/lib/chunked-store.ts';

/** In-memory secure store with fault injection. */
function fakeKv() {
  const m = new Map<string, string>();
  const faults = { failSetAt: -1, failAllDeletes: false, failMetaDelete: false, sets: 0, delayMs: 0 };
  const wait = () => (faults.delayMs ? new Promise<void>((r) => setTimeout(r, faults.delayMs)) : Promise.resolve());
  const kv: AsyncKV = {
    async get(k) { await wait(); return m.get(k) ?? null; },
    async set(k, v) {
      if (v.length > 1800) throw new Error('value too large for secure store');
      await wait();
      if (faults.sets++ === faults.failSetAt) throw new Error('write failed');
      m.set(k, v);
    },
    async del(k) { await wait(); if (faults.failAllDeletes || (faults.failMetaDelete && k.endsWith('.meta'))) throw new Error('delete failed'); m.delete(k); },
  };
  return { m, kv, faults };
}
const session = (n: number) => JSON.stringify({ access_token: 'a'.repeat(n), refresh_token: 'r'.repeat(40), user: { id: 'u', email: 'x@example.com' } });
let ver = 0;
const store = (kv: AsyncKV) => createChunkedStore(kv, { newVersion: () => `v${++ver}` });

test('a large session round-trips and no single item exceeds the secure-store limit', async () => {
  const { kv, m } = fakeKv(); const s = store(kv);
  const v = session(20000);
  await s.setItem('k', v);
  assert.equal(await s.getItem('k'), v);
  assert.ok([...m.values()].every((x) => x.length <= 1800));
  assert.ok(m.size > 10);
});

test('unicode values round-trip', async () => {
  const { kv } = fakeKv(); const s = store(kv);
  const v = 'Zoë 🌅 小さな日の出 '.repeat(500);
  await s.setItem('k', v);
  assert.equal(await s.getItem('k'), v);
});

test('replacement keeps only the new value and removes the old chunks', async () => {
  const { kv, m } = fakeKv(); const s = store(kv);
  await s.setItem('k', session(9000));
  const before = m.size;
  await s.setItem('k', session(1000));
  assert.equal(await s.getItem('k'), session(1000));
  assert.ok(m.size < before, 'old chunks removed');
  assert.ok(![...m.keys()].some((k) => k.endsWith('.pending')), 'no pending marker left');
});

test('an interrupted write (failure mid-chunks) leaves the previous value intact and cleans up', async () => {
  const { kv, m, faults } = fakeKv(); const s = store(kv);
  await s.setItem('k', session(3000));
  const keysBefore = new Set(m.keys());
  faults.sets = 0; faults.failSetAt = 4; // pending marker is set 0, then chunks 1..; fail on the 5th write
  await assert.rejects(() => s.setItem('k', session(9000)));
  faults.failSetAt = -1;
  assert.equal(await s.getItem('k'), session(3000));
  assert.deepEqual(new Set(m.keys()), keysBefore, 'no orphan items remain');
});

test('a crash after the chunks but before the meta switch (cleanup also failing) keeps the old value and is swept later', async () => {
  const { kv, m, faults } = fakeKv(); const s = store(kv);
  await s.setItem('k', session(3000));
  const keysBefore = new Set(m.keys());
  const total = 1 + Math.ceil(session(9000).length / 600); // pending marker + new chunks; the next set is the meta switch
  faults.sets = 0; faults.failSetAt = total; faults.failAllDeletes = true;
  await assert.rejects(() => s.setItem('k', session(9000)));
  assert.ok(m.size > keysBefore.size, 'orphans exist after the simulated crash');
  faults.failSetAt = -1; faults.failAllDeletes = false;
  assert.equal(await s.getItem('k'), session(3000), 'readers still see the old value');
  assert.deepEqual(new Set(m.keys()), keysBefore, 'the pending sweep removed the orphans');
});

test('a missing chunk reads as no session and removes everything', async () => {
  const { kv, m } = fakeKv(); const s = store(kv);
  await s.setItem('k', session(5000));
  const chunkKey = [...m.keys()].find((k) => /\.\d+$/.test(k) && !k.endsWith('.meta'))!;
  m.delete(chunkKey);
  assert.equal(await s.getItem('k'), null);
  assert.equal(m.size, 0);
});

test('a length mismatch or corrupt meta is treated as no session', async () => {
  const { kv, m } = fakeKv(); const s = store(kv);
  await s.setItem('k', session(1500));
  const c = [...m.keys()].find((k) => /\.0$/.test(k))!;
  m.set(c, m.get(c)! + 'x');
  assert.equal(await s.getItem('k'), null);
  m.clear(); m.set('k.meta', '{not json');
  assert.equal(await s.getItem('k'), null);
});

test('removeItem deletes every stored item (logout cleanup) and is idempotent', async () => {
  const { kv, m } = fakeKv(); const s = store(kv);
  await s.setItem('k', session(12000));
  await s.removeItem('k');
  assert.equal(m.size, 0);
  await s.removeItem('k');
  assert.equal(await s.getItem('k'), null);
});

test('an empty value and an absent key behave', async () => {
  const { kv } = fakeKv(); const s = store(kv);
  assert.equal(await s.getItem('nope'), null);
  await s.setItem('k', '');
  assert.equal(await s.getItem('k'), '');
});

test('crash AFTER the meta switch (marker and old chunks left behind) never wipes the live session', async () => {
  const { kv, m, faults } = fakeKv(); const s = store(kv);
  await s.setItem('k', session(3000));
  // simulate: switch done, then the app dies before the old chunks and the marker are deleted
  faults.failAllDeletes = true;
  await s.setItem('k', session(7000)); // cleanup deletes fail silently: leaves the marker and old chunks
  faults.failAllDeletes = false;
  assert.ok([...m.keys()].some((k) => k.endsWith('.pending')), 'marker left behind');
  assert.equal(await s.getItem('k'), session(7000), 'the live session survives the sweep');
  assert.ok(![...m.keys()].some((k) => k.endsWith('.pending')), 'marker removed');
  await s.removeItem('k');
  assert.equal(m.size, 0, 'old-version orphans were swept too');
});

test('overlapping reads and writes never lose or corrupt the session (slow storage)', async () => {
  const { kv, m, faults } = fakeKv(); const s = store(kv);
  await s.setItem('k', session(4000));
  faults.delayMs = 2;
  const writes = [session(6000), session(2500), session(9000), session(1200)];
  const ops: Promise<unknown>[] = [];
  const seen: (string | null)[] = [];
  for (const w of writes) {
    ops.push(s.setItem('k', w));
    for (let i = 0; i < 3; i++) ops.push(s.getItem('k').then((v) => seen.push(v)));
  }
  await Promise.all(ops);
  faults.delayMs = 0;
  const valid = new Set([session(4000), ...writes]);
  assert.ok(seen.every((v) => v !== null && valid.has(v)), 'every concurrent read returned a complete, valid session');
  assert.equal(await s.getItem('k'), writes[3]);
  await s.removeItem('k');
  assert.equal(m.size, 0, 'no orphans after concurrent writes');
});

test('concurrent writes do not orphan each other (single pending marker)', async () => {
  const { kv, m } = fakeKv(); const s = store(kv);
  await Promise.all([s.setItem('k', session(8000)), s.setItem('k', session(8001)), s.setItem('k', session(8002))]);
  assert.equal(await s.getItem('k'), session(8002));
  await s.removeItem('k');
  assert.equal(m.size, 0);
});

test('a failing delete of the session item is reported (logout must not claim success), and a retry cleans up', async () => {
  const { kv, m, faults } = fakeKv(); const s = store(kv);
  await s.setItem('k', session(5000));
  faults.failMetaDelete = true;
  await assert.rejects(() => s.removeItem('k'));
  faults.failMetaDelete = false;
  await s.removeItem('k');
  assert.equal(m.size, 0);
});
