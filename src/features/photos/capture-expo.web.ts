// Web picker for the iPhone web app: the system camera and photo library through a file input. Only the two capture-time tags
// are read from the file (web/exif-time.ts); capture.ts then treats them exactly like the native picker's EXIF.
import { Alert } from 'react-native';

import { readCaptureTags } from '../web/exif-time.ts';
import { decodeImage } from '../web/pixels.ts';
import type { PickerPort, PortResult } from './capture.ts';

const MAX_SCAN_BYTES = 40 * 1024 * 1024;

async function toResult(file: File, camera: boolean): Promise<PortResult> {
  const jpeg = file.type === 'image/jpeg';
  // a JPEG's Exif block is at its start; other containers can carry it anywhere
  const head = new Uint8Array(await file.slice(0, jpeg ? 512 * 1024 : MAX_SCAN_BYTES).arrayBuffer());
  const exif = readCaptureTags(head);
  const uri = URL.createObjectURL(file);
  let width = 0;
  let height = 0;
  try {
    const img = await decodeImage(uri);
    width = img.naturalWidth;
    height = img.naturalHeight;
    img.src = '';
  } catch {
    URL.revokeObjectURL(uri); // zero dimensions: capture.ts reports an unreadable photo
  }
  return { canceled: false, assets: [{ uri, width, height, exif: exif ?? null, type: camera || file.type === '' || file.type.startsWith('image/') ? 'image' : 'other' }] };
}

function openInput(camera: boolean): Promise<PortResult> {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    if (camera) input.setAttribute('capture', 'environment');
    input.style.display = 'none';
    input.dataset.ourviyoPicker = camera ? 'camera' : 'library';
    input.onchange = () => {
      input.remove();
      const file = input.files?.[0];
      if (file) toResult(file, camera).then(resolve, reject);
      else resolve({ canceled: true });
    };
    input.oncancel = () => {
      input.remove();
      resolve({ canceled: true });
    };
    for (const old of document.querySelectorAll('input[data-ourviyo-picker]')) old.remove();
    document.body.append(input);
    input.click();
  });
}

/**
 * iOS opens a file chooser only from a tap. capture.ts may have waited for the server clock since the tap; when the browser says
 * the tap has worn off, a one-button dialog provides a fresh one.
 */
function choose(camera: boolean): Promise<PortResult> {
  const activation: unknown = Reflect.get(navigator, 'userActivation');
  const active: unknown = typeof activation === 'object' && activation !== null ? Reflect.get(activation, 'isActive') : true;
  if (active !== false) return openInput(camera);
  return new Promise((resolve, reject) => {
    Alert.alert(camera ? 'Ready for your photo' : 'Ready to choose a photo', undefined, [
      { text: 'Cancel', style: 'cancel', onPress: () => resolve({ canceled: true }) },
      { text: camera ? 'Open camera' : 'Open photos', onPress: () => void openInput(camera).then(resolve, reject) },
    ]);
  });
}

export const expoPickerPort: PickerPort = {
  requestCameraPermission: async () => ({ granted: true, canAskAgain: true, status: 'granted' }),
  launchCamera: () => choose(true),
  launchLibrary: () => choose(false),
  getPending: async () => null,
  openSettings: async () => undefined,
};
