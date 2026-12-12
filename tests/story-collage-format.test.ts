import assert from 'node:assert/strict';
import { test } from 'node:test';

import { collageRows, viewerOrder } from '../src/features/story/collage.ts';
import { arrivesLabel, highlightTitle, monthLabel, namesLine, storyDateLabel } from '../src/features/story/format.ts';
import type { ChapterKey, StoryPost } from '../src/features/story/manifest.ts';

const id = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
const post = (n: number, chapter: ChapterKey, order = n): StoryPost => ({ id: id(n), userId: id(100), width: 1080, height: 1440, caption: null, chapter, order });

test('collage rhythm: feature row then rows of three; the last row may be short; nothing is invented', () => {
  const posts = [...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => post(n, 'morning')), post(9, 'afternoon'), post(10, 'evening'), post(11, 'evening')];
  const rows = collageRows(posts, null);
  assert.deepEqual(rows.map((r) => r.kind), ['header', 'feature', 'triple', 'triple', 'header', 'single', 'header', 'halves']);
  const feature = rows[1];
  assert.ok(feature.kind === 'feature' && feature.side === 'left' && feature.small.length === 2);
  assert.ok(rows[2].kind === 'triple' && rows[2].posts.length === 3);
  assert.ok(rows[3].kind === 'triple' && rows[3].posts.length === 2, 'the last row is short and holds only real photos');
  assert.equal(viewerOrder(rows).length, 11, 'every photo is reachable, none twice');
  assert.equal(new Set(viewerOrder(rows).map((p) => p.id)).size, 11);
});

test('feature side alternates by chapter; a short last row stays left-aligned data (no placeholders)', () => {
  const posts = [...[1, 2, 3].map((n) => post(n, 'morning')), ...[4, 5, 6, 7, 8].map((n) => post(n, 'afternoon'))];
  const rows = collageRows(posts, null);
  const features = rows.filter((r) => r.kind === 'feature');
  assert.deepEqual(features.map((f) => f.kind === 'feature' && f.side), ['left', 'right']);
  const last = rows[rows.length - 1];
  assert.ok(last.kind === 'triple' && last.posts.length === 2);
});

test('manifest order wins; a photo the server returned is never lost', () => {
  const posts = [post(1, 'morning'), post(2, 'morning'), post(3, 'morning', 3)];
  const rows = collageRows(posts, [id(3), id(1)]);
  const ids = viewerOrder(rows).map((p) => p.id);
  assert.deepEqual(ids, [id(3), id(1), id(2)]);
});

test('date and name formatting', () => {
  assert.equal(storyDateLabel('2026-12-10'), 'Thursday 10 December');
  assert.equal(storyDateLabel('2026-12-10', { weekday: false }), '10 December');
  assert.equal(monthLabel('2026-12-01'), 'December 2026');
  assert.equal(namesLine(['Asha']), 'Asha');
  assert.equal(namesLine(['Asha', 'Ben']), 'Asha and Ben');
  assert.equal(namesLine(['Asha', 'Ben', 'Chen']), 'Asha, Ben and Chen');
  assert.equal(namesLine(['Asha', 'Ben', 'Chen', 'Dee']), 'Asha, Ben and 2 others');
  assert.equal(namesLine(['Asha', 'Ben', 'Chen', 'Dee', 'Eli']), 'Asha, Ben and 3 others');
  assert.equal(namesLine([]), '');
  assert.equal(highlightTitle('2026-12-10', 'Family', '2026-12-11'), 'Yesterday in Family');
  assert.equal(highlightTitle('2026-12-08', 'Family', '2026-12-11'), 'Tuesday in Family');
});

test('arrival label uses the viewer zone and says tomorrow when the date differs', () => {
  const reveal = Date.parse('2026-12-12T08:00:00+05:30');
  assert.equal(arrivesLabel(reveal, Date.parse('2026-12-11T20:00:00+05:30'), 'Asia/Kolkata'), 'Arrives tomorrow at 8:00 AM');
  assert.equal(arrivesLabel(reveal, Date.parse('2026-12-12T06:00:00+05:30'), 'Asia/Kolkata'), 'Arrives at 8:00 AM');
});
