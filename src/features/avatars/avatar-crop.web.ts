import { decodeImage } from '../web/pixels.ts';
import type { CropRect } from './model.ts';

const OUT = 512;

/** Web: the chosen square drawn onto a 512 px canvas (the <img> already applies the photo's rotation) and kept as a short-lived blob URL. */
export async function cropToSquare(uri: string, _width: number, _height: number, rect: CropRect): Promise<string> {
  const img = await decodeImage(uri);
  const canvas = document.createElement('canvas');
  canvas.width = OUT;
  canvas.height = OUT;
  try {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('out of memory');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, OUT, OUT);
    ctx.drawImage(img, rect.x, rect.y, rect.size, rect.size, 0, 0, OUT, OUT);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.95));
    if (!blob) throw new Error('encode failed');
    return URL.createObjectURL(blob);
  } finally {
    img.src = '';
    canvas.width = 0;
    canvas.height = 0;
  }
}
