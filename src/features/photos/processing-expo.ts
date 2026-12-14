import * as ImageManipulator from 'expo-image-manipulator';

import { screenPhoto } from '../safety/screen-expo.ts';
import { processPhoto, type ByteReader, type Encoder, type ProcessResult } from './processing.ts';
import { newTempGroup } from './temp-files.ts';

/** expo-image-manipulator (SDK 58 context API) encoder: downsampling load options, exact resize, WebP, saved to the cache. */
export const expoEncoder: Encoder = async ({ sourceUri, target, quality, loadCap }) => {
  const ctx = ImageManipulator.ImageManipulator.manipulate(sourceUri, { maxWidth: loadCap, maxHeight: loadCap });
  try {
    ctx.resize({ width: target.width, height: target.height });
    const ref = await ctx.renderAsync();
    const out = await ref.saveAsync({ format: ImageManipulator.SaveFormat.WEBP, compress: quality });
    return { uri: out.uri, width: out.width, height: out.height };
  } finally {
    ctx.release();
  }
};

export const fetchBytes: ByteReader = async (uri) => {
  const res = await fetch(uri);
  return new Uint8Array(await res.arrayBuffer());
};

/** Processes a picked photo with the real encoder; manipulator outputs are tracked as app-owned temp files. */
export function processPickedPhoto(photo: { uri: string; width: number; height: number }): Promise<ProcessResult> {
  return processPhoto(photo, { encode: expoEncoder, readBytes: fetchBytes, files: newTempGroup(), screen: screenPhoto });
}
