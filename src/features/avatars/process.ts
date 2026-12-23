import { validateImageBytes } from '../photos/image-validate.ts';
import { classifyRefusal, classifyThrown, PROCESSING_MESSAGES, type Encoder, type ByteReader, type ProcessingFailureKind } from '../photos/processing.ts';
import type { ScreenResult } from '../safety/screen-rule.ts';
import type { TempGroup } from '../photos/temp-files.ts';

/** 256 x 256 WebP, aimed under 30 KB; the bucket takes at most 64 KB. */
export const AVATAR = { sizes: [256, 224, 192], qualities: [0.8, 0.7, 0.6, 0.5, 0.4, 0.3], targetBytes: 30_000, hardBytes: 60_000 } as const;

export type AvatarDeps = { encode: Encoder; readBytes: ByteReader; files: TempGroup; screen: (uri: string) => Promise<ScreenResult> };
export type AvatarResult = { ok: true; bytes: Uint8Array; dispose(): void } | { ok: false; kind: ProcessingFailureKind; message: string };

/**
 * Turns an already-cropped square picture into the upload: re-encoded WebP (so no EXIF or other metadata can survive, and the bytes are
 * checked for exactly that), small enough, and screened ON THE DEVICE with the same explicit-content check as photos before anything is sent.
 */
export async function processAvatar(squareUri: string, deps: AvatarDeps): Promise<AvatarResult> {
  const refuse = (kind: ProcessingFailureKind): AvatarResult => {
    deps.files.dispose();
    return { ok: false, kind, message: PROCESSING_MESSAGES[kind] };
  };
  let best: { uri: string; bytes: Uint8Array } | null = null;
  try {
    outer: for (const size of AVATAR.sizes) {
      for (const quality of AVATAR.qualities) {
        const enc = await deps.encode({ sourceUri: squareUri, target: { width: size, height: size }, quality, loadCap: 1024 });
        deps.files.add(enc.uri, 'app');
        const bytes = await deps.readBytes(enc.uri);
        if (bytes.length > 65_536) continue;
        const check = validateImageBytes(bytes, 65_536);
        if (!check.ok) return refuse(classifyRefusal(check.reason));
        if (check.format !== 'webp') return refuse('unsupported_or_malformed_image');
        if (!best || bytes.length < best.bytes.length) best = { uri: enc.uri, bytes };
        if (bytes.length <= AVATAR.targetBytes) break outer;
      }
      if (best && best.bytes.length <= AVATAR.hardBytes) break;   // a smaller size would only cost sharpness
    }
    if (!best || best.bytes.length > AVATAR.hardBytes) return refuse('too_large_after_compression');
    const verdict = await deps.screen(best.uri);
    if (verdict !== 'clear') return refuse(verdict === 'explicit' ? 'explicit_content' : 'screening_unavailable');
    let disposed = false;
    return { ok: true, bytes: best.bytes, dispose() { if (!disposed) { disposed = true; deps.files.dispose(); } } };
  } catch (e) {
    return refuse(classifyThrown(e));
  }
}
