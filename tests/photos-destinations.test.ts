import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildDestinationRows, dayLabel, needsReplaceConfirmation, replaceConfirmation, summarizeToday, todaysPhotos } from '../src/features/photos/destinations.ts';
import { localDateIn, timeOfDay } from '../src/features/photos/eligibility.ts';
import { httpsHostOf, parseSigned } from '../src/features/photos/signed-url-cache.ts';
import type { Contribution, SubmissionOption } from '../src/features/photos/types.ts';

const now = Date.parse('2026-12-01T15:00:00Z');
const opt = (id: string, extra: Partial<SubmissionOption> = {}): SubmissionOption => ({
  circleId: id, localDate: '2026-12-01', hasWindow: true, opensAtMs: Date.parse('2026-12-01T13:00:00Z'), closesAtMs: Date.parse('2026-12-02T13:00:00Z'), photoLimit: 4, used: 1, remaining: 3, sectionCount: null, currentSection: null, sectionStartsAtMs: null, sectionEndsAtMs: null, sectionAvailable: true, nextSectionStartsAtMs: null, ...extra,
});
const mine = (id: string, circle: string, committed: number, extra: Partial<Contribution> = {}): Contribution => ({
  postId: id, circleId: circle, circleName: circle, localDate: '2026-12-01', slot: 1, section: null, caption: null, capturedAtMs: null, committedAtMs: committed, width: 1, height: 1, canRemove: true, canReplace: true, ...extra,
});
const circles = [{ id: 'a', name: 'Family' }, { id: 'b', name: 'Friends' }, { id: 'c', name: 'Work' }, { id: 'd', name: 'Gone' }];
const TZ = 'America/New_York';

test('nothing is ever preselected and rows carry the quota and local deadline', () => {
  const rows = buildDestinationRows(circles.slice(0, 1), [opt('a')], [], { source: 'camera', capture: { kind: 'missing' } }, now, TZ);
  assert.equal(rows[0].quota, '3 of 4 left');
  assert.equal(rows[0].deadline, 'Photos can be added until 8:00 AM tomorrow');
  assert.equal(rows[0].disabledReason, null);
  assert.ok(!('selected' in rows[0]));
});

test('disabled reasons: no option, no window, deadline passed, full without replace', () => {
  const rows = buildDestinationRows(
    circles,
    [opt('a', { hasWindow: false }), opt('b', { closesAtMs: now - 1 }), opt('c', { used: 4, remaining: 0 })],
    [], { source: 'camera', capture: { kind: 'missing' } }, now, TZ);
  assert.match(rows[0].disabledReason ?? '', /right now/);
  assert.match(rows[1].disabledReason ?? '', /deadline/);
  assert.match(rows[2].disabledReason ?? '', /all your photos/);
  assert.match(rows[3].disabledReason ?? '', /Not available/);
});

test('full circle offers replacing the newest own photo only when the server allows it', () => {
  const full = opt('a', { used: 4, remaining: 0 });
  const list = [mine('old', 'a', 1), mine('new', 'a', 5), mine('x', 'a', 9, { canReplace: false }), mine('other', 'b', 99), mine('yesterday', 'a', 100, { localDate: '2026-11-30' })];
  const rows = buildDestinationRows(circles.slice(0, 1), [full], list, { source: 'camera', capture: { kind: 'missing' } }, now, TZ);
  assert.equal(rows[0].replacePostId, 'new');
  assert.equal(rows[0].disabledReason, null);
  assert.match(rows[0].note ?? '', /replaces your most recent/);
});

test('library eligibility is explained per circle and blocked photos offer the camera', () => {
  const old = { source: 'library' as const, capture: { kind: 'instant' as const, iso: '2026-11-01T10:00:00.000Z', local: '2026-11-01T10:00:00', offsetMinutes: 0 } };
  const rows = buildDestinationRows(circles.slice(0, 1), [opt('a')], [], old, now, TZ);
  assert.ok(rows[0].disabledReason && rows[0].offerCamera);
  const local = buildDestinationRows(circles.slice(0, 1), [opt('a')], [], { source: 'library', capture: { kind: 'local', local: '2026-12-01T09:00:00' } }, now, TZ);
  assert.equal(local[0].disabledReason, null);
  assert.match(local[0].note ?? '', /check when this photo was taken/);
  const missing = buildDestinationRows(circles.slice(0, 1), [opt('a')], [], { source: 'library', capture: { kind: 'missing' } }, now, TZ);
  assert.ok(missing[0].offerCamera);
});

test('today summary', () => {
  assert.deepEqual(summarizeToday([], now), { kind: 'none' });
  assert.deepEqual(summarizeToday([opt('a', { hasWindow: false })], now), { kind: 'closed' });
  assert.deepEqual(summarizeToday([opt('a', { remaining: 0, used: 4 })], now), { kind: 'full' });
  const s = summarizeToday([opt('a'), opt('b', { remaining: 0 }), opt('c', { remaining: 2, closesAtMs: now + 1000 })], now);
  assert.deepEqual(s, { kind: 'open', remaining: 5, limitTotal: 8, closesAtMs: now + 1000, circlesOpen: 2 });
});

test('todaysPhotos is per circle and per day, in slot order', () => {
  const o = opt('a');
  const r = todaysPhotos([mine('2', 'a', 1, { slot: 2 }), mine('1', 'a', 2, { slot: 1 }), mine('y', 'a', 3, { localDate: '2026-11-30' }), mine('o', 'b', 4)], o);
  assert.deepEqual(r.map((x) => x.postId), ['1', '2']);
});

test('day labels and time of day', () => {
  assert.equal(dayLabel('2026-12-01', '2026-12-01'), 'Today');
  assert.equal(dayLabel('2026-11-30', '2026-12-01'), 'Yesterday');
  assert.equal(dayLabel('2026-11-27', '2026-12-01'), 'Friday 11/27/2026');
  assert.equal(dayLabel('garbage', null), 'garbage');
  assert.equal(timeOfDay(Date.parse('2026-12-01T15:00:00Z'), TZ), '10:00 AM');
  assert.equal(timeOfDay(0, 'Not/AZone'), null);
  assert.equal(localDateIn(Date.parse('2026-12-01T03:00:00Z'), TZ), '2026-11-30');
  assert.equal(localDateIn(0, 'Not/AZone'), null);
});

test('sign-images responses: https, backend host only, ttl clamped to 300 s', () => {
  const H = 'abc.example.co';
  assert.deepEqual(parseSigned({ urls: { a: `https://${H}/x?t=1` }, expires_in: 300 }, H), { urls: { a: `https://${H}/x?t=1` }, ttlMs: 300_000 });
  assert.deepEqual(parseSigned({ urls: { a: `https://${H.toUpperCase()}/x` } }, H)?.urls, { a: `https://${H.toUpperCase()}/x` });
  const bad = { a: `http://${H}/x`, b: 5, c: 'javascript:alert(1)', d: 'https://evil.example/x', e: `https://${H}.evil.example/x`, f: `https://user@${H}/x`, g: `https://evil.example/${H}` };
  assert.deepEqual(parseSigned({ urls: bad }, H)?.urls, {});
  assert.deepEqual(parseSigned({ urls: { a: `https://${H}/x` } }, null)?.urls, {}); // unknown backend host: fail closed
  assert.equal(parseSigned({ urls: {}, expires_in: 999_999 }, H)?.ttlMs, 300_000);
  assert.equal(parseSigned({ urls: {}, expires_in: 60 }, H)?.ttlMs, 60_000);
  for (const b of [null, 'x', [], { urls: [] }, { urls: null }, {}]) assert.equal(parseSigned(b, H), null);
  assert.equal(httpsHostOf('https://Abc.example.co:443/p'), 'abc.example.co');
  assert.equal(httpsHostOf('http://abc.example.co'), null);
});

test('replace confirmation: needed for any replacing row, names the circles, destructive', () => {
  assert.equal(needsReplaceConfirmation([{ replacePostId: null }]), false);
  assert.equal(replaceConfirmation([{ name: 'A', replacePostId: null }]), null);
  assert.equal(needsReplaceConfirmation([{ replacePostId: null }, { replacePostId: 'p' }]), true);
  const c = replaceConfirmation([{ name: 'Family', replacePostId: 'p' }, { name: 'Work', replacePostId: 'q' }, { name: 'Other', replacePostId: null }]);
  assert.ok(c && c.destructive === true);
  assert.match(c.message, /Family and Work/);
  assert.ok(!c.message.includes('Other'));
});
