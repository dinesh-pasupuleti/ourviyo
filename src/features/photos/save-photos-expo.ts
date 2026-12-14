import { Directory, File, Paths } from 'expo-file-system';
import * as ImageManipulator from 'expo-image-manipulator';
import { Asset, requestPermissionsAsync } from 'expo-media-library';
import { Platform } from 'react-native';

import { listMyContributions, signImages } from './api.ts';
import { savePhotos, type SaveOutcome, type SavePorts } from './save-photos.ts';

/** Downloads one photo, turns it into a JPEG every gallery reads, adds it to the library and removes the working files. */
async function save(url: string): Promise<boolean> {
  const folder = new Directory(Paths.cache, 'saving');
  const temps: File[] = [];
  let ctx: ReturnType<typeof ImageManipulator.ImageManipulator.manipulate> | null = null;
  try {
    folder.create({ intermediates: true, idempotent: true });
    const downloaded = await File.downloadFileAsync(url, new File(folder, `photo-${Date.now()}.webp`), { idempotent: true });
    temps.push(downloaded);
    ctx = ImageManipulator.ImageManipulator.manipulate(downloaded.uri);
    const image = await ctx.renderAsync();
    const jpeg = await image.saveAsync({ format: ImageManipulator.SaveFormat.JPEG, compress: 0.92 });
    temps.push(new File(jpeg.uri));
    await Asset.create(jpeg.uri);
    return true;
  } catch {
    return false;
  } finally {
    ctx?.release();
    for (const file of temps) {
      try {
        if (file.exists) file.delete();
      } catch {
        // the system clears the cache folder anyway
      }
    }
  }
}

const ports: SavePorts = {
  async page(cursor) {
    const res = await listMyContributions(cursor as Parameters<typeof listMyContributions>[0]);
    return res.ok ? { ids: res.value.items.map((i) => i.postId), next: res.value.next } : null;
  },
  async sign(ids) {
    const res = await signImages(ids, 'display');
    if (res.ok) return Object.entries(res.value.urls).map(([id, url]) => ({ id, url }));
    return res.retryAfterMs >= 60_000 ? 'wait' : null;
  },
  async allow() {
    // Android 10 and later lets an app add its own files to the gallery without any permission.
    if (Platform.OS === 'android' && Number(Platform.Version) >= 29) return true;
    return (await requestPermissionsAsync(true)).granted;
  },
  save,
  pause: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

export const saveMyPhotos = (onProgress: (done: number) => void): Promise<SaveOutcome> => savePhotos(ports, onProgress);
