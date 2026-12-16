// Web: the same one-time hand-off, reported to the updater while it is waiting (a reload would silently drop it).
import { trackPhotoWork } from '../web/photo-work.ts';
import { createReplaceIntentStore as createBase, type ReplaceIntentStore } from '../photos/replace-intent.ts';

export type { ReplaceIntent, ReplaceIntentStore } from '../photos/replace-intent.ts';

export function createReplaceIntentStore(now: () => number = Date.now, ttlMs = 60_000): ReplaceIntentStore {
  const base = createBase(now, ttlMs);
  let expires: number | null = null;
  trackPhotoWork(() => expires !== null && now() <= expires);
  return {
    set(intent) {
      base.set(intent);
      expires = now() + ttlMs;
    },
    take() {
      expires = null;
      return base.take();
    },
    clear() {
      expires = null;
      base.clear();
    },
  };
}
