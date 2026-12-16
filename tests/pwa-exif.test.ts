// The iPhone web app's photo metadata rules: only the two capture-time tags are read from a picked file, and what is
// uploaded is encoded from pixels by the shipped libwebp and carries no EXIF, XMP or location at all.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { parseExifCaptureTime } from '../src/features/photos/capture-time.ts';
import { validateImageBytes } from '../src/features/photos/image-validate.ts';
import { readCaptureTags } from '../src/features/web/exif-time.ts';

/** A TIFF block with a camera make, a GPS pointer and, optionally, the two capture-time tags. */
function tiff(little: boolean, date: string | null, offset: string | null): Uint8Array {
  const b = new Uint8Array(256);
  const v = new DataView(b.buffer);
  const u16 = (at: number, n: number) => v.setUint16(at, n, little);
  const u32 = (at: number, n: number) => v.setUint32(at, n, little);
  const text = (at: number, s: string) => b.set(new TextEncoder().encode(s), at);
  const entry = (at: number, tag: number, type: number, count: number, value: number) => {
    u16(at, tag);
    u16(at + 2, type);
    u32(at + 4, count);
    u32(at + 8, value);
  };
  text(0, little ? 'II' : 'MM');
  u16(2, 42);
  u32(4, 8);
  u16(8, 3);
  entry(10, 0x010f, 2, 11, 200);
  text(200, 'SECRETMAKE\0');
  entry(22, 0x8769, 4, 1, 64);
  entry(34, 0x8825, 4, 1, 160);
  const tags: [number, string, number][] = [];
  if (date !== null) tags.push([0x9003, date + '\0', 100]);
  if (offset !== null) tags.push([0x9011, offset + '\0', 130]);
  u16(64, tags.length);
  tags.forEach(([tag, value, at], i) => {
    entry(66 + i * 12, tag, 2, value.length, at);
    text(at, value);
  });
  u16(160, 0);
  return b;
}
function jpeg(block: Uint8Array): Uint8Array {
  const len = block.length + 8;
  return new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xe1, len >> 8, len & 255, 0x45, 0x78, 0x69, 0x66, 0, 0, ...block, 0xff, 0xd9]);
}

for (const little of [true, false]) {
  test(`JPEG (${little ? 'little' : 'big'}-endian): date and offset, and nothing else`, () => {
    const tags = readCaptureTags(jpeg(tiff(little, '2026:12:16 09:30:05', '+05:30')));
    assert.deepEqual(tags, { DateTimeOriginal: '2026:12:16 09:30:05', OffsetTimeOriginal: '+05:30' });
    assert.deepEqual(parseExifCaptureTime(tags), { kind: 'instant', iso: '2026-12-16T04:00:05.000Z', local: '2026-12-16T09:30:05', offsetMinutes: 330 });
  });
}
test('a date without an offset stays an offset-less wall clock', () => {
  assert.deepEqual(parseExifCaptureTime(readCaptureTags(jpeg(tiff(true, '2026:12:16 09:30:05', null)))), { kind: 'local', local: '2026-12-16T09:30:05' });
});
test('no DateTimeOriginal is "missing"; nothing is substituted', () => {
  assert.deepEqual(parseExifCaptureTime(readCaptureTags(jpeg(tiff(true, null, '+05:30')))), { kind: 'missing' });
  assert.deepEqual(parseExifCaptureTime(readCaptureTags(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]))), { kind: 'missing' });
});
test('a malformed date is "invalid", exactly as with the native picker', () => {
  assert.equal(parseExifCaptureTime(readCaptureTags(jpeg(tiff(true, 'yesterday', null)))).kind, 'invalid');
});
test('HEIC and other containers: the Exif block is found by its signature', () => {
  const block = tiff(false, '2026:03:29 01:59:59', '+00:00');
  const file = new Uint8Array(5000 + block.length);
  file.set(new TextEncoder().encode('\0\0\0\x18ftypheic'));
  file.set([0, 0, 0, 6, 0x45, 0x78, 0x69, 0x66, 0, 0, ...block], 4200);
  assert.equal(readCaptureTags(file)?.DateTimeOriginal, '2026:03:29 01:59:59');
});
test('truncated and random input never throws', () => {
  const full = jpeg(tiff(true, '2026:12:16 09:30:05', '+05:30'));
  for (let n = 0; n <= full.length; n++) assert.doesNotThrow(() => readCaptureTags(full.subarray(0, n)));
  let seed = 7;
  for (let k = 0; k < 500; k++) {
    const copy = full.slice();
    for (let j = 0; j < 6; j++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      copy[12 + (seed % (copy.length - 12))] = seed >> 8;
    }
    assert.doesNotThrow(() => readCaptureTags(copy));
  }
});

test('the shipped WebP encoder output passes the shared validator and contains no EXIF, XMP or GPS bytes', async () => {
  const dir = new URL('../node_modules/@jsquash/webp/codec/enc/', import.meta.url);
  const factory: unknown = Reflect.get(await import(new URL('webp_enc.js', dir).href), 'default');
  assert.ok(typeof factory === 'function');
  Reflect.set(globalThis, 'ImageData', class {});
  const module: unknown = await factory({ wasmBinary: readFileSync(new URL('webp_enc.wasm', dir)) });
  assert.ok(typeof module === 'object' && module !== null);
  const encode: unknown = Reflect.get(module, 'encode');
  assert.ok(typeof encode === 'function');
  const { defaultOptions } = (await import(new URL('../node_modules/@jsquash/webp/meta.js', import.meta.url).href)) satisfies object;
  const w = 320;
  const h = 240;
  const rgba = new Uint8ClampedArray(w * h * 4).map((_, i) => (i % 4 === 3 ? 255 : (i * 7) % 251));
  for (const quality of [40, 65]) {
    const out: unknown = encode(rgba, w, h, { ...defaultOptions, quality });
    assert.ok(out instanceof Uint8Array);
    const bytes = new Uint8Array(out);
    assert.deepEqual(validateImageBytes(bytes), { ok: true, format: 'webp', width: w, height: h, bytes: bytes.length });
    assert.doesNotMatch(Buffer.from(bytes).toString('latin1'), /Exif|EXIF|XMP |GPS|VP8X/);
  }
});
