import { expoEncoder, fetchBytes } from '../photos/processing-expo';
import { newTempGroup } from '../photos/temp-files.ts';
import { screenPhoto } from '../safety/screen-expo';
import { cropToSquare } from './avatar-crop';
import type { CropRect } from './model.ts';
import { processAvatar, type AvatarResult } from './process.ts';

/** Crop, re-encode to a small WebP without metadata, screen on the device. The same encoder and screening as photos, per platform. */
export async function prepareAvatar(photo: { uri: string; width: number; height: number }, rect: CropRect): Promise<AvatarResult> {
  const files = newTempGroup();
  try {
    const square = await cropToSquare(photo.uri, photo.width, photo.height, rect);
    files.add(square, 'app');
    return await processAvatar(square, { encode: expoEncoder, readBytes: fetchBytes, files, screen: screenPhoto });
  } catch {
    files.dispose();
    return { ok: false, kind: 'encoder_failed', message: 'Something went wrong while preparing this picture. Please try again.' };
  }
}
