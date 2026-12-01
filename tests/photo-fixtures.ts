import type { DirEntry, FileApi } from '../src/features/photos/temp-files.ts';

const ascii = (s: string): number[] => Array.from(s).map((c) => c.charCodeAt(0));
const le16 = (n: number): number[] => [n & 255, (n >> 8) & 255];
const le32 = (n: number): number[] => [n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255];

export function chunk(id: string, payload: number[]): number[] {
  return [...ascii(id), ...le32(payload.length), ...payload, ...(payload.length & 1 ? [0] : [])];
}
export function webpOf(chunks: number[][]): Uint8Array {
  const body = [...ascii('WEBP'), ...chunks.flat()];
  return Uint8Array.from([...ascii('RIFF'), ...le32(body.length), ...body]);
}
/** A structurally valid lossy WebP of exactly `total` bytes (total must be at least 30 and even) with the given dimensions. */
export function cleanWebp(width: number, height: number, total: number): Uint8Array {
  const payloadLen = total - 20;
  const payload = [0x10, 0, 0, 0x9d, 0x01, 0x2a, ...le16(width), ...le16(height)];
  while (payload.length < payloadLen) payload.push(0);
  return webpOf([chunk('VP8 ', payload)]);
}
export function webpWith(extra: number[], width = 8, height = 8): Uint8Array {
  return webpOf([chunk('VP8 ', [0x10, 0, 0, 0x9d, 0x01, 0x2a, ...le16(width), ...le16(height)]), extra]);
}
export const exifChunk = (): number[] => chunk('EXIF', [1, 2, 3, 4]);

export const CACHE = 'file:///cache/';

/** In-memory file API. `files` maps uri to its modification time. */
export function fakeFs(): { api: FileApi; files: Map<string, number>; removed: string[]; failOn: Set<string> } {
  const files = new Map<string, number>();
  const removed: string[] = [];
  const failOn = new Set<string>();
  const api: FileApi = {
    cacheUri: CACHE,
    remove(uri) {
      if (failOn.has(uri)) return false;
      removed.push(uri);
      files.delete(uri);
      return true;
    },
    list(dir): DirEntry[] {
      const prefix = dir.endsWith('/') ? dir : `${dir}/`;
      return [...files.entries()].filter(([u]) => u.startsWith(prefix)).map(([uri, modifiedMs]) => ({ uri, isFile: true, modifiedMs }));
    },
  };
  return { api, files, removed, failOn };
}
