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
  assert.deepEqual(ok, { ok: true, kind: 'highlight', storyId: S });
  assert.deepEqual(parseNotificationData({ v: 1, k: 'capture', t: TAG }, TAG), { ok: true, kind: 'capture', storyId: null });
  assert.deepEqual(parseNotificationData({ v: 1, k: 'capture', s: S, t: TAG }, TAG), { ok: true, kind: 'capture', storyId: null }, 'a capture never carries a story');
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
  assert.equal(routeForNotification({ ok: true, kind: 'capture', storyId: null }), '/');
  assert.equal(routeForNotification({ ok: true, kind: 'highlight', storyId: null }), '/');
  assert.equal(routeForNotification({ ok: true, kind: 'highlight', storyId: S }), `/story/${S}`);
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
  assert.equal(shouldOfferAsk('undetermined', EMPTY_ASK, now), false, 'never before a first share');
  const shared = afterFirstShare(EMPTY_ASK, now);
  assert.equal(shouldOfferAsk('undetermined', shared, now), true);
  for (const p of ['granted', 'denied', 'unavailable'] as const) assert.equal(shouldOfferAsk(p, shared, now), false, p);
  assert.equal(afterFirstShare(shared, now + 5).firstShareAt, now, 'the first share is recorded once');
  const snoozed = afterNotNow(shared, now);
  assert.equal(shouldOfferAsk('undetermined', snoozed, now + 13 * 86_400_000), false);
  assert.equal(shouldOfferAsk('undetermined', snoozed, now + 14 * 86_400_000), true);
  let s = shared;
  for (let i = 0; i < 5; i += 1) s = afterNotNow(s, now);
  assert.equal(shouldOfferAsk('undetermined', s, now + 999 * 86_400_000), false, 'after three declines it stays quiet');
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
