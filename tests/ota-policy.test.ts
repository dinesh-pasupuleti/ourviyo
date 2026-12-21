import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { CHECK_THROTTLE_MS, MIN_RELOAD_GAP_MS, QUIET_MS, decideReload, isSendActive, parseAttempt, shouldCheck, type Situation } from '../src/features/ota/policy.ts';

const A = '01a29911-10cf-7926-a674-2ba524bfb2da';
const B = '01a2991c-d6c3-7f1f-aa18-31168db1c468';
const NOW = 1_000_000_000;
const safe: Situation = { enabled: true, appActive: true, pathname: '/', sendActive: false, keyboardVisible: false, pendingId: B, runningId: A, lastActivityAt: NOW - QUIET_MS, now: NOW, lastAttempt: null };

test('a pending update is applied on the home screen in a quiet moment', () => {
  assert.equal(decideReload(safe), 'reload');
});

test('nothing is ever interrupted: each busy situation defers', () => {
  const busy: [string, Partial<Situation>][] = [
    ['photo capture, caption editing or any other screen', { pathname: '/add-photo' }],
    ['story playback', { pathname: '/story/abc' }],
    ['the settings screen', { pathname: '/settings' }],
    ['a circle form', { pathname: '/circles/new' }],
    ['a photo send in flight', { sendActive: true }],
    ['the keyboard is open', { keyboardVisible: true }],
    ['the app is in the background', { appActive: false }],
    ['a touch a moment ago', { lastActivityAt: NOW - QUIET_MS + 1 }],
    ['just navigated or returned', { lastActivityAt: NOW }],
  ];
  for (const [name, change] of busy) assert.equal(decideReload({ ...safe, ...change }), 'wait', name);
});

test('there is nothing to do without a different downloaded update, or when updates are off', () => {
  assert.equal(decideReload({ ...safe, pendingId: null }), 'never');
  assert.equal(decideReload({ ...safe, pendingId: A }), 'never');   // already running it
  assert.equal(decideReload({ ...safe, enabled: false }), 'never');
});

test('no restart loop: an update that was already restarted for is never retried, and restarts are spaced', () => {
  assert.equal(decideReload({ ...safe, lastAttempt: { id: B, at: NOW - 10 * 60 * 60_000 } }), 'never');   // it did not take
  assert.equal(decideReload({ ...safe, lastAttempt: { id: A, at: NOW - 60_000 } }), 'wait');                // a newer update right after another
  assert.equal(decideReload({ ...safe, lastAttempt: { id: A, at: NOW - MIN_RELOAD_GAP_MS } }), 'reload');
});

test('the server is checked at most every 30 minutes, and never while checking, downloading or already holding an update', () => {
  const ok = { enabled: true, checking: false, downloading: false, pending: false, lastCheckAt: 0, now: CHECK_THROTTLE_MS };
  assert.equal(shouldCheck(ok), true);
  assert.equal(shouldCheck({ ...ok, now: CHECK_THROTTLE_MS - 1 }), false);
  for (const change of [{ checking: true }, { downloading: true }, { pending: true }, { enabled: false }]) assert.equal(shouldCheck({ ...ok, ...change }), false);
});

test('only unfinished send phases count as busy', () => {
  for (const p of ['begun', 'uploading_display', 'uploading_thumb', 'committing', 'reconciling']) assert.equal(isSendActive(['done', p]), true, p);
  assert.equal(isSendActive([]), false);
  assert.equal(isSendActive(['idle', 'done', 'failed']), false);
});

test('the remembered attempt is validated because it comes from storage', () => {
  assert.deepEqual(parseAttempt(JSON.stringify({ id: A, at: 5 })), { id: A, at: 5 });
  for (const bad of [null, '', 'x', '[]', '{}', JSON.stringify({ id: 'nope', at: 1 }), JSON.stringify({ id: A, at: 'now' }), JSON.stringify({ id: A })]) assert.equal(parseAttempt(bad), null, String(bad));
});

test('the component never restarts by itself outside the policy, runs only in the signed-in layout and stores no personal data', () => {
  const c = readFileSync(new URL('../src/features/ota/ota-updates.tsx', import.meta.url), 'utf8');
  assert.equal(c.match(/reloadAsync\(/g)?.length, 1);
  assert.match(c, /decideReload\(/);
  assert.match(c, /Updates\.isEnabled/);
  assert.match(c, /fetchUpdateAsync\(\)/);
  assert.doesNotMatch(c, /getSupabase|console\./);
  const layout = readFileSync(new URL('../src/app/(app)/_layout.tsx', import.meta.url), 'utf8');
  assert.match(layout, /<OtaUpdates \/>/);
  const root = readFileSync(new URL('../src/app/_layout.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(root, /OtaUpdates/);   // not mounted for sign-in, onboarding or the signed-out screens
});
