/** Canvas work for the web app, kept in one place: decode a photo, draw it at a size, read or encode the pixels, free the memory. */

/** Decodes an image URL. An <img> applies the EXIF orientation, so naturalWidth/naturalHeight and drawing are already upright. */
export async function decodeImage(url: string): Promise<HTMLImageElement> {
  const img = new Image();
  img.src = url;
  try {
    await img.decode();
  } catch {
    throw new Error('could not decode image');
  }
  if (!(img.naturalWidth > 0 && img.naturalHeight > 0)) throw new Error('could not decode image');
  return img;
}

function newCanvas(width: number, height: number): { canvas: HTMLCanvasElement; context: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d', { colorSpace: 'srgb', willReadFrequently: true });
  if (!context) throw new Error('out of memory');
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = 'high';
  return { canvas, context };
}

/** iOS keeps canvas backing stores until collection and caps their total size: emptying one frees it at once. */
function release(canvas: HTMLCanvasElement): void {
  canvas.width = 0;
  canvas.height = 0;
}

/**
 * The image scaled to exactly width x height, as opaque sRGB pixels. Large reductions are made in halving steps, which keeps
 * the result close to a filtered resize in every engine; no intermediate is larger than about twice the previous step, and
 * none exceeds iOS's canvas area limit, so a 48 MP original is never held as a canvas.
 */
export function scaledPixels(img: HTMLImageElement, width: number, height: number): ImageData {
  let w = width;
  let h = height;
  const steps: { w: number; h: number }[] = [{ w, h }];
  while (w * 2 < img.naturalWidth && h * 2 < img.naturalHeight && w * h * 4 <= 8_000_000) {
    w *= 2;
    h *= 2;
    steps.unshift({ w, h });
  }
  let previous: HTMLCanvasElement | null = null;
  try {
    for (const [i, step] of steps.entries()) {
      const { canvas, context } = newCanvas(step.w, step.h);
      const source = previous ?? img;
      if (i === 0) {
        context.fillStyle = 'white'; // transparent areas of a PNG become white, not black
        context.fillRect(0, 0, step.w, step.h);
      }
      context.drawImage(source, 0, 0, step.w, step.h);
      if (previous) release(previous);
      previous = canvas;
      if (i === steps.length - 1) return context.getImageData(0, 0, step.w, step.h);
    }
    throw new Error('out of memory');
  } finally {
    if (previous) release(previous);
  }
}

/** A JPEG of the whole image at its own size (for saving a photo to the phone's library). */
export async function toJpeg(img: HTMLImageElement, quality: number): Promise<Blob> {
  const { canvas, context } = newCanvas(img.naturalWidth, img.naturalHeight);
  try {
    context.drawImage(img, 0, 0);
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('could not encode image'))), 'image/jpeg', quality));
  } finally {
    release(canvas);
  }
}
