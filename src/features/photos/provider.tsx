import { Image } from 'expo-image';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AppState } from 'react-native';

import { beginSubmission, commitSubmission, getSubmissionState, signImages, uploadVariant } from './api.ts';
import type { ProcessedPhoto } from './processing.ts';
import { createReplaceIntentStore, type ReplaceIntentStore } from './replace-intent.ts';
import { endPhotoSession } from './session-cleanup.ts';
import { createUrlCache, type UrlCache } from './signed-url-cache.ts';
import type { Destination, SubmissionState } from './submission-machine.ts';
import { createRunner, type CaptureParams, type Runner } from './submission-runner.ts';
import { invalidateAvatars } from '../avatars/store.ts';
import { clearAllTempFiles } from './temp-files.ts';
import { initTempFiles } from './temp-files-expo.ts';
import { newRequestId } from './uuid.ts';

/**
 * Owns everything photo-related that must not outlive the signed-in session: the signed-URL cache and the one active
 * send. Mounted in the (app) layout, so it unmounts on sign-out, account-deletion request or a session that ends; on
 * unmount it cancels the send, clears every cached URL, empties the image memory cache and deletes tracked temp files.
 * No module-level state holds photo data.
 */
export type SendSession = {
  state: SubmissionState | null;
  start(photo: ProcessedPhoto, capture: CaptureParams, destinations: Omit<Destination, 'requestId'>[], caption: string | null): void;
  retry(circleId: string): void;
  chooseReplace(circleId: string, replacePostId: string): void;
  abandon(circleId: string): void;
  /** Leaves the send: unfinished circles stop; one whose commit is in flight keeps confirming in the background (bounded). */
  reset(): void;
};
type PhotosContextValue = { urls: UrlCache; send: SendSession; changeToken: number; replaceIntent: ReplaceIntentStore };
const PhotosContext = createContext<PhotosContextValue | null>(null);

export function usePhotos(): PhotosContextValue {
  const ctx = useContext(PhotosContext);
  if (!ctx) throw new Error('usePhotos must be used inside PhotosProvider');
  return ctx;
}

export function PhotosProvider({ children }: { children: ReactNode }) {
  const [urls] = useState<UrlCache>(() =>
    createUrlCache({
      now: Date.now,
      async fetchUrls(ids, variant) {
        const r = await signImages(ids, variant);
        return r.ok ? { ok: true, value: r.value } : { ok: false, retryAfterMs: r.retryAfterMs };
      },
    }),
  );
  const [replaceIntent] = useState<ReplaceIntentStore>(() => createReplaceIntentStore());
  const runnerRef = useRef<Runner | null>(null);
  const [state, setState] = useState<SubmissionState | null>(null);
  const [changeToken, setChangeToken] = useState(0);

  useEffect(() => {
    initTempFiles(); // configure the registry and sweep leftovers older than one hour
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') runnerRef.current?.resume();
      else runnerRef.current?.pause();
    });
    return () => {
      sub.remove();
      const runner = runnerRef.current;
      runnerRef.current = null;
      endPhotoSession({
        cancelSend: () => runner?.cancel('now'),
        clearUrls: () => {
          urls.clear();
          invalidateAvatars();
        },
        clearImageMemory: () => void Image.clearMemoryCache(),
        clearTempFiles: () => void clearAllTempFiles(),
        clearReplaceIntent: () => replaceIntent.clear(),
      });
    };
  }, [urls, replaceIntent]);

  const start = useCallback<SendSession['start']>((photo, capture, destinations, caption) => {
    runnerRef.current?.cancel();
    const runner: Runner = createRunner(
      photo,
      capture,
      destinations.map((d) => ({ ...d, requestId: newRequestId() })), // a NEW request id per destination circle
      caption,
      {
        api: { begin: beginSubmission, upload: uploadVariant, commit: commitSubmission, getState: getSubmissionState },
        newId: newRequestId,
        now: Date.now,
        concurrency: 2,
        onChange: (s) => {
          if (runnerRef.current === runner) setState(s); // a runner that was left keeps confirming quietly

          if (s.order.some((id) => s.circles[id].phase === 'done')) setChangeToken((n) => n + 1); // options and lists are stale now
        },
      },
    );
    runnerRef.current = runner;
    if (AppState.currentState !== 'active') runner.pause();
    setState(runner.state());
    runner.start();
  }, []);

  const send = useMemo<SendSession>(
    () => ({
      state,
      start,
      retry: (id) => runnerRef.current?.retry(id),
      chooseReplace: (id, post) => runnerRef.current?.chooseReplace(id, post),
      abandon: (id) => runnerRef.current?.abandon(id),
      reset() {
        runnerRef.current?.cancel();
        runnerRef.current = null;
        setState(null);
      },
    }),
    [state, start],
  );

  const value = useMemo(() => ({ urls, send, changeToken, replaceIntent }), [urls, send, changeToken, replaceIntent]);
  return <PhotosContext.Provider value={value}>{children}</PhotosContext.Provider>;
}
