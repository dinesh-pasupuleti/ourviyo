// libwebp (@jsquash/webp, copied to /vendor/webp by scripts/pwa/build.mjs) off the main thread.
import { defaultOptions } from './vendor/webp/meta.js';

const simd = WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]));
const encoder = import(simd ? './vendor/webp/webp_enc_simd.js' : './vendor/webp/webp_enc.js').then((m) => m.default());

self.onmessage = async ({ data }) => {
  try {
    const module = await encoder;
    const out = module.encode(new Uint8ClampedArray(data.pixels), data.width, data.height, { ...defaultOptions, quality: data.quality });
    const bytes = out.slice().buffer;
    self.postMessage({ id: data.id, bytes }, [bytes]);
  } catch {
    self.postMessage({ id: data.id });
  }
};
