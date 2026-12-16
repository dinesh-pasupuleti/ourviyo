// Loads and checks the screening model. Native parts are injected so this runs in Node tests.
import { CLASSES, INPUT_SIZE } from './screen-rule.ts';

type TensorInfo = { dataType: string; shape: readonly number[] };
export type ScreenModel = {
  inputs: readonly TensorInfo[];
  outputs: readonly TensorInfo[];
  run(input: ArrayBuffer[]): Promise<ArrayBuffer[]>;
};
export type ModelDeps<M extends ScreenModel> = {
  /** Makes the bundled model available as a file on disk and returns its URI. */
  localUri: () => Promise<string | null>;
  load: (source: { url: string }) => Promise<M>;
};

const same = (a: readonly number[], b: readonly number[]): boolean => a.length === b.length && a.every((n, i) => n === b[i]);

/**
 * The native runtime does not report an input of the wrong size: it would run on whatever is in the tensor and return
 * scores that could read as "clear". A model that is not exactly the one `screen-rule.ts` was written for is refused.
 */
export function assertScreenModel(model: ScreenModel): void {
  const [input, ...moreInputs] = model.inputs;
  const [output, ...moreOutputs] = model.outputs;
  if (!input || moreInputs.length > 0 || input.dataType !== 'float32' || !same(input.shape, [1, INPUT_SIZE, INPUT_SIZE, 3])) throw new Error('unexpected model input');
  if (!output || moreOutputs.length > 0 || output.dataType !== 'float32' || !same(output.shape, [1, CLASSES.length])) throw new Error('unexpected model output');
}

/** One shared load; a failed load is forgotten, so the next photo tries again. */
export function createModelLoader<M extends ScreenModel>(deps: ModelDeps<M>): () => Promise<M> {
  let pending: Promise<M> | null = null;
  return () => {
    pending ??= (async () => {
      const url = await deps.localUri();
      // Never hand the loader a bundled require(): in an Android release build that resolves to a resource name with no scheme,
      // which the native loader cannot open (it reads through java.net.URL).
      if (!url?.startsWith('file://')) throw new Error('screening model is not available as a file');
      const model = await deps.load({ url });
      assertScreenModel(model);
      return model;
    })().catch((e: unknown) => {
      pending = null;
      throw e;
    });
    return pending;
  };
}
