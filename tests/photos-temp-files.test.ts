import assert from 'node:assert/strict';
import { test } from 'node:test';

import { trackPickedPhoto, type PickedPhoto } from '../src/features/photos/capture.ts';
import { clearAllTempFiles, configureTempFiles, createTempFiles, newTempGroup, SWEEP_MAX_AGE_MS } from '../src/features/photos/temp-files.ts';
import { CACHE, fakeFs } from './photo-fixtures.ts';

const H = SWEEP_MAX_AGE_MS;
const photo = (source: 'camera' | 'library', uri: string): PickedPhoto => ({ source, uri, width: 10, height: 10, capture: { kind: 'missing' }, recovered: false });

test('dispose deletes tracked app-owned files and is idempotent', () => {
  const fs = fakeFs();
  const t = createTempFiles(fs.api, () => 0);
  const g = t.group();
  for (const u of [`${CACHE}ImageManipulator/a.webp`, `${CACHE}ImageManipulator/b.webp`]) {
    fs.files.set(u, 0);
    g.add(u, 'app');
  }
  assert.equal(g.dispose(), 2);
  assert.equal(g.dispose(), 0);
  assert.equal(fs.files.size, 0);
  assert.equal(t.trackedCount(), 0);
});

test('L1: the picker cache copy of a library pick is deleted; the original and any uri outside the cache never are', () => {
  const fs = fakeFs();
  const t = createTempFiles(fs.api, () => 0);
  const g = t.group();
  const original = 'file:///var/mobile/Media/DCIM/IMG_0001.HEIC';
  const pickerCopy = `${CACHE}ImagePicker/copy.jpeg`;
  const otherCache = `${CACHE}Other/keep.jpeg`;
  for (const u of [original, pickerCopy, otherCache]) fs.files.set(u, 0);
  trackPickedPhoto(g, photo('library', original));
  trackPickedPhoto(g, photo('library', pickerCopy));
  trackPickedPhoto(g, photo('library', otherCache)); // inside the cache but not the picker directory: treated as the user's
  g.add(original, 'app'); // mistaken registration outside the cache is still refused
  g.dispose();
  assert.ok(!fs.files.has(pickerCopy));
  assert.ok(fs.files.has(original));
  assert.ok(fs.files.has(otherCache));
  assert.deepEqual(fs.removed, [pickerCopy]);
});

test('the camera capture copy is app-owned and deleted on dispose', () => {
  const fs = fakeFs();
  const t = createTempFiles(fs.api, () => 0);
  const g = t.group();
  const cap = `${CACHE}ImagePicker/camera.jpeg`;
  fs.files.set(cap, 0);
  trackPickedPhoto(g, photo('camera', cap));
  g.dispose();
  assert.ok(!fs.files.has(cap));
});

test('a file added after dispose is deleted immediately; remove deletes one tracked file only', () => {
  const fs = fakeFs();
  const t = createTempFiles(fs.api, () => 0);
  const g = t.group();
  const a = `${CACHE}ImageManipulator/a.webp`;
  const b = `${CACHE}ImageManipulator/b.webp`;
  fs.files.set(a, 0);
  fs.files.set(b, 0);
  g.add(a, 'app');
  g.remove(a);
  g.remove(b); // not tracked: untouched
  assert.ok(!fs.files.has(a) && fs.files.has(b));
  g.dispose();
  g.add(b, 'app');
  assert.ok(!fs.files.has(b));
});

test('clearAll (sign-out) deletes every active group and survives a failing delete', () => {
  const fs = fakeFs();
  const t = createTempFiles(fs.api, () => 0);
  const g1 = t.group();
  const g2 = t.group();
  const a = `${CACHE}ImageManipulator/a.webp`;
  const b = `${CACHE}ImageManipulator/b.webp`;
  const c = `${CACHE}ImageManipulator/c.webp`;
  for (const u of [a, b, c]) fs.files.set(u, 0);
  g1.add(a, 'app');
  g2.add(b, 'app');
  g2.add(c, 'app');
  fs.failOn.add(c);
  assert.equal(t.clearAll(), 2);
  assert.ok(fs.files.has(c));
  assert.ok(!fs.files.has(a) && !fs.files.has(b));
});

test('module-level clearAllTempFiles is a no-op until configured, then clears', () => {
  configureTempFiles(null);
  assert.equal(clearAllTempFiles(), 0);
  assert.throws(() => newTempGroup());
  const fs = fakeFs();
  configureTempFiles(createTempFiles(fs.api, () => 0));
  const u = `${CACHE}ImageManipulator/z.webp`;
  fs.files.set(u, 0);
  newTempGroup().add(u, 'app');
  assert.equal(clearAllTempFiles(), 1);
  configureTempFiles(null);
});

test('startup sweep removes only old files in the sweep directories, never active, newer, unknown-age or foreign files', () => {
  const fs = fakeFs();
  const now = 10 * H;
  const t = createTempFiles(fs.api, () => now);
  const oldManip = `${CACHE}ImageManipulator/old.webp`;
  const oldPick = `${CACHE}ImagePicker/old.jpeg`;
  const fresh = `${CACHE}ImageManipulator/fresh.webp`;
  const active = `${CACHE}ImageManipulator/active.webp`;
  const other = `${CACHE}Other/old.bin`;
  fs.files.set(oldManip, now - H - 1);
  fs.files.set(oldPick, now - 5 * H);
  fs.files.set(fresh, now - H + 1000);
  fs.files.set(active, now - 9 * H);
  fs.files.set(other, now - 9 * H);
  t.group().add(active, 'app');
  assert.equal(t.sweep(), 2);
  assert.ok(!fs.files.has(oldManip) && !fs.files.has(oldPick));
  assert.ok(fs.files.has(fresh) && fs.files.has(active) && fs.files.has(other));
});

test('paths that escape the cache are never deleted', () => {
  const fs = fakeFs();
  const t = createTempFiles(fs.api, () => 0);
  const g = t.group();
  const bad = `${CACHE}../Documents/secret.webp`;
  fs.files.set(bad, 0);
  g.add(bad, 'app');
  g.dispose();
  assert.ok(fs.files.has(bad));
});
