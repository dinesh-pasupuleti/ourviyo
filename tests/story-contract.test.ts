import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { LAYOUTS } from '../src/features/story/layouts.ts';
import { parseManifest, type ChapterKey, type StoryPost } from '../src/features/story/manifest.ts';
import { batches, planPreload } from '../src/features/story/preload.ts';
import { buildTimeline } from '../src/features/story/timeline.ts';

/**
 * Server/client contract. `tests/fixtures/generator-v1-shapes.json` holds the REAL structure produced by generator v1
 * (private.build_manifest_v1 on ourviyo-dev, captured 2026-12-12 from rolled-back requests over synthetic photos): per story
 * size, the duration and, per chapter, its key, title card length and every scene as layout/variant/ms. Ids are rebuilt here
 * deterministically. If the generator or the client validator changes, this fails.
 */
type Shape = { n: number; mode: string; shape: string };
const shapes: Shape[] = JSON.parse(readFileSync(new URL('./fixtures/generator-v1-shapes.json', import.meta.url), 'utf8'));
const BANDS: [number, number, number, number][] = [[1, 1, 6000, 8000], [2, 4, 10000, 16000], [5, 12, 18000, 30000], [13, 24, 30000, 45000], [25, 60, 45000, 65000], [61, 120, 65000, 90000]];
const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
const STORY = uuid(900000);

function build(s: Shape) {
  const [duration, rest] = s.shape.split('#');
  let next = 1;
  const posts: StoryPost[] = [];
  const order: string[] = [];
  const chapters = rest.split('|').map((c) => {
    const [head, scenesText] = c.split(':');
    const [key, title] = head.split(',');
    const scenes = scenesText.split(';').map((sc) => {
      const [layout, variant, ms] = sc.split('/');
      const k = Number(layout[1]);
      const L = Number(layout[3]);
      const ids = Array.from({ length: k }, (_, j) => {
        const id = uuid(next++);
        posts.push({ id, userId: uuid(7), width: j < L ? 1440 : 1080, height: j < L ? 1080 : 1440, caption: null, chapter: key as ChapterKey, order: posts.length });
        order.push(id);
        return id;
      });
      return { layout, variant: Number(variant), ms: Number(ms), posts: ids };
    });
    return { key, title_ms: Number(title), scenes };
  });
  const manifest = { manifest_version: 1, generator_version: '1', story_id: STORY, circle_id: uuid(2), local_date: '2026-06-15', revision: 1, photo_count: posts.length,
    cover_post_id: order[0], duration_ms: Number(duration), chapters, collage: { order }, content_hash: 'a'.repeat(64) };
  return { manifest, posts, duration: Number(duration) };
}

for (const s of shapes) {
  test(`generator v1 output for ${s.n} photos (${s.mode}) is accepted unchanged by the client`, () => {
    const { manifest, posts, duration } = build(s);
    assert.equal(posts.length, s.n);
    const r = parseManifest(manifest, posts, STORY);
    assert.equal(r.problem, null);
    const m = r.manifest;
    assert.ok(m);
    const scenes = m.chapters.flatMap((c) => c.scenes);
    assert.equal(scenes.reduce((a, x) => a + x.posts.length, 0), s.n, 'every photo exactly once');
    assert.deepEqual(scenes.map((x) => x.layout), manifest.chapters.flatMap((c) => c.scenes.map((x) => x.layout)), 'nothing was re-laid out');
    assert.ok(scenes.every((x) => LAYOUTS[x.layout]?.length > 0 && x.ms >= 2800 && x.ms <= 8000 + (s.n === 1 ? 0 : 0) && x.posts.length <= 6), 'registered layouts, comfortable timings');
    assert.equal(m.durationMs, duration);
    assert.equal(buildTimeline(m).totalMs, duration, 'the client timeline totals the server duration');
    const band = BANDS.find((b) => s.n >= b[0] && s.n <= b[1])!;
    assert.ok(m.durationMs >= band[2] && m.durationMs <= band[3], `${s.n} photos: ${m.durationMs} ms inside ${band[2]}-${band[3]}`);
    assert.equal(m.chapters[0].titleMs, s.n <= 4 ? 0 : s.n <= 12 ? 1200 : 1500);
    // every scene stays at least 1.8 s fully visible (floor 2.8 s minus a 700 ms dissolve and a 280 ms dip)
    assert.ok(scenes.every((x) => x.ms - 700 - 280 >= 1800));
    // bounded preloading holds for every real story size
    const tl = buildTimeline(m);
    for (let i = 0; i < tl.steps.length; i++) assert.ok(planPreload(tl, i).load.length <= 18 && planPreload(tl, i).sign.length <= 50);
    assert.ok(batches(posts.map((p) => p.id)).every((b) => b.length <= 50));
  });
}
