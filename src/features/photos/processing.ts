import type { ScreenResult } from '../safety/screen-rule.ts';
import { validateImageBytes } from './image-validate.ts';
import { fitDisplay, fitThumb, LEAN, nextStep, type Attempt, type Size } from './lean-profile.ts';
import type { TempGroup } from './temp-files.ts';

/**
 * Processes ONE picked photo into the two upload variants (display and thumb), once, on the device. Everything native is
 * injected (encoder, byte reader, temp-file group) so the whole adaptive loop runs in Node tests. The original photo is
 * never uploaded and never registered for deletion here. Output is judged only by its BYTES (never a file name): any
 * metadata, trailing data, animation or non-WebP content refuses the photo and nothing is uploaded.
 */
export type ProcessingFailureKind =
  | 'unsupported_or_malformed_image'
  | 'too_large_after_compression'
  | 'metadata_found'
  | 'encoder_failed'
  | 'out_of_memory_suspected'
  | 'explicit_content'
  | 'screening_unavailable';

export type EncodeRequest = {
  sourceUri: string;
  /** Exact output size (never larger than the source). */
  target: Size;
  /** WebP quality, 0 to 1. */
  quality: number;
  /** Decode-time downsampling cap (maxWidth and maxHeight load options) so a 48 MP original is never fully in memory. */
  loadCap: number;
};
export type Encoded = { uri: string; width: number; height: number };
export type Encoder = (req: EncodeRequest) => Promise<Encoded>;
export type ByteReader = (uri: string) => Promise<Uint8Array>;
/** `screen` checks the prepared photo for explicit content on the device; the app always supplies it. */
export type ProcessingDeps = { encode: Encoder; readBytes: ByteReader; files: TempGroup; screen?: (uri: string) => Promise<ScreenResult> };

export type Variant = { bytes: Uint8Array; width: number; height: number };
export type ProcessedPhoto = { display: Variant; thumb: Variant; dispose(): void };
export type ProcessResult = { ok: true; photo: ProcessedPhoto } | { ok: false; kind: ProcessingFailureKind; message: string };

/** Plain-language text per failure kind; never contains paths, URIs or native error text. */
export const PROCESSING_MESSAGES: Readonly<Record<ProcessingFailureKind, string>> = {
  unsupported_or_malformed_image: "We couldn't read this photo. Try another one or take a new photo.",
  too_large_after_compression: "This photo couldn't be made small enough to send. Try another one.",
  metadata_found: "We couldn't remove all the hidden information from this photo, so it was not sent. Try another one or take a new photo.",
  encoder_failed: 'Something went wrong while preparing this photo. Please try again.',
  out_of_memory_suspected: 'This photo is too big for your phone to prepare. Try a smaller one or take a new photo.',
  explicit_content: "This photo looks like it contains nudity or sexual content, which isn't allowed. It was not sent.",
  screening_unavailable: "We couldn't check this photo, so it was not sent. Close the app, open it and try again.",
};

const MAX_ATTEMPTS = 24;
const MAX_FILE_BYTES = 1_048_576; // bucket limit

class Refused extends Error {
  readonly kind: ProcessingFailureKind;
  constructor(kind: ProcessingFailureKind) {
    super(kind);
    this.kind = kind;
  }
}

/** Maps a thrown native error to a failure kind without ever exposing its text. */
export function classifyThrown(e: unknown): ProcessingFailureKind {
  const text = (e instanceof Error ? e.message : typeof e === 'string' ? e : '').toLowerCase();
  if (/out of memory|outofmemory|\boom\b|memory|allocat|bitmap too large|too large to/.test(text)) return 'out_of_memory_suspected';
  if (/decode|unsupported|corrupt|malformed|invalid image|could not (load|read|open)|not an image|unknown (image )?format/.test(text)) return 'unsupported_or_malformed_image';
  return 'encoder_failed';
}

/** Maps a validator refusal reason to metadata_found (hidden data, trailing data, extra chunks) or a malformed image. */
export function classifyRefusal(reason: string): ProcessingFailureKind {
  return /EXIF|XMP|metadata|comment|unexpected "|trailing|data after|animated/i.test(reason) ? 'metadata_found' : 'unsupported_or_malformed_image';
}

const scale = (s: Size, factor: number): Size => ({ width: Math.max(1, Math.round(s.width * factor)), height: Math.max(1, Math.round(s.height * factor)) });
const longEdge = (s: Size): number => Math.max(s.width, s.height);

async function encodeVariant(kind: 'display' | 'thumb', sourceUri: string, source: Size, deps: ProcessingDeps): Promise<Variant & { uri: string }> {
  const qualities = kind === 'display' ? LEAN.displayQualities : LEAN.thumbQualities;
  let attempt: Attempt = { qualityIndex: 0, factor: 1 };
  let lastUri: string | null = null;
  for (let i = 0; i < MAX_ATTEMPTS; i++) {
    const target = kind === 'display' ? fitDisplay(source, attempt.factor) : scale(fitThumb(source), attempt.factor);
    const loadCap = kind === 'display' ? LEAN.displayLongEdge : LEAN.thumbLongEdge;
    let encoded: Encoded;
    let bytes: Uint8Array;
    try {
      encoded = await deps.encode({ sourceUri, target, quality: qualities[attempt.qualityIndex], loadCap });
      deps.files.add(encoded.uri, 'app');
      bytes = await deps.readBytes(encoded.uri);
    } catch (e) {
      throw new Refused(classifyThrown(e));
    }
    if (lastUri && lastUri !== encoded.uri) deps.files.remove(lastUri); // superseded attempt
    lastUri = encoded.uri;

    if (bytes.length <= MAX_FILE_BYTES) {
      const check = validateImageBytes(bytes, MAX_FILE_BYTES);
      if (!check.ok) throw new Refused(classifyRefusal(check.reason));
      if (check.format !== 'webp') throw new Refused('unsupported_or_malformed_image');
      const step = nextStep(kind, attempt, bytes.length, longEdge(target));
      if ('failed' in step) throw new Refused('too_large_after_compression');
      if (step.done) return { uri: encoded.uri, bytes, width: check.width, height: check.height };
      attempt = step.next;
    } else {
      // Over the bucket limit: cannot be valid; try smaller (the loop step logic treats it as over the hard ceiling).
      const step = nextStep(kind, attempt, bytes.length, longEdge(target));
      if ('failed' in step || step.done) throw new Refused('too_large_after_compression');
      attempt = step.next;
    }
  }
  throw new Refused('too_large_after_compression');
}

export async function processPhoto(source: { uri: string; width: number; height: number }, deps: ProcessingDeps): Promise<ProcessResult> {
  const refuse = (kind: ProcessingFailureKind): ProcessResult => {
    deps.files.dispose();
    return { ok: false, kind, message: PROCESSING_MESSAGES[kind] };
  };
  if (!(source.width > 0 && source.height > 0) || !Number.isFinite(source.width) || !Number.isFinite(source.height)) return refuse('unsupported_or_malformed_image');
  try {
    const display = await encodeVariant('display', source.uri, { width: source.width, height: source.height }, deps);
    const verdict = deps.screen ? await deps.screen(display.uri) : 'clear';
    if (verdict !== 'clear') return refuse(verdict === 'explicit' ? 'explicit_content' : 'screening_unavailable');
    const thumb = await encodeVariant('thumb', display.uri, { width: display.width, height: display.height }, deps);
    let disposed = false;
    return {
      ok: true,
      photo: {
        display: { bytes: display.bytes, width: display.width, height: display.height },
        thumb: { bytes: thumb.bytes, width: thumb.width, height: thumb.height },
        dispose() {
          if (disposed) return;
          disposed = true;
          deps.files.dispose();
        },
      },
    };
  } catch (e) {
    return refuse(e instanceof Refused ? e.kind : classifyThrown(e));
  }
}
