// Regression tests for the screening model loader. In Android release builds up to 1.2.0 (7) the model was handed to the
// native loader as a bundled require(), which resolves to a resource name without a scheme: every photo was refused.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { createModelLoader, type ScreenModel } from '../src/features/safety/screen-model.ts';

const good: ScreenModel = {
  inputs: [{ dataType: 'float32', shape: [1, 224, 224, 3] }],
  outputs: [{ dataType: 'float32', shape: [1, 5] }],
  run: async () => [],
};
const loaderFor = (uri: string | null, model: ScreenModel = good) => {
  const sources: { url: string }[] = [];
  const load = createModelLoader({ localUri: async () => uri, load: async (s) => (sources.push(s), model) });
  return { load, sources };
};

test('the native loader is given the extracted file:// path', async () => {
  const uri = 'file:///data/user/0/com.ourviyo.app/cache/ExponentAsset-abc.tflite';
  const { load, sources } = loaderFor(uri);
  assert.equal(await load(), good);
  assert.deepEqual(sources, [{ url: uri }]);
});

test('an Android resource name, or anything else that is not a file, never reaches the native loader', async () => {
  for (const uri of ['assets_models_nsfwscreen', '', null, 'https://example.invalid/model.tflite', 'asset:/model.tflite']) {
    const { load, sources } = loaderFor(uri);
    await assert.rejects(load(), /not available as a file/);
    assert.deepEqual(sources, []);
  }
});

test('a model with the wrong input or output is refused', async () => {
  const t = (dataType: string, shape: number[]) => [{ dataType, shape }];
  const wrong: Partial<ScreenModel>[] = [
    { inputs: [] },
    { inputs: t('uint8', [1, 224, 224, 3]) },
    { inputs: t('float32', [1, 299, 299, 3]) },
    { inputs: [...good.inputs, ...good.inputs] },
    { outputs: [] },
    { outputs: t('float32', [1, 2]) },
    { outputs: t('uint8', [1, 5]) },
  ];
  for (const change of wrong) await assert.rejects(loaderFor('file:///m.tflite', { ...good, ...change }).load(), /unexpected model/, JSON.stringify(change));
});

test('the model is loaded once and shared, including by photos checked at the same time', async () => {
  let loads = 0;
  const load = createModelLoader({ localUri: async () => 'file:///m.tflite', load: async () => (loads++, good) });
  await Promise.all([load(), load(), load()]);
  await load();
  assert.equal(loads, 1);
});

test('a failed load is not remembered: the next photo tries again', async () => {
  let calls = 0;
  const load = createModelLoader({
    localUri: async () => 'file:///m.tflite',
    load: async () => {
      if (++calls === 1) throw new Error('disk full');
      return good;
    },
  });
  await assert.rejects(load(), /disk full/);
  assert.equal(await load(), good);
});

test('the app extracts the bundled model with expo-asset before loading it', () => {
  const source = readFileSync('src/features/safety/screen-expo.ts', 'utf8');
  assert.match(source, /Asset\.fromModule\(require\('[^']*nsfw-screen\.tflite'\)[^)]*\)\.downloadAsync\(\)/);
  assert.match(source, /loadTensorflowModel\(source, \[\]\)/);
  assert.match(source, /catch \{\s*return 'unavailable';/); // still fails closed
});
