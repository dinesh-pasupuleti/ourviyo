/**
 * Reads ONLY DateTimeOriginal and OffsetTimeOriginal from a picked photo, for the iPhone web app. Nothing else in the EXIF
 * block (location, camera, owner) is looked at or returned. JPEG is read by walking its segments; for any other container
 * (Safari can hand over HEIC) the Exif block is found by its "Exif\0\0" + TIFF signature. Anything unreadable is "no capture
 * time"; the values are validated afterwards by photos/capture-time.ts, exactly like the native picker's.
 */
export type CaptureTags = { DateTimeOriginal?: string; OffsetTimeOriginal?: string };

const EXIF_IFD = 0x8769;
const DATE_TIME_ORIGINAL = 0x9003;
const OFFSET_TIME_ORIGINAL = 0x9011;

/** Parses a TIFF structure starting at `start`. Every read is bounds-checked. */
function readTiff(b: Uint8Array, start: number): CaptureTags | null {
  if (start + 8 > b.length) return null;
  const little = b[start] === 0x49 && b[start + 1] === 0x49;
  if (!little && !(b[start] === 0x4d && b[start + 1] === 0x4d)) return null;
  const view = new DataView(b.buffer, b.byteOffset + start, b.length - start);
  const size = view.byteLength;
  const u16 = (at: number) => view.getUint16(at, little);
  const u32 = (at: number) => view.getUint32(at, little);
  if (u16(2) !== 42) return null;

  const entries = (at: number): Map<number, number> => {
    const out = new Map<number, number>();
    if (at + 2 > size) return out;
    const count = u16(at);
    for (let i = 0; i < count; i++) {
      const entry = at + 2 + i * 12;
      if (entry + 12 > size) break;
      out.set(u16(entry), entry);
    }
    return out;
  };
  const text = (entry: number | undefined): string | undefined => {
    if (entry === undefined || u16(entry + 2) !== 2) return undefined;
    const count = u32(entry + 4);
    if (count === 0 || count > 64) return undefined;
    const at = count <= 4 ? entry + 8 : u32(entry + 8);
    if (at + count > size) return undefined;
    let s = '';
    for (let i = 0; i < count; i++) {
      const c = view.getUint8(at + i);
      if (c === 0) break;
      s += String.fromCharCode(c);
    }
    return s;
  };

  const pointer = entries(u32(4)).get(EXIF_IFD);
  if (pointer === undefined) return {};
  const exif = entries(u32(pointer + 8));
  const date = text(exif.get(DATE_TIME_ORIGINAL));
  const offset = text(exif.get(OFFSET_TIME_ORIGINAL));
  return { ...(date !== undefined ? { DateTimeOriginal: date } : {}), ...(offset !== undefined ? { OffsetTimeOriginal: offset } : {}) };
}

const isExifHeader = (b: Uint8Array, at: number): boolean =>
  at + 10 <= b.length && b[at] === 0x45 && b[at + 1] === 0x78 && b[at + 2] === 0x69 && b[at + 3] === 0x66 && b[at + 4] === 0 && b[at + 5] === 0 &&
  ((b[at + 6] === 0x49 && b[at + 7] === 0x49 && b[at + 8] === 42 && b[at + 9] === 0) || (b[at + 6] === 0x4d && b[at + 7] === 0x4d && b[at + 8] === 0 && b[at + 9] === 42));

function fromJpeg(b: Uint8Array): CaptureTags | null {
  let pos = 2;
  while (pos + 4 <= b.length && b[pos] === 0xff) {
    const marker = b[pos + 1];
    if (marker === 0xff) {
      pos++;
      continue;
    }
    if (marker === 0xda || marker === 0xd9) return null;
    const len = (b[pos + 2] << 8) | b[pos + 3];
    if (len < 2) return null;
    if (marker === 0xe1 && isExifHeader(b, pos + 4)) return readTiff(b.subarray(0, Math.min(b.length, pos + 2 + len)), pos + 10);
    pos += 2 + len;
  }
  return null;
}

export function readCaptureTags(b: Uint8Array): CaptureTags | null {
  try {
    if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8) return fromJpeg(b);
    for (let i = 0; i + 10 <= b.length; i++) {
      if (b[i] !== 0x45 || !isExifHeader(b, i)) continue;
      const tags = readTiff(b.subarray(i, Math.min(b.length, i + 262_144)), 6);
      if (tags?.DateTimeOriginal !== undefined) return tags;
    }
    return null;
  } catch {
    return null;
  }
}
