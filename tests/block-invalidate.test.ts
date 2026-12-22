import assert from 'node:assert/strict';
import { test } from 'node:test';

import { runBlockChange } from '../src/features/safety/invalidate.ts';

const ok = { ok: true as const, value: undefined };
const failed = { ok: false as const, failure: { kind: 'unknown' as const, message: 'x' } };

test('an accepted block or unblock invalidates caches and refreshes, after the server answered', async () => {
  const order: string[] = [];
  const r = await runBlockChange(async () => (order.push('call'), ok), async () => void order.push('invalidate'));
  assert.equal(r.ok, true);
  assert.deepEqual(order, ['call', 'invalidate']);
});

test('a refused block changes nothing locally', async () => {
  let invalidated = false;
  const r = await runBlockChange(async () => failed, async () => void (invalidated = true));
  assert.equal(r.ok, false);
  assert.equal(invalidated, false);
});

test('a failing invalidation never turns an accepted block into an error', async () => {
  const r = await runBlockChange(async () => ok, async () => { throw new Error('cache gone'); });
  assert.equal(r.ok, true);
});
