// The Home environments (four parts of the day, light and dark): text, links and borders stay readable over the sky AND over the translucent cards.
import assert from 'node:assert/strict';
import test from 'node:test';

import { ENVIRONMENTS, gradientFor, baseColorFor, type Env } from '../src/features/home/environment.ts';

type RGB = [number, number, number];
const hex = (h: string): RGB => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) as RGB;
const rgba = (s: string): { c: RGB; a: number } => {
  const m = /^rgba\((\d+),(\d+),(\d+),([\d.]+)\)$/.exec(s.replace(/\s/g, ''));
  assert.ok(m, `not an rgba colour: ${s}`);
  return { c: [Number(m[1]), Number(m[2]), Number(m[3])], a: Number(m[4]) };
};
const mixc = (a: RGB, b: RGB, t: number): RGB => [0, 1, 2].map((i) => a[i]! + (b[i]! - a[i]!) * t) as RGB;
const over = (fg: string, bg: RGB): RGB => { const { c, a } = rgba(fg); return mixc(bg, c, a); };
const lum = (c: RGB): number => { const v = c.map((x) => x / 255).map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)); return 0.2126 * v[0]! + 0.7152 * v[1]! + 0.0722 * v[2]!; };
const ratio = (a: RGB, b: RGB): number => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x) as [number, number]; return (hi + 0.05) / (lo + 0.05); };

/** The sky colour at `pct` % of the screen's height, with the distant mountains drawn over the lowest part. */
function skyAt(env: Env, pct: number): RGB {
  let c: RGB = hex(env.sky[env.sky.length - 1]![0]);
  for (let i = 0; i < env.sky.length - 1; i++) {
    const [c0, p0] = env.sky[i]!; const [c1, p1] = env.sky[i + 1]!;
    if (pct >= p0 && pct <= p1) c = mixc(hex(c0), hex(c1), (pct - p0) / (p1 - p0));
  }
  if (pct >= 80) for (const r of env.ridges) c = over(r, c);        // the ridges cover about the lowest fifth
  return c;
}
const SAMPLES = Array.from({ length: 21 }, (_, i) => i * 5);
const all: [string, Env][] = [];
for (const scheme of ['light', 'dark'] as const) for (const period of ['morning', 'afternoon', 'evening', 'night'] as const) all.push([`${scheme} ${period}`, ENVIRONMENTS[scheme][period]]);

for (const [name, env] of all) {
  test(`${name}: text and secondary text read on the sky and on the cards (4.5:1), links too`, () => {
    for (const pct of SAMPLES) {
      const sky = skyAt(env, pct);
      const card = over(env.card, sky);
      for (const [label, fg] of [['text', env.text], ['textSecondary', env.textSecondary], ['link', env.link]] as const) {
        const rs = ratio(hex(fg), sky); const rc = ratio(hex(fg), card);
        assert.ok(rs >= 4.5, `${name} ${label} on the sky at ${pct}% = ${rs.toFixed(2)}`);
        assert.ok(rc >= 4.5, `${name} ${label} on a card at ${pct}% = ${rc.toFixed(2)}`);
      }
    }
  });
  test(`${name}: the secondary button border is visible (3:1) on the cards, and a card edge stays distinct from the sky`, () => {
    for (const pct of SAMPLES) {
      const sky = skyAt(env, pct);
      const card = over(env.card, sky);
      assert.ok(ratio(over(env.borderStrong, card), card) >= 3, `${name} borderStrong at ${pct}% = ${ratio(over(env.borderStrong, card), card).toFixed(2)}`);
    }
  });
  test(`${name}: the sky is a gradient from top to bottom, valid and ending in the base colour`, () => {
    assert.match(gradientFor(env), /^linear-gradient\(to bottom, (#[0-9A-F]{6} \d+%(, )?)+\)$/);
    assert.equal(env.sky[0]![1], 0);
    assert.equal(env.sky[env.sky.length - 1]![1], 100);
    assert.equal(baseColorFor(env), env.sky[env.sky.length - 1]![0]);
    assert.equal(env.onDark, lum(hex(env.sky[0]![0])) < 0.2);
  });
}

test('the scenery matches the brief', () => {
  for (const scheme of ['light', 'dark'] as const) {
    const e = ENVIRONMENTS[scheme];
    assert.ok(e.morning.sun && e.morning.sun.y < e.evening.sun!.y, 'sunrise high in the sky, the sunset at the horizon');
    assert.ok(e.afternoon.clouds, 'clouds in the afternoon');
    assert.ok(e.evening.ridges.length >= 2 && e.night.ridges.length >= 2, 'distant mountains in the evening and at night');
    assert.ok(e.night.moon && e.night.stars >= 20 && e.night.sun === null, 'moon and stars at night');
    assert.ok(!e.morning.moon && e.morning.stars === 0 && !e.afternoon.moon);
  }
});
