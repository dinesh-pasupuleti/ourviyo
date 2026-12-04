import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { resolveZoneLess, utcWallClock, withOffset, zoneLessLocal, zoneOffsetMs } from '../scripts/lib/capture-times.mjs';
import { fetchLogs, LIMIT } from '../scripts/lib/logs.mjs';

const ZONES = ['UTC', 'Asia/Kolkata', 'Asia/Kathmandu', 'America/St_Johns', 'Pacific/Chatham', 'Pacific/Kiritimati', 'Etc/GMT+12', 'Australia/Eucla'];
const AT = Date.parse('2026-12-04T11:59:00Z');

test('a zone-less local time built for a zone resolves back to the same instant in that zone', () => {
  for (const tz of ZONES) assert.equal(resolveZoneLess(zoneLessLocal(AT, tz), tz), AT, tz);
});

test('regression (owner run 2026-12-04): a UTC wall clock sent zone-less means another instant outside UTC', () => {
  for (const tz of ZONES) {
    const wrong = resolveZoneLess(utcWallClock(AT), tz);
    assert.equal(AT - wrong, zoneOffsetMs(tz, AT), tz); // shifted by exactly the zone offset (zero only in UTC)
    if (zoneOffsetMs(tz, AT) !== 0) assert.notEqual(wrong, AT, `${tz}: the broken construction must be detectably wrong`);
  }
  assert.equal(zoneLessLocal(AT, 'Asia/Kolkata'), '2026-12-04T17:29:00');
  assert.deepEqual(withOffset(AT, 330), { local: '2026-12-04T17:29:00', offset: 330 });
});

test('capture-time construction does not depend on the time zone of the machine running the suite', () => {
  const code = "import('./scripts/lib/capture-times.mjs').then((m) => process.stdout.write(['Asia/Kolkata', 'America/St_Johns'].map((z) => m.zoneLessLocal(Date.parse('2026-12-04T11:59:00Z'), z)).join(',')))";
  const outputs = ['UTC', 'Pacific/Auckland', 'America/Los_Angeles', 'Asia/Kolkata'].map((TZ) => spawnSync(process.execPath, ['-e', code], { encoding: 'utf8', env: { ...process.env, TZ } }).stdout);
  assert.deepEqual([...new Set(outputs)], ['2026-12-04T17:29:00,2026-12-04T08:29:00']);
});

test('the e2e suite builds its zone-less base capture time from the user zone and checks it', () => {
  const src = readFileSync('scripts/integration/photos-e2e.mjs', 'utf8');
  assert.match(src, /const base = localStr\(tIn\);/);
  assert.match(src, /const localStr = \(ms\) => zoneLessLocal\(ms, A\.tz\);/);
  assert.match(src, /fixture: the zone-less base capture time resolves/);
  for (const m of src.matchAll(/\{ source: 'library', local: ([^,}]+?)\s*\}/g)) {
    assert.doesNotMatch(m[1], /fmtLocal|utcWallClock/, `a zone-less library capture must not use a UTC wall clock: ${m[0]}`);
  }
});

test('log retrieval splits full ranges, reports failures, and never silently caps at the default', () => {
  const full = JSON.stringify(Array.from({ length: LIMIT }, (_, i) => ({ timestamp: '2026-12-04T10:00:00Z', event_message: `x${i}` })));
  const one = JSON.stringify([{ timestamp: '2026-12-04T10:00:00Z', event_message: 'y' }]);
  let calls = 0;
  const r = fetchLogs('ref', 'storage', 0, 3_600_000, { spawn: ((_c: string, args: string[]) => (assert.ok(args.includes('--limit') && args.includes(String(LIMIT))), { status: 0, stdout: calls++ === 0 ? full : one })) as never });
  assert.equal(r.entries.length, 2);
  assert.equal(r.calls, 3);
  assert.equal(r.truncated, 0);
  const bad = fetchLogs('ref', 'storage', 0, 3_600_000, { spawn: (() => ({ status: 1, stdout: '' })) as never });
  assert.equal(bad.failed, 1);
});
