// Web Push transport of the notification dispatcher (docs/PWA.md): RFC 8291 message encryption (aes128gcm, RFC 8188) and RFC 8292 VAPID,
// on WebCrypto only (no dependency). No Deno APIs and `fetch` is injected, so node:test covers all of it, including the RFC 8291
// Appendix A vector. Nothing here logs: endpoints, keys and payloads never leave this module except in the request itself.
import { notificationText, targetFields, type Kind } from './logic.ts';

type Bytes = Uint8Array<ArrayBuffer>;
export type WebTarget = { id: string; endpoint: string; p256dh: string; auth: string; origin: string | null };
export type VapidConfig = { publicKey: string; key: CryptoKey; subject: string };

/** What happened to ONE message to ONE subscription, in the terms of the at-most-once model. */
export type WebOutcome =
  | 'ok'                // the push service accepted it
  | 'gone'              // 404 or 410, or stored keys that can never be used: the subscription is removed
  | 'not_accepted'      // provably not accepted and a retry is safe (HTTP 429, or the request was never made)
  | 'credentials'       // 401 or 403: refused for THIS subscription (it may belong to another VAPID key), never retried; an alarm only across accounts
  | 'rejected'          // a definitive refusal: never retried
  | 'ambiguous';        // timeout, connection loss, 5xx, redirect, anything else: NEVER retried

const MAX_ENDPOINT_LENGTH = 2048;
// the same allow-list as the database check (private.is_web_push_endpoint): three exact hosts, and one regional label for Windows
const HOST = '(?:web\\.push\\.apple\\.com|fcm\\.googleapis\\.com|updates\\.push\\.services\\.mozilla\\.com|[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.notify\\.windows\\.com)';
const ENDPOINT = new RegExp(`^https://${HOST}/[A-Za-z0-9._~!$&'()*+,;=:@%/?-]+$`);
const HOSTS = new RegExp(`^${HOST}$`);

/** The push service origin of a permitted endpoint, or null. Checked immediately before every fetch (SSRF), whatever the database holds. */
export function pushOrigin(endpoint: string): string | null {
  if (endpoint.length > MAX_ENDPOINT_LENGTH || !ENDPOINT.test(endpoint)) return null;
  let u: URL;
  try { u = new URL(endpoint); } catch { return null; }
  // second opinion from the parser that fetch itself uses
  if (u.protocol !== 'https:' || u.username !== '' || u.password !== '' || u.port !== '' || u.hash !== '' || !HOSTS.test(u.hostname)) return null;
  return u.origin;
}

export function b64urlEncode(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function b64urlDecode(text: string): Bytes | null {
  if (!/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) return null;
  const s = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

function concat(...parts: Uint8Array[]): Bytes {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

const utf8 = (s: string): Bytes => new Uint8Array(new TextEncoder().encode(s));

async function hkdf(salt: Bytes, ikm: Bytes, info: Bytes, bytes: number): Promise<Bytes> {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, bytes * 8));
}

/** The application server's one-message key pair. Random in production; fixed only by the test vector. */
export type SenderKeys = { privateKey: CryptoKey; publicRaw: Bytes; salt: Bytes };

async function freshSenderKeys(): Promise<SenderKeys> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
  return {
    privateKey: pair.privateKey,
    publicRaw: new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)),
    salt: crypto.getRandomValues(new Uint8Array(16)),
  };
}

/**
 * RFC 8291: one aes128gcm record (header || ciphertext). `padding` zero bytes follow the 0x02 delimiter.
 * Returns null when the subscription's keys are unusable (wrong length, not a point on the curve).
 */
export async function encryptPayload(plaintext: Bytes, p256dh: string, auth: string, padding = 0, keys?: SenderKeys): Promise<Bytes | null> {
  const uaPublic = b64urlDecode(p256dh);
  const authSecret = b64urlDecode(auth);
  if (!uaPublic || uaPublic.length !== 65 || uaPublic[0] !== 4 || !authSecret || authSecret.length !== 16) return null;
  let uaKey: CryptoKey;
  try {
    uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  } catch {
    return null;
  }
  const as = keys ?? (await freshSenderKeys());
  const ecdh = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, as.privateKey, 256));
  const ikm = await hkdf(authSecret, ecdh, concat(utf8('WebPush: info\0'), uaPublic, as.publicRaw), 32);
  const cek = await hkdf(as.salt, ikm, utf8('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(as.salt, ikm, utf8('Content-Encoding: nonce\0'), 12);
  const aes = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const record = concat(plaintext, new Uint8Array([2]), new Uint8Array(padding));
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aes, record));
  return concat(as.salt, new Uint8Array([0, 0, 0x10, 0, as.publicRaw.length]), as.publicRaw, ciphertext);   // rs = 4096, idlen, keyid = as_public
}

/**
 * The VAPID configuration from the three secrets: null when all three are unset, 'invalid' when only some are set or they do not form a
 * matching P-256 key pair (public: 65-byte uncompressed point, private: the 32-byte scalar, both base64url) with a mailto: or https: subject.
 */
export async function loadVapid(publicKey: string | undefined, privateKey: string | undefined, subject: string | undefined): Promise<VapidConfig | 'invalid' | null> {
  if (!publicKey && !privateKey && !subject) return null;
  if (!publicKey || !privateKey || !subject || !/^(mailto:[^\s@]+@[^\s@]+|https:\/\/\S+)$/.test(subject)) return 'invalid';
  const pub = b64urlDecode(publicKey);
  const d = b64urlDecode(privateKey);
  if (!pub || pub.length !== 65 || pub[0] !== 4 || !d || d.length !== 32) return 'invalid';
  const jwk = { kty: 'EC', crv: 'P-256', x: b64urlEncode(pub.subarray(1, 33)), y: b64urlEncode(pub.subarray(33)) };
  try {
    const key = await crypto.subtle.importKey('jwk', { ...jwk, d: privateKey }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
    // prove that the two halves belong together: a mismatched pair would be refused by every push service
    const verifier = await crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    const probe = utf8('ourviyo-vapid-check');
    const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, probe);
    if (!(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, verifier, sig, probe))) return 'invalid';
    return { publicKey, key, subject };
  } catch {
    return 'invalid';
  }
}

/** RFC 8292 Authorization header value for one push service origin. Apple requires `exp` to be less than a day away. */
export async function vapidAuthorization(v: VapidConfig, origin: string, nowMs: number): Promise<string> {
  const part = (o: object) => b64urlEncode(utf8(JSON.stringify(o)));
  const input = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: origin, exp: Math.floor(nowMs / 1000) + 12 * 3600, sub: v.subject })}`;
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, v.key, utf8(input)));   // raw r || s, as JWS wants
  return `vapid t=${input}.${b64urlEncode(sig)}, k=${v.publicKey}`;
}

export type WebMessage = { kind: Kind; story_id: string | null; post_id?: string | null; comment_id?: string | null; item_id?: string | null; tag: string; claim_id?: string; text?: { title: string; body: string } };

/**
 * The app's own data: {v, k, s?, p?, m?, t, c?} and nothing else. `c` is the claim id, so the phone can report what it did with this very push;
 * p and m are the photo and the comment a single comment or reply notification opens.
 */
export function webData(r: WebMessage): { v: 1; k: Kind; s?: string; p?: string; m?: string; t: string; c?: string } {
  const data: { v: 1; k: Kind; s?: string; p?: string; m?: string; i?: string; t: string; c?: string } = { v: 1, k: r.kind, t: r.tag, ...targetFields(r) };
  if (r.claim_id) data.c = r.claim_id;
  return data;
}

/**
 * The plaintext (docs/PWA.md). With a known origin it is an Apple Declarative Web Push message (RFC 8030 magic number 8030, iOS 18.4 and
 * later): the operating system shows it by itself even if the service worker cannot run, and a service worker still receives the same
 * JSON, so older iOS versions and the worker's own display path keep working. Without an origin it is the classic {v, k, s?, t, c?}.
 * Capture and highlight text is fixed. A comment or reply may carry `text` (its author's name or a count, and the circle, already sanitised by
 * logic.ts): the Declarative message shows it as its title and body, and the classic one carries it as `x: [title, body]` for the worker to show.
 * Never comment text, a caption or a photo.
 */
export function webPayload(r: WebMessage, origin: string | null = null): Bytes {
  const data = webData(r);
  if (origin === null) return utf8(JSON.stringify(r.text ? { ...data, x: [r.text.title, r.text.body] } : data));
  const { title, body } = r.text ?? notificationText(r.kind, targetFields(r).p !== undefined);
  return utf8(JSON.stringify({
    web_push: 8030,
    notification: { title, body, navigate: `${origin}/#ovn=${encodeURIComponent(JSON.stringify(webData({ ...r, claim_id: undefined })))}`, silent: false, data },
  }));
}

const PADDED_PLAINTEXT_BYTES = 768;   // every payload is padded to one size, so its length does not tell the push service the kind

export function classifyWebStatus(status: number): WebOutcome {
  if (status >= 200 && status <= 299) return 'ok';
  if (status === 404 || status === 410) return 'gone';
  if (status === 429) return 'not_accepted';
  if (status === 401 || status === 403) return 'credentials';
  if (status === 408) return 'ambiguous';
  if (status >= 400 && status <= 499) return 'rejected';
  return 'ambiguous';
}

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

/** Sends one notification to one subscription. Never throws. */
export async function sendWebPush(
  target: WebTarget, message: WebMessage & { ttl_seconds: number }, vapid: VapidConfig,
  fetchFn: FetchLike, timeoutMs: number, nowMs: number,
): Promise<WebOutcome> {
  const origin = pushOrigin(target.endpoint);
  if (origin === null) return 'rejected';                                      // not a permitted push service: no request is made
  let body: Bytes | null;
  let authorization: string;
  try {
    const plain = webPayload(message, target.origin);
    body = await encryptPayload(plain, target.p256dh, target.auth, Math.max(0, PADDED_PLAINTEXT_BYTES - plain.length));
    if (body === null) return 'gone';                                          // unusable keys: this subscription can never be served
    authorization = await vapidAuthorization(vapid, origin, nowMs);
  } catch {
    return 'rejected';                                                         // failed before any request was made
  }
  try {
    const res = await fetchFn(target.endpoint, {
      method: 'POST',
      headers: {
        Authorization: authorization,
        'Content-Encoding': 'aes128gcm',
        'Content-Type': 'application/octet-stream',
        TTL: String(message.ttl_seconds),
        // both kinds are visible alerts tied to a time of day: with 'normal' a push service may hold the 6 AM highlight back to
        // save battery on an idle, locked phone
        Urgency: 'high',
      },
      body,
      redirect: 'manual',                                                      // a redirect is never followed; it classifies as ambiguous
      signal: AbortSignal.timeout(timeoutMs),
    });
    try { await res.body?.cancel(); } catch { /* the status is all that is used */ }
    return classifyWebStatus(res.status);
  } catch {
    return 'ambiguous';                                                        // no answer: the request may have been processed
  }
}
