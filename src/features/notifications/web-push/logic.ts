/** Pure rules of the web push client (docs/PWA.md): support, keys, the subscription shape and the click hand-off from the service worker. */
export type PushEnvironment = { hasServiceWorker: boolean; hasPushManager: boolean; hasNotification: boolean; appleMobile: boolean; standalone: boolean; vapidKey: Uint8Array | null };

export function webPushSupported(e: PushEnvironment): boolean {
  // iOS offers Web Push (16.4 and later) only to an app opened from the Home Screen
  if (e.appleMobile && !e.standalone) return false;
  return e.hasServiceWorker && e.hasPushManager && e.hasNotification && e.vapidKey !== null;
}

export function fromBase64Url(text: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]+$/.test(text) || text.length % 4 === 1) return null;
  const bin = atob(text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** The server's public VAPID key: a 65-byte uncompressed P-256 point. */
export function parseVapidKey(raw: string | undefined): Uint8Array<ArrayBuffer> | null {
  const bytes = fromBase64Url((raw ?? '').trim());
  return bytes && bytes.length === 65 && bytes[0] === 4 ? bytes : null;
}

export type SubscriptionFields = { endpoint: string; p256dh: string; auth: string };

/** Reads `PushSubscription.toJSON()`. */
export function parseSubscription(json: unknown): SubscriptionFields | null {
  if (typeof json !== 'object' || json === null) return null;
  const endpoint: unknown = Reflect.get(json, 'endpoint');
  const keys: unknown = Reflect.get(json, 'keys');
  if (typeof endpoint !== 'string' || !endpoint.startsWith('https://') || typeof keys !== 'object' || keys === null) return null;
  const p256dh: unknown = Reflect.get(keys, 'p256dh');
  const auth: unknown = Reflect.get(keys, 'auth');
  if (typeof p256dh !== 'string' || typeof auth !== 'string') return null;
  const strip = (s: string) => s.replace(/=+$/, '');
  if (fromBase64Url(strip(p256dh))?.length !== 65 || fromBase64Url(strip(auth))?.length !== 16) return null;
  return { endpoint, p256dh: strip(p256dh), auth: strip(auth) };
}

/** `#ovn=<encoded JSON>`: how the service worker hands a tapped notification to an app window it has to open. */
const HASH = '#ovn=';
export function readClickHash(hash: string): { found: boolean; data: unknown } {
  if (!hash.startsWith(HASH) || hash.length > 1024) return { found: hash.startsWith(HASH), data: null };
  try {
    return { found: true, data: JSON.parse(decodeURIComponent(hash.slice(HASH.length))) };
  } catch {
    return { found: true, data: null };
  }
}

/** A message from the service worker, or null. */
export function parseWorkerMessage(message: unknown): { type: 'click'; data: unknown } | { type: 'arrived' } | null {
  if (typeof message !== 'object' || message === null) return null;
  const type: unknown = Reflect.get(message, 'type');
  if (type === 'ourviyo-push-click') return { type: 'click', data: Reflect.get(message, 'data') };
  if (type === 'ourviyo-push-arrived') return { type: 'arrived' };
  return null;
}
