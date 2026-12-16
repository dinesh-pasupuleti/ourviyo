// Web photo processing. Safari cannot write WebP from a canvas, so libwebp (WebAssembly) encodes the pixels in a worker. Only
// decoded pixels are encoded, so no metadata from the original can reach the output; the shared validator still checks every result.
import { screenPhoto } from '../safety/screen-expo.ts';
import { decodeImage, scaledPixels } from '../web/pixels.ts';
import { processPhoto, type ByteReader, type Encoder, type ProcessResult } from './processing.ts';
import { newTempGroup } from './temp-files.ts';

const ENCODE_TIMEOUT_MS = 60_000;
type Job = { resolve: (bytes: ArrayBuffer) => void; reject: (e: Error) => void };
let worker: Worker | null = null;
let seq = 0;
const waiting = new Map<number, Job>();

function stopWorker(): void {
  worker?.terminate();
  worker = null;
  for (const job of waiting.values()) job.reject(new Error('encoder stopped'));
  waiting.clear();
}

function encodeWebp(image: ImageData, quality: number): Promise<ArrayBuffer> {
  if (!worker) {
    worker = new Worker('/encode-worker.js', { type: 'module' });
    worker.onmessage = ({ data }: MessageEvent<unknown>) => {
      if (typeof data !== 'object' || data === null) return;
      const id: unknown = Reflect.get(data, 'id');
      const bytes: unknown = Reflect.get(data, 'bytes');
      if (typeof id !== 'number') return;
      const job = waiting.get(id);
      waiting.delete(id);
      if (bytes instanceof ArrayBuffer) job?.resolve(bytes);
      else job?.reject(new Error('encode failed'));
    };
    worker.onerror = () => stopWorker();
  }
  const id = ++seq;
  const target = worker;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => stopWorker(), ENCODE_TIMEOUT_MS);
    waiting.set(id, {
      resolve: (b) => {
        clearTimeout(timer);
        resolve(b);
      },
      reject: (e) => {
        clearTimeout(timer);
        reject(e);
      },
    });
    target.postMessage({ id, pixels: image.data.buffer, width: image.width, height: image.height, quality }, [image.data.buffer]);
  });
}

export const expoEncoder: Encoder = async ({ sourceUri, target, quality }) => {
  // decoded again for each attempt on purpose: holding a full-size original between attempts is what runs an iPhone out of memory
  const img = await decodeImage(sourceUri);
  let pixels: ImageData;
  try {
    pixels = scaledPixels(img, target.width, target.height);
  } finally {
    img.src = '';
  }
  const bytes = await encodeWebp(pixels, Math.round(quality * 100));
  return { uri: URL.createObjectURL(new Blob([bytes], { type: 'image/webp' })), width: target.width, height: target.height };
};

export const fetchBytes: ByteReader = async (uri) => new Uint8Array(await (await fetch(uri)).arrayBuffer());

export async function processPickedPhoto(photo: { uri: string; width: number; height: number }): Promise<ProcessResult> {
  try {
    return await processPhoto(photo, { encode: expoEncoder, readBytes: fetchBytes, files: newTempGroup(), screen: screenPhoto });
  } finally {
    if (waiting.size === 0) stopWorker(); // give the encoder's memory back between photos
  }
}
