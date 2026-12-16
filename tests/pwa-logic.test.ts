// Pure rules of the iPhone web app: invitation paste, push support and hand-off, when an update may reload, and who sees the install page.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { parseInviteLink } from '../src/features/circles/invite-code.web.ts';
import { buildShareMessage } from '../src/features/circles/invite-code.ts';
import { fromBase64Url, parseSubscription, parseVapidKey, parseWorkerMessage, readClickHash, webPushSupported } from '../src/features/notifications/web-push/logic.ts';
import { isAppleMobile, shouldExplainInstall } from '../src/features/web/platform.ts';
import { mayReload, parseVersion } from '../src/features/web/update-rule.ts';

const CODE = 'ABCDEFGHJKMNPQRSTVWX';

test('the Join field takes the code out of a whole shared message, a link, or a bare code', () => {
  const message = buildShareMessage('Weekend crew', CODE);
  for (const text of [message, message.replace(/\n+/g, ' '), message.replace(/\n+/g, ''), `ourviyo://join?code=${CODE}`, `https://example.test/#code=${CODE}`, 'here you go: abcde-fghjk-mnpqr-stvwx thanks', 'Invite code: ABCDE FGHJK MNPQR STVWX']) {
    assert.equal(parseInviteLink(text), CODE, text);
  }
});
test('ordinary typing is left alone', () => {
  for (const text of ['', null, 'ABCDE', 'ABCDE-FGH', 'join my circle please', 'code=short']) assert.equal(parseInviteLink(text), null, String(text));
});

const vapid = Buffer.from([4, ...new Array<number>(64).fill(9)]).toString('base64url');
test('web push is offered only where it can work', () => {
  const all = { hasServiceWorker: true, hasPushManager: true, hasNotification: true, appleMobile: true, standalone: true, vapidKey: parseVapidKey(vapid) };
  assert.equal(webPushSupported(all), true);
  assert.equal(webPushSupported({ ...all, standalone: false }), false);
  assert.equal(webPushSupported({ ...all, appleMobile: false, standalone: false }), true);
  for (const off of [{ hasServiceWorker: false }, { hasPushManager: false }, { hasNotification: false }, { vapidKey: null }]) assert.equal(webPushSupported({ ...all, ...off }), false);
});
test('VAPID key and subscription shapes are validated', () => {
  assert.equal(parseVapidKey(undefined), null);
  assert.equal(parseVapidKey('abc'), null);
  assert.equal(parseVapidKey(Buffer.alloc(65).toString('base64url')), null);
  assert.equal(fromBase64Url('not base64!'), null);
  const good = { endpoint: 'https://web.push.apple.com/x', keys: { p256dh: vapid, auth: Buffer.alloc(16, 1).toString('base64url') } };
  assert.deepEqual(parseSubscription(good), { endpoint: good.endpoint, ...good.keys });
  for (const bad of [null, {}, { ...good, endpoint: 'http://web.push.apple.com/x' }, { ...good, keys: null }, { ...good, keys: { ...good.keys, auth: 'AAAA' } }, { ...good, keys: { ...good.keys, p256dh: 'AAAA' } }]) assert.equal(parseSubscription(bad), null);
});
test('the click hand-off is read as data only', () => {
  const data = { v: 1, k: 'capture', t: '0123456789abcdef' };
  assert.deepEqual(readClickHash('#ovn=' + encodeURIComponent(JSON.stringify(data))), { found: true, data });
  assert.deepEqual(readClickHash('#ovn=%E0%A4%A'), { found: true, data: null });
  assert.deepEqual(readClickHash('#ovn=' + 'a'.repeat(2000)), { found: true, data: null });
  assert.deepEqual(readClickHash('#other'), { found: false, data: null });
  assert.deepEqual(parseWorkerMessage({ type: 'ourviyo-push-click', data }), { type: 'click', data });
  assert.deepEqual(parseWorkerMessage({ type: 'ourviyo-push-arrived' }), { type: 'arrived' });
  assert.equal(parseWorkerMessage({ type: 'something-else' }), null);
  assert.equal(parseWorkerMessage('x'), null);
});

test('a new build replaces the app only when nothing can be lost', () => {
  const idle = { path: '/', writesInFlight: 0, dialogOpen: false, editing: false, visible: true };
  assert.equal(mayReload(idle), true);
  for (const path of ['/memories', '/settings']) assert.equal(mayReload({ ...idle, path }), true);
  for (const path of ['/add-photo', '/circles/new', '/circles/join', '/delete-account', '/verify', '/email', '/story/abc']) assert.equal(mayReload({ ...idle, path }), false, path);
  for (const busy of [{ writesInFlight: 1 }, { dialogOpen: true }, { editing: true }, { visible: false }]) assert.equal(mayReload({ ...idle, ...busy }), false);
});
test('version.json is validated', () => {
  assert.equal(parseVersion({ v: '7247f8f675c9384fe909' }), '7247f8f675c9384fe909');
  for (const bad of [null, {}, { v: 5 }, { v: '<script>' }, { v: 'short' }, '<!doctype html>']) assert.equal(parseVersion(bad), null);
});

test('the Home Screen explanation is for an iPhone or iPad browser tab only', () => {
  const iphone = { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', platform: 'iPhone', maxTouchPoints: 5, standalone: false };
  assert.equal(shouldExplainInstall(iphone), true);
  assert.equal(shouldExplainInstall({ ...iphone, standalone: true }), false);
  assert.equal(isAppleMobile({ userAgent: 'Mozilla/5.0 (Macintosh)', platform: 'MacIntel', maxTouchPoints: 5 }), true);
  assert.equal(isAppleMobile({ userAgent: 'Mozilla/5.0 (Macintosh)', platform: 'MacIntel', maxTouchPoints: 0 }), false);
  assert.equal(isAppleMobile({ userAgent: 'Mozilla/5.0 (Linux; Android 15)', platform: 'Linux', maxTouchPoints: 5 }), false);
});
