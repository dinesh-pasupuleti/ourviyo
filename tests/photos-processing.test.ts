import assert from 'node:assert/strict';
import { test } from 'node:test';

import { LEAN, fitDisplay } from '../src/features/photos/lean-profile.ts';
import { classifyRefusal, classifyThrown, PROCESSING_MESSAGES, processPhoto, type EncodeRequest, type ProcessingDeps } from '../src/features/photos/processing.ts';
import { createTempFiles } from '../src/features/photos/temp-files.ts';
import { cleanWebp, exifChunk, fakeFs, webpWith } from './photo-fixtures.ts';

type Encoding = { bytes: Uint8Array; width?: number; height?: number } | Error;

/** Fake encoder: `produce` decides the bytes per request; files are written to the fake file system. */
function setup(produce: (req: EncodeRequest, call: number) => Encoding, opts: { readThrows?: Error } = {}) {
  const fs = fakeFs();
  const temp = createTempFiles(fs.api, () => 0);
  const group = temp.group();
  const requests: EncodeRequest[] = [];
  const store = new Map<string, Uint8Array>();
  let n = 0;
  const deps: ProcessingDeps = {
    files: group,
    screen: async () => 'clear',
    async encode(req) {
      requests.push(req);
      const out = produce(req, requests.length);
      if (out instanceof Error) throw out;
      const uri = `${fs.api.cacheUri}ImageManipulator/out-${n++}.webp`;
      fs.files.set(uri, 0);
      store.set(uri, out.bytes);
      return { uri, width: out.width ?? req.target.width, height: out.height ?? req.target.height };
    },
    async readBytes(uri) {
      if (opts.readThrows) throw opts.readThrows;
      const b = store.get(uri);
      if (!b) throw new Error('missing');
      return b;
    },
  };
  return { deps, requests, fs, group };
}

const SRC = { uri: 'file:///library/original.heic', width: 4032, height: 3024 };
const small = (req: EncodeRequest, bytes: number) => ({ bytes: cleanWebp(req.target.width, req.target.height, bytes) });

test('accepts on the first attempt: both variants, never from the original for the thumb, never uploads upscaled', async () => {
  const t = setup((req) => small(req, req.loadCap === LEAN.displayLongEdge ? 100_000 : 20_000));
  const r = await processPhoto(SRC, t.deps);
  assert.ok(r.ok);
  assert.equal(t.requests.length, 2);
  const [display, thumb] = t.requests;
  assert.equal(display.sourceUri, SRC.uri);
  assert.deepEqual(display.target, { width: 1440, height: 1080 });
  assert.equal(display.quality, 0.65);
  assert.equal(display.loadCap, 1440); // downsampling load option
  assert.ok(thumb.sourceUri.includes('/ImageManipulator/')); // thumb comes from the display file
  assert.notEqual(thumb.sourceUri, SRC.uri);
  assert.equal(thumb.quality, 0.6);
  assert.deepEqual(thumb.target, { width: 360, height: 270 });
  assert.equal(r.photo.display.bytes.length, 100_000);
  assert.deepEqual([r.photo.display.width, r.photo.display.height], [1440, 1080]);
  assert.deepEqual([r.photo.thumb.width, r.photo.thumb.height], [360, 270]);
});

test('a small source is never upscaled', async () => {
  const t = setup((req) => small(req, 10_000));
  const r = await processPhoto({ uri: 'file:///x.jpg', width: 600, height: 400 }, t.deps);
  assert.ok(r.ok);
  assert.deepEqual(t.requests[0].target, { width: 600, height: 400 });
  assert.ok(t.requests[1].target.width <= 360 && t.requests[1].target.height <= 360);
});

test('portrait fits the 1080 x 1440 box', async () => {
  const t = setup((req) => small(req, 50_000));
  await processPhoto({ uri: 'file:///x.jpg', width: 3024, height: 4032 }, t.deps);
  assert.deepEqual(t.requests[0].target, { width: 1080, height: 1440 });
});

test('quality steps down when over the objective, and the superseded file is deleted at once', async () => {
  const sizes = [260_000, 230_000, 150_000];
  let display = 0;
  const t = setup((req) => small(req, req.loadCap === LEAN.displayLongEdge ? sizes[display++] : 20_000));
  const r = await processPhoto(SRC, t.deps);
  assert.ok(r.ok);
  assert.deepEqual(t.requests.filter((q) => q.loadCap === LEAN.displayLongEdge).map((q) => q.quality), [0.65, 0.55, 0.45]);
  assert.equal(r.photo.display.bytes.length, 150_000);
  assert.equal(t.fs.removed.length, 2); // two superseded display attempts
});

test('lowest quality under the hard ceiling is accepted without shrinking', async () => {
  const t = setup((req) => small(req, req.loadCap === LEAN.displayLongEdge ? 600_000 : 20_000));
  const r = await processPhoto(SRC, t.deps);
  assert.ok(r.ok);
  const d = t.requests.filter((q) => q.loadCap === LEAN.displayLongEdge);
  assert.equal(d.length, 3);
  assert.deepEqual(d[2].target, d[0].target);
});

test('over the hard ceiling at every quality shrinks the dimensions, then succeeds', async () => {
  // bytes proportional to pixels so that shrinking eventually fits
  const t = setup((req) => small(req, req.loadCap === LEAN.displayLongEdge ? Math.round(req.target.width * req.target.height * 0.8) & ~1 : 20_000));
  const r = await processPhoto(SRC, t.deps);
  assert.ok(r.ok);
  const d = t.requests.filter((q) => q.loadCap === LEAN.displayLongEdge);
  const shrunk = d.filter((q) => q.target.width < 1440);
  assert.ok(shrunk.length >= 1);
  assert.ok(r.photo.display.bytes.length <= LEAN.displayHardBytes);
  assert.ok(d.every((q) => q.target.width <= fitDisplay({ width: 4032, height: 3024 }).width));
});

test('a file over the 1 MiB bucket limit is treated as too big and shrinks', async () => {
  let first = true;
  const t = setup((req) => {
    if (req.loadCap === LEAN.displayLongEdge && first) {
      first = false;
      return { bytes: new Uint8Array(1_200_000) };
    }
    return small(req, 40_000);
  });
  const r = await processPhoto(SRC, t.deps);
  assert.ok(r.ok);
});

test('a photo that can never be made small enough fails with too_large_after_compression and cleans up', async () => {
  const t = setup((req) => small(req, req.loadCap === LEAN.displayLongEdge ? 950_000 : 20_000));
  const r = await processPhoto(SRC, t.deps);
  assert.ok(!r.ok);
  assert.equal(r.kind, 'too_large_after_compression');
  assert.equal(r.message, PROCESSING_MESSAGES.too_large_after_compression);
  assert.ok(t.requests.length < 24);
  assert.ok(t.group.disposed);
  assert.equal([...t.fs.files.keys()].length, 0);
});

test('metadata in the output refuses the photo (EXIF, XMP, unknown chunk, trailing bytes) and nothing is returned', async () => {
  for (const bytes of [
    webpWith(exifChunk()),
    webpWith([...Array.from('XMP ').map((c) => c.charCodeAt(0)), 2, 0, 0, 0, 1, 2]),
    webpWith([...Array.from('JUNK').map((c) => c.charCodeAt(0)), 2, 0, 0, 0, 1, 2]),
    Uint8Array.from([...cleanWebp(8, 8, 40), 1, 2, 3, 4]),
  ]) {
    const t = setup(() => ({ bytes }));
    const r = await processPhoto(SRC, t.deps);
    assert.ok(!r.ok);
    assert.equal(r.kind, 'metadata_found');
    assert.equal(t.requests.length, 1); // refused at the first encode
    assert.ok(t.group.disposed);
  }
});

test('non-WebP or malformed bytes are refused regardless of the file name', async () => {
  const jpegLike = Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]);
  for (const bytes of [new Uint8Array(0), Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]), jpegLike]) {
    const t = setup(() => ({ bytes }));
    const r = await processPhoto(SRC, t.deps);
    assert.ok(!r.ok);
    assert.equal(r.kind, 'unsupported_or_malformed_image');
  }
});

test('a truncated WebP is refused', async () => {
  const t = setup(() => ({ bytes: cleanWebp(8, 8, 40).subarray(0, 25) }));
  const r = await processPhoto(SRC, t.deps);
  assert.ok(!r.ok);
  assert.equal(t.requests.length, 1);
});

test('metadata in the THUMB refuses the whole photo', async () => {
  const t = setup((req) => (req.loadCap === LEAN.thumbLongEdge ? { bytes: webpWith(exifChunk()) } : small(req, 50_000)));
  const r = await processPhoto(SRC, t.deps);
  assert.ok(!r.ok);
  assert.equal(r.kind, 'metadata_found');
});

test('thrown native errors map to kinds without leaking paths or native text', async () => {
  const cases: [string, string][] = [
    ['java.lang.OutOfMemoryError: Failed to allocate 400 MB for /data/user/0/app/cache/ImagePicker/secret.jpg', 'out_of_memory_suspected'],
    ['Failed to decode image at file:///private/var/secret.heic', 'unsupported_or_malformed_image'],
    ['Something odd at file:///private/var/secret.heic', 'encoder_failed'],
  ];
  for (const [text, kind] of cases) {
    const t = setup(() => new Error(text));
    const r = await processPhoto(SRC, t.deps);
    assert.ok(!r.ok);
    assert.equal(r.kind, kind);
    assert.ok(!r.message.includes('secret') && !r.message.includes('file:'));
  }
  const t = setup(() => small({ target: { width: 8, height: 8 } } as EncodeRequest, 40), { readThrows: new Error('read failed at /x') });
  const r = await processPhoto(SRC, t.deps);
  assert.ok(!r.ok && r.kind === 'encoder_failed');
  assert.equal(classifyThrown('boom'), 'encoder_failed');
  assert.equal(classifyThrown(undefined), 'encoder_failed');
});

test('unusable source dimensions are refused before any encode', async () => {
  const t = setup(() => small({ target: { width: 8, height: 8 } } as EncodeRequest, 40));
  for (const bad of [{ width: 0, height: 100 }, { width: 100, height: 0 }, { width: Number.NaN, height: 5 }]) {
    const r = await processPhoto({ uri: 'file:///x', ...bad }, t.deps);
    assert.ok(!r.ok && r.kind === 'unsupported_or_malformed_image');
  }
  assert.equal(t.requests.length, 0);
});

test('dispose deletes the app-owned outputs once and never touches the original', async () => {
  const t = setup((req) => small(req, 40_000));
  t.fs.files.set(SRC.uri, 0);
  const r = await processPhoto(SRC, t.deps);
  assert.ok(r.ok);
  assert.equal([...t.fs.files.keys()].filter((u) => u.includes('ImageManipulator')).length, 2);
  r.photo.dispose();
  r.photo.dispose(); // idempotent
  assert.equal([...t.fs.files.keys()].filter((u) => u.includes('ImageManipulator')).length, 0);
  assert.ok(t.fs.files.has(SRC.uri));
});

test('reported dimensions come from the validated bytes, not from the encoder claim', async () => {
  const t = setup((req) => ({ bytes: cleanWebp(500, 400, 30_000), width: req.target.width, height: req.target.height }));
  const r = await processPhoto(SRC, t.deps);
  assert.ok(r.ok);
  assert.deepEqual([r.photo.display.width, r.photo.display.height], [500, 400]);
});

test('refusal classification', () => {
  assert.equal(classifyRefusal('WebP contains a EXIF chunk'), 'metadata_found');
  assert.equal(classifyRefusal('WebP size does not match the file (trailing or missing data)'), 'metadata_found');
  assert.equal(classifyRefusal('JPEG contains an APP1 (EXIF or XMP) segment'), 'metadata_found');
  assert.equal(classifyRefusal('empty file'), 'unsupported_or_malformed_image');
  assert.equal(classifyRefusal('truncated WebP chunk header'), 'unsupported_or_malformed_image');
});

test('a photo the screening refuses, or cannot check, is not prepared for upload and leaves no files', async () => {
  for (const [verdict, kind] of [['explicit', 'explicit_content'], ['unavailable', 'screening_unavailable']] as const) {
    const t = setup((req) => small(req, 10_000));
    const screened: string[] = [];
    const r = await processPhoto(SRC, { ...t.deps, screen: async (uri) => (screened.push(uri), verdict) });
    assert.ok(!r.ok && r.kind === kind);
    assert.equal(t.requests.length, 1); // refused before the thumbnail
    assert.ok(screened[0].includes('/ImageManipulator/')); // the prepared copy, not the original
    assert.equal(t.fs.files.size, 0);
  }
});

test('a photo the screening clears is prepared as usual', async () => {
  const t = setup((req) => small(req, 10_000));
  const r = await processPhoto(SRC, { ...t.deps, screen: async () => 'clear' });
  assert.ok(r.ok);
});
