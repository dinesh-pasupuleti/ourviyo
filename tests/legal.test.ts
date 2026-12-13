import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { mapAuthError } from '../src/features/auth/errors.ts';
import { PRIVACY, TERMS, toMarkdown } from '../src/features/legal/content.ts';
import { parseBlockedRows } from '../src/features/safety/reasons.ts';

test('the published documents match the text shown in the app', () => {
  assert.equal(readFileSync('docs/PRIVACY.md', 'utf8'), toMarkdown(PRIVACY));
  assert.equal(readFileSync('docs/TERMS.md', 'utf8'), toMarkdown(TERMS));
});

test('blocked rows are validated at the boundary', () => {
  assert.deepEqual(parseBlockedRows(null), []);
  assert.deepEqual(parseBlockedRows([{ user_id: 'a', display_name: null }, { display_name: 'x' }, 3]), [{ userId: 'a', displayName: 'Member' }]);
});

test('an uninvited address gets a clear message', () => {
  assert.match(mapAuthError({ message: 'signup_not_allowed', status: 403 }).message, /invite list/);
});
