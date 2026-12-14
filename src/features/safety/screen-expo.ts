// Screens a prepared photo ON THE DEVICE before anything is uploaded. Nothing leaves the phone. A modified app could skip
// this, so reporting, blocking and removal remain the backstop.
import Constants from 'expo-constants';
import * as ImageManipulator from 'expo-image-manipulator';
import { decode } from 'jpeg-js';

import { newTempGroup } from '../photos/temp-files.ts';
import { INPUT_SIZE, judge, toModelInput, type ScreenResult } from './screen-rule.ts';

type Model = Awaited<ReturnType<(typeof import('react-native-fast-tflite'))['loadTensorflowModel']>>;
let model: Promise<Model> | null = null;

function loadModel(): Promise<Model> {
  model ??= (async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const tflite = require('react-native-fast-tflite') as typeof import('react-native-fast-tflite');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return tflite.loadTensorflowModel(require('../../../assets/models/nsfw-screen.tflite') as number, []);
  })().catch((e: unknown) => {
    model = null; // try again for the next photo
    throw e;
  });
  return model;
}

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
