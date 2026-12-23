import assert from 'node:assert/strict';
import { test } from 'node:test';

import { afterFirstShare, afterNotNow, EMPTY_ASK, parseAskStore, serializeAskStore, shouldOfferAsk } from '../src/features/notifications/ask-state.ts';
import { emitNotificationArrived, subscribeNotificationArrived } from '../src/features/notifications/events.ts';
import { FOREGROUND_BEHAVIOR, parseNotificationData, routeForNotification } from '../src/features/notifications/payload.ts';
import { formatTime, isValidWindow, parseTime, stepTime, windowLabel } from '../src/features/notifications/quiet-hours.ts';

const TAG = 'abcdef0123456789';
const S = '22222222-2222-4222-8222-222222222222';

test('payload: only the exact allow-list shape from this account is accepted', () => {
  const ok = parseNotificationData({ v: 1, k: 'highlight', s: S, t: TAG }, TAG);
  assert.deepEqual(ok, { ok: true, kind: 'highlight', storyId: S, postId: null, commentId: null, itemId: null });
  assert.deepEqual(parseNotificationData({ v: 1, k: 'capture', t: TAG }, TAG), { ok: true, kind: 'capture', storyId: null, postId: null, commentId: null, itemId: null });
  assert.deepEqual(parseNotificationData({ v: 1, k: 'capture', s: S, t: TAG }, TAG), { ok: true, kind: 'capture', storyId: null, postId: null, commentId: null, itemId: null }, 'a capture never carries a story');
  for (const bad of [null, 'x', [], {}, { v: 2, k: 'capture', t: TAG }, { v: 1, k: 'url', t: TAG }, { v: 1, k: 'capture' }, { v: 1, k: 'capture', t: 'zz' }, { v: 1, k: 'highlight', s: 'not-a-uuid', t: TAG }, { v: 1, k: 'highlight', s: 5, t: TAG }]) {
    assert.deepEqual(parseNotificationData(bad, TAG), { ok: false, reason: 'invalid' }, JSON.stringify(bad));
  }
});

test('payload: another account or an unverified tag is never acted on', () => {
  assert.deepEqual(parseNotificationData({ v: 1, k: 'capture', t: '0123456789abcdef' }, TAG), { ok: false, reason: 'other_account' });
  assert.deepEqual(parseNotificationData({ v: 1, k: 'capture', t: TAG }, null), { ok: false, reason: 'unverified' });
  assert.deepEqual(parseNotificationData({ v: 1, k: 'capture', t: TAG }, 'short'), { ok: false, reason: 'unverified' });
});

test('routing: reminders open Home, a highlight opens its story, never an arbitrary URL', () => {
  assert.equal(routeForNotification({ ok: true, kind: 'capture', storyId: null, postId: null, commentId: null, itemId: null }), '/');
  assert.equal(routeForNotification({ ok: true, kind: 'highlight', storyId: null, postId: null, commentId: null, itemId: null }), '/');
  assert.equal(routeForNotification({ ok: true, kind: 'highlight', storyId: S, postId: null, commentId: null, itemId: null }), `/story/${S}`);
  const data = { v: 1, k: 'highlight', s: S, t: TAG, url: 'https://evil.example' };
  const p = parseNotificationData(data, TAG);
  assert.ok(p.ok && routeForNotification(p) === `/story/${S}`, 'an extra url field is ignored');
});

test('foreground: nothing is shown by the system', () => {
  assert.deepEqual(FOREGROUND_BEHAVIOR, { shouldShowBanner: false, shouldShowList: false, shouldPlaySound: false, shouldSetBadge: false });
});

test('events: listeners are isolated and removable', () => {
  let a = 0;
  let b = 0;
  const off = subscribeNotificationArrived(() => { a += 1; });
  subscribeNotificationArrived(() => { throw new Error('x'); });
  subscribeNotificationArrived(() => { b += 1; });
  emitNotificationArrived();
  off();
  emitNotificationArrived();
  assert.deepEqual([a, b], [1, 2]);
});

test('ask: contextual, once the permission is undetermined, snoozed after "Not now", capped', () => {
  const now = 1_000_000;
  assert.equal(shouldOfferAsk('undetermined', false, EMPTY_ASK, now), false, 'never before a first share');
  const shared = afterFirstShare(EMPTY_ASK, now);
  assert.equal(shouldOfferAsk('undetermined', false, shared, now), true);
  for (const p of ['denied', 'unavailable'] as const) assert.equal(shouldOfferAsk(p, false, shared, now), false, p);
  assert.equal(shouldOfferAsk('granted', false, shared, now), true, 'Android 12 and older (or a previous account) already granted: the ask still appears, and only records the in-app opt-in');
  assert.equal(shouldOfferAsk('granted', true, shared, now), false, 'already opted in');
  assert.equal(shouldOfferAsk('undetermined', true, shared, now), false, 'opted in is opted in');
  assert.equal(afterFirstShare(shared, now + 5).firstShareAt, now, 'the first share is recorded once');
  const snoozed = afterNotNow(shared, now);
  assert.equal(shouldOfferAsk('undetermined', false, snoozed, now + 13 * 86_400_000), false);
  assert.equal(shouldOfferAsk('undetermined', false, snoozed, now + 14 * 86_400_000), true);
  let s = shared;
  for (let i = 0; i < 5; i += 1) s = afterNotNow(s, now);
  assert.equal(shouldOfferAsk('undetermined', false, s, now + 999 * 86_400_000), false, 'after three declines it stays quiet');
});

test('ask store: stored text is validated', () => {
  assert.deepEqual(parseAskStore(serializeAskStore({ firstShareAt: 5, snoozedUntil: 9, declines: 2 })), { firstShareAt: 5, snoozedUntil: 9, declines: 2 });
  for (const bad of [null, '', 'nope', '[]', '{"firstShareAt":"x","snoozedUntil":-1,"declines":-4}']) {
    assert.deepEqual(parseAskStore(bad), EMPTY_ASK, String(bad));
  }
  assert.equal(parseAskStore('{"declines":99}').declines, 3);
});

test('quiet hours helpers', () => {
  assert.equal(parseTime('22:00:00'), '22:00');
  assert.equal(parseTime('07:15'), '07:15');
  for (const bad of ['24:00', '22:10', '7:00', null, 5, '22:00:30']) assert.equal(parseTime(bad), null, String(bad));
  assert.equal(stepTime('23:45', 1), '00:00');
  assert.equal(stepTime('00:00', -1), '23:45');
  assert.equal(stepTime('10:00', 4), '11:00');
  assert.equal(formatTime('00:00'), '12:00 am');
  assert.equal(formatTime('12:30'), '12:30 pm');
  assert.equal(formatTime('22:00'), '10:00 pm');
  assert.equal(windowLabel('22:00', '07:00'), '10:00 pm to 7:00 am');
  assert.equal(isValidWindow('22:00', '07:00'), true);
  assert.equal(isValidWindow('08:00', '08:00'), false);
});

import { isPushSupported, looksLikeExpoToken, platformOf, REFRESH_MS, shouldRegister } from '../src/features/notifications/registration.ts';

test('registration: re-register when the pair changes or after the refresh interval, never in a tight loop', () => {
  const T = 'ExponentPushToken[abcdefghij0001]';
  const last = { userId: 'u1', token: T, at: 1_000 };
  assert.equal(shouldRegister(null, 'u1', T, 1_000), true);
  assert.equal(shouldRegister(last, 'u1', T, 1_000 + REFRESH_MS - 1), false);
  assert.equal(shouldRegister(last, 'u1', T, 1_000 + REFRESH_MS), true);
  assert.equal(shouldRegister(last, 'u2', T, 1_001), true, 'a different account on the same device always registers (the token moves)');
  assert.equal(shouldRegister(last, 'u1', 'ExponentPushToken[abcdefghij0002]', 1_001), true, 'a rotated token registers at once');
});

test('registration: only real platforms, never Expo Go, only well-formed tokens', () => {
  assert.equal(platformOf('ios'), 'ios');
  assert.equal(platformOf('android'), 'android');
  assert.equal(platformOf('web'), null);
  assert.equal(isPushSupported('android', 'storeClient'), false, 'Android Expo Go cannot receive remote push');
  assert.equal(isPushSupported('ios', 'storeClient'), false, 'an iOS Expo Go token would belong to Expo Go, not this app');
  assert.equal(isPushSupported('ios', 'bare'), true);
  assert.equal(isPushSupported('android', null), true);
  assert.equal(isPushSupported('android', 'standalone'), true);
  assert.equal(isPushSupported('web', null), false);
  assert.equal(looksLikeExpoToken('ExponentPushToken[abcdefghij0001]'), true);
  for (const bad of ['', 'nope', 'ExponentPushToken[short]', 'ExponentPushToken[abc def ghij1234]', 'FcmToken[abcdefghijklmnop]']) assert.equal(looksLikeExpoToken(bad), false, bad);
});

import { createSeen, decideTap } from '../src/features/notifications/tap.ts';
import { emitAskChanged, subscribeAskChanged } from '../src/features/notifications/events.ts';

test('tap: a launch tap WAITS for the restored session, then is checked against this account', () => {
  const data = { v: 1, k: 'highlight', s: S, t: TAG };
  assert.deepEqual(decideTap('initializing', null, data, 'splash'), { action: 'wait' }, 'never thrown away while the session is restored');
  assert.deepEqual(decideTap('signedOut', null, data, 'auth'), { action: 'discard' });
  assert.deepEqual(decideTap('signedIn', null, data, 'app'), { action: 'need_tag' });
  assert.deepEqual(decideTap('signedIn', TAG, data, 'app'), { action: 'open', target: `/story/${S}`, now: true });
  assert.deepEqual(decideTap('signedIn', TAG, data, 'onboarding'), { action: 'open', target: `/story/${S}`, now: false }, 'opened once the app group is available');
  assert.deepEqual(decideTap('signedIn', '0123456789abcdef', data, 'app'), { action: 'ignore', reason: 'other_account' });
  assert.deepEqual(decideTap('signedIn', TAG, { v: 1, k: 'url' }, 'app'), { action: 'ignore', reason: 'invalid' });
  assert.deepEqual(decideTap('signedIn', TAG, { v: 1, k: 'capture', t: TAG }, 'app'), { action: 'open', target: '/', now: true });
});

test('tap: one notification never navigates twice', () => {
  const seen = createSeen(2);
  assert.equal(seen('a'), false);
  assert.equal(seen('a'), true);
  seen('b'); seen('c');
  assert.equal(seen('a'), false, 'only the last few are remembered');
});

test('payload: case, length and newline tricks are rejected', () => {
  const up = TAG.toUpperCase();
  for (const bad of [{ v: 1, k: 'capture', t: up }, { v: 1, k: 'capture', t: TAG + '0' }, { v: 1, k: 'capture', t: TAG.slice(1) }, { v: 1, k: 'capture', t: TAG + '\n' }, { v: '1', k: 'capture', t: TAG },
                     { v: 1, k: 5, t: TAG }, { v: 1, k: 'highlight', s: 'ABCDEF01-2222-4222-8222-222222222222', t: TAG }, { v: 1, k: 'highlight', s: S + '\n', t: TAG }, { v: 1, k: 'capture', t: 'a'.repeat(10_000) }]) {
    assert.deepEqual(parseNotificationData(bad, TAG), { ok: false, reason: 'invalid' }, JSON.stringify(bad).slice(0, 60));
  }
  assert.deepEqual(parseNotificationData({ v: 1, k: 'capture', t: TAG }, up), { ok: false, reason: 'unverified' }, 'an own tag in the wrong shape is never trusted');
  assert.deepEqual(parseNotificationData({ v: 1, k: 'highlight', t: TAG }, TAG), { ok: true, kind: 'highlight', storyId: null, postId: null, commentId: null, itemId: null });
});

test('registration: token shape boundaries', () => {
  const body = (n: number) => `ExponentPushToken[${'a'.repeat(n)}]`;
  assert.equal(looksLikeExpoToken(body(9)), false);
  assert.equal(looksLikeExpoToken(body(10)), true);
  assert.equal(looksLikeExpoToken(body(200)), true);
  assert.equal(looksLikeExpoToken(body(201)), false);
  assert.equal(looksLikeExpoToken('ExpoPushToken[abcdefghij1234]'), true);
  assert.equal(looksLikeExpoToken(body(12) + '\n'), false);
});

test('quiet hours: edges', () => {
  for (const bad of ['12:60', ' 22:00', '23:45:01']) assert.equal(parseTime(bad), null, bad);
  assert.equal(parseTime('00:00'), '00:00');
  assert.equal(parseTime('23:45:00'), '23:45');
  assert.equal(stepTime('10:00', 97), '10:15', '97 steps = 24h 15m');
  assert.equal(stepTime('10:00', -97), '09:45');
  assert.equal(formatTime('12:00'), '12:00 pm');
  assert.equal(formatTime('11:45'), '11:45 am');
  assert.equal(isValidWindow('99:00', '07:00'), false);
});

test('ask: boundaries and hostile stored values', () => {
  const now = 5_000_000;
  const snoozed = { firstShareAt: 1, snoozedUntil: now, declines: 1 };
  assert.equal(shouldOfferAsk('undetermined', false, snoozed, now - 1), false);
  assert.equal(shouldOfferAsk('undetermined', false, snoozed, now), true, 'the boundary instant is allowed');
  assert.deepEqual(parseAskStore('null'), EMPTY_ASK);
  assert.equal(parseAskStore('{"declines":2.5}').declines, 0);
  assert.equal(parseAskStore('{"firstShareAt":1e999}').firstShareAt, null, 'a non-finite number is dropped');
});

test('events: unsubscribing during an emit and twice is safe; the ask channel is separate', () => {
  let n = 0;
  const off = subscribeNotificationArrived(() => { n += 1; off(); });
  emitNotificationArrived(); emitNotificationArrived(); off();
  assert.equal(n, 1);
  let a = 0;
  const offA = subscribeAskChanged(() => { a += 1; });
  emitNotificationArrived();
  assert.equal(a, 0);
  emitAskChanged();
  assert.equal(a, 1);
  offA(); offA();
});

const PH = '33333333-3333-4333-8333-333333333333';
const CM = '44444444-4444-4444-8444-444444444444';

test('comment and reply notifications: ids only, validated, routed to the photo and thread', () => {
  for (const k of ['comment', 'reply'] as const) {
    const p = parseNotificationData({ v: 1, k, s: S, p: PH, m: CM, t: TAG }, TAG);
    assert.deepEqual(p, { ok: true, kind: k, storyId: S, postId: PH, commentId: CM, itemId: null });
    assert.ok(p.ok && routeForNotification(p) === `/story/${S}/photo/${PH}?comment=${CM}`);
    // several comments or replies (no ids): Home
    const many = parseNotificationData({ v: 1, k, t: TAG }, TAG);
    assert.ok(many.ok && routeForNotification(many) === '/');
    // a half-specified target never becomes a deep link
    const half = parseNotificationData({ v: 1, k, s: S, p: PH, t: TAG }, TAG);
    assert.ok(half.ok && routeForNotification(half) === '/' && half.postId === null);
    for (const bad of [{ p: 'x' }, { m: 'x' }, { p: 5 }, { s: 'x' }]) {
      assert.deepEqual(parseNotificationData({ v: 1, k, s: S, p: PH, m: CM, t: TAG, ...bad }, TAG), { ok: false, reason: 'invalid' }, JSON.stringify(bad));
    }
    assert.deepEqual(parseNotificationData({ v: 1, k, s: S, p: PH, m: CM, t: '0123456789abcdef' }, TAG), { ok: false, reason: 'other_account' });
  }
  const evil = parseNotificationData({ v: 1, k: 'reply', s: S, p: PH, m: CM, t: TAG, url: 'https://evil.example', path: '/admin' }, TAG);
  assert.ok(evil.ok && !routeForNotification(evil).includes('evil') && !routeForNotification(evil).includes('admin'), 'extra fields are ignored');
});

const IT = '55555555-5555-4555-8555-555555555555';

test('the exact item travels with the thread; older notifications (no item) still open the thread', () => {
  const p = parseNotificationData({ v: 1, k: 'reply', s: S, p: PH, m: CM, i: IT, t: TAG }, TAG);
  assert.deepEqual(p, { ok: true, kind: 'reply', storyId: S, postId: PH, commentId: CM, itemId: IT });
  assert.ok(p.ok && routeForNotification(p) === `/story/${S}/photo/${PH}?comment=${CM}&item=${IT}`);
  const old = parseNotificationData({ v: 1, k: 'reply', s: S, p: PH, m: CM, t: TAG }, TAG);
  assert.ok(old.ok && old.itemId === null && routeForNotification(old) === `/story/${S}/photo/${PH}?comment=${CM}`);
  assert.deepEqual(parseNotificationData({ v: 1, k: 'reply', s: S, p: PH, m: CM, i: 'x', t: TAG }, TAG), { ok: false, reason: 'invalid' });
  // an item without a full target never becomes a link
  const lone = parseNotificationData({ v: 1, k: 'comment', i: IT, t: TAG }, TAG);
  assert.ok(lone.ok && routeForNotification(lone) === '/' && lone.itemId === null);
});

test('a repeated tap is a new address only for comment and reply links', async () => {
  const { decideTap } = await import('../src/features/notifications/tap.ts');
  const d = decideTap('signedIn', TAG, { v: 1, k: 'reply', s: S, p: PH, m: CM, i: IT, t: TAG }, 'app', '7');
  assert.ok(d.action === 'open' && d.target === `/story/${S}/photo/${PH}?comment=${CM}&item=${IT}&n=7`);
  const h = decideTap('signedIn', TAG, { v: 1, k: 'highlight', s: S, t: TAG }, 'app', '7');
  assert.ok(h.action === 'open' && h.target === `/story/${S}`);
  const none = decideTap('signedIn', TAG, { v: 1, k: 'reply', s: S, p: PH, m: CM, t: TAG }, 'app');
  assert.ok(none.action === 'open' && none.target === `/story/${S}/photo/${PH}?comment=${CM}`);
});
