import { useEffect, useSyncExternalStore } from 'react';

import { fetchAvatarValues, signAvatarUrls } from './api.ts';
import { isUserId, type AvatarValue } from './model.ts';

/**
 * One in-memory picture cache for the whole app: who has which picture (asked of the server in batches of up to 50, so every place that shows a
 * person gets it without its own call) and the short-lived signed URL of an uploaded one (renewed before it expires). Nothing is persisted. A change
 * to my own picture, or to blocking, marks entries stale so every screen updates at once.
 */
const VALUE_TTL = 5 * 60_000;
const URL_TTL = 4 * 60_000;   // signed for 300 s
const RETRY_AFTER_FAILURE = 30_000;
const BATCH = 50;

type Entry = { value: AvatarValue; at: number };
const values = new Map<string, Entry>();
const urls = new Map<string, { url: string; path: string; at: number }>();
const queue = new Set<string>();
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | null = null;
let running = false;

const emit = () => {
  listeners.forEach((l) => l());
};

const fresh = (id: string, now: number): boolean => {
  const e = values.get(id);
  if (!e || now - e.at > VALUE_TTL) return false;
  if (e.value.kind !== 'upload') return true;
  const u = urls.get(id);
  return !!u && u.path === e.value.path && now - u.at < URL_TTL;
};

async function flush(): Promise<void> {
  if (running) return;
  running = true;
  timer = null;
  try {
    while (queue.size > 0) {
      const ids = [...queue].slice(0, BATCH);
      ids.forEach((i) => queue.delete(i));
      const now = Date.now();
      const got = await fetchAvatarValues(ids);
      if (!got) {
        for (const id of ids) if (!values.has(id)) values.set(id, { value: { kind: 'initials' }, at: now - VALUE_TTL + RETRY_AFTER_FAILURE });
        emit();
        continue;
      }
      for (const id of ids) values.set(id, { value: got.get(id) ?? { kind: 'initials' }, at: now });
      const needUrl = ids.filter((id) => {
        const v = values.get(id)?.value;
        return v?.kind === 'upload' && !(urls.get(id)?.path === v.path && now - (urls.get(id)?.at ?? 0) < URL_TTL);
      });
      emit();
      if (needUrl.length > 0) {
        const signed = await signAvatarUrls(needUrl);
        for (const id of needUrl) {
          const v = values.get(id)?.value;
          const url = signed?.get(id);
          if (v?.kind === 'upload' && url) urls.set(id, { url, path: v.path, at: Date.now() });
          else if (!signed) values.set(id, { value: v ?? { kind: 'initials' }, at: Date.now() - VALUE_TTL + RETRY_AFTER_FAILURE });
        }
        emit();
      }
    }
  } finally {
    running = false;
    if (queue.size > 0) schedule();
  }
}

function schedule(): void {
  if (timer === null) timer = setTimeout(() => void flush(), 40);
}

export function requestAvatar(id: string): void {
  if (!isUserId(id) || fresh(id, Date.now())) return;
  queue.add(id);
  schedule();
}

/** Shows a change I just saved (and confirmed with the server) at once, everywhere. An uploaded picture's URL follows within a moment. */
export function setKnownAvatar(id: string, value: AvatarValue): void {
  values.set(id, { value, at: Date.now() });
  urls.delete(id);
  emit();
}

/** Marks pictures stale (all, or the given people) and asks again for the ones on screen: after I change mine, or blocking changes. */
export function invalidateAvatars(ids?: readonly string[]): void {
  const which = ids ?? [...values.keys()];
  for (const id of which) {
    values.delete(id);
    urls.delete(id);
  }
  emit();
}

export type AvatarView = { kind: 'initials' } | { kind: 'builtin'; id: number } | { kind: 'image'; url: string };

const INITIALS: AvatarView = { kind: 'initials' };
const stable = new Map<string, AvatarView>();

/** The view for a person; the SAME object while nothing about it changed (what useSyncExternalStore needs). */
const resolve = (id: string): AvatarView => {
  const e = values.get(id);
  let next: AvatarView = INITIALS;
  if (e?.value.kind === 'builtin') next = { kind: 'builtin', id: e.value.id };
  else if (e?.value.kind === 'upload') {
    const u = urls.get(id);
    if (u && u.path === e.value.path) next = { kind: 'image', url: u.url };
  }
  const prev = stable.get(id);
  if (prev && prev.kind === next.kind && (prev.kind === 'initials' || (prev.kind === 'builtin' && next.kind === 'builtin' && prev.id === next.id) || (prev.kind === 'image' && next.kind === 'image' && prev.url === next.url))) return prev;
  stable.set(id, next);
  return next;
};

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/** The picture to show for a person, asked for once per screen and cached for all. Initials until (and unless) a picture is known. */
export function useAvatar(userId: string | null): AvatarView {
  // the snapshot IS the view, so a change in the store re-renders exactly the components that show that person
  const view = useSyncExternalStore(subscribe, () => (userId ? resolve(userId) : INITIALS), () => INITIALS);
  useEffect(() => {
    if (userId) requestAvatar(userId);
  }, [userId, view]);
  return view;
}
