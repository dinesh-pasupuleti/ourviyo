import assert from 'node:assert/strict';
import { test } from 'node:test';

import { validateCircleName } from '../src/features/circles/circle-name.ts';
import { errorCode, mapCircleError } from '../src/features/circles/errors.ts';
import { joinLinkTarget } from '../src/features/circles/join-link.ts';
import { joinedLabel, memberCountLabel, otherMembers, roleLabel, sortMembers } from '../src/features/circles/members.ts';
import { pickPendingLimit } from '../src/features/circles/pending-limit.ts';
import { describeExpiry, isAcceptOutcome, mapAcceptOutcome, transferView } from '../src/features/circles/transfer.ts';

const m = (user_id: string, display_name: string, role: string, joined_at: string) => ({ user_id, display_name, role, joined_at });

test('member sorting: owner, then me, then by join date, then name; input untouched', () => {
  const list = [m('c', 'Cy', 'member', '2026-03-01T00:00:00Z'), m('b', 'Bo', 'member', '2026-02-01T00:00:00Z'), m('me', 'Zed', 'member', '2026-04-01T00:00:00Z'), m('o', 'Ola', 'owner', '2026-05-01T00:00:00Z'), m('a', 'Al', 'member', '2026-02-01T00:00:00Z')];
  assert.deepEqual(sortMembers(list, 'me').map((x) => x.user_id), ['o', 'me', 'a', 'b', 'c']);
  assert.equal(list[0]!.user_id, 'c');
  assert.deepEqual(otherMembers(list, 'me').map((x) => x.user_id), ['c', 'b', 'o', 'a']);
});
test('member labels', () => {
  assert.equal(roleLabel('owner'), 'Owner'); assert.equal(roleLabel('member'), 'Member');
  assert.equal(memberCountLabel(3, 20), '3 of 20 members');
  assert.equal(joinedLabel(new Date(2026, 11, 3, 12).toISOString()), 'Joined 3 Dec 2026');
  assert.equal(joinedLabel('nonsense'), '');
});
test('circle name validation mirrors the server rules', () => {
  assert.equal(validateCircleName('Family'), null);
  assert.equal(validateCircleName('  x  '), null);
  assert.ok(validateCircleName('   '));
  assert.ok(validateCircleName('a'.repeat(61)));
  assert.equal(validateCircleName('a'.repeat(60)), null);
  assert.ok(validateCircleName('bad‮name'));
  assert.ok(validateCircleName('tab\there'));
});
test('pending limit: only rows after the frozen date count; the latest wins', () => {
  const rows = [{ effective_from_date: '2026-12-01', photo_limit: 4 }, { effective_from_date: '2026-12-10', photo_limit: 6 }, { effective_from_date: '2026-12-08', photo_limit: 1 }];
  assert.deepEqual(pickPendingLimit('2026-12-05', rows), { photo_limit: 6, effective_from_date: '2026-12-10' });
  assert.equal(pickPendingLimit('2026-12-10', rows), null);
  assert.equal(pickPendingLimit('2026-12-10', []), null);
  assert.equal(pickPendingLimit(null, rows)?.photo_limit, 6);
});
test('transfer view: the server flag decides recipient vs owner', () => {
  const now = Date.parse('2026-12-01T00:00:00Z');
  const req = { request_id: 'r1', i_am_recipient: false, from_display_name: 'Ola', to_display_name: 'Bo', to_user_id: 'b', expires_at: '2026-12-06T00:00:00Z' };
  assert.deepEqual(transferView(null, now), { kind: 'none' });
  assert.deepEqual(transferView(req, now), { kind: 'outgoing', requestId: 'r1', toName: 'Bo', toUserId: 'b', expires: 'expires in 5 days' });
  assert.deepEqual(transferView({ ...req, i_am_recipient: true }, now), { kind: 'incoming', requestId: 'r1', fromName: 'Ola', expires: 'expires in 5 days' });
});
test('expiry wording', () => {
  const now = Date.parse('2026-12-01T00:00:00Z');
  assert.equal(describeExpiry('2026-12-01T05:00:00Z', now), 'expires in 5 hours');
  assert.equal(describeExpiry('2026-12-01T00:30:00Z', now), 'expires in 1 hour');
  assert.equal(describeExpiry('2026-12-02T10:00:00Z', now), 'expires in 1 day');
  assert.equal(describeExpiry('2026-11-30T00:00:00Z', now), 'expires soon');
  assert.equal(describeExpiry('garbage', now), 'expires soon');
});
test('accept outcomes are values: accepted succeeds, expired and stale are calm messages', () => {
  assert.ok(isAcceptOutcome('accepted') && isAcceptOutcome('expired') && isAcceptOutcome('stale'));
  assert.ok(!isAcceptOutcome('ok') && !isAcceptOutcome(null));
  assert.equal(mapAcceptOutcome('accepted', 'Family').kind, 'success');
  assert.match(mapAcceptOutcome('accepted', 'Family').text, /Family/);
  assert.equal(mapAcceptOutcome('expired', 'Family').kind, 'error');
  assert.equal(mapAcceptOutcome('stale', 'Family').kind, 'error');
});
test('error codes: reauth_required has its own message; codes are readable', () => {
  assert.match(mapCircleError({ message: 'reauth_required' }).message, /new email code/);
  assert.equal(errorCode({ message: 'owns_circles' }), 'owns_circles');
  assert.equal(errorCode(null), '');
  assert.match(mapCircleError({ message: 'owns_circles' }).message, /own circles/);
});
test('join links route to the join screen without carrying the code', () => {
  assert.equal(joinLinkTarget('ourviyo://join?code=ABCDE'), '/circles/join');
  assert.equal(joinLinkTarget('ourviyo:///join?code=ABCDE'), '/circles/join');
  assert.equal(joinLinkTarget('/join?code=ABCDE'), '/circles/join');
  assert.equal(joinLinkTarget('ourviyo://join'), '/circles/join');
  assert.equal(joinLinkTarget('/circles/join'), null);
  assert.equal(joinLinkTarget('/settings'), null);
  assert.equal(joinLinkTarget('ourviyo://joinery'), null);
});
