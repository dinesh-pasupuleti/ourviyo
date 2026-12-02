import assert from 'node:assert/strict';
import { test } from 'node:test';

import { dailyGrowth, daysToLimit, QUOTA, scenarios, status } from '../scripts/ops/capacity-model.mjs';

test('daily growth and days to limit', () => {
  const g = dailyGrowth({ users: 12, photosPerUserPerDay: 4, utilization: 0.5, circlesPerPhoto: 2, copyBytes: 140_000 });
  assert.equal(g, 6_720_000);
  assert.equal(daysToLimit(0, g, QUOTA.storageBytes), 148);
  assert.equal(daysToLimit(QUOTA.storageBytes, g, QUOTA.storageBytes), 0);
  assert.equal(daysToLimit(10, 0, QUOTA.storageBytes), Infinity);
});

test('scenario grid covers 12 and 15 users at 50% and 100% and is monotonic', () => {
  const rows = scenarios(51_700);
  assert.equal(rows.length, 12);
  assert.deepEqual([...new Set(rows.map((r) => r.users))].sort(), [12, 15]);
  assert.deepEqual([...new Set(rows.map((r) => r.utilization))].sort(), [0.5, 1]);
  const a = rows.find((r) => r.users === 12 && r.utilization === 1 && r.circlesPerPhoto === 2)!;
  const b = rows.find((r) => r.users === 15 && r.utilization === 1 && r.circlesPerPhoto === 2)!;
  assert.ok(b.bytesPerDay > a.bytesPerDay && b.daysTo100 < a.daysTo100);
  assert.ok(a.daysTo70 < a.daysTo100);
});

test('70% warning and over-quota status', () => {
  assert.equal(status(0), 'ok');
  assert.equal(status(699_999_999), 'ok');
  assert.match(status(700_000_000), /WARNING/);
  assert.match(status(1_000_000_000), /OVER QUOTA/);
});
