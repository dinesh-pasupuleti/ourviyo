import assert from 'node:assert/strict';
import { test } from 'node:test';

import { assignSlots, fitFor, heroIndex, LAYOUTS, pickTemplate } from '../src/features/story/layouts.ts';

const EPS = 0.001;

test('every layout id g1l0 .. g6l6 is registered', () => {
  for (let k = 1; k <= 6; k++) for (let l = 0; l <= k; l++) assert.ok(LAYOUTS[`g${k}l${l}`]?.length, `g${k}l${l}`);
  assert.equal(Object.keys(LAYOUTS).length, 27);
});

test('geometry of every template: k slots, L landscape, inside the box, no overlap, gutters, exact aspect', () => {
  const problems: string[] = [];
  for (const [id, variants] of Object.entries(LAYOUTS)) {
    const k = Number(id[1]);
    const L = Number(id[3]);
    variants.forEach((tpl, v) => {
      const tag = `${id}#${v}`;
      if (tpl.length !== k) problems.push(`${tag}: ${tpl.length} slots`);
      if (tpl.filter((s) => s.s === 'l').length !== L) problems.push(`${tag}: landscape count`);
      tpl.forEach((s, i) => {
        const [x, y, w, h] = s.r;
        if (x < -EPS || y < -EPS || x + w > 1 + EPS || y + h > 1 + EPS || w <= 0 || h <= 0) problems.push(`${tag} slot ${i}: outside the box`);
        const aspect = w / (2 * h);
        const want = s.s === 'p' ? 0.75 : 4 / 3;
        if (Math.abs(aspect / want - 1) > 0.01) problems.push(`${tag} slot ${i}: aspect ${aspect.toFixed(4)} not ${want.toFixed(4)}`);
      });
      for (let i = 0; i < tpl.length; i++) for (let j = i + 1; j < tpl.length; j++) {
        const [ax, ay, aw, ah] = tpl[i].r;
        const [bx, by, bw, bh] = tpl[j].r;
        const gapX = Math.max(bx - (ax + aw), ax - (bx + bw));
        const gapY = Math.max(by - (ay + ah), ay - (by + bh));
        // separated when at least one axis has a gutter; horizontal gutters are in width units (0.0222), vertical in height units (0.0111)
        const ok = gapX >= 0.02 - EPS || gapY >= 0.010 - EPS;
        if (!ok) problems.push(`${tag} slots ${i}/${j}: overlap or gutter too small (gx ${gapX.toFixed(4)}, gy ${gapY.toFixed(4)})`);
      }
    });
  }
  assert.deepEqual(problems, []);
});

test('template choice: variant mod count, never the same template twice in a row', () => {
  const a = pickTemplate('g2l0', 5, null);
  assert.equal(a?.t, 5 % LAYOUTS.g2l0.length);
  const b = pickTemplate('g2l0', 5, { layout: 'g2l0', t: a!.t });
  assert.notEqual(b?.t, a?.t);
  assert.equal(pickTemplate('g9l0', 0, null), null);
});

test('slot assignment puts landscapes in l slots and portraits in p slots, in order', () => {
  const tpl = LAYOUTS.g3l1[0];
  const photos = [{ id: 'a', landscape: false }, { id: 'b', landscape: true }, { id: 'c', landscape: false }];
  const placed = assignSlots(tpl, photos);
  assert.ok(placed);
  assert.deepEqual(placed.map((p) => `${p.slot.s}:${p.photo.id}`), ['l:b', 'p:a', 'p:c']);
  assert.equal(assignSlots(tpl, photos.slice(0, 2)), null);
  assert.equal(assignSlots(LAYOUTS.g2l2[0], photos.slice(0, 2)), null, 'shape mismatch is refused, never forced');
});

test('fit: cover for normal photos, contain beyond a 25 percent crop', () => {
  assert.equal(fitFor(0.75, 0.75), 'cover');
  assert.equal(fitFor(0.75, 1), 'cover');
  assert.equal(fitFor(0.75, 9 / 16), 'cover');
  assert.equal(fitFor(4 / 3, 3), 'contain');
});

test('hero slot', () => {
  assert.equal(heroIndex(LAYOUTS.g4l0[0]), null, 'a uniform grid has no hero');
  assert.equal(heroIndex(LAYOUTS.g4l0[1]), 0);
  assert.equal(heroIndex(LAYOUTS.g1l0[0]), 0);
});
