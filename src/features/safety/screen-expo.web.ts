// Screens a prepared photo IN THE BROWSER before anything is uploaded, with the same model file, input rules and verdict as the
// phone apps. LiteRT runs as WebAssembly served from this site; nothing leaves the device and nothing comes from a CDN. Any
// failure to load, check or run the model is 'unavailable', which stops the photo (processing.ts).
import { decodeImage, scaledPixels } from '../web/pixels.ts';
import { assertScreenModel, type ScreenModel } from './screen-model.ts';
import { INPUT_SIZE, judge, toModelInput, type ScreenResult } from './screen-rule.ts';

const BASE = '/vendor/litert/';
const LOAD_TIMEOUT_MS = 90_000;
const RUN_TIMEOUT_MS = 30_000;

function within<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('screening timed out')), ms);
    work.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

async function load(): Promise<ScreenModel> {
  // Loaded on first use: the runtime is large and only needed once a photo is picked.
  const litert = await import('@litertjs/core');
  try {
    // The directory, never a file name: LiteRT then picks the build this browser can compile. Safari has no relaxed SIMD and
    // needs the compat build; a file name forces the relaxed build and no photo can be checked on an iPhone.
    await litert.loadLiteRt(BASE);
    const response = await fetch(`${BASE}nsfw-screen.tflite`);
    if (!response.ok) throw new Error('screening model is not available');
    const compiled = await litert.loadAndCompile(new Uint8Array(await response.arrayBuffer()), { accelerator: 'wasm' });
    const describe = (d: { dtype: string; shape: Int32Array }) => ({ dataType: d.dtype, shape: Array.from(d.shape) });
    const model: ScreenModel = {
      inputs: compiled.getInputDetails().map(describe),
      outputs: compiled.getOutputDetails().map(describe),
      async run([buffer]) {
        if (!buffer) throw new Error('no input');
        const input = new litert.Tensor(new Float32Array(buffer), [1, INPUT_SIZE, INPUT_SIZE, 3]);
        let outputs: InstanceType<typeof litert.Tensor>[] = [];
        try {
          outputs = await compiled.run(input);
          return await Promise.all(
            outputs.map(async (t) => {
              const data = await t.data();
              if (!(data instanceof Float32Array)) throw new Error('unexpected model output');
              return new Float32Array(data).buffer;
            }),
          );
        } finally {
          input.delete();
          for (const t of outputs) t.delete();
        }
      },
    };
    assertScreenModel(model);
    return model;
  } catch (e) {
    try {
      litert.unloadLiteRt();
    } catch {
      // nothing was loaded
    }
    throw e;
  }
}

let pending: Promise<ScreenModel> | null = null;
/** One shared load; a failed load is forgotten, so the next photo tries again. */
function loadModel(): Promise<ScreenModel> {
  pending ??= within(load(), LOAD_TIMEOUT_MS).catch((e: unknown) => {
    pending = null;
    throw e;
  });
  return pending;
}

export async function screenPhoto(uri: string): Promise<ScreenResult> {
  try {
    const img = await decodeImage(uri);
    const input = toModelInput(new Uint8Array(scaledPixels(img, INPUT_SIZE, INPUT_SIZE).data.buffer));
    const model = await loadModel();
    const [scores, ...rest] = await within(model.run([new Float32Array(input).buffer]), RUN_TIMEOUT_MS);
    if (!scores || rest.length > 0) return 'unavailable';
    return judge(new Float32Array(scores));
  } catch {
    return 'unavailable'; // fail closed: an unchecked photo is not sent
  }
}
