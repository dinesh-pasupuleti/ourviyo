import assert from 'node:assert/strict';
import { test } from 'node:test';

import { INPUT_SIZE, judge, toModelInput } from '../src/features/safety/screen-rule.ts';

test('pixels become RGB floats, dropping alpha', () => {
  const rgba = new Uint8Array(INPUT_SIZE * INPUT_SIZE * 4);
  rgba.set([255, 51, 0, 9]);
  const input = toModelInput(rgba);
  assert.equal(input.length, INPUT_SIZE * INPUT_SIZE * 3);
  assert.deepEqual([input[0], Math.round(input[1] * 10) / 10, input[2], input[3]], [1, 0.2, 0, 0]);
  assert.throws(() => toModelInput(new Uint8Array(4)));
});

test('explicit scores are refused; swimwear and ordinary photos are not', () => {
  assert.equal(judge([0, 0.1, 0.1, 0.7, 0.1]), 'explicit');
  assert.equal(judge([0, 0.65, 0.3, 0, 0.05]), 'explicit');
  assert.equal(judge([0, 0, 0.1, 0.1, 0.8]), 'clear');
  assert.equal(judge([0.2, 0, 0.8, 0, 0]), 'clear');
  assert.equal(judge([]), 'unavailable');
  assert.equal(judge([NaN, 0, 0, 0, 0]), 'unavailable');
});
