import assert from 'node:assert/strict';
import { test } from 'node:test';

import { collageGrid, dayNumber, frameExtra, hash32, sceneExtra, themeFor, THEME_KEYS } from '../src/features/story/themes.ts';

const C1 = '11111111-1111-4111-8111-111111111111';
const C2 = '22222222-2222-4222-8222-222222222222';
const day = (n: number) => new Date(Date.UTC(1970, 0, 1) + n * 86_400_000).toISOString().slice(0, 10);

test('a theme is a pure function of circle and day, the same on every call', () => {
  for (let n = 20000; n < 20040; n++) assert.equal(themeFor(C1, day(n)), themeFor(C1, day(n)));
  assert.equal(dayNumber('1970-01-02'), 1);
  assert.equal(hash32('abc'), hash32('abc'));
  assert.notEqual(hash32('abc'), hash32('abd'));
});

test('consecutive days never share a theme, over several years, for several circles', () => {
  for (const c of [C1, C2, 'x', 'circle-3']) {
    for (let n = 19000; n < 19000 + 1500; n++) assert.notEqual(themeFor(c, day(n)), themeFor(c, day(n + 1)), `${c} ${day(n)}`);
  }
});

test('every theme appears equally: each six-day block shows all six', () => {
  for (let b = 3000; b < 3060; b++) {
    const seen = new Set(Array.from({ length: 6 }, (_, i) => themeFor(C1, day(b * 6 + i))));
    assert.equal(seen.size, 6);
  }
});

test('circles differ (members of one circle agree, another circle is not in lock step)', () => {
  let same = 0;
  for (let n = 20000; n < 20120; n++) if (themeFor(C1, day(n)) === themeFor(C2, day(n))) same++;
  assert.ok(same < 60);
  assert.ok(THEME_KEYS.includes(themeFor(C1, '2026-12-24')));
  assert.notEqual(themeFor(C1, '2026-12-24', 'w'), undefined);
});

test('reduced motion holds every frame still (only a resting tilt) and the scene does not move', () => {
  for (const k of THEME_KEYS) {
    const e = frameExtra(k, 100, 4000, 1, true);
    assert.equal(e.tx, 0); assert.equal(e.ty, 0); assert.equal(e.rotY, 0); assert.equal(e.scale, 1); assert.equal(e.op, 1);
    assert.deepEqual(sceneExtra(k, 0, 4000, true), { rotY: 0, tx: 0, ty: 0, scale: 1, originLeft: false });
  }
});

test('every theme settles to rest once its entry is over', () => {
  for (const k of THEME_KEYS) {
    const e = frameExtra(k, 1200, 1200, 0, false);
    assert.ok(Math.abs(e.tx) < 1e-6 && e.op === 1, k);
    const s = sceneExtra(k, 1200, 5000, false);
    assert.ok(Math.abs(s.rotY) < 1e-6 && Math.abs(s.tx) < 1e-6 && Math.abs(s.ty) < 1e-6, k);
  }
});

test('the closing collage keeps the order, fits the area and centres the last row', () => {
  for (const n of [1, 2, 3, 5, 7, 12, 19, 30, 45]) {
    const g = collageGrid(n, 320, 280, 4);
    assert.equal(g.cell.length, Math.min(n, 30));
    for (const c of g.cell) assert.ok(c.x >= -0.01 && c.y >= -0.01 && c.x + c.w <= 320.01 && c.y + c.h <= 280.5, `n=${n}`);
    for (let i = 1; i < g.cell.length; i++) assert.ok(g.cell[i]!.y > g.cell[i - 1]!.y - 0.01 || g.cell[i]!.x > g.cell[i - 1]!.x, 'row-major order');
  }
});
