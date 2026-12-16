// "Save my photos" in the iPhone web app: the photos are downloaded and turned into JPEGs, then handed to the share sheet
// (where iOS offers Save Images), or downloaded as files where sharing files is not available. The share sheet opens only
// from a tap, so each batch is confirmed with a button.
import { Alert } from 'react-native';

import { decodeImage, toJpeg } from '../web/pixels.ts';
import { listMyContributions, signImages } from './api.ts';
import { savePhotos, type SaveOutcome, type SavePorts } from './save-photos.ts';

const SHARE_BATCH = 20;

async function download(url: string): Promise<Blob | null> {
  let objectUrl: string | null = null;
  try {
    const res = await fetch(url, { cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer' });
    if (!res.ok) return null;
    objectUrl = URL.createObjectURL(await res.blob());
    return await toJpeg(await decodeImage(objectUrl), 0.92);
  } catch {
    return null;
  } finally {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }
}

function handOver(files: File[], label: string): Promise<boolean> {
  return new Promise((resolve) => {
    const share = async () => {
      if (typeof navigator.canShare === 'function' && navigator.canShare({ files })) {
        try {
          await navigator.share({ files });
          resolve(true);
        } catch {
          resolve(false); // closed without choosing anything
        }
        return;
      }
      for (const file of files) {
        const href = URL.createObjectURL(file);
        const a = document.createElement('a');
        a.href = href;
        a.download = file.name;
        a.click();
        setTimeout(() => URL.revokeObjectURL(href), 60_000);
      }
      resolve(true);
    };
    Alert.alert(label, 'Tap Save, then choose Save Images in the menu that opens.', [
      { text: 'Not now', style: 'cancel', onPress: () => resolve(false) },
      { text: 'Save', onPress: () => void share() },
    ]);
  });
}

export async function saveMyPhotos(onProgress: (done: number) => void): Promise<SaveOutcome> {
  let ready: File[] = [];
  let kept = 0;
  let declined = 0;
  const flush = async () => {
    const batch = ready;
    ready = [];
    if (batch.length === 0) return;
    if (await handOver(batch, batch.length === 1 ? '1 photo is ready' : `${batch.length} photos are ready`)) kept += batch.length;
    else declined += batch.length;
  };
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
    allow: async () => true,
    async save(url) {
      const jpeg = await download(url);
      if (!jpeg) return false;
      ready.push(new File([jpeg], `ourviyo-${kept + declined + ready.length + 1}.jpg`, { type: 'image/jpeg' }));
      if (ready.length >= SHARE_BATCH) await flush();
      return true;
    },
    pause: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  };
  const out = await savePhotos(ports, onProgress);
  await flush();
  return { ...out, saved: kept, failed: out.failed + declined };
}
