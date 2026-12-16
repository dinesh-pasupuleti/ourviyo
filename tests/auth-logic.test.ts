import assert from 'node:assert/strict';
import { test } from 'node:test';

import { isValidEmail, maskEmail, normalizeEmail } from '../src/features/auth/email.ts';
import { mapAuthError } from '../src/features/auth/errors.ts';
import { isCompleteOtp, sanitizeOtp } from '../src/features/auth/otp.ts';
import { formatCountdown, remainingSeconds, shouldShowSlowHint } from '../src/features/auth/resend-timer.ts';
import { mapProfileError } from '../src/features/profile/errors.ts';
import { TIMEZONES } from '../src/features/profile/timezone-list.ts';
import { isSupportedTimeZone, pickDetectedTimeZone, searchTimeZones } from '../src/features/profile/timezones.ts';
import { validateOnboarding } from '../src/features/profile/validation.ts';
import { readEnv } from '../src/lib/env.ts';

test('email validation, normalization and masking', () => {
  for (const ok of ['a@b.co', ' Asha@Example.COM ', 'first.last+tag@sub.domain.org']) assert.ok(isValidEmail(ok), ok);
  for (const bad of ['', 'a', 'a@b', 'a@@b.co', 'a b@c.co', '@x.co', 'a@.co', 'a@b..co', 'a'.repeat(250) + '@b.co']) assert.ok(!isValidEmail(bad), bad);
  assert.equal(normalizeEmail('  Asha@Example.COM '), 'asha@example.com');
  assert.equal(maskEmail('Asha@Example.com'), 'a***@example.com');
});

test('OTP input: digits only, capped at 6, completeness', () => {
  assert.equal(sanitizeOtp('12 34-56 78'), '123456');
  assert.equal(sanitizeOtp('abc'), '');
  assert.ok(isCompleteOtp('123456')); assert.ok(!isCompleteOtp('12345')); assert.ok(!isCompleteOtp('1234567')); assert.ok(!isCompleteOtp('12345a'));
});

test('auth errors map to friendly, non-revealing messages', () => {
  assert.equal(mapAuthError({ name: 'AuthRetryableFetchError', message: 'Network request failed' }).kind, 'network');
  assert.equal(mapAuthError(new TypeError('Network request failed')).kind, 'network');
  const rl = mapAuthError({ code: 'over_email_send_rate_limit', status: 429, message: 'For security purposes, you can only request this after 42 seconds.' });
  assert.equal(rl.kind, 'rate_limited'); assert.equal(rl.retryAfterSeconds, 42); assert.match(rl.message, /42 seconds/);
  assert.equal(mapAuthError({ status: 429, message: 'x' }).retryAfterSeconds, undefined);
  const wrong = mapAuthError({ code: 'otp_expired', status: 403, message: 'Token has expired or is invalid' });
  assert.equal(wrong.kind, 'wrong_or_expired_code'); assert.match(wrong.message, /wrong or expired/);
  assert.equal(mapAuthError({ code: 'email_address_invalid', message: 'x' }).kind, 'invalid_email');
  assert.equal(mapAuthError({ code: 'refresh_token_not_found', message: 'x' }).kind, 'session_invalid');
  assert.equal(mapAuthError({ message: 'JWT expired' }).kind, 'session_invalid');
  assert.equal(mapAuthError({ status: 500, message: 'boom' }).kind, 'unavailable');
  // regression (16 Dec): a failed SMTP login made Auth answer 500; supabase-js wraps every 5xx in AuthRetryableFetchError, which was shown as "offline"
  for (const status of [500, 502, 503, 504, 522]) {
    const r = mapAuthError({ name: 'AuthRetryableFetchError', status, message: 'Error sending magic link email' });
    assert.equal(r.kind, 'unavailable', String(status));
    assert.doesNotMatch(r.message, /offline|connection and try/i);
  }
  assert.equal(mapAuthError({ name: 'AuthRetryableFetchError', status: 504, code: 'unexpected_failure', message: 'request timed out' }).kind, 'unavailable');
  assert.equal(mapAuthError({ name: 'AuthRetryableFetchError', status: 0, message: 'Network request failed' }).kind, 'network');
  assert.equal(mapAuthError(new TypeError('Network request failed')).kind, 'network');
  assert.equal(mapAuthError(null).kind, 'unknown');
  for (const m of [wrong, rl, mapAuthError({ code: 'signup_disabled' })]) assert.doesNotMatch(m.message, /exist|registered|already|not found|no account/i, 'never reveals whether an account exists');
});

test('profile RPC errors map to specific messages, cooldown shows hours', () => {
  assert.match(mapProfileError({ message: 'age_confirmation_required' }).message, /18/);
  assert.match(mapProfileError({ message: 'invalid_name' }).message, /1 to 50/);
  const c = mapProfileError({ message: 'timezone_cooldown', details: '43200' });
  assert.equal(c.kind, 'rate_limited'); assert.match(c.message, /12 hours/); assert.equal(c.retryAfterSeconds, 43200);
  assert.match(mapProfileError({ message: 'timezone_cooldown', details: '1' }).message, /1 hour\b/);
  assert.equal(mapProfileError({ message: 'x', code: 'PGRST301' }).kind, 'unknown');
});

test('environment: only the URL and a public key are accepted; secret keys are refused', () => {
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const jwt = (role: string) => `${b64({ alg: 'HS256' })}.${b64({ role })}.signaturesignaturesignature`;
  assert.equal(readEnv({ url: 'https://abc.supabase.co', key: jwt('anon') }).ok, true);
  assert.equal(readEnv({ url: 'https://abc.supabase.co/', key: 'sb_publishable_abcdefghijklmnop' }).ok, true);
  assert.equal(readEnv({ url: 'https://abc.supabase.co', key: jwt('service_role') }).ok, false);
  assert.equal(readEnv({ url: 'https://abc.supabase.co', key: 'sb_secret_abcdefghijklmnop' }).ok, false);
  assert.equal(readEnv({ url: 'http://abc.supabase.co', key: jwt('anon') }).ok, false);
  assert.equal(readEnv({ url: '', key: '' }).ok, false);
  assert.equal(readEnv({ url: 'https://abc.supabase.co', key: 'short' }).ok, false);
  const r = readEnv({ url: 'https://abc.supabase.co/', key: jwt('anon') }); assert.ok(r.ok && r.url === 'https://abc.supabase.co');
});

test('time zones: supported list, detection fallback for unsupported identifiers, search', () => {
  assert.ok(TIMEZONES.length > 300 && TIMEZONES.includes('UTC') && TIMEZONES.includes('Europe/London') && TIMEZONES.includes('Pacific/Kiritimati'));
  assert.ok(TIMEZONES.every((z) => !/^(posix|right)\//.test(z) && z !== 'Factory'));
  assert.equal(pickDetectedTimeZone('Europe/London'), 'Europe/London');
  for (const bad of ['GMT+1', 'UTC+5:30', 'Mars/Base', 'europe/london', '', null, undefined]) assert.equal(pickDetectedTimeZone(bad as string | null | undefined), null, String(bad));
  assert.ok(isSupportedTimeZone('Asia/Calcutta') || isSupportedTimeZone('Asia/Kolkata'));
  assert.ok(searchTimeZones('new york').includes('America/New_York'));
  assert.ok(searchTimeZones('KOLKATA').includes('Asia/Kolkata'));
  assert.equal(searchTimeZones('zzzzzz').length, 0);
});

test('onboarding validation mirrors the server rules', () => {
  const ok = (tz: string) => isSupportedTimeZone(tz);
  assert.deepEqual(validateOnboarding({ displayName: ' Asha ', timeZone: 'Asia/Kolkata', ageConfirmed: true }, ok), {});
  const e = validateOnboarding({ displayName: '   ', timeZone: null, ageConfirmed: false }, ok);
  assert.ok(e.displayName && e.timeZone && e.ageConfirmed);
  assert.ok(validateOnboarding({ displayName: 'x'.repeat(51), timeZone: 'UTC', ageConfirmed: true }, ok).displayName);
  assert.ok(validateOnboarding({ displayName: 'ok', timeZone: 'GMT+1', ageConfirmed: true }, ok).timeZone);
  assert.deepEqual(validateOnboarding({ displayName: 'x'.repeat(50), timeZone: 'UTC', ageConfirmed: true }, ok), {});
  for (const bad of ['a\u202Eb', 'zero\u200Bwidth', 'tab\there', 'nul\u0000', 'x\u061Cy', 'line\u2028sep', 'bom\uFEFF', 'c1\u0085']) assert.ok(validateOnboarding({ displayName: bad, timeZone: 'UTC', ageConfirmed: true }, ok).displayName, JSON.stringify(bad));
});

test('resend timer uses wall-clock time, so it is right after the app was in the background', () => {
  const start = 1_000_000;
  const available = start + 60_000;
  assert.equal(remainingSeconds(available, start), 60);
  assert.equal(remainingSeconds(available, start + 1), 60);        // rounds up, never shows 0 early
  assert.equal(remainingSeconds(available, start + 45_000), 15);   // user spent 45 s in the mail app: no drift
  assert.equal(remainingSeconds(available, start + 59_999), 1);
  assert.equal(remainingSeconds(available, start + 60_000), 0);
  assert.equal(remainingSeconds(available, start + 600_000), 0);   // never negative
  assert.equal(formatCountdown(75), '1:15'); assert.equal(formatCountdown(5), '0:05');
});

test('slow-email guidance appears after 20 s, never while verifying', () => {
  assert.equal(shouldShowSlowHint(0, 19_999, false), false);
  assert.equal(shouldShowSlowHint(0, 20_000, false), true);
  assert.equal(shouldShowSlowHint(0, 90_000, true), false);
});
