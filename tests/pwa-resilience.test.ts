// Regressions from QA of the iPhone web app's 24-hour run: coming back online, and a deployment while the app is open.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { onReconnect, storedSessionExpired, type ReconnectFacts } from '../src/features/web/reconnect-rule.ts';

const home: ReconnectFacts = { sessionExpired: false, path: '/', photoWork: false, dialogOpen: false, editing: false, visible: true };

test('back online with a usable token: the screens reload their data, the page stays', () => {
  assert.equal(onReconnect(home), 'refresh');
  assert.equal(onReconnect({ ...home, path: '/add-photo' }), 'refresh');
});
test('back online with an expired token: a fresh page, but only where nothing can be lost', () => {
  const expired = { ...home, sessionExpired: true };
  assert.equal(onReconnect(expired), 'reload');
  for (const held of [{ path: '/add-photo' }, { path: '/verify' }, { photoWork: true }, { dialogOpen: true }, { editing: true }]) assert.equal(onReconnect({ ...expired, ...held }), 'refresh', JSON.stringify(held));
});
test('nothing happens while the app is hidden', () => {
  assert.equal(onReconnect({ ...home, visible: false }), 'ignore');
  assert.equal(onReconnect({ ...home, visible: false, sessionExpired: true }), 'ignore');
});
test('only a readable session past its expiry counts as expired', () => {
  assert.equal(storedSessionExpired(JSON.stringify({ expires_at: 100 }), 100_000), true);
  assert.equal(storedSessionExpired(JSON.stringify({ expires_at: 101 }), 100_000), false);
  for (const raw of [null, '', 'nonsense', 'null', '{}', JSON.stringify({ expires_at: '100' })]) assert.equal(storedSessionExpired(raw, 100_000), false, String(raw));
});
test('the reconnect watcher reads the same storage key the session is saved under, and is started', () => {
  const read = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8');
  const key = /SESSION_STORAGE_KEY = '([^']+)'/.exec(read('lib/storage.web.ts'))?.[1];
  assert.ok(key);
  assert.ok(read('features/web/reconnect.ts').includes(`SESSION_KEY = '${key}'`));
  assert.match(read('features/web/boot.ts'), /^\s*watchForReconnect\(\);/m);
});
test('the web build is a single bundle and refuses to produce route chunks', () => {
  const build = readFileSync(new URL('../scripts/pwa/build.mjs', import.meta.url), 'utf8');
  assert.match(build, /EXPO_NO_BUNDLE_SPLITTING: '1'/);
  assert.match(build, /bundles\.length !== 1/);
});
