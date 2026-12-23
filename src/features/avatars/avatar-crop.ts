import * as ImageManipulator from 'expo-image-manipulator';

import type { CropRect } from './model.ts';

const LOAD_CAP = 2048;
const OUT = 512;

/** Cuts the chosen square out of the picked picture and scales it to 512 px (a working copy; the original is never touched or uploaded). */
export async function cropToSquare(uri: string, width: number, height: number, rect: CropRect): Promise<string> {
  const k = Math.min(1, LOAD_CAP / Math.max(width, height));   // the load is capped to keep a large photo out of memory; the rectangle scales with it
  const ctx = ImageManipulator.ImageManipulator.manipulate(uri, { maxWidth: LOAD_CAP, maxHeight: LOAD_CAP });
  try {
    const loadedW = Math.max(1, Math.round(width * k));
    const loadedH = Math.max(1, Math.round(height * k));
    const size = Math.max(1, Math.min(Math.round(rect.size * k), loadedW, loadedH));
    ctx.crop({ originX: Math.min(loadedW - size, Math.max(0, Math.round(rect.x * k))), originY: Math.min(loadedH - size, Math.max(0, Math.round(rect.y * k))), width: size, height: size });
    ctx.resize({ width: OUT, height: OUT });
    const ref = await ctx.renderAsync();
    return (await ref.saveAsync({ format: ImageManipulator.SaveFormat.JPEG, compress: 0.95 })).uri;
  } finally {
    ctx.release();
  }
}
