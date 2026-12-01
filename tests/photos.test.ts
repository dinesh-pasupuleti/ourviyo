import assert from 'node:assert/strict';
import { test } from 'node:test';

import { instantInWindow, parseExifCaptureTime } from '../src/features/photos/capture-time.ts';
import { sniffFormat, validateImageBytes } from '../src/features/photos/image-validate.ts';
import { captionError, captionLength, fitDisplay, fitThumb, LEAN, nextStep, normalizeCaption } from '../src/features/photos/lean-profile.ts';

const u8 = (...parts: (number[] | Uint8Array)[]): Uint8Array => Uint8Array.from(parts.flatMap((p) => Array.from(p)));
const ascii = (s: string): number[] => Array.from(s).map((c) => c.charCodeAt(0));
const be16 = (n: number): number[] => [(n >> 8) & 255, n & 255];
const le16 = (n: number): number[] => [n & 255, (n >> 8) & 255];
const le32 = (n: number): number[] => [n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255];

function chunk(id: string, payload: number[]): number[] {
  return [...ascii(id), ...le32(payload.length), ...payload, ...(payload.length & 1 ? [0] : [])];
}
function webp(chunks: number[][], overrideSize?: number): Uint8Array {
  const body = [...ascii('WEBP'), ...chunks.flat()];
  return u8(ascii('RIFF'), le32(overrideSize ?? body.length), body);
}
const vp8 = (w: number, h: number): number[] => chunk('VP8 ', [0x10, 0, 0, 0x9d, 0x01, 0x2a, ...le16(w), ...le16(h)]);

function jpeg(extra: number[][] = [], trailing: number[] = []): Uint8Array {
  const app0 = [0xff, 0xe0, ...be16(16), ...ascii('JFIF'), 0, 1, 1, 0, 0, 1, 0, 1, 0, 0];
  const dqt = [0xff, 0xdb, ...be16(67), 0, ...new Array(64).fill(8)];
  const sof = [0xff, 0xc0, ...be16(11), 8, ...be16(480), ...be16(640), 1, 1, 0x11, 0];
  const dht = [0xff, 0xc4, ...be16(20), 0, ...new Array(16).fill(0).map((_, i) => (i === 0 ? 1 : 0)), 0];
  const sos = [0xff, 0xda, ...be16(8), 1, 1, 0, 0, 63, 0];
  return u8([0xff, 0xd8], app0, ...extra, dqt, sof, dht, sos, [0x12, 0xff, 0x00, 0x34], [0xff, 0xd9], trailing);
}

test('format is decided from bytes, not from a name', () => {
  assert.equal(sniffFormat(webp([vp8(10, 20)])), 'webp');
  assert.equal(sniffFormat(jpeg()), 'jpeg');
  assert.equal(sniffFormat(u8(ascii('GIF89a'), [0, 0, 0, 0, 0, 0])), null);
});

test('clean WebP and JPEG are accepted with their real dimensions', () => {
  assert.deepEqual(validateImageBytes(webp([vp8(1080, 1440)])), { ok: true, format: 'webp', width: 1080, height: 1440, bytes: webp([vp8(1080, 1440)]).length });
  const j = validateImageBytes(jpeg());
  assert.ok(j.ok && j.format === 'jpeg' && j.width === 640 && j.height === 480);
});

test('WebP with EXIF, XMP, unknown chunks, animation flags or trailing data is refused', () => {
  assert.equal(validateImageBytes(webp([chunk('EXIF', [1, 2, 3, 4]), vp8(8, 8)])).ok, false);
  assert.equal(validateImageBytes(webp([vp8(8, 8), chunk('XMP ', [1, 2])])).ok, false);
  assert.equal(validateImageBytes(webp([vp8(8, 8), chunk('JUNK', [1, 2])])).ok, false);
  for (const flag of [0x08, 0x04, 0x02]) {
    const vp8x = chunk('VP8X', [flag, 0, 0, 0, ...[7, 0, 0], ...[7, 0, 0]]);
    assert.equal(validateImageBytes(webp([vp8x, vp8(8, 8)])).ok, false, `flag ${flag}`);
  }
  const clean = webp([vp8(8, 8)]);
  assert.equal(validateImageBytes(u8(clean, [1, 2, 3, 4])).ok, false); // trailing bytes beyond the RIFF size
  assert.equal(validateImageBytes(webp([vp8(8, 8)], 9999)).ok, false);
  assert.equal(validateImageBytes(webp([])).ok, false); // no image
  assert.equal(validateImageBytes(webp([vp8(8, 8), vp8(8, 8)])).ok, false); // two images
});

test('WebP VP8X canvas dimensions win and a clean VP8X is accepted', () => {
  const vp8x = chunk('VP8X', [0, 0, 0, 0, ...[0x37, 0x04, 0], ...[0x9f, 0x05, 0]]);
  const r = validateImageBytes(webp([vp8x, vp8(1080, 1440)]));
  assert.ok(r.ok && r.width === 0x437 + 1 && r.height === 0x59f + 1);
});

test('JPEG with APP1 (EXIF/XMP), IPTC, comments, other APPn or trailing data is refused', () => {
  const app1 = [0xff, 0xe1, ...be16(8), ...ascii('Exif'), 0, 0];
  assert.equal(validateImageBytes(jpeg([app1])).ok, false);
  assert.equal(validateImageBytes(jpeg([[0xff, 0xed, ...be16(4), 0, 0]])).ok, false);
  assert.equal(validateImageBytes(jpeg([[0xff, 0xfe, ...be16(4), 65, 66]])).ok, false);
  assert.equal(validateImageBytes(jpeg([[0xff, 0xe5, ...be16(4), 0, 0]])).ok, false);
  assert.equal(validateImageBytes(jpeg([], [0x45, 0x78, 0x69, 0x66])).ok, false); // data after EOI
  const icc = [0xff, 0xe2, ...be16(2 + 12 + 2), ...ascii('ICC_PROFILE'), 0, 1, 1];
  assert.equal(validateImageBytes(jpeg([icc])).ok, true); // colour profile only
});

test('empty, oversized, truncated and non-image input fail explicitly', () => {
  assert.equal(validateImageBytes(new Uint8Array(0)).ok, false);
  assert.equal(validateImageBytes(new Uint8Array(2_000_000)).ok, false);
  assert.equal(validateImageBytes(jpeg().subarray(0, 30)).ok, false);
  assert.equal(validateImageBytes(webp([vp8(8, 8)]).subarray(0, 20)).ok, false);
  assert.equal(validateImageBytes(u8(ascii('hello world, not an image'))).ok, false);
});

test('EXIF capture time: exact instant with offset, local wall clock without, explicit missing and invalid', () => {
  assert.deepEqual(parseExifCaptureTime({ DateTimeOriginal: '2026:12:02 08:30:00', OffsetTimeOriginal: '-05:00' }), { kind: 'instant', iso: '2026-12-02T13:30:00.000Z', local: '2026-12-02T08:30:00', offsetMinutes: -300 });
  assert.deepEqual(parseExifCaptureTime({ DateTimeOriginal: '2026:12:02 08:30:00', OffsetTimeOriginal: '+05:30' }), { kind: 'instant', iso: '2026-12-02T03:00:00.000Z', local: '2026-12-02T08:30:00', offsetMinutes: 330 });
  assert.deepEqual(parseExifCaptureTime({ '{Exif}': { DateTimeOriginal: '2026:12:02 23:59:59', OffsetTimeOriginal: '+00:00' } }), { kind: 'instant', iso: '2026-12-02T23:59:59.000Z', local: '2026-12-02T23:59:59', offsetMinutes: 0 });
  assert.deepEqual(parseExifCaptureTime({ DateTimeOriginal: '2026:12:02 08:30:00' }), { kind: 'local', local: '2026-12-02T08:30:00' });
  assert.deepEqual(parseExifCaptureTime(null), { kind: 'missing' });
  assert.deepEqual(parseExifCaptureTime({ DateTimeDigitized: '2026:12:02 08:30:00' }), { kind: 'missing' }); // never substitute another field
  for (const bad of ['0000:00:00 00:00:00', '2026:13:02 08:30:00', '2026:02:30 08:30:00', '2026-12-02 08:30:00', '2026:12:02 25:00:00', '1999:12:31 23:59:59']) {
    assert.equal(parseExifCaptureTime({ DateTimeOriginal: bad }).kind, 'invalid', bad);
  }
  assert.equal(parseExifCaptureTime({ DateTimeOriginal: '2026:12:02 08:30:00', OffsetTimeOriginal: '+15:00' }).kind, 'invalid');
  assert.equal(parseExifCaptureTime({ DateTimeOriginal: '2026:12:02 08:30:00', OffsetTimeOriginal: 'EST' }).kind, 'invalid');
  assert.equal(parseExifCaptureTime({ DateTimeOriginal: '2026:12:02 08:30:00', OffsetTimeOriginal: '+05:20' }).kind, 'invalid'); // not a 15-minute step
  assert.equal(parseExifCaptureTime({ DateTimeOriginal: 20261202 }).kind, 'invalid');
});

test('instant pre-check: today, yesterday, future and after-window are distinguished', () => {
  const opens = Date.parse('2026-12-02T08:00:00Z');
  const closes = Date.parse('2026-12-03T08:00:00Z');
  const now = Date.parse('2026-12-02T20:00:00Z');
  assert.equal(instantInWindow('2026-12-02T08:00:00Z', opens, closes, now), 'ok');
  assert.equal(instantInWindow('2026-12-02T07:59:59Z', opens, closes, now), 'too_old'); // midnight-style boundary
  assert.equal(instantInWindow('2026-12-01T20:00:00Z', opens, closes, now), 'too_old');
  assert.equal(instantInWindow('2026-12-02T20:01:00Z', opens, closes, now), 'ok'); // inside the clock-skew allowance
  assert.equal(instantInWindow('2026-12-02T20:05:00Z', opens, closes, now), 'future');
  assert.equal(instantInWindow('2026-12-03T08:00:00Z', opens, closes, now + 13 * 3_600_000), 'after_window');
});

test('Lean sizing never upscales and fits the 1440 x 1080 box in either orientation', () => {
  assert.deepEqual(fitDisplay({ width: 4032, height: 3024 }), { width: 1440, height: 1080 });
  assert.deepEqual(fitDisplay({ width: 3024, height: 4032 }), { width: 1080, height: 1440 });
  assert.deepEqual(fitDisplay({ width: 800, height: 600 }), { width: 800, height: 600 });
  assert.deepEqual(fitDisplay({ width: 8000, height: 2000 }), { width: 1440, height: 360 });
  assert.deepEqual(fitThumb({ width: 1080, height: 1440 }), { width: 270, height: 360 });
  assert.deepEqual(fitThumb({ width: 200, height: 100 }), { width: 200, height: 100 });
  assert.deepEqual(fitDisplay({ width: 3024, height: 4032 }, 0.85), { width: 918, height: 1224 });
});

test('adaptive compression: accept, lower quality, then shrink, then fail', () => {
  assert.deepEqual(nextStep('display', { qualityIndex: 0, factor: 1 }, 150_000, 1440), { done: true });
  assert.deepEqual(nextStep('display', { qualityIndex: 0, factor: 1 }, 400_000, 1440), { done: false, next: { qualityIndex: 1, factor: 1 } });
  assert.deepEqual(nextStep('display', { qualityIndex: 2, factor: 1 }, 400_000, 1440), { done: true }); // lowest quality, under the hard ceiling
  const shrink = nextStep('display', { qualityIndex: 2, factor: 1 }, LEAN.displayHardBytes + 1, 1440);
  assert.ok('next' in shrink && shrink.next.factor === LEAN.shrinkFactor);
  assert.deepEqual(nextStep('display', { qualityIndex: 2, factor: 0.5 }, LEAN.displayHardBytes + 1, 700), { failed: true, reason: 'photo cannot be made small enough' });
  assert.deepEqual(nextStep('thumb', { qualityIndex: 0, factor: 1 }, 20_000, 360), { done: true });
});

test('captions: spaces trimmed, code points counted, newlines kept, 100 limit', () => {
  assert.equal(normalizeCaption('   '), null);
  assert.equal(normalizeCaption('  hi  '), 'hi');
  assert.equal(normalizeCaption('\nhi\n'), '\nhi\n'); // only U+0020 is trimmed, matching the server's btrim default
  assert.equal(captionLength('a😀b'), 3); // one emoji is one code point
  assert.equal(captionLength('line1\nline2'), 11);
  assert.equal(captionError('x'.repeat(100)), null);
  assert.notEqual(captionError('x'.repeat(101)), null);
  assert.equal(captionError('😀'.repeat(100)), null);
  assert.notEqual(captionError('😀'.repeat(101)), null);
});
