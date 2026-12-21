// Web Push transport of send-notifications (docs/PWA.md): RFC 8291 encryption, RFC 8292 VAPID, endpoint allow-list, outcome classification,
// and the dispatcher itself (index.ts run under node with a stubbed Deno, database client and fetch).
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

import { addOutcome, addWebOutcome, decide, newTotals, parseRecheckRows } from '../supabase/functions/send-notifications/logic.ts';
import {
  b64urlDecode, b64urlEncode, classifyWebStatus, encryptPayload, loadVapid, pushOrigin, sendWebPush, vapidAuthorization, webPayload,
  type FetchLike, type VapidConfig, type WebOutcome, type WebTarget,
} from '../supabase/functions/send-notifications/webpush.ts';

type Bytes = Uint8Array<ArrayBuffer>;
const dec = (s: string): Bytes => {
  const out = b64urlDecode(s.replace(/\s/g, ''));
  assert.ok(out);
  return out;
};
const text = (b: Uint8Array) => new TextDecoder().decode(b);

// ----- RFC 8291, Appendix A -----------------------------------------------------------------------------------------------------------------
const RFC = {
  plaintext: 'V2hlbiBJIGdyb3cgdXAsIEkgd2FudCB0byBiZSBhIHdhdGVybWVsb24',
  asPublic: 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
  asPrivate: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
  uaPublic: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  salt: 'DGv6ra1nlYgDCS1FRnbzlw',
  auth: 'BTBZMqHH6r4Tts7J_aSIgg',
  header: 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
  ciphertext: '8pfeW0KbunFT06SuDKoJH9Ql87S1QUrdirN6GcG7sFz1y1sqLgVi1VhjVkHsUoEsbI_0LpXMuGvnzQ',
};

test('encryption reproduces the RFC 8291 Appendix A message byte for byte', async () => {
  const pub = dec(RFC.asPublic);
  const privateKey = await crypto.subtle.importKey('jwk',
    { kty: 'EC', crv: 'P-256', x: b64urlEncode(pub.subarray(1, 33)), y: b64urlEncode(pub.subarray(33)), d: RFC.asPrivate },
    { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
  const out = await encryptPayload(dec(RFC.plaintext), RFC.uaPublic, RFC.auth, 0, { privateKey, publicRaw: pub, salt: dec(RFC.salt) });
  assert.ok(out);
  assert.deepEqual(out, new Uint8Array([...dec(RFC.header), ...dec(RFC.ciphertext)]));
});

// an independent receiver (RFC 8291 section 3 from the user agent's side), to check random keys, random salt and padding
async function browser() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
  const raw = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const auth = crypto.getRandomValues(new Uint8Array(16));
  const hkdf = async (salt: Bytes, ikm: Bytes, info: Bytes, n: number): Promise<Bytes> =>
    new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']), n * 8));
  const enc = (s: string): Bytes => new Uint8Array(new TextEncoder().encode(s));
  return {
    p256dh: b64urlEncode(raw),
    auth: b64urlEncode(auth),
    async open(message: Bytes): Promise<{ plaintext: string; recordBytes: number }> {
      const salt = message.slice(0, 16);
      assert.equal(new DataView(message.buffer, message.byteOffset).getUint32(16), 4096);
      assert.equal(message[20], 65);
      const asPub = message.slice(21, 86);
      const asKey = await crypto.subtle.importKey('raw', asPub, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
      const secret = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: asKey }, pair.privateKey, 256));
      const ikm = await hkdf(auth, secret, new Uint8Array([...enc('WebPush: info\0'), ...raw, ...asPub]), 32);
      const key = await crypto.subtle.importKey('raw', await hkdf(salt, ikm, enc('Content-Encoding: aes128gcm\0'), 16), 'AES-GCM', false, ['decrypt']);
      const record = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: await hkdf(salt, ikm, enc('Content-Encoding: nonce\0'), 12) }, key, message.slice(86)));
      let end = record.length - 1;
      while (record[end] === 0) end -= 1;
      assert.equal(record[end], 2);
      return { plaintext: text(record.subarray(0, end)), recordBytes: record.length };
    },
  };
}

test('every message has its own salt and sender key', async () => {
  const ua = await browser();
  const plain = new Uint8Array(new TextEncoder().encode('same'));
  const [a, b] = [await encryptPayload(plain, ua.p256dh, ua.auth), await encryptPayload(plain, ua.p256dh, ua.auth)];
  assert.ok(a && b);
  assert.notDeepEqual(a.slice(0, 16), b.slice(0, 16));
  assert.notDeepEqual(a.slice(21, 86), b.slice(21, 86));
  assert.equal((await ua.open(a)).plaintext, 'same');
  assert.equal((await ua.open(b)).plaintext, 'same');
});

test('unusable subscription keys give null instead of throwing', async () => {
  const offCurve = b64urlEncode(new Uint8Array([4, ...new Array<number>(64).fill(1)]));
  for (const [p256dh, auth] of [[offCurve, RFC.auth], ['short', RFC.auth], [RFC.uaPublic, 'short'], ['not base64!', RFC.auth], [RFC.uaPublic, '']]) {
    assert.equal(await encryptPayload(new Uint8Array(3), p256dh, auth), null);
  }
});

// ----- payload ------------------------------------------------------------------------------------------------------------------------------
const S = '22222222-2222-4222-8222-222222222222';
const TAG = 'abcdef0123456789';

test('the plaintext is exactly the contract: v, k, optional s for one highlight, t; no title or body', () => {
  assert.equal(text(webPayload({ kind: 'highlight', story_id: S, tag: TAG })), `{"v":1,"k":"highlight","t":"${TAG}","s":"${S}"}`);
  assert.deepEqual(JSON.parse(text(webPayload({ kind: 'highlight', story_id: null, tag: TAG }))), { v: 1, k: 'highlight', t: TAG });
  assert.deepEqual(JSON.parse(text(webPayload({ kind: 'capture', story_id: S, tag: TAG }))), { v: 1, k: 'capture', t: TAG });
  const C = '66666666-6666-4666-8666-666666666666';
  assert.deepEqual(JSON.parse(text(webPayload({ kind: 'capture', story_id: null, tag: TAG, claim_id: C }))), { v: 1, k: 'capture', t: TAG, c: C }, 'the claim id lets the phone report what it did with this push');
});

const ORIGIN = 'https://app.example.test';
test('declarative payload (iOS 18.4+): magic number, fixed text, an absolute navigate that carries only what the app routes on, and the same data for the worker', () => {
  const C = '66666666-6666-4666-8666-666666666666';
  const p = JSON.parse(text(webPayload({ kind: 'highlight', story_id: S, tag: TAG, claim_id: C }, ORIGIN)));
  assert.equal(p.web_push, 8030);
  assert.deepEqual(Object.keys(p).sort(), ['notification', 'web_push']);
  assert.deepEqual(Object.keys(p.notification).sort(), ['body', 'data', 'navigate', 'silent', 'title']);
  assert.equal(p.notification.title, 'Your memories are ready!');
  assert.equal(p.notification.body, "Relive yesterday's moments together.");
  assert.equal(p.notification.silent, false, 'always a visible notification');
  assert.deepEqual(p.notification.data, { v: 1, k: 'highlight', s: S, t: TAG, c: C });
  const nav = new URL(p.notification.navigate);
  assert.equal(nav.origin, ORIGIN);
  assert.equal(nav.pathname, '/');
  assert.deepEqual(JSON.parse(decodeURIComponent(nav.hash.slice('#ovn='.length))), { v: 1, k: 'highlight', t: TAG, s: S }, 'no claim id in the address');
  const cap = JSON.parse(text(webPayload({ kind: 'capture', story_id: null, tag: TAG, claim_id: C }, ORIGIN)));
  assert.equal(cap.notification.title, "Don't miss your moment!");
  assert.deepEqual(cap.notification.data, { v: 1, k: 'capture', t: TAG, c: C });
});
test('a declarative message and a classic one are padded to the same length', async () => {
  const ua = await browser();
  const v = await config();
  const sizes: number[] = [];
  const fetchFn: FetchLike = async (_u, init) => { sizes.push((init.body as Bytes).length); return new Response(null, { status: 201 }); };
  const base = { kind: 'highlight' as const, story_id: S, tag: TAG, claim_id: '66666666-6666-4666-8666-666666666666', ttl_seconds: 3600 };
  for (const origin of [null, ORIGIN]) await sendWebPush({ id: S, endpoint: ENDPOINT, p256dh: ua.p256dh, auth: ua.auth, origin }, base, v, fetchFn, 1000, Date.now());
  await sendWebPush({ id: S, endpoint: ENDPOINT, p256dh: ua.p256dh, auth: ua.auth, origin: ORIGIN }, { ...base, kind: 'capture', story_id: null }, v, fetchFn, 1000, Date.now());
  assert.equal(new Set(sizes).size, 1, JSON.stringify(sizes));
});
test('the browser opens a declarative message the way it was sent', async () => {
  const ua = await browser();
  const v = await config();
  let body: Bytes | null = null;
  const fetchFn: FetchLike = async (_u, init) => { body = init.body as Bytes; return new Response(null, { status: 201 }); };
  await sendWebPush({ id: S, endpoint: ENDPOINT, p256dh: ua.p256dh, auth: ua.auth, origin: ORIGIN }, { kind: 'capture', story_id: null, tag: TAG, claim_id: '66666666-6666-4666-8666-666666666666', ttl_seconds: 1800 }, v, fetchFn, 1000, Date.now());
  assert.ok(body);
  assert.equal(JSON.parse((await ua.open(body)).plaintext.trimEnd()).web_push, 8030);
});
test('a recheck row carries a valid origin through, and anything else becomes the classic payload', () => {
  const ok = parseRecheckRows([row({ web: [{ ...target, origin: ORIGIN }] })], true)?.rows[0].web[0].origin;
  assert.equal(ok, ORIGIN);
  for (const origin of ['http://x.test', 'https://x.test/path', 'https://user@x.test', 'javascript:alert(1)', 5, undefined]) {
    assert.equal(parseRecheckRows([row({ web: [{ ...target, origin }] })], true)?.rows[0].web[0].origin, null, String(origin));
  }
});

// ----- VAPID --------------------------------------------------------------------------------------------------------------------------------
async function vapidSecrets() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
  assert.ok(jwk.d);
  return { publicKey: b64urlEncode(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey))), privateKey: jwk.d, verifyKey: pair.publicKey };
}
async function config(): Promise<VapidConfig> {
  const s = await vapidSecrets();
  const v = await loadVapid(s.publicKey, s.privateKey, 'mailto:push@example.invalid');
  assert.ok(v && v !== 'invalid');
  return v;
}

test('VAPID configuration: all unset is off; partial, malformed or mismatched is invalid', async () => {
  const a = await vapidSecrets();
  const b = await vapidSecrets();
  const sub = 'mailto:push@example.invalid';
  assert.equal(await loadVapid(undefined, undefined, undefined), null);
  assert.equal(await loadVapid('', '', ''), null);
  for (const [pub, priv, subject] of [
    [a.publicKey, a.privateKey, undefined], [a.publicKey, undefined, sub], [undefined, a.privateKey, sub], [a.publicKey, a.privateKey, 'someone'],
    [a.publicKey, b.privateKey, sub], ['short', a.privateKey, sub], [a.publicKey, 'short', sub],
  ]) {
    assert.equal(await loadVapid(pub, priv, subject), 'invalid');
  }
  assert.notEqual(await loadVapid(a.publicKey, a.privateKey, 'https://example.invalid/contact'), 'invalid');
});

test('VAPID header: ES256 JWT for the push service origin, under a day, verifiable with the advertised key', async () => {
  const s = await vapidSecrets();
  const v = await loadVapid(s.publicKey, s.privateKey, 'mailto:push@example.invalid');
  assert.ok(v && v !== 'invalid');
  const now = 1_800_000_000_000;
  const header = await vapidAuthorization(v, 'https://web.push.apple.com', now);
  const m = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(header);
  assert.ok(m);
  assert.equal(m[4], s.publicKey);
  assert.deepEqual(JSON.parse(text(dec(m[1]))), { typ: 'JWT', alg: 'ES256' });
  assert.deepEqual(JSON.parse(text(dec(m[2]))), { aud: 'https://web.push.apple.com', exp: now / 1000 + 43_200, sub: 'mailto:push@example.invalid' });
  assert.ok(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, s.verifyKey, dec(m[3]), new TextEncoder().encode(`${m[1]}.${m[2]}`)));
});

// ----- endpoints (SSRF) ---------------------------------------------------------------------------------------------------------------------
test('only the four push services are ever contacted', () => {
  for (const [url, origin] of [
    ['https://web.push.apple.com/QAbc_1-2', 'https://web.push.apple.com'],
    ['https://fcm.googleapis.com/fcm/send/abc:DEF', 'https://fcm.googleapis.com'],
    ['https://updates.push.services.mozilla.com/wpush/v2/gAAA=', 'https://updates.push.services.mozilla.com'],
    ['https://db5p.notify.windows.com/w/?token=AbC%2b1', 'https://db5p.notify.windows.com'],
  ]) assert.equal(pushOrigin(url), origin);
  for (const url of [
    'https://api.push.apple.com/3/device/x', 'https://api.sandbox.push.apple.com/a', 'https://other.web.push.apple.com/a', 'https://push.services.mozilla.com/a',
    'https://autopush.push.services.mozilla.com/a', 'https://x.updates.push.services.mozilla.com/a', 'https://notify.windows.com/a', 'https://a.b.notify.windows.com/a',
    'http://web.push.apple.com/a', 'https://push.apple.com/a', 'https://evilpush.apple.com/a', 'https://web.push.apple.com.evil.example/a', 'https://fcm.googleapis.com.evil.example/a',
    'https://evil.fcm.googleapis.com/a', 'https://user@web.push.apple.com/a', 'https://user:pw@fcm.googleapis.com/a', 'https://fcm.googleapis.com:8443/a', 'https://fcm.googleapis.com:443/a',
    'https://127.0.0.1/a', 'https://[::1]/a', 'https://localhost/a', 'https://169.254.169.254/latest', 'https://evil.example/?u=https://fcm.googleapis.com/a',
    'https://evil.example\\@fcm.googleapis.com/a', 'https://fcm.googleapis.com/a#frag', 'https://fcm.googleapis.com/a b', 'https://fcm.googleapis.com', 'file:///etc/passwd', '',
    `https://fcm.googleapis.com/${'a'.repeat(2030)}`,
  ]) assert.equal(pushOrigin(url), null, url);
});

// ----- one send -----------------------------------------------------------------------------------------------------------------------------
test('status classification: only 429 is safe to retry; unknown and 5xx are ambiguous', () => {
  const expected: [number, WebOutcome][] = [
    [200, 'ok'], [201, 'ok'], [202, 'ok'], [204, 'ok'], [404, 'gone'], [410, 'gone'], [429, 'not_accepted'], [401, 'credentials'], [403, 'credentials'],
    [400, 'rejected'], [413, 'rejected'], [406, 'rejected'], [408, 'ambiguous'], [500, 'ambiguous'], [502, 'ambiguous'], [503, 'ambiguous'], [504, 'ambiguous'],
    [0, 'ambiguous'], [301, 'ambiguous'], [302, 'ambiguous'], [307, 'ambiguous'],
  ];
  for (const [status, outcome] of expected) assert.equal(classifyWebStatus(status), outcome, String(status));
});

const MSG = { kind: 'highlight' as const, story_id: S, tag: TAG, ttl_seconds: 3600 };
const ENDPOINT = 'https://web.push.apple.com/zz-synthetic';

test('the request: POST, aes128gcm, TTL, urgency, no redirects, a timeout, and a body the browser can open', async () => {
  const ua = await browser();
  const v = await config();
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchFn: FetchLike = async (url, init) => { calls.push({ url, init }); return new Response(null, { status: 201 }); };
  assert.equal(await sendWebPush({ id: S, endpoint: ENDPOINT, p256dh: ua.p256dh, auth: ua.auth, origin: null }, MSG, v, fetchFn, 1000, Date.now()), 'ok');
  assert.equal(calls.length, 1);
  const { url, init } = calls[0];
  assert.equal(url, ENDPOINT);
  assert.equal(init.method, 'POST');
  assert.equal(init.redirect, 'manual');
  assert.ok(init.signal instanceof AbortSignal);
  const headers = init.headers as Record<string, string>;
  assert.deepEqual(Object.keys(headers).sort(), ['Authorization', 'Content-Encoding', 'Content-Type', 'TTL', 'Urgency']);
  assert.equal(headers['Content-Encoding'], 'aes128gcm');
  assert.equal(headers.TTL, '3600');
  assert.equal(headers.Urgency, 'high'); // the 8 AM highlight must not be deferred on an idle, locked phone
  const opened = await ua.open(init.body as Bytes);
  assert.deepEqual(JSON.parse(opened.plaintext.trimEnd()), { v: 1, k: 'highlight', s: S, t: TAG });

  await sendWebPush({ id: S, endpoint: ENDPOINT, p256dh: ua.p256dh, auth: ua.auth, origin: null }, { ...MSG, kind: 'capture', story_id: null }, v, fetchFn, 1000, Date.now());
  assert.equal((calls[1].init.headers as Record<string, string>).Urgency, 'high');
  assert.equal((calls[1].init.body as Bytes).length, (init.body as Bytes).length, 'padded: the length does not reveal the kind');
});

test('nothing is fetched for a host outside the allow-list or for unusable keys; a failed fetch is ambiguous', async () => {
  const ua = await browser();
  const v = await config();
  let fetched = 0;
  const fetchFn: FetchLike = async () => { fetched += 1; return new Response(null, { status: 201 }); };
  assert.equal(await sendWebPush({ id: S, endpoint: 'https://evil.example/a', p256dh: ua.p256dh, auth: ua.auth, origin: null }, MSG, v, fetchFn, 1000, Date.now()), 'rejected');
  assert.equal(await sendWebPush({ id: S, endpoint: ENDPOINT, p256dh: 'short', auth: ua.auth }, MSG, v, fetchFn, 1000, Date.now()), 'gone');
  assert.equal(fetched, 0);
  const failing: FetchLike = async () => { throw new TypeError('connection reset'); };
  assert.equal(await sendWebPush({ id: S, endpoint: ENDPOINT, p256dh: ua.p256dh, auth: ua.auth, origin: null }, MSG, v, failing, 1000, Date.now()), 'ambiguous');
  const hanging: FetchLike = (_url, init) => new Promise((_resolve, rejectFetch) => {
    const keepAlive = setTimeout(() => rejectFetch(new Error('no abort')), 5000);
    init.signal?.addEventListener('abort', () => { clearTimeout(keepAlive); rejectFetch(init.signal?.reason); });
  });
  assert.equal(await sendWebPush({ id: S, endpoint: ENDPOINT, p256dh: ua.p256dh, auth: ua.auth, origin: null }, MSG, v, hanging, 30, Date.now()), 'ambiguous');
});

// ----- recheck rows and the per-claim decision ----------------------------------------------------------------------------------------------
const C = '11111111-1111-4111-8111-111111111111';
const SUB = '33333333-3333-4333-8333-333333333333';
const TOK = 'ExponentPushToken[abcdefghij0001]';
const target: WebTarget = { id: SUB, endpoint: ENDPOINT, p256dh: 'k', auth: 'a', origin: null };
const U1 = '44444444-4444-4444-8444-444444444444';
const U2 = '55555555-5555-4555-8555-555555555555';
const row = (over: Record<string, unknown> = {}) => ({ claim_id: C, user_id: U1, kind: 'highlight', story_id: S, tag: TAG, tokens: [], platforms: [], web: [target], ttl_seconds: 3600, ...over });

test('recheck rows with web targets are validated; a row from the original recheck still needs an Expo token', () => {
  assert.deepEqual(parseRecheckRows([row()], true)?.rows[0].web, [target]);
  assert.deepEqual(parseRecheckRows([row({ tokens: [TOK], platforms: ['ios'], web: [] })], true)?.rows[0].web, []);
  assert.equal(parseRecheckRows([row()], true)?.rows[0].user_id, U1);
  assert.deepEqual(parseRecheckRows([row({ user_id: undefined })], true)?.badClaimIds, [C]);
  assert.deepEqual(parseRecheckRows([row()])?.badClaimIds, [C], 'without withWeb a web list is ignored, so no token means a bad row');
  assert.deepEqual(parseRecheckRows([row({ tokens: [TOK], platforms: ['ios'] })])?.rows[0].web, []);
  for (const web of [undefined, null, 'x', [], [{}], [{ ...target, id: 'nope' }], [{ ...target, auth: 1 }], new Array<WebTarget>(6).fill(target)]) {
    assert.deepEqual(parseRecheckRows([row({ web })], true)?.badClaimIds, [C], JSON.stringify(web) ?? 'undefined');
  }
});

test('one claim, several transports: the at-most-once decision', () => {
  const run = (web: WebOutcome[], expo?: Parameters<typeof addOutcome>[2]) => {
    const t = newTotals();
    if (expo) addOutcome(t, [TOK], expo);
    for (const o of web) addWebOutcome(t, SUB, o);
    return decide(t);
  };
  const complete = (results: unknown[], unconfirmed = false) => ({ action: 'complete', results, unconfirmed });
  assert.deepEqual(run(['ok']), complete([{ sub: SUB, status: 'ok' }]));
  assert.deepEqual(run(['gone']), complete([{ sub: SUB, status: 'gone' }]));
  assert.deepEqual(run(['rejected']), complete([{ sub: SUB, status: 'error' }]));
  assert.deepEqual(run(['ambiguous']), complete([], true));
  assert.deepEqual(run(['not_accepted']), { action: 'release' });
  assert.deepEqual(run(['credentials']), complete([{ sub: SUB, status: 'error' }]), '401/403 belongs to that subscription: never retried');
  assert.deepEqual(run(['credentials', 'ok']), complete([{ sub: SUB, status: 'error' }, { sub: SUB, status: 'ok' }]));
  assert.deepEqual(run(['not_accepted', 'ok']), complete([{ sub: SUB, status: 'ok' }]), 'one device got it: never retried');
  assert.deepEqual(run(['not_accepted', 'ambiguous']), complete([], true), 'ambiguous beats not accepted');
  assert.deepEqual(run(['not_accepted', 'gone']), { action: 'release' }, 'a dead subscription does not cancel the retry of a live one');
  assert.deepEqual(run(['not_accepted', 'rejected']), complete([{ sub: SUB, status: 'error' }]));
  assert.deepEqual(run(['gone'], { kind: 'not_accepted' }), { action: 'release' });
  assert.deepEqual(run(['ok'], { kind: 'not_accepted' }), complete([{ sub: SUB, status: 'ok' }]));
  assert.deepEqual(run(['not_accepted'], { kind: 'ambiguous' }), complete([], true));
  assert.deepEqual(run(['ok'], { kind: 'accepted', tickets: [{ status: 'ok', ticketId: 'ticket-0001' }] }), complete([{ token: TOK, status: 'ok', ticket_id: 'ticket-0001' }, { sub: SUB, status: 'ok' }]));
  assert.deepEqual(run(['not_accepted'], { kind: 'accepted', tickets: [{ status: 'ok', ticketId: 'ticket-0001' }] }), complete([{ token: TOK, status: 'ok', ticket_id: 'ticket-0001' }]));
});

// ----- the dispatcher itself ----------------------------------------------------------------------------------------------------------------
type Call = { name: string; args: unknown };
type World = {
  env: Record<string, string | undefined>;
  rows: unknown[];
  push: (url: string) => number;
  rpc: Call[];
  requests: { url: string; init: RequestInit }[];
  logs: string[];
};
let world: World;
let handler: (req: Request) => Promise<Response>;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@supabase/supabase-js' && context.parentURL?.endsWith('/send-notifications/index.ts')) {
      return { url: 'data:text/javascript,export const createClient = () => globalThis.__zzAdmin;', shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

async function dispatch(over: { env?: Record<string, string | undefined>; rows?: unknown[]; push?: (url: string) => number }) {
  world = {
    env: { SUPABASE_URL: 'https://db.example.invalid', SUPABASE_SECRET_KEYS: JSON.stringify({ default: 'sb_secret_synthetic' }), ...over.env },
    rows: over.rows ?? [], push: over.push ?? (() => 201), rpc: [], requests: [], logs: [],
  };
  const g = globalThis as unknown as Record<string, unknown>;
  g.__zzAdmin = {
    async rpc(name: string, args?: unknown) {
      world.rpc.push({ name, args });
      if (name === 'notify_claim' || name === 'notify_claim_transports') return { data: world.rows.length ? [{ claim_id: C }] : [], error: null };
      if (name === 'notify_recheck' || name === 'notify_recheck_targets') return { data: world.rows, error: null };
      return { data: name === 'notify_receipts_due' ? [] : null, error: null };
    },
  };
  g.Deno = { env: { get: (k: string) => world.env[k] }, serve: (h: typeof handler) => { handler = h; } };
  const path = '../supabase/functions/send-notifications/index.ts';   // not a literal: the Deno entry point is outside the app's typecheck
  await import(path);
  const real = { fetch: globalThis.fetch, log: console.log, error: console.error };
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    world.requests.push({ url, init: init ?? {} });
    if (url.startsWith('https://exp.host/')) return new Response(JSON.stringify({ data: [{ status: 'ok', id: 'ticket-synthetic-1' }] }), { status: 200 });
    return new Response(null, { status: world.push(url) });
  }) as typeof fetch;
  console.log = console.error = (...a: unknown[]) => { world.logs.push(a.join(' ')); };
  try {
    const res = await handler(new Request('https://fn.example.invalid', { method: 'POST', headers: { 'x-notify-nonce': 'a'.repeat(64) } }));
    return { status: res.status, ...world };
  } finally {
    globalThis.fetch = real.fetch;
    console.log = real.log;
    console.error = real.error;
  }
}

async function webEnv() {
  const s = await vapidSecrets();
  return { WEB_PUSH_VAPID_PUBLIC_KEY: s.publicKey, WEB_PUSH_VAPID_PRIVATE_KEY: s.privateKey, WEB_PUSH_SUBJECT: 'mailto:push@example.invalid' };
}
const expoRow = { claim_id: C, user_id: U1, kind: 'highlight', story_id: S, tag: TAG, tokens: [TOK], platforms: ['ios'], ttl_seconds: 3600 };

test('dispatcher without VAPID secrets: the original calls, the original request, the original log line', async () => {
  const r = await dispatch({ env: { EXPO_ACCESS_TOKEN: 'synthetic' }, rows: [expoRow] });
  assert.equal(r.status, 200);
  assert.deepEqual(r.rpc, [
    { name: 'notify_claim', args: { p_nonce: 'a'.repeat(64) } },
    { name: 'notify_recheck', args: { p_claims: [C] } },
    { name: 'notify_complete', args: { p_claim: C, p_results: [{ token: TOK, status: 'ok', ticket_id: 'ticket-synthetic-1' }], p_unconfirmed: false } },
    { name: 'notify_receipts_due', args: { p_limit: 1000 } },
  ]);
  assert.deepEqual(r.requests.map((q) => q.url), ['https://exp.host/--/api/v2/push/send']);
  assert.deepEqual(r.logs, ['send-notifications: claims=1 sent=1 released=0 skipped=0 accepted=1 ticket_errors=0 credential_errors=0 receipts_settled=0']);
});

test('dispatcher with neither credential claims nothing', async () => {
  const r = await dispatch({ rows: [expoRow] });
  assert.equal(r.status, 500);
  assert.deepEqual(r.rpc, []);
  assert.deepEqual(r.requests, []);
});

test('dispatcher with an incomplete VAPID configuration keeps Expo working and does not turn Web Push on', async () => {
  const r = await dispatch({ env: { EXPO_ACCESS_TOKEN: 'synthetic', WEB_PUSH_SUBJECT: 'mailto:push@example.invalid' }, rows: [expoRow] });
  assert.equal(r.status, 200);
  assert.deepEqual(r.rpc.map((c) => c.name), ['notify_claim', 'notify_recheck', 'notify_complete', 'notify_receipts_due']);
  assert.ok(r.logs.includes('send-notifications: error_class=web_config_invalid'));
});

test('dispatcher without an Expo token claims for web only, calls no Expo endpoint and leases no receipts', async () => {
  const ua = await browser();
  const web = [{ id: SUB, endpoint: ENDPOINT, p256dh: ua.p256dh, auth: ua.auth, origin: null }];
  const r = await dispatch({ env: await webEnv(), rows: [{ ...expoRow, tokens: [], platforms: [], web }] });
  assert.equal(r.status, 200);
  assert.deepEqual(r.rpc, [
    { name: 'notify_claim_transports', args: { p_nonce: 'a'.repeat(64), p_transports: ['web'] } },
    { name: 'notify_recheck_targets', args: { p_claims: [C], p_transports: ['web'] } },
    { name: 'notify_complete', args: { p_claim: C, p_results: [{ sub: SUB, status: 'ok' }], p_unconfirmed: false } },
  ]);
  assert.deepEqual(r.requests.map((q) => q.url), [ENDPOINT]);
  assert.equal(r.requests[0].init.redirect, 'manual');
});

test('dispatcher with both: one claim goes to the phone and to the browser', async () => {
  const ua = await browser();
  const web = [{ id: SUB, endpoint: ENDPOINT, p256dh: ua.p256dh, auth: ua.auth, origin: null }];
  const r = await dispatch({ env: { EXPO_ACCESS_TOKEN: 'synthetic', ...(await webEnv()) }, rows: [{ ...expoRow, web }] });
  assert.deepEqual(r.rpc.map((c) => c.name), ['notify_claim_transports', 'notify_recheck_targets', 'notify_complete', 'notify_receipts_due']);
  assert.deepEqual(r.rpc[0].args, { p_nonce: 'a'.repeat(64), p_transports: ['expo', 'web'] });
  assert.deepEqual(r.rpc[2].args, { p_claim: C, p_results: [{ token: TOK, status: 'ok', ticket_id: 'ticket-synthetic-1' }, { sub: SUB, status: 'ok' }], p_unconfirmed: false });
  assert.deepEqual(r.requests.map((q) => q.url), ['https://exp.host/--/api/v2/push/send', ENDPOINT]);
});

test('dispatcher outcomes: 410 is reported for removal, 429 releases, 503 and 401/403 are never retried', async () => {
  const ua = await browser();
  const rows = [{ ...expoRow, tokens: [], platforms: [], web: [{ id: SUB, endpoint: ENDPOINT, p256dh: ua.p256dh, auth: ua.auth, origin: null }] }];
  const env = await webEnv();
  const gone = await dispatch({ env, rows, push: () => 410 });
  assert.deepEqual(gone.rpc.at(-1), { name: 'notify_complete', args: { p_claim: C, p_results: [{ sub: SUB, status: 'gone' }], p_unconfirmed: false } });
  const busy = await dispatch({ env, rows, push: () => 429 });
  assert.deepEqual(busy.rpc.at(-1), { name: 'notify_release', args: { p_claim: C } });
  const down = await dispatch({ env, rows, push: () => 503 });
  assert.deepEqual(down.rpc.at(-1), { name: 'notify_complete', args: { p_claim: C, p_results: [], p_unconfirmed: true } });
  for (const status of [401, 403]) {
    const refused = await dispatch({ env, rows, push: () => status });
    assert.deepEqual(refused.rpc.map((c) => c.name), ['notify_claim_transports', 'notify_recheck_targets', 'notify_complete'], 'one account: no release and no alarm');
    assert.deepEqual(refused.rpc.at(-1), { name: 'notify_complete', args: { p_claim: C, p_results: [{ sub: SUB, status: 'error' }], p_unconfirmed: false } });
  }
});

test('the credential alarm for Web Push needs refusals from two accounts and no web success', async () => {
  const ua = await browser();
  const env = await webEnv();
  const C2 = '66666666-6666-4666-8666-666666666666';
  const at = (claim: string, user: string, path: string) => ({
    ...expoRow, claim_id: claim, user_id: user, tokens: [], platforms: [], web: [{ id: SUB, endpoint: `${ENDPOINT}-${path}`, p256dh: ua.p256dh, auth: ua.auth, origin: null }],
  });
  const alarmed = async (rows: unknown[], push: (url: string) => number) => (await dispatch({ env, rows, push })).rpc.some((c) => c.name === 'notify_note_credential_error');
  assert.equal(await alarmed([at(C, U1, 'a'), at(C2, U1, 'b')], () => 403), false, 'two claims of ONE account');
  assert.equal(await alarmed([{ ...at(C, U1, 'a'), web: [...at(C, U1, 'a').web, ...at(C, U1, 'b').web] }], () => 403), false, 'two subscriptions of ONE account');
  assert.equal(await alarmed([at(C, U1, 'a'), at(C2, U2, 'b')], () => 403), true, 'two accounts, nothing got through');
  assert.equal(await alarmed([at(C, U1, 'a'), at(C2, U2, 'b'), at('77777777-7777-4777-8777-777777777777', U2, 'ok')], (url) => (url.endsWith('-ok') ? 201 : 403)), false, 'a web success: the key works');
});

test('dispatcher logs carry counts and classes only: no endpoint, key, id, tag or token', async () => {
  const ua = await browser();
  const env = { EXPO_ACCESS_TOKEN: 'synthetic-expo-credential', ...(await webEnv()) };
  for (const status of [201, 403, 410, 500]) {
    const r = await dispatch({ env, rows: [{ ...expoRow, web: [{ id: SUB, endpoint: ENDPOINT, p256dh: ua.p256dh, auth: ua.auth, origin: null }] }], push: () => status });
    const all = r.logs.join('\n');
    for (const secret of [ENDPOINT, 'push.apple.com', ua.p256dh, ua.auth, SUB, C, S, TAG, TOK, env.EXPO_ACCESS_TOKEN, env.WEB_PUSH_VAPID_PRIVATE_KEY, env.WEB_PUSH_VAPID_PUBLIC_KEY]) {
      assert.ok(!all.includes(secret), `status ${status}: log contains a value that must never be logged`);
    }
  }
});
