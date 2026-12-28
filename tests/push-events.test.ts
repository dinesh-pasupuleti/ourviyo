import assert from 'node:assert/strict';
import { test } from 'node:test';

import { parsePushEvent } from '../src/features/notifications/web-push/events.ts';

const CLAIM = '66666666-6666-4666-8666-666666666666';
const ok = { claim: CLAIM, stage: 'shown', kind: 'capture', at: 1_797_600_000_000, vis: false, ver: 2 };

test('a receipt from the worker is accepted in exactly its known shape', () => {
  assert.deepEqual(parsePushEvent(ok), ok);
  assert.deepEqual(parsePushEvent({ ...ok, extra: 'x', endpoint: 'https://web.push.apple.com/secret' }), ok, 'unknown fields are dropped, never forwarded');
});
test('comment and reply receipts and the tap are accepted', () => {
  for (const patch of [{ kind: 'comment' }, { kind: 'reply', stage: 'clicked' }, { stage: 'clicked' }]) assert.deepEqual(parsePushEvent({ ...ok, ...patch }), { ...ok, ...patch });
});
test('anything else is refused', () => {
  for (const bad of [null, 'x', 5, [], { ...ok, claim: 'nope' }, { ...ok, stage: 'opened' }, { ...ok, kind: 'other' }, { ...ok, at: 5 }, { ...ok, at: 1.5e12 + 0.5 }, { ...ok, at: '1797600000000' }]) {
    assert.equal(parsePushEvent(bad), null, JSON.stringify(bad));
  }
  assert.deepEqual(parsePushEvent({ ...ok, vis: 'yes', ver: -1 }), { claim: CLAIM, stage: 'shown', kind: 'capture', at: ok.at }, 'bad optional fields are ignored');
});
