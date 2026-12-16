import '@/features/web/boot';

import { createChunkedStore, type AsyncKV } from './chunked-store.ts';

/**
 * Web session storage. There is no Keychain: localStorage is readable by any script on this origin, so the page loads no
 * third-party script except Cloudflare Turnstile and is built with a strict Content-Security-Policy (scripts/pwa/build.mjs).
 */
const webKv: AsyncKV = {
  get: async (key) => window.localStorage.getItem(key),
  set: async (key, value) => window.localStorage.setItem(key, value),
  del: async (key) => window.localStorage.removeItem(key),
};

export const sessionStorage = createChunkedStore(webKv);
export const SESSION_STORAGE_KEY = 'ourviyo-auth';
