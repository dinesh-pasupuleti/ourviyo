import assert from 'node:assert/strict';
import { test } from 'node:test';

import { PULL_THRESHOLD, pullProgress, shouldRefresh } from '../src/features/loading/pull.ts';

test('pull progress: nothing at rest or when scrolling down, full at the threshold, never past 1', () => {
  assert.equal(pullProgress(0), 0);
  assert.equal(pullProgress(120), 0);
  assert.equal(pullProgress(-PULL_THRESHOLD / 2), 0.5);
  assert.equal(pullProgress(-PULL_THRESHOLD), 1);
  assert.equal(pullProgress(-500), 1);
  assert.equal(pullProgress(Number.NaN), 0);
  assert.equal(pullProgress(-Infinity), 0);
});

test('a refresh starts only when the pull was long enough when released', () => {
  assert.equal(shouldRefresh(-PULL_THRESHOLD + 1), false);
  assert.equal(shouldRefresh(-PULL_THRESHOLD), true);
  assert.equal(shouldRefresh(-300), true);
  assert.equal(shouldRefresh(0), false);
  assert.equal(shouldRefresh(Number.NaN), false);
});
