// Screens a prepared photo ON THE DEVICE before anything is uploaded. Nothing leaves the phone. A modified app could skip
// this, so reporting, blocking and removal remain the backstop.
import { Asset } from 'expo-asset';
import Constants from 'expo-constants';
import * as ImageManipulator from 'expo-image-manipulator';
import { decode } from 'jpeg-js';

import { newTempGroup } from '../photos/temp-files.ts';
import { createModelLoader } from './screen-model.ts';
import { INPUT_SIZE, judge, toModelInput, type ScreenResult } from './screen-rule.ts';

const loadModel = createModelLoader({
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  localUri: async () => (await Asset.fromModule(require('../../../assets/models/nsfw-screen.tflite') as number).downloadAsync()).localUri,
  load: async (source) => {
    // Loaded on first use: the module creates its native objects when imported.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const tflite = require('react-native-fast-tflite') as typeof import('react-native-fast-tflite');
    return tflite.loadTensorflowModel(source, []);
  },
});

export async function screenPhoto(uri: string): Promise<ScreenResult> {
  // Expo Go has no native classifier; it is a development tool only and never ships to users.
  if (Constants.executionEnvironment === 'storeClient') return 'clear';
  const files = newTempGroup();
  const ctx = ImageManipulator.ImageManipulator.manipulate(uri);
  try {
    ctx.resize({ width: INPUT_SIZE, height: INPUT_SIZE });
    const image = await ctx.renderAsync();
    const out = await image.saveAsync({ format: ImageManipulator.SaveFormat.JPEG, compress: 0.9, base64: true });
    files.add(out.uri, 'app');
    if (!out.base64) return 'unavailable';
    const jpeg = Uint8Array.from(atob(out.base64), (c) => c.charCodeAt(0));
    const input = toModelInput(decode(jpeg, { useTArray: true, formatAsRGBA: true }).data);
    const [scores] = await (await loadModel()).run([input.buffer as ArrayBuffer]);
    return judge(new Float32Array(scores));
  } catch {
    return 'unavailable'; // fail closed: an unchecked photo is not sent
  } finally {
    ctx.release();
    files.dispose();
  }
}
