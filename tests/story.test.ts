import assert from 'node:assert/strict';
import { test } from 'node:test';

import { compareRevisions, parseHighlightRows, parseLayout, parseManifest, parseMemoryRows, parseMonthRows, parseStory, type StoryPost } from '../src/features/story/manifest.ts';
import { batches, planPreload, signingCallsBound, signingNeeded } from '../src/features/story/preload.ts';
import { buildTimeline, captionReadMs, chapterProgress, nextStart, previousStart, previousTarget, restOffset, resumeIndex, sceneDwellMs, stepIndexAt, stepSummary } from '../src/features/story/timeline.ts';
import { decideManual } from '../src/features/story/manual-mode.ts';
import { sceneOpacity } from '../src/features/story/motion.ts';

const id = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
const STORY = id(9000);
const CIRCLE = id(9001);
const HASH = 'a'.repeat(64);

function post(n: number, chapter = 'morning', order = n, w = 1080, h = 1440): Record<string, unknown> {
  return { id: id(n), user_id: id(100 + (n % 3)), width: w, height: h, caption: n === 2 ? 'Lunch' : null, chapter, order };
}
/** A manifest shaped exactly like generator v1 output (docs/PHASE5_PLAN.md 2.2). */
function manifest(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    manifest_version: 1, generator_version: '1', story_id: STORY, circle_id: CIRCLE, local_date: '2026-06-15', revision: 1, photo_count: 5,
    cover_post_id: id(1), duration_ms: 20200,
    chapters: [
      { key: 'morning', title_ms: 1200, scenes: [{ layout: 'g2l0', variant: 1, ms: 5200, posts: [id(1), id(2)] }, { layout: 'g1l1', variant: 2, ms: 4100, posts: [id(3)] }] },
      { key: 'evening', title_ms: 1200, scenes: [{ layout: 'g2l0', variant: 3, ms: 8500 - 1200 - 300, posts: [id(4), id(5)] }] },
    ],
    collage: { order: [id(1), id(2), id(3), id(4), id(5)] }, content_hash: HASH, ...over,
  };
}
function storyJson(over: Record<string, unknown> = {}, m: unknown = manifest()): Record<string, unknown> {
  return {
    story_id: STORY, circle_id: CIRCLE, circle_name: 'Family', local_date: '2026-06-15', revision: 1, updating: false, reveal_at: '2026-06-16T08:00:00Z',
    manifest: m, posts: [post(1), post(2), post(3, 'morning', 3, 1440, 1080), post(4, 'evening'), post(5, 'evening')],
    contributors: [{ user_id: id(100), display_name: 'Asha' }, { user_id: id(101), display_name: 'Ben' }, { user_id: id(102), display_name: 'Chen' }], ...over,
  };
}

test('layout ids parse only known shapes', () => {
  assert.deepEqual(parseLayout('g3l1'), { k: 3, landscapes: 1 });
  assert.deepEqual(parseLayout('g6l6'), { k: 6, landscapes: 6 });
  for (const bad of ['g0l0', 'g7l0', 'g2l3', 'g3.lpp', '', null, 3]) assert.equal(parseLayout(bad), null);
});

test('a valid story parses with its manifest, posts in order and contributors', () => {
  const s = parseStory(storyJson());
  assert.ok(s);
  assert.equal(s.manifest?.photoCount, 5);
  assert.equal(s.manifestProblem, null);
  assert.deepEqual(s.posts.map((p) => p.id), [1, 2, 3, 4, 5].map(id));
  assert.equal(s.posts[1].caption, 'Lunch');
  assert.equal(s.contributors.length, 3);
  assert.equal(s.revealAtMs, Date.parse('2026-06-16T08:00:00Z'));
});

test('malformed responses fail safely', () => {
  assert.equal(parseStory(null), null);
  assert.equal(parseStory({ ...storyJson(), story_id: 'x' }), null);
  assert.equal(parseStory({ ...storyJson(), local_date: '15/06/2026' }), null);
  assert.equal(parseStory({ ...storyJson(), posts: 'nope' }), null);
  const s = parseStory(storyJson({ posts: [post(1), { id: 'bad' }, post(2), post(3, 'morning', 3, 1440, 1080), post(4, 'evening'), post(5, 'evening')] }));
  assert.equal(s?.posts.length, 5, 'a malformed post row is dropped, never rendered');
});

test('unsupported or malformed manifests fall back to the collage with a reason', () => {
  const cases: [Record<string, unknown>, string][] = [
    [manifest({ manifest_version: 2 }), 'unsupported_version'],
    [manifest({ story_id: id(1) }), 'story_mismatch'],
    [manifest({ content_hash: 'x' }), 'hash'],
    [manifest({ chapters: [] }), 'chapters'],
    [manifest({ chapters: [{ key: 'evening', title_ms: 0, scenes: [{ layout: 'g1l0', variant: 0, ms: 3000, posts: [id(4)] }] }, { key: 'morning', title_ms: 0, scenes: [{ layout: 'g1l0', variant: 0, ms: 3000, posts: [id(1)] }] }] }), 'chapter_order'],
    [manifest({ chapters: [{ key: 'morning', title_ms: 0, scenes: [{ layout: 'g2l0', variant: 0, ms: 3000, posts: [id(1)] }] }] }), 'layout'],
    [manifest({ chapters: [{ key: 'morning', title_ms: 0, scenes: [{ layout: 'g9l0', variant: 0, ms: 3000, posts: [id(1)] }] }] }), 'layout'],
    [manifest({ chapters: [{ key: 'morning', title_ms: 0, scenes: [{ layout: 'g1l0', variant: 7, ms: 3000, posts: [id(1)] }] }] }), 'scene'],
    [manifest({ chapters: [{ key: 'morning', title_ms: 0, scenes: [{ layout: 'g2l0', variant: 0, ms: 3000, posts: [id(1), id(1)] }] }] }), 'duplicate_post'],
  ];
  for (const [m, reason] of cases) {
    const s = parseStory(storyJson({}, m));
    assert.ok(s, reason);
    assert.equal(s.manifest, null, reason);
    assert.equal(s.manifestProblem, reason);
    assert.equal(s.posts.length, 5, `${reason}: the collage still has every photo`);
  }
});

test('updating: no manifest is used even if one is sent', () => {
  const s = parseStory(storyJson({ updating: true }));
  assert.equal(s?.manifest, null);
  assert.equal(s?.manifestProblem, null);
});

test('photos missing from the post list are removed from scenes; layouts recomputed; never an empty tile', () => {
  const posts = [post(2), post(3, 'morning', 3, 1440, 1080), post(4, 'evening')] as unknown as StoryPost[];
  const parsed = parseStory(storyJson({ posts }));
  const m = parsed?.manifest;
  assert.ok(m);
  const scenes = m.chapters.flatMap((c) => c.scenes);
  assert.deepEqual(scenes.map((s) => `${s.layout}:${s.posts.length}`), ['g1l0:1', 'g1l1:1', 'g1l0:1']);
  assert.ok(scenes.every((s) => s.k === s.posts.length && s.posts.length > 0));
  assert.equal(m.coverPostId, id(2), 'cover deleted: the first remaining photo');
  assert.deepEqual(m.collageOrder, [2, 3, 4].map(id));
  assert.equal(m.durationMs, m.chapters.reduce((a, c) => a + c.titleMs + c.scenes.reduce((b, s) => b + s.ms, 0), 0));
});

test('a chapter whose photos are all gone is skipped', () => {
  const posts = [post(1), post(2), post(3, 'morning', 3, 1440, 1080)];
  const m = parseStory(storyJson({ posts }))?.manifest;
  assert.deepEqual(m?.chapters.map((c) => c.key), ['morning']);
});

test('parseManifest with no manifest returns no problem (regenerating)', () => {
  assert.deepEqual(parseManifest(null, [], STORY), { manifest: null, problem: null });
});

test('timeline: steps, total, lookup, previous and next', () => {
  const m = parseStory(storyJson())?.manifest;
  assert.ok(m);
  const tl = buildTimeline(m);
  assert.deepEqual(tl.steps.map((s) => s.kind), ['title', 'scene', 'scene', 'title', 'scene']);
  assert.equal(tl.totalMs, m.durationMs);
  assert.equal(stepIndexAt(tl, 0), 0);
  assert.equal(stepIndexAt(tl, 1199), 0);
  assert.equal(stepIndexAt(tl, 1200), 1);
  assert.equal(stepIndexAt(tl, tl.totalMs + 5), tl.steps.length - 1);
  assert.equal(nextStart(tl, 0), 1200);
  assert.equal(nextStart(tl, tl.steps[4].startMs + 10), tl.totalMs, 'next on the last step goes to the end card');
  assert.equal(previousStart(tl, 1200 + 100), 0, 'early in a step: go to the previous step');
  assert.equal(previousStart(tl, 1200 + 2000), 1200, 'later: restart the current step');
  assert.equal(previousStart(tl, tl.totalMs), tl.steps[4].startMs, 'from the end card: the last step');
  assert.deepEqual(chapterProgress(tl, 0), [0, 0]);
  assert.deepEqual(chapterProgress(tl, tl.chapters[0].endMs), [1, 0]);
  assert.deepEqual(chapterProgress(tl, tl.totalMs), [1, 1]);
});

test('small stories have no introduction card: the name rides over the first scene', () => {
  const m = parseStory(storyJson({ posts: [post(1)] }, manifest({
    photo_count: 1, duration_ms: 7000, chapters: [{ key: 'morning', title_ms: 0, scenes: [{ layout: 'g1l0', variant: 1, ms: 7000, posts: [id(1)] }] }], collage: { order: [id(1)] },
  })))?.manifest;
  assert.ok(m);
  const tl = buildTimeline(m);
  assert.equal(tl.steps.length, 1);
  assert.equal(tl.steps[0].kind === 'scene' && tl.steps[0].overlayTitle, true);
  assert.equal(tl.totalMs, 7000);
});

test('scene summaries for screen readers', () => {
  const m = parseStory(storyJson())?.manifest;
  assert.ok(m);
  const tl = buildTimeline(m);
  const names: Record<string, string> = { [id(1)]: 'Asha', [id(2)]: 'Ben', [id(3)]: 'Asha', [id(4)]: 'Ben', [id(5)]: 'Chen' };
  const label = (c: string) => c[0].toUpperCase() + c.slice(1);
  assert.equal(stepSummary(tl.steps[1], (p) => names[p], label), 'Morning: 2 photos by Asha and Ben');
  assert.equal(stepSummary(tl.steps[2], (p) => names[p], label), 'Morning: Photo by Asha');
  assert.equal(stepSummary(tl.steps[0], (p) => names[p], label), 'Morning');
});

test('a revision change during playback is classified safely', () => {
  const a = parseStory(storyJson());
  assert.ok(a);
  assert.equal(compareRevisions(a, a), 'same');
  const stale = parseStory(storyJson({ updating: true, manifest: null }));
  assert.ok(stale);
  assert.equal(compareRevisions(a, stale), 'updating');
  const fewer = parseStory(storyJson({ revision: 2, posts: [post(1), post(3, 'morning', 3, 1440, 1080), post(4, 'evening'), post(5, 'evening')] }, manifest({ revision: 2, content_hash: 'b'.repeat(64) })));
  assert.ok(fewer);
  assert.equal(compareRevisions(a, fewer), 'photos_removed');
  const tl = buildTimeline(fewer.manifest!);
  assert.equal(tl.steps[resumeIndex(tl, id(4))].kind, 'scene');
  assert.equal(resumeIndex(tl, id(2)), 0, 'the photo on screen was deleted: restart from the beginning');
});

test('preloading is bounded: current plus two scenes loaded, signing in batches of 50', () => {
  const chapters = [{ key: 'morning', title_ms: 1500, scenes: Array.from({ length: 20 }, (_, i) => ({ layout: 'g6l0', variant: i % 4, ms: 4000, posts: Array.from({ length: 6 }, (__, j) => id(i * 6 + j + 1)) })) }];
  const posts = Array.from({ length: 120 }, (_, i) => post(i + 1, 'morning', i));
  const m = parseStory(storyJson({ posts }, manifest({ photo_count: 120, duration_ms: 81500, chapters, collage: { order: posts.map((p) => p.id) } })))?.manifest;
  assert.ok(m);
  const tl = buildTimeline(m);
  const p0 = planPreload(tl, 0);
  assert.equal(p0.load.length, 18, 'title step: the first three scenes (6 photos each)');
  assert.equal(p0.sign.length, 50);
  assert.equal(p0.release.length, 0);
  const p10 = planPreload(tl, 11);
  assert.equal(p10.load.length, 18);
  assert.equal(p10.release.length, 6 * 9, 'more than one scene behind is released');
  const last = planPreload(tl, tl.steps.length - 1);
  assert.equal(last.load.length, 6);
  assert.deepEqual(batches(posts.map((p) => p.id)).map((b) => b.length), [50, 50, 20]);
});

test('a 120-photo story, its collage, preloading and two replays stay far below 60 signing calls a minute (P5-D14)', () => {
  // thumbnails 3 + display 3 calls per URL lifetime; replays within 270 s reuse the cached URLs
  assert.equal(signingCallsBound(120, 90_000), 6);
  assert.ok(signingCallsBound(120, 3 * 90_000) <= 12);
  assert.ok(signingCallsBound(120, 10 * 60_000) / 10 < 60, 'per minute over a long session');
});

test('memories, months and highlight rows are validated', () => {
  const rows = parseMemoryRows([
    { story_id: STORY, circle_id: CIRCLE, circle_name: 'Family', local_date: '2026-06-15', photo_count: 5, contributor_count: 3, cover_post_id: id(1), reveal_at: '2026-06-16T08:00:00Z', is_new: true, updating: false },
    { story_id: 'bad' }, null,
  ]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].isNew, true);
  assert.deepEqual(parseMonthRows([{ month: '2026-06-01', stories: 3 }, { month: 'x', stories: 1 }]), [{ month: '2026-06-01', stories: 3 }]);
  const hs = parseHighlightRows([
    { circle_id: CIRCLE, state: 'ready', story_id: STORY, local_date: '2026-06-15', reveal_at: '2026-06-16T08:00:00Z', cover_post_id: id(1), contributor_ids: null },
    { circle_id: CIRCLE, state: 'arriving', story_id: null, local_date: '2026-06-16', reveal_at: '2026-06-17T08:00:00Z', cover_post_id: null, contributor_ids: [id(100), 'x'] },
    { circle_id: CIRCLE, state: 'ready', story_id: null, local_date: '2026-06-15' },
  ]);
  assert.equal(hs.length, 2);
  assert.equal(hs[1].state === 'arriving' && hs[1].contributorIds.length, 1);
});

test('a deletion that also marks the story stale is classified as removed photos first (clears caches, review M3)', () => {
  const a = parseStory(storyJson());
  const staleAndFewer = parseStory(storyJson({ updating: true, manifest: null, posts: [post(1), post(3, 'morning', 3, 1440, 1080), post(4, 'evening'), post(5, 'evening')] }));
  assert.ok(a && staleAndFewer);
  assert.equal(compareRevisions(a, staleAndFewer), 'photos_removed');
});

test('repeated post rows are dropped (review L10)', () => {
  const s = parseStory(storyJson({ posts: [post(1), post(1), post(2), post(3, 'morning', 3, 1440, 1080), post(4, 'evening'), post(5, 'evening')] }));
  assert.equal(s?.posts.length, 5);
});

test('manual mode: waits for the platform, any yes decides at once, silence falls back to manual (review A1)', () => {
  const base = { screenReader: null, reduceMotion: null, reducedSync: false, timedOut: false };
  assert.equal(decideManual(base), null, 'wait: never autoplay before the answers');
  assert.equal(decideManual({ ...base, screenReader: true }), true);
  assert.equal(decideManual({ ...base, reduceMotion: true }), true);
  assert.equal(decideManual({ ...base, reducedSync: true }), true);
  assert.equal(decideManual({ ...base, screenReader: false }), null, 'one answer is not enough');
  assert.equal(decideManual({ ...base, screenReader: false, reduceMotion: false }), false);
  assert.equal(decideManual({ ...base, timedOut: true }), true, 'no answer in time: the safe choice');
  assert.equal(decideManual({ ...base, screenReader: false, timedOut: true }), true);
});

test('manual and paused stepping: previous goes back one step; the first manual frame is visible (review A4)', () => {
  const m = parseStory(storyJson())?.manifest;
  assert.ok(m);
  const tl = buildTimeline(m);
  // parked at rest on step 2 (elapsed is past the grace period)
  const atRest = tl.steps[2].startMs + restOffset(tl.steps[2]);
  assert.equal(previousStart(tl, atRest), tl.steps[2].startMs, 'the clock-based rule alone would only restart the step (the defect)');
  assert.equal(previousTarget(tl, 2, true, atRest, false), tl.steps[1].startMs, 'resting: one step back');
  assert.equal(previousTarget(tl, 0, true, 0, false), tl.steps[0].startMs, 'at the first step: stay');
  assert.equal(previousTarget(tl, 2, false, tl.steps[2].startMs + 3000, false), tl.steps[2].startMs, 'playing, well into a step: restart it');
  assert.equal(previousTarget(tl, 2, false, tl.steps[2].startMs + 100, false), tl.steps[1].startMs, 'playing, just started: go back one');
  assert.equal(previousTarget(tl, 4, false, tl.totalMs, true), tl.steps[4].startMs, 'from the end card: the last step');
  for (const step of tl.steps) {
    const at = restOffset(step);
    assert.ok(at >= 0 && at < step.ms);
    if (step.kind === 'scene') assert.equal(sceneOpacity(at, step.ms, 'cut', false, true), 1, 'a scene shown at rest is fully visible in manual mode');
  }
});

test('a story with an unchanged "updating" state is not a new change (no repeated cache clearing; review A3)', () => {
  const u1 = parseStory(storyJson({ updating: true, manifest: null }));
  const u2 = parseStory(storyJson({ updating: true, manifest: null }));
  assert.ok(u1 && u2);
  assert.equal(compareRevisions(u1, u2), 'same');
});

test('signing is requested in a few batches, not once per scene step (review A2)', () => {
  const chapters = [{ key: 'morning', title_ms: 1500, scenes: Array.from({ length: 20 }, (_, i) => ({ layout: 'g6l0', variant: i % 4, ms: 4000, posts: Array.from({ length: 6 }, (__, j) => id(i * 6 + j + 1)) })) }];
  const posts = Array.from({ length: 120 }, (_, i) => post(i + 1, 'morning', i));
  const m = parseStory(storyJson({ posts }, manifest({ photo_count: 120, duration_ms: 81500, chapters, collage: { order: posts.map((p) => p.id) } })))?.manifest;
  assert.ok(m);
  const tl = buildTimeline(m);
  const fresh = new Set<string>();
  let calls = 0;
  for (let i = 0; i < tl.steps.length; i++) {                       // play through every step, one after the other
    const need = signingNeeded(planPreload(tl, i), (id) => fresh.has(id));
    if (need.length) {
      calls += Math.ceil(need.filter((id) => !fresh.has(id)).length / 50);
      need.forEach((id) => fresh.add(id));
    }
    assert.ok(planPreload(tl, i).load.every((id) => fresh.has(id)), `step ${i}: everything about to load is signed`);
  }
  assert.ok(calls <= 4, `a full 120-photo playback needed ${calls} display signing calls`);
});

test('caption reading time: none is free, grows with length, is capped', () => {
  assert.equal(captionReadMs(null), 0);
  assert.equal(captionReadMs(''), 0);
  assert.ok(captionReadMs('Hi') < captionReadMs('Coffee with the whole gang before everyone left'));
  assert.equal(captionReadMs('x'.repeat(5000)), 8000);
  assert.equal(sceneDwellMs([null, null]), 0, 'a scene without captions needs no extra time');
  assert.ok(sceneDwellMs(['a', 'b']) > sceneDwellMs(['a']), 'several photos need a little longer than one');
  assert.equal(sceneDwellMs([null, 'a long one '.repeat(10)]), captionReadMs('a long one '.repeat(10)) + 900, 'the longest caption decides');
});

test('a scene is lengthened to its reading time, never shortened; without a dwell function the server duration holds', () => {
  const m = parseStory(storyJson())?.manifest;
  assert.ok(m);
  assert.equal(buildTimeline(m).totalMs, m.durationMs, 'no dwell function: exactly the server duration');
  assert.equal(buildTimeline(m, () => 0).totalMs, m.durationMs, 'a dwell of zero changes nothing');
  assert.equal(buildTimeline(m, () => 100).totalMs, m.durationMs, 'a dwell shorter than the plan never shortens a scene');
  const longer = buildTimeline(m, (scene) => scene.ms + 2000);
  assert.equal(longer.totalMs, m.durationMs + 2000 * 3, 'each of the 3 scenes got 2 s more');
  let t = 0;
  for (const st of longer.steps) { assert.equal(st.startMs, t, 'steps stay contiguous'); t += st.ms; }
  assert.equal(t, longer.totalMs);
});

test('previous always goes back one frame, even well into the current one (tap left)', () => {
  const tl = buildTimeline(parseStory(storyJson())!.manifest!);
  const third = tl.steps[3]!;
  assert.equal(previousTarget(tl, 3, true, third.startMs + 4000, false), tl.steps[2]!.startMs, 'manual mode: the step before, not a restart');
});

test('photos coming back (an unblock) make the open highlight a different one; a block removes photos', () => {
  const full = parseStory(storyJson())!;
  const fewer = parseStory(storyJson({ posts: [post(1), post(3), post(4), post(5)] }, manifest({ photo_count: 4, content_hash: 'b'.repeat(64), collage: { order: [id(1), id(3), id(4), id(5)] }, chapters: [
    { key: 'morning', title_ms: 1200, scenes: [{ layout: 'g2l0', variant: 1, ms: 5200, posts: [id(1), id(3)] }] }, { key: 'evening', title_ms: 1200, scenes: [{ layout: 'g2l0', variant: 3, ms: 7000, posts: [id(4), id(5)] }] }] })))!;
  assert.ok(full && fewer);
  assert.equal(compareRevisions(full, fewer), 'photos_removed', 'a block: photos disappear, caches are dropped');
  assert.equal(compareRevisions(fewer, full), 'regenerated', 'an unblock: photos return, the player rebuilds');
});
