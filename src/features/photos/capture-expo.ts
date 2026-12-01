import * as ImagePicker from 'expo-image-picker';
import { Linking } from 'react-native';

import type { PickerPort, PortPending, PortResult } from './capture.ts';

function toResult(r: ImagePicker.ImagePickerResult): PortResult {
  return r.canceled
    ? { canceled: true }
    : { canceled: false, assets: r.assets.map((a) => ({ uri: a.uri, width: a.width, height: a.height, exif: a.exif ?? null, type: a.type ?? null })) };
}

/** expo-image-picker (SDK 58) adapter for the PickerPort. */
export const expoPickerPort: PickerPort = {
  async requestCameraPermission() {
    const p = await ImagePicker.requestCameraPermissionsAsync();
    return { granted: p.granted, canAskAgain: p.canAskAgain, status: p.status };
  },
  async launchCamera() {
    return toResult(await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], allowsEditing: false, quality: 1, exif: false }));
  },
  async launchLibrary() {
    return toResult(await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], allowsEditing: false, allowsMultipleSelection: false, quality: 1, exif: true }));
  },
  async getPending(): Promise<PortPending> {
    const r = await ImagePicker.getPendingResultAsync();
    if (r === null) return null;
    if ('code' in r) return { code: r.code, message: r.message };
    return toResult(r);
  },
  openSettings: () => Linking.openSettings(),
};
