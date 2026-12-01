import assert from 'node:assert/strict';
import { test } from 'node:test';

import { mapCircleError } from '../src/features/circles/errors.ts';
import { buildInviteLink, buildShareMessage, formatInviteCode, isCompleteInviteCode, normalizeInviteCode, parseInviteLink } from '../src/features/circles/invite-code.ts';
import { DEFAULT_EXPIRY_DAYS, DEFAULT_MAX_USES, daysToHours, describeInvite, EXPIRY_OPTIONS, USES_OPTIONS } from '../src/features/circles/invite-options.ts';
import { describeLimits, formatShareDate, photoLimitLabel } from '../src/features/circles/limit-text.ts';
import { mapRedeemStatus } from '../src/features/circles/redeem-status.ts';

const CODE = '0123456789ABCDEF0123';

test('invite codes: normalize, format, completeness, paste forgiveness', () => {
  assert.equal(normalizeInviteCode(' 01234-56789 abcdef-0123 '), CODE);
  assert.equal(formatInviteCode(CODE), '01234-56789-ABCDE-F0123');
  assert.equal(formatInviteCode('abc'), 'ABC');
  assert.ok(isCompleteInviteCode(formatInviteCode(CODE))); assert.ok(!isCompleteInviteCode('0123')); assert.ok(!isCompleteInviteCode(''));
  assert.equal(normalizeInviteCode(CODE + 'EXTRA').length, 20);
});

test('invite links only prefill: build, parse, reject other schemes and malformed codes', () => {
  assert.equal(buildInviteLink(formatInviteCode(CODE)), `ourviyo://join?code=${CODE}`);
  assert.equal(parseInviteLink(`ourviyo://join?code=${CODE}`), CODE);
  assert.equal(parseInviteLink(`ourviyo://join/?code=${CODE.toLowerCase()}&x=1`), CODE);
  assert.equal(parseInviteLink(`https://evil.example/join?code=${CODE}`), null);
  assert.equal(parseInviteLink('ourviyo://join?code=SHORT'), null);
  assert.equal(parseInviteLink('ourviyo://other?code=' + CODE), null);
  assert.equal(parseInviteLink(null), null); assert.equal(parseInviteLink(''), null);
  const msg = buildShareMessage('Family', CODE);
  assert.match(msg, /Family/); assert.match(msg, /01234-56789-ABCDE-F0123/);
  assert.doesNotMatch(msg, /@|password|token/i);
});

test('invite options match the approved choices and defaults', () => {
  assert.deepEqual(EXPIRY_OPTIONS.map((o) => o.days), [1, 7, 30]);
  assert.deepEqual(USES_OPTIONS.map((o) => o.uses), [1, 5, 10]);
  assert.equal(DEFAULT_EXPIRY_DAYS, 7); assert.equal(DEFAULT_MAX_USES, 10); assert.equal(daysToHours(30), 720);
});

test('invitation status: active, expired, exhausted, revoked, with precedence and remaining time', () => {
  const now = Date.parse('2026-12-01T00:00:00Z');
  const base = { expires_at: '2026-12-08T00:00:00Z', max_uses: 10, used_count: 3, revoked_at: null };
  assert.deepEqual(describeInvite(base, now).state, 'active');
  assert.match(describeInvite(base, now).label, /7 of 10 uses left · 7 days left/);
  assert.equal(describeInvite({ ...base, expires_at: '2026-12-01T05:00:00Z' }, now).label, '7 of 10 uses left · 5 hours left');
  assert.equal(describeInvite({ ...base, expires_at: '2026-12-02T00:00:00Z' }, now).label, '7 of 10 uses left · 1 day left');
  assert.equal(describeInvite({ ...base, expires_at: '2026-12-01T00:00:00Z' }, now).state, 'expired');
  assert.equal(describeInvite({ ...base, used_count: 10 }, now).state, 'exhausted');
  assert.equal(describeInvite({ ...base, revoked_at: '2026-11-30T00:00:00Z', used_count: 10 }, now).state, 'revoked');
});

test('redemption statuses: one generic answer for dead codes, specific limits, no enumeration', () => {
  assert.equal(mapRedeemStatus('ok').kind, 'joined');
  assert.equal(mapRedeemStatus('already_member').kind, 'already_member');
  assert.equal(mapRedeemStatus('rate_limited').kind, 'retry_later');
  assert.equal(mapRedeemStatus('circle_full').kind, 'blocked'); assert.match(mapRedeemStatus('circle_full').message, /20/);
  assert.equal(mapRedeemStatus('circle_limit').kind, 'blocked'); assert.match(mapRedeemStatus('circle_limit').message, /5/);
  const dead = new Set([mapRedeemStatus('invalid').message, mapRedeemStatus(undefined).message, mapRedeemStatus('something-new').message]);
  assert.equal(dead.size, 1, 'every dead or unknown status gives the same message');
  assert.doesNotMatch([...dead][0]!, /no such|does not exist|not found/i);
});

test('limit wording and dates', () => {
  assert.equal(formatShareDate('2026-12-03'), 'Thu 3 Dec'); assert.equal(formatShareDate('2026-02-28'), 'Sat 28 Feb'); assert.equal(formatShareDate('bad'), 'bad');
  assert.equal(photoLimitLabel(1), '1 photo a day'); assert.equal(photoLimitLabel(4), '4 photos a day');
  assert.equal(describeLimits(4, null), '4 photos a day per person');
  assert.equal(describeLimits(4, { photo_limit: 6, effective_from_date: '2026-12-03' }), '4 photos a day per person now; changes to 6 photos a day from Thu 3 Dec');
  assert.equal(describeLimits(4, { photo_limit: 4, effective_from_date: '2026-12-03' }), '4 photos a day per person');
});

test('circle errors map to calm messages; unknown errors fall back safely', () => {
  assert.match(mapCircleError({ message: 'owner_must_transfer_or_delete' }).message, /Transfer ownership or delete/);
  assert.match(mapCircleError({ message: 'circle_limit_reached' }).message, /5 circles/);
  assert.match(mapCircleError({ message: 'transfer_pending' }).message, /already a pending/);
  assert.match(mapCircleError({ message: 'not_onboarded' }).message, /profile/);
  assert.equal(mapCircleError({ name: 'AuthRetryableFetchError', message: 'Network request failed' }).kind, 'network');
  assert.equal(mapCircleError(undefined).kind, 'unknown');
  for (const m of ['not_authorized', 'not_found']) assert.doesNotMatch(mapCircleError({ message: m }).message, /exist|member of|invite/i);
});
