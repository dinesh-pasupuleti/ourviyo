import assert from 'node:assert/strict';
import { test } from 'node:test';

import { splitVerifyHref, withoutUrlEmail } from '../src/features/auth/verify-handoff.ts';
import { freshPageTarget } from '../src/features/captcha/reload-rule.ts';
import { createReplaceIntentStore } from '../src/features/photos/replace-intent.web.ts';
import { createRunner } from '../src/features/photos/submission-runner.web.ts';
import { photoWorkPending, trackPhotoWork } from '../src/features/web/photo-work.ts';
import { createSessionStore } from '../src/features/web/session-store.ts';
import { mayReload } from '../src/features/web/update-rule.ts';

test('verify: the address is taken out of the navigation and only comes back from memory', () => {
  assert.deepEqual(splitVerifyHref({ pathname: '/verify', params: { email: 'a@example.test', registration: 'full' } }), { email: 'a@example.test', params: { registration: 'full' } });
  assert.equal(splitVerifyHref('/email'), null);
  assert.equal(splitVerifyHref({ pathname: '/other', params: { email: 'a@example.test' } }), null);
  assert.deepEqual(withoutUrlEmail({ email: 'injected@example.test', registration: 'full' }, ''), { registration: 'full' });
  assert.deepEqual(withoutUrlEmail({ email: 'injected@example.test' }, 'a@example.test'), { email: 'a@example.test' });
});

test('turnstile: a signed-in page that loaded the script is replaced once the challenge is closed, except during account deletion', () => {
  const p = { scriptLoaded: true, signedIn: true, challengeOpen: false, path: '/verify' };
  assert.equal(freshPageTarget(p), '/');
  assert.equal(freshPageTarget({ ...p, path: '/email' }), '/');
  assert.equal(freshPageTarget({ ...p, path: '/settings' }), '/settings');
  assert.equal(freshPageTarget({ ...p, path: '/delete-account' }), null);
  assert.equal(freshPageTarget({ ...p, path: '/deleting' }), null);
  assert.equal(freshPageTarget({ ...p, challengeOpen: true }), null);
  assert.equal(freshPageTarget({ ...p, signedIn: false }), null);
  assert.equal(freshPageTarget({ ...p, scriptLoaded: false }), null);
});

test('updater: unfinished photo work blocks a reload', () => {
  const f = { path: '/', writesInFlight: 0, photoWork: false, dialogOpen: false, editing: false, visible: true };
  assert.equal(mayReload(f), true);
  assert.equal(mayReload({ ...f, photoWork: true }), false);
  let busy = true;
  trackPhotoWork(() => busy);
  assert.equal(photoWorkPending(), true);
  busy = false;
  assert.equal(photoWorkPending(), false);
});

test('updater: a waiting replace intent counts as photo work until it is taken, cleared or expired', () => {
  let t = 0;
  const store = createReplaceIntentStore(() => t, 1000);
  const intent = { circleId: 'c', postId: 'p' };
  assert.equal(photoWorkPending(), false);
  store.set(intent);
  assert.equal(photoWorkPending(), true);
  assert.deepEqual(store.take(), intent);
  assert.equal(photoWorkPending(), false);
  store.set(intent);
  store.clear();
  assert.equal(photoWorkPending(), false);
  store.set(intent);
  t = 1001;
  assert.equal(photoWorkPending(), false);
});

test('session: one value under one key, whatever its size', async () => {
  const held = new Map<string, string>();
  const store = createSessionStore(() => ({
    getItem: (k) => held.get(k) ?? null,
    setItem: (k, v) => void held.set(k, v),
    removeItem: (k) => void held.delete(k),
  }));
  const big = 'x'.repeat(20_000);
  await store.setItem('ourviyo-auth', big);
  assert.deepEqual([...held.keys()], ['ourviyo-auth']);
  assert.equal(await store.getItem('ourviyo-auth'), big);
  await store.removeItem('ourviyo-auth');
  assert.equal(held.size, 0);
});

test('updater: a send counts as photo work between its calls and while it drains after being left', () => {
  const never = () => new Promise<never>(() => {});
  let finish = () => {};
  const variant = { uri: 'blob:test', bytes: new Uint8Array(1), width: 1, height: 1 };
  const runner = createRunner(
    { display: variant, thumb: variant, dispose() {} },
    { source: 'library' },
    [{ circleId: 'c1', circleName: 'One', requestId: 'r1', replacePostId: null, canReplace: false, expected: null }],
    null,
    {
      api: { begin: never, upload: never, commit: never, getState: never },
      newId: () => 'r1',
      now: () => 0,
      onChange() {},
      setTimer: (fn: () => void) => {
        finish = fn;
        return () => {};
      },
    },
  );
  assert.equal(photoWorkPending(), false);
  runner.pause();
  runner.start();
  assert.equal(runner.inFlight(), 0);
  assert.equal(photoWorkPending(), true); // no call is running, but the send is not over
  runner.cancel('now');
  finish();
  assert.equal(photoWorkPending(), false);
});
