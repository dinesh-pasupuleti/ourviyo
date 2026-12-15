import assert from 'node:assert/strict';
import test from 'node:test';

import { mapAuthError } from '../src/features/auth/errors.ts';
import { REFUSAL_DELAY_MS, parseRegistrationStatus, registrationNotice, requestCode, type CodeRequestDeps, type Sent } from '../src/features/auth/request-code.ts';
import { challengePage, isAllowedUrl, parseTurnstileMessage, readCaptchaConfig } from '../src/features/captcha/turnstile.ts';

function deps(over: Partial<CodeRequestDeps> & { sent?: Sent } = {}) {
  const calls: { create: boolean | null; token: string | undefined; waited: number } = { create: null, token: undefined, waited: 0 };
  const d: CodeRequestDeps = {
    status: over.status ?? (async () => 'open'),
    captcha: over.captcha ?? (async () => ({ ok: true, token: 'tok' })),
    send: over.send ?? (async (_e, o) => { calls.create = o.createUser; calls.token = o.captchaToken; return over.sent ?? { ok: true }; }),
    wait: over.wait ?? (async (ms) => { calls.waited += ms; }),
  };
  return { d, calls };
}
const refusal = mapAuthError({ message: 'signup_full', status: 403 });

test('open: a code is requested with a CAPTCHA token and may create the account', async () => {
  const { d, calls } = deps();
  assert.deepEqual(await requestCode(d, 'a@b.co'), { ok: true, registration: 'open' });
  assert.deepEqual([calls.create, calls.token], [true, 'tok']);
});

test('full or paused: a code is requested without creating an account', async () => {
  for (const status of ['full', 'paused'] as const) {
    const { d, calls } = deps({ status: async () => status });
    assert.deepEqual(await requestCode(d, 'a@b.co'), { ok: true, registration: status });
    assert.equal(calls.create, false);
  }
});

test('an address with no account and an address with one get the same answer when registration is full', async () => {
  const exists = deps({ status: async () => 'full' });
  const unknown = deps({ status: async () => 'full', sent: { ok: false, failure: mapAuthError({ code: 'otp_disabled', message: 'Signups not allowed for otp', status: 422 }) } });
  assert.deepEqual(await requestCode(exists.d, 'a@b.co'), await requestCode(unknown.d, 'x@y.co'));
});

test('a refusal is answered neutrally and after a delay', async () => {
  for (const sent of [{ ok: false, failure: refusal }, { ok: false, failure: mapAuthError({ message: 'signup_closed', status: 403 }) }] as Sent[]) {
    let waited = 0;
    const { d } = deps({ sent, send: async () => sent, wait: async (ms) => { waited += ms; } });
    const r = await requestCode(d, 'a@b.co');
    assert.deepEqual(r, { ok: true, registration: 'full' });   // registration was open when asked: the race lost, shown as full
    assert.equal(waited, REFUSAL_DELAY_MS);
  }
});

test('other failures and a failed CAPTCHA are reported, and nothing is sent without a token', async () => {
  const limited = mapAuthError({ code: 'over_email_send_rate_limit', status: 429, message: 'x' });
  assert.equal((await requestCode(deps({ send: async () => ({ ok: false, failure: limited }) }).d, 'a@b.co')).ok, false);
  let sends = 0;
  const failure = mapAuthError({ code: 'captcha_failed', message: 'captcha verification process failed' });
  const r = await requestCode(deps({ captcha: async () => ({ ok: false, failure }), send: async () => { sends++; return { ok: true }; } }).d, 'a@b.co');
  assert.deepEqual([r.ok, sends], [false, 0]);
  assert.equal(failure.kind, 'captcha');
});

test('deleting an account only ever asks for a code for an existing address', async () => {
  const { d, calls } = deps();
  await requestCode(d, 'a@b.co', true);
  assert.equal(calls.create, false);
});

test('the status is global and defaults to open', () => {
  assert.equal(parseRegistrationStatus('full'), 'full');
  assert.equal(parseRegistrationStatus('paused'), 'paused');
  for (const v of ['open', null, 7, 'x', undefined]) assert.equal(parseRegistrationStatus(v), 'open');
  assert.equal(registrationNotice('open'), null);
  for (const s of ['full', 'paused'] as const) assert.doesNotMatch(registrationNotice(s) ?? '', /your (email|address)|not found|no account/i);
});

test('turnstile: configuration, page and messages are validated', () => {
  assert.equal(readCaptchaConfig({ siteKey: '', origin: 'https://example.com' }), null);
  assert.equal(readCaptchaConfig({ siteKey: '1x00000000000000000000AA', origin: 'http://example.com' }), null);
  assert.deepEqual(readCaptchaConfig({ siteKey: '1x00000000000000000000AA', origin: 'https://example.com/' }), { siteKey: '1x00000000000000000000AA', origin: 'https://example.com' });
  assert.throws(() => challengePage('x"});alert(1);//', 'light'));
  assert.match(challengePage('1x00000000000000000000AA', 'dark'), /"1x00000000000000000000AA".*"dark"/s);
  assert.deepEqual(parseTurnstileMessage('{"type":"token","token":"abc.DEF-1_2"}'), { type: 'token', token: 'abc.DEF-1_2' });
  for (const bad of ['{"type":"token","token":"a b"}', '{"type":"token"}', 'nope', '[]', 5, '{"type":"x"}', 'x'.repeat(5000)]) assert.equal(parseTurnstileMessage(bad), null);
  assert.deepEqual(parseTurnstileMessage('{"type":"expired"}'), { type: 'expired' });
});

test('turnstile: the WebView can only load its own page and Cloudflare', () => {
  const origin = 'https://example.com';
  for (const ok of ['about:blank', 'https://example.com/', 'https://challenges.cloudflare.com/cdn-cgi/x', 'https://cloudflare.com/']) assert.equal(isAllowedUrl(ok, origin), true, ok);
  for (const bad of ['http://example.com/', 'https://evil.example.org/', 'https://cloudflare.com.evil.org/', 'intent://x', 'javascript:alert(1)', 'https://notcloudflare.com/']) assert.equal(isAllowedUrl(bad, origin), false, bad);
});
