import assert from 'node:assert/strict';
import { test } from 'node:test';

import { BUILTINS, builtinById } from '../src/features/avatars/builtin.ts';
import { clampView, cropRect, parseAvatarPath, parseAvatarRows, parseUrlMap } from '../src/features/avatars/model.ts';
import { AVATAR, processAvatar } from '../src/features/avatars/process.ts';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

test('twenty distinct built-in avatars, each with a name for screen readers', () => {
  assert.equal(BUILTINS.length, 20);
  assert.equal(new Set(BUILTINS.map((b) => b.glyph)).size, 20);
  assert.ok(BUILTINS.every((b, i) => b.id === i + 1 && b.label.length >= 3 && /^#[0-9A-F]{6}$/i.test(b.bg)));
  assert.equal(builtinById(7)?.id, 7);
  assert.equal(builtinById(0), undefined);
  assert.equal(builtinById(21), undefined);
});

test('an avatar path is initials, a built-in, or an uploaded file; anything else is initials', () => {
  assert.deepEqual(parseAvatarPath(null), { kind: 'initials' });
  assert.deepEqual(parseAvatarPath('builtin:20'), { kind: 'builtin', id: 20 });
  assert.deepEqual(parseAvatarPath('builtin:21'), { kind: 'initials' });
  assert.deepEqual(parseAvatarPath('builtin:0'), { kind: 'initials' });
  assert.deepEqual(parseAvatarPath('builtin:1; drop'), { kind: 'initials' });
  const up = `${id(1)}/${id(2)}.webp`.replace(/^0{8}/, '00000000');
  assert.equal(parseAvatarPath(up).kind, 'upload');
  assert.equal(parseAvatarPath('../../etc/passwd').kind, 'initials');
  assert.equal(parseAvatarPath('https://evil.example/a.webp').kind, 'initials');
  const rows = parseAvatarRows([{ user_id: id(1), avatar_path: 'builtin:3' }, { user_id: 'nope', avatar_path: 'builtin:3' }, null]);
  assert.equal(rows.size, 1);
  assert.equal(parseUrlMap({ urls: { [id(1)]: 'https://x.example/a', [id(2)]: 'http://x.example/b', bad: 'https://x.example/c' } }).size, 1);
});

test('crop: the rectangle follows zoom and drag, stays inside the picture and is always square', () => {
  const full = cropRect(4000, 3000, 280, { zoom: 1, dx: 0, dy: 0 });
  assert.equal(Math.round(full.size), 3000);
  assert.equal(Math.round(full.x), 500);
  assert.equal(Math.round(full.y), 0);
  const zoomed = cropRect(4000, 3000, 280, { zoom: 2, dx: 0, dy: 0 });
  assert.equal(Math.round(zoomed.size), 1500);
  assert.equal(Math.round(zoomed.x), 1250);
  for (const [w, h] of [[4000, 3000], [3000, 4000], [1000, 1000], [640, 480]] as const) {
    for (const zoom of [1, 1.5, 4, 9]) {
      for (const d of [-9999, -50, 0, 70, 9999]) {
        const r = cropRect(w, h, 280, { zoom, dx: d, dy: -d });
        assert.ok(r.x >= -1e-6 && r.y >= -1e-6 && r.x + r.size <= w + 1e-6 && r.y + r.size <= h + 1e-6 && r.size > 0, `inside ${w}x${h} z${zoom} d${d}`);
        const c = clampView(w, h, 280, { zoom, dx: d, dy: d });
        assert.ok(c.zoom >= 1 && c.zoom <= 4);
      }
    }
  }
  const dragged = cropRect(4000, 3000, 280, { zoom: 2, dx: 100, dy: 0 });
  assert.ok(dragged.x < zoomed.x, 'dragging the picture right shows more of its left side');
});

// a fake encoder: bytes shrink with quality; a minimal WebP-like payload the validator accepts is built below
function webp(size: number): Uint8Array {
  const len = Math.max(40, size + (size % 2));
  const b = new Uint8Array(len);
  const dv = new DataView(b.buffer);
  b.set([0x52, 0x49, 0x46, 0x46], 0);
  dv.setUint32(4, len - 8, true);
  b.set([0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20], 8);   // WEBP, "VP8 "
  dv.setUint32(16, len - 20, true);
  b.set([0x9d, 0x01, 0x2a], 23);
  dv.setUint16(26, 256, true);
  dv.setUint16(28, 256, true);
  return b;
}

test('avatar processing: smallest acceptable result, screened, refuses oversized or explicit pictures', async () => {
  const made: string[] = [];
  const files = { add: (u: string) => made.push(u), remove: () => undefined, dispose: () => made.splice(0) } as never;
  let calls = 0;
  const run = async (bytesFor: (q: number, size: number) => number, verdict: 'clear' | 'explicit' | 'unavailable' = 'clear') =>
    processAvatar('sq', {
      files,
      encode: async ({ quality, target }) => ({ uri: `u${++calls}:${quality}:${target.width}`, width: target.width, height: target.height }),
      readBytes: async (uri) => { const [, q, s] = uri.split(':'); return webp(bytesFor(Number(q), Number(s))); },
      screen: async () => verdict,
    });
  const ok = await run((q) => Math.round(q * 40_000));
  assert.ok(ok.ok && ok.bytes.length <= AVATAR.targetBytes, 'a quality step small enough is chosen');
  const big = await run(() => 62_000);
  assert.ok(!big.ok && big.kind === 'too_large_after_compression');
  const ex = await run(() => 10_000, 'explicit');
  assert.ok(!ex.ok && ex.kind === 'explicit_content');
  const un = await run(() => 10_000, 'unavailable');
  assert.ok(!un.ok && un.kind === 'screening_unavailable');
  const notWebp = await processAvatar('sq', { files, encode: async () => ({ uri: 'x', width: 256, height: 256 }), readBytes: async () => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8]), screen: async () => 'clear' });
  assert.ok(!notWebp.ok);
});
