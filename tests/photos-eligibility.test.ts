import assert from 'node:assert/strict';
import { test } from 'node:test';

import { deadlineClock, deadlineText, explainLibraryPhoto, formatClock, quotaText, timeLeftText } from '../src/features/photos/eligibility.ts';

const win = { opensAtMs: Date.parse('2026-12-01T08:00:00Z'), closesAtMs: Date.parse('2026-12-02T08:00:00Z') };
const now = Date.parse('2026-12-01T15:00:00Z');
const inst = (iso: string) => ({ kind: 'instant' as const, iso, local: iso.slice(0, 19), offsetMinutes: 0 });

test('exact instants are explained against the window', () => {
  assert.equal(explainLibraryPhoto(inst('2026-12-01T12:00:00Z'), win, now).level, 'ok');
  const old = explainLibraryPhoto(inst('2026-11-20T12:00:00Z'), win, now);
  assert.deepEqual([old.level, old.offerCamera], ['blocked', true]);
  assert.match(old.text, /camera/);
  assert.equal(explainLibraryPhoto(inst('2026-12-01T16:00:00Z'), win, now).level, 'blocked'); // future
  assert.match(explainLibraryPhoto(inst('2026-12-01T16:00:00Z'), win, now).text, /future/);
  assert.match(explainLibraryPhoto(inst('2026-12-02T09:00:00Z'), win, Date.parse('2026-12-02T10:00:00Z')).text, /after the deadline/);
  assert.equal(explainLibraryPhoto(inst('2026-12-01T12:00:00Z'), null, now).level, 'info'); // no window known
});

test('local time without an offset is left to the server; missing and invalid offer the camera', () => {
  const l = explainLibraryPhoto({ kind: 'local', local: '2026-12-01T12:00:00' }, win, now);
  assert.deepEqual([l.level, l.offerCamera], ['info', false]);
  assert.match(l.text, /check when this photo was taken when you send it/);
  for (const c of [{ kind: 'missing' as const }, { kind: 'invalid' as const, reason: 'x' }]) {
    const a = explainLibraryPhoto(c, win, now);
    assert.deepEqual([a.level, a.offerCamera], ['blocked', true]);
    assert.match(a.text, /camera/);
  }
});

test('quota wording', () => {
  assert.equal(quotaText(4, 1), '3 of 4 left');
  assert.equal(quotaText(4, 4), 'No photos left today');
  assert.equal(quotaText(6, 9), 'No photos left today');
  assert.equal(quotaText(1, 0), '1 photo left today');
});

test('deadline wording uses the viewer zone, handles DST and half-hour zones, and never uses shortOffset', () => {
  const closes = Date.parse('2026-12-02T13:00:00Z'); // 8:00 AM in New York (EST)
  assert.equal(deadlineText(closes, Date.parse('2026-12-01T15:00:00Z'), 'America/New_York'), 'Photos can be added until 8:00 AM tomorrow');
  assert.equal(deadlineText(closes, Date.parse('2026-12-02T10:00:00Z'), 'America/New_York'), 'Photos can be added until 8:00 AM today');
  assert.equal(deadlineText(Date.parse('2026-12-04T13:00:00Z'), Date.parse('2026-12-01T15:00:00Z'), 'America/New_York'), 'Photos can be added until 8:00 AM Friday');
  assert.equal(deadlineClock(Date.parse('2026-07-02T12:00:00Z'), Date.parse('2026-07-01T15:00:00Z'), 'America/New_York'), '8:00 AM tomorrow'); // EDT
  assert.equal(deadlineClock(Date.parse('2026-12-02T02:30:00Z'), Date.parse('2026-12-01T15:00:00Z'), 'Asia/Kolkata'), '8:00 AM tomorrow');
  assert.equal(deadlineText(closes, closes + 1, 'America/New_York'), 'The deadline has passed');
  assert.equal(deadlineText(closes, now, 'Not/AZone'), 'Photos can be added until the deadline');
  assert.equal(deadlineClock(Date.parse('2026-12-10T05:00:00Z'), Date.parse('2026-12-01T15:00:00Z'), 'UTC'), '5:00 AM Thursday 12/10');
});

test('clock formatting and time left', () => {
  assert.equal(formatClock(new Date(Date.UTC(2026, 0, 1, 0, 5))), '12:05 AM');
  assert.equal(formatClock(new Date(Date.UTC(2026, 0, 1, 12, 0))), '12:00 PM');
  assert.equal(formatClock(new Date(Date.UTC(2026, 0, 1, 20, 30))), '8:30 PM');
  assert.equal(timeLeftText(now + 30_000, now), 'Less than a minute left');
  assert.equal(timeLeftText(now + 60_000, now), '1 minute left');
  assert.equal(timeLeftText(now + 45 * 60_000, now), '45 minutes left');
  assert.equal(timeLeftText(now + 125 * 60_000, now), '2 hours 5 minutes left');
  assert.equal(timeLeftText(now + 60 * 60_000, now), '1 hour left');
  assert.equal(timeLeftText(now - 1, now), 'The deadline has passed');
});
