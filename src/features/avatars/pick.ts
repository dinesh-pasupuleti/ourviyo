import { expoPickerPort } from '../photos/capture-expo';

export type PickResult = { kind: 'photo'; uri: string; width: number; height: number } | { kind: 'cancelled' } | { kind: 'error'; message: string };

/** Camera or gallery, through the same picker adapter as photos (one image, no editing: the crop is ours). Plain-language failures only. */
export async function pickAvatarSource(source: 'camera' | 'library'): Promise<PickResult> {
  try {
    if (source === 'camera') {
      const perm = await expoPickerPort.requestCameraPermission();
      if (!perm.granted) return { kind: 'error', message: 'Camera access is off. You can choose a picture from your gallery instead, or turn the camera on in Settings.' };
    }
    const res = source === 'camera' ? await expoPickerPort.launchCamera() : await expoPickerPort.launchLibrary();
    if (res.canceled) return { kind: 'cancelled' };
    const a = res.assets[0];
    if (!a || !(a.width > 0) || !(a.height > 0)) return { kind: 'error', message: "We couldn't read that picture. Please try another one." };
    return { kind: 'photo', uri: a.uri, width: a.width, height: a.height };
  } catch {
    return { kind: 'error', message: 'Something went wrong. Please try again.' };
  }
}
