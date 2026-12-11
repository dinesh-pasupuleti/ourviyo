import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DIP_MS, entryTransition, PUSH_MAX, sceneMoves, sceneOpacity, singleTransform, tileDelay, tileStyle } from '../src/features/story/motion.ts';

test('non-repetition: no two consecutive scenes share a move, deterministic', () => {
  const variants = [1, 2, 3, 0, 1, 2, 2, 3, 0, 0, 1, 1, 2, 3, 3];
  const m = sceneMoves(variants);
  for (let i = 1; i < m.length; i++) assert.notEqual(m[i], m[i - 1], `scene ${i}`);
  assert.deepEqual(sceneMoves(variants), m);
  assert.ok(m.every((x) => x >= 0 && x <= 3));
});

test('transitions: dissolve only between singles of one chapter; dip otherwise; cut under reduced motion', () => {
  assert.equal(entryTransition({ k: 1, chapter: 0 }, { k: 1, chapter: 0 }, false), 'dissolve');
  assert.equal(entryTransition({ k: 1, chapter: 0 }, { k: 1, chapter: 1 }, false), 'dip');
  assert.equal(entryTransition({ k: 3, chapter: 0 }, { k: 1, chapter: 0 }, false), 'dip');
  assert.equal(entryTransition(null, { k: 1, chapter: 0 }, false), 'dip');
  assert.equal(entryTransition({ k: 1, chapter: 0 }, { k: 1, chapter: 0 }, true), 'cut');
});

test('scene opacity: fully visible for at least 1.8 s even at the 2.8 s floor', () => {
  const ms = 2800;
  let visible = 0;
  for (let t = -700; t <= ms; t += 10) if (sceneOpacity(t, ms, 'dissolve', true, false) >= 0.999) visible += 10;
  assert.ok(visible >= 1800, `visible ${visible} ms`);
  assert.equal(sceneOpacity(ms - DIP_MS / 2, ms, 'dip', true, false) < 1, true, 'dips at the end');
  assert.equal(sceneOpacity(0, ms, 'cut', false, false), 1);
});

test('single moves never exceed 5 percent scale and translation stays inside the overscan', () => {
  for (let move = 0; move < 4; move++) for (let t = 0; t <= 5000; t += 50) {
    const s = singleTransform(t, 5000, move, false);
    assert.ok(s.scale >= 1 && s.scale <= 1 + PUSH_MAX + 1e-9);
    assert.ok(Math.abs(s.tx) <= (s.scale - 1) / 2 + 1e-9 && Math.abs(s.ty) <= (s.scale - 1) / 2 + 1e-9);
  }
  assert.deepEqual(singleTransform(2000, 5000, 0, true), { scale: 1, tx: 0, ty: 0 }, 'reduced motion: still');
});

test('tile entries: staggered, settle to rest, hero never reverses', () => {
  assert.equal(tileDelay(5, 6, 3), 900, 'the last tile of six in the cascade starts at 900 ms');
  assert.equal(tileDelay(1, 2, 0), 180);
  const rest = tileStyle(4000, 4000, 0, 0, true, false, false, 16);
  assert.deepEqual([rest.opacity, rest.tx, rest.ty, rest.imageScale], [1, 0, 0, 1]);
  let prev = 0;
  for (let t = 0; t <= 4000; t += 100) {
    const h = tileStyle(t, 4000, 0, 0, true, true, false, 16).imageScale;
    assert.ok(h >= prev - 1e-9 && h <= 1.03 + 1e-9);
    prev = h;
  }
  const reduced = tileStyle(200, 4000, 500, 2, false, true, true, 16);
  assert.deepEqual([reduced.tx, reduced.ty, reduced.imageScale], [0, 0, 1]);
});
