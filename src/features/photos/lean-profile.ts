/** Approved "Lean" image profile (owner decision 3) and the pure sizing and caption rules shared with the server contract. */
import { OFFENSIVE_MESSAGE, hasOffensiveWords } from '../safety/filter.ts';

export const LEAN = {
  displayLongEdge: 1440,
  displayShortEdge: 1080,
  thumbLongEdge: 360,
  displayQualities: [0.65, 0.55, 0.45],
  thumbQualities: [0.6, 0.5, 0.4],
  displayAcceptBytes: 200_000, // objective around 120 KB; a larger result triggers the next quality step
  thumbAcceptBytes: 35_000, // objective around 20 KB
  displayHardBytes: 900_000, // bucket limit is 1 MiB
  thumbHardBytes: 100_000,
  minLongEdge: 640,
  shrinkFactor: 0.85,
} as const;

export const CAPTION_MAX_CHARS = 100;

export type Size = { width: number; height: number };

/** Fit inside the box (1440 x 1080 for landscape, 1080 x 1440 for portrait). Never upscales. */
export function fitDisplay(src: Size, factor = 1): Size {
  const long = Math.max(src.width, src.height);
  const short = Math.min(src.width, src.height);
  const scale = Math.min(1, LEAN.displayLongEdge / long, LEAN.displayShortEdge / short) * factor;
  return { width: Math.max(1, Math.round(src.width * scale)), height: Math.max(1, Math.round(src.height * scale)) };
}

export function fitThumb(src: Size): Size {
  const scale = Math.min(1, LEAN.thumbLongEdge / Math.max(src.width, src.height));
  return { width: Math.max(1, Math.round(src.width * scale)), height: Math.max(1, Math.round(src.height * scale)) };
}

export type Attempt = { qualityIndex: number; factor: number };
export type Step = { done: true } | { done: false; next: Attempt } | { failed: true; reason: string };

/** Decide what to do after an encode: accept, lower quality, shrink the dimensions, or give up. */
export function nextStep(kind: 'display' | 'thumb', attempt: Attempt, bytes: number, longEdge: number): Step {
  const accept = kind === 'display' ? LEAN.displayAcceptBytes : LEAN.thumbAcceptBytes;
  const hard = kind === 'display' ? LEAN.displayHardBytes : LEAN.thumbHardBytes;
  const qualities = kind === 'display' ? LEAN.displayQualities : LEAN.thumbQualities;
  if (bytes <= accept) return { done: true };
  if (attempt.qualityIndex + 1 < qualities.length) return { done: false, next: { qualityIndex: attempt.qualityIndex + 1, factor: attempt.factor } };
  if (bytes <= hard) return { done: true }; // lowest quality already tried; acceptable under the hard ceiling
  if (longEdge * LEAN.shrinkFactor < LEAN.minLongEdge) return { failed: true, reason: 'photo cannot be made small enough' };
  return { done: false, next: { qualityIndex: qualities.length - 1, factor: attempt.factor * LEAN.shrinkFactor } };
}

/** Server contract: trim spaces (U+0020) only, then count Unicode code points; newlines are allowed and count as one. */
export function normalizeCaption(raw: string): string | null {
  const t = raw.replace(/^ +| +$/g, '');
  return t === '' ? null : t;
}
export function captionLength(raw: string): number {
  const t = normalizeCaption(raw);
  return t === null ? 0 : Array.from(t).length;
}
export function captionError(raw: string): string | null {
  if (captionLength(raw) > CAPTION_MAX_CHARS) return `Captions can be up to ${CAPTION_MAX_CHARS} characters.`;
  return hasOffensiveWords(raw) ? OFFENSIVE_MESSAGE : null;
}
