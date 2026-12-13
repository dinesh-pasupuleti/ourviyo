import assert from 'node:assert/strict';
import test from 'node:test';

import { defaultApiKey } from '../supabase/functions/_shared/keys.ts';

test('the default key is read from the platform JSON', () => {
  assert.equal(defaultApiKey('{"default":"sb_secret_abc","other":"sb_secret_x"}', 'sb_secret_'), 'sb_secret_abc');
});

test('anything else fails closed', () => {
  for (const raw of [undefined, '', 'not json', 'null', '[]', '{}', '{"default":5}', '{"other":"sb_secret_abc"}', '{"default":"eyJhbGciOi.legacy.jwt"}']) {
    assert.equal(defaultApiKey(raw, 'sb_secret_'), null, String(raw));
  }
  assert.equal(defaultApiKey('{"default":"sb_secret_abc"}', 'sb_publishable_'), null, 'a secret key is never accepted as publishable');
});
