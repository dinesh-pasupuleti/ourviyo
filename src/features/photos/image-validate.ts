/**
 * Format-aware output validator. It decides from the BYTES (never the file name) what an image is, extracts its pixel
 * dimensions, and refuses anything that could carry metadata: EXIF, XMP, IPTC/Photoshop blocks, comments, unknown chunks,
 * animation, or trailing data after the image. It is a client-side safeguard only; a modified client can bypass it.
 */
export type ImageFormat = 'webp' | 'jpeg';
export type ImageCheck = { ok: true; format: ImageFormat; width: number; height: number; bytes: number } | { ok: false; reason: string };

const fail = (reason: string): ImageCheck => ({ ok: false, reason });
const ascii = (b: Uint8Array, at: number, len: number): string => {
  let s = '';
  for (let i = 0; i < len && at + i < b.length; i++) s += String.fromCharCode(b[at + i]);
  return s;
};
const le16 = (b: Uint8Array, at: number): number => b[at] | (b[at + 1] << 8);
const le24 = (b: Uint8Array, at: number): number => b[at] | (b[at + 1] << 8) | (b[at + 2] << 16);
const le32 = (b: Uint8Array, at: number): number => (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | (b[at + 3] << 24)) >>> 0;
const be16 = (b: Uint8Array, at: number): number => (b[at] << 8) | b[at + 1];

export function sniffFormat(b: Uint8Array): ImageFormat | null {
  if (b.length >= 12 && ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP') return 'webp';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  return null;
}

export function validateImageBytes(b: Uint8Array, maxBytes = 1_048_576): ImageCheck {
  if (b.length === 0) return fail('empty file');
  if (b.length > maxBytes) return fail('file is larger than the allowed size');
  const format = sniffFormat(b);
  if (format === 'webp') return validateWebp(b);
  if (format === 'jpeg') return validateJpeg(b);
  return fail('not a WebP or JPEG image');
}

function validateWebp(b: Uint8Array): ImageCheck {
  if (le32(b, 4) + 8 !== b.length) return fail('WebP size does not match the file (trailing or missing data)');
  let pos = 12;
  let width = 0;
  let height = 0;
  let canvas: { w: number; h: number } | null = null;
  let imageChunks = 0;
  while (pos < b.length) {
    if (pos + 8 > b.length) return fail('truncated WebP chunk header');
    const id = ascii(b, pos, 4);
    const size = le32(b, pos + 4);
    const body = pos + 8;
    if (body + size > b.length) return fail('WebP chunk runs past the end of the file');
    if (id === 'VP8X') {
      if (size < 10) return fail('malformed VP8X chunk');
      const flags = b[body];
      if (flags & 0x08) return fail('WebP declares EXIF metadata');
      if (flags & 0x04) return fail('WebP declares XMP metadata');
      if (flags & 0x02) return fail('animated WebP is not allowed');
      canvas = { w: le24(b, body + 4) + 1, h: le24(b, body + 7) + 1 };
    } else if (id === 'VP8 ') {
      if (size < 10 || b[body + 3] !== 0x9d || b[body + 4] !== 0x01 || b[body + 5] !== 0x2a) return fail('malformed lossy WebP');
      width = le16(b, body + 6) & 0x3fff;
      height = le16(b, body + 8) & 0x3fff;
      imageChunks++;
    } else if (id === 'VP8L') {
      if (size < 5 || b[body] !== 0x2f) return fail('malformed lossless WebP');
      width = 1 + (((b[body + 2] & 0x3f) << 8) | b[body + 1]);
      height = 1 + (((b[body + 4] & 0x0f) << 10) | (b[body + 3] << 2) | ((b[body + 2] & 0xc0) >> 6));
      imageChunks++;
    } else if (id === 'ALPH' || id === 'ICCP') {
      // allowed: pixel or colour data, not personal metadata
    } else if (id === 'EXIF' || id === 'XMP ') {
      return fail(`WebP contains a ${id.trim()} chunk`);
    } else {
      return fail(`WebP contains an unexpected "${id}" chunk`);
    }
    pos = body + size + (size & 1);
  }
  if (imageChunks !== 1) return fail('WebP must contain exactly one image');
  if (canvas) {
    width = canvas.w;
    height = canvas.h;
  }
  if (width < 1 || height < 1) return fail('image has no usable dimensions');
  return { ok: true, format: 'webp', width, height, bytes: b.length };
}

function validateJpeg(b: Uint8Array): ImageCheck {
  let pos = 2;
  let width = 0;
  let height = 0;
  let sawScan = false;
  for (;;) {
    while (pos < b.length && b[pos] === 0xff && b[pos + 1] === 0xff) pos++; // fill bytes
    if (pos + 2 > b.length || b[pos] !== 0xff) return fail('malformed JPEG (missing marker)');
    const marker = b[pos + 1];
    pos += 2;
    if (marker === 0xd9) {
      if (!sawScan) return fail('JPEG has no image data');
      if (pos !== b.length) return fail('data after the end of the JPEG');
      break;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue; // standalone markers
    if (pos + 2 > b.length) return fail('truncated JPEG');
    const len = be16(b, pos);
    if (len < 2 || pos + len > b.length) return fail('malformed JPEG segment');
    const body = pos + 2;
    if (marker === 0xe0) {
      if (ascii(b, body, 5) !== 'JFIF\0') return fail('unexpected APP0 data');
    } else if (marker === 0xe2) {
      if (ascii(b, body, 12) !== 'ICC_PROFILE\0') return fail('unexpected APP2 data');
    } else if (marker === 0xe1) {
      return fail('JPEG contains an APP1 (EXIF or XMP) segment');
    } else if (marker >= 0xe3 && marker <= 0xef) {
      return fail('JPEG contains application metadata');
    } else if (marker === 0xfe) {
      return fail('JPEG contains a comment');
    } else if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      if (len < 8) return fail('malformed JPEG frame header');
      height = be16(b, body + 1);
      width = be16(b, body + 3);
    } else if (!(marker === 0xc4 || marker === 0xdb || marker === 0xdd || marker === 0xda)) {
      return fail('unsupported JPEG segment');
    }
    pos += len;
    if (marker === 0xda) {
      sawScan = true;
      // entropy-coded data runs until the next real marker
      while (pos < b.length) {
        if (b[pos] !== 0xff) pos++;
        else if (pos + 1 >= b.length) return fail('truncated JPEG');
        else if (b[pos + 1] === 0x00 || (b[pos + 1] >= 0xd0 && b[pos + 1] <= 0xd7)) pos += 2;
        else if (b[pos + 1] === 0xff) pos++;
        else break;
      }
    }
  }
  if (width < 1 || height < 1) return fail('image has no usable dimensions');
  return { ok: true, format: 'jpeg', width, height, bytes: b.length };
}
