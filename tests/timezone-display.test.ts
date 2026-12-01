import assert from 'node:assert/strict';
import { test } from 'node:test';

import { formatOffset, friendlyZoneName, offsetMinutes, zoneSummary } from '../src/features/profile/timezones.ts';

const at = (iso: string) => new Date(iso);

test('offsets: whole, half-hour and quarter-hour zones', () => {
  assert.equal(offsetMinutes('Asia/Kolkata', at('2026-07-01T00:00:00Z')), 330);
  assert.equal(offsetMinutes('Asia/Kathmandu', at('2026-07-01T00:00:00Z')), 345);
  assert.equal(offsetMinutes('Pacific/Chatham', at('2026-07-01T00:00:00Z')), 765); // +12:45 standard
  assert.equal(offsetMinutes('Pacific/Chatham', at('2026-01-15T00:00:00Z')), 825); // +13:45 daylight time
  assert.equal(offsetMinutes('Pacific/Kiritimati', at('2026-07-01T00:00:00Z')), 840);
  assert.equal(offsetMinutes('Etc/GMT+12', at('2026-07-01T00:00:00Z')), -720);
  assert.equal(offsetMinutes('UTC', at('2026-07-01T00:00:00Z')), 0);
});

test('offsets follow DST in both hemispheres (the same zone differs by season)', () => {
  assert.equal(offsetMinutes('America/New_York', at('2026-07-01T12:00:00Z')), -240);
  assert.equal(offsetMinutes('America/New_York', at('2026-01-15T12:00:00Z')), -300);
  assert.equal(offsetMinutes('Europe/London', at('2026-07-01T12:00:00Z')), 60);
  assert.equal(offsetMinutes('Europe/London', at('2026-01-15T12:00:00Z')), 0);
  assert.equal(offsetMinutes('Australia/Lord_Howe', at('2026-01-15T00:00:00Z')), 660); // +11 DST (half-hour DST shift)
  assert.equal(offsetMinutes('Australia/Lord_Howe', at('2026-07-01T00:00:00Z')), 630);
  assert.equal(offsetMinutes('Australia/Sydney', at('2026-01-15T00:00:00Z')), 660);
});

test('DST transition instants are exact', () => {
  assert.equal(offsetMinutes('America/New_York', at('2026-03-08T06:59:59Z')), -300);
  assert.equal(offsetMinutes('America/New_York', at('2026-03-08T07:00:00Z')), -240);
});

test('an unknown zone gives null (no fake offset)', () => {
  assert.equal(offsetMinutes('Mars/Base', at('2026-07-01T00:00:00Z')), null);
});

test('formatting and friendly names', () => {
  assert.equal(formatOffset(330), 'UTC+5:30'); assert.equal(formatOffset(-240), 'UTC-4'); assert.equal(formatOffset(0), 'UTC');
  assert.equal(formatOffset(765), 'UTC+12:45'); assert.equal(formatOffset(-570), 'UTC-9:30');
  assert.equal(friendlyZoneName('Asia/Kolkata'), 'Kolkata');
  assert.equal(friendlyZoneName('America/Argentina/Buenos_Aires'), 'Buenos Aires');
  assert.equal(friendlyZoneName('UTC'), 'UTC');
  assert.deepEqual(zoneSummary('Asia/Kolkata', at('2026-07-01T00:00:00Z')), { title: 'Kolkata', subtitle: 'UTC+5:30 · Asia/Kolkata' });
  assert.deepEqual(zoneSummary('America/New_York', at('2026-07-01T12:00:00Z')), { title: 'New York', subtitle: 'UTC-4 · America/New York' });
});
