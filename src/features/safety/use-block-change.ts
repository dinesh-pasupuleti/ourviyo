import { Image } from 'expo-image';
import { useCallback } from 'react';

import { refreshVisible } from '@/lib/refresh';

import type { Result } from '../auth/api';
import { usePhotos } from '../photos/provider';
import { invalidateAvatars } from '../avatars/store.ts';
import { runBlockChange } from './invalidate.ts';

/** `run(call)`: a block or unblock that, once accepted, clears signed URLs and the image memory cache and refreshes the visible screens. */
export function useBlockChange() {
  const { urls } = usePhotos();
  const invalidate = useCallback(async () => {
    urls.clear();
    invalidateAvatars();
    await Image.clearMemoryCache();
    await refreshVisible();
  }, [urls]);
  return useCallback(<T,>(call: () => Promise<Result<T>>) => runBlockChange(call, invalidate), [invalidate]);
}
