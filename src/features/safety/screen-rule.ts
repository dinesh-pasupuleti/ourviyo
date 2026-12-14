// Pure rules for the on-device photo screening model (assets/models/nsfw-screen.tflite).
export const INPUT_SIZE = 224;
/** Output order of the model. "sexy" (swimwear and the like) is deliberately not refused. */
export const CLASSES = ['drawings', 'hentai', 'neutral', 'porn', 'sexy'] as const;
export const EXPLICIT_THRESHOLD = 0.6;

export type ScreenResult = 'clear' | 'explicit' | 'unavailable';

/** RGBA bytes of a 224 x 224 image to the model's RGB floats from 0 to 1. */
export function toModelInput(rgba: Uint8Array): Float32Array {
  const pixels = INPUT_SIZE * INPUT_SIZE;
  if (rgba.length !== pixels * 4) throw new Error('unexpected image size');
  const out = new Float32Array(pixels * 3);
  for (let i = 0; i < pixels; i++) {
    out[i * 3] = rgba[i * 4] / 255;
    out[i * 3 + 1] = rgba[i * 4 + 1] / 255;
    out[i * 3 + 2] = rgba[i * 4 + 2] / 255;
  }
  return out;
}

export function judge(scores: ArrayLike<number>): ScreenResult {
  if (scores.length !== CLASSES.length || !Array.from(scores).every((s) => Number.isFinite(s))) return 'unavailable';
  return scores[1] + scores[3] >= EXPLICIT_THRESHOLD ? 'explicit' : 'clear';
}
