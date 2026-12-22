import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';

import { subscribeRefresh } from '@/lib/refresh';

import { fetchPhotoSocial, setReaction } from './api.ts';
import { EMPTY_SOCIAL, type PhotoSocial, type ReactionKey } from './model.ts';

export type SocialStore = {
  get(postId: string): PhotoSocial;
  /** Optimistic: shows the new reaction at once, restores the old one if the server refuses. Returns an error message or null. */
  react(postId: string, next: ReactionKey | null): Promise<string | null>;
  /** The comment count changed here (posted or deleted a comment). */
  bumpComments(postId: string, delta: number): void;
  reload(): void;
};

/** Counts and the viewer's own reaction for a set of photos (one batched read). Reloads when the app returns and after a block change. */
export function usePhotoSocial(postIds: readonly string[]): SocialStore {
  const [map, setMap] = useState<Map<string, PhotoSocial>>(new Map());
  const key = postIds.join(',');
  const idsRef = useRef(postIds);
  useEffect(() => {
    idsRef.current = postIds;
  });
  const seq = useRef(0);
  const reload = useCallback(() => {
    const mine = ++seq.current;
    void fetchPhotoSocial(idsRef.current).then((r) => {
      if (mine === seq.current && r.ok) setMap(r.value);
    });
  }, []);
  useEffect(() => {
    reload();
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') reload();
    });
    const off = subscribeRefresh(async () => reload());
    return () => {
      seq.current = -1;
      sub.remove();
      off();
    };
  }, [key, reload]);

  const patch = useCallback((postId: string, f: (s: PhotoSocial) => PhotoSocial) => {
    setMap((m) => new Map(m).set(postId, f(m.get(postId) ?? EMPTY_SOCIAL)));
  }, []);
  const mapRef = useRef(map);
  useEffect(() => {
    mapRef.current = map;
  });

  const react = useCallback(
    async (postId: string, next: ReactionKey | null) => {
      const before = mapRef.current.get(postId) ?? EMPTY_SOCIAL;
      const apply = (s: PhotoSocial): PhotoSocial => {
        const counts = { ...s.counts };
        if (s.mine) counts[s.mine] = Math.max(0, (counts[s.mine] ?? 0) - 1) || undefined;
        if (next) counts[next] = (counts[next] ?? 0) + 1;
        for (const k of Object.keys(counts) as ReactionKey[]) if (!counts[k]) delete counts[k];
        return { ...s, counts, mine: next };
      };
      patch(postId, apply);
      const res = await setReaction(postId, next);
      if (res.ok) return null;
      setMap((m) => new Map(m).set(postId, before));
      return res.failure.message;
    },
    [patch],
  );
  const bumpComments = useCallback((postId: string, delta: number) => patch(postId, (s) => ({ ...s, comments: Math.max(0, s.comments + delta) })), [patch]);
  const get = useCallback((postId: string) => map.get(postId) ?? EMPTY_SOCIAL, [map]);
  return { get, react, bumpComments, reload };
}
