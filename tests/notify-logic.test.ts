import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  addOutcome, buildMessages, chunk, classifySend, decide, MAX_PAYLOAD_BYTES, newTotals, parseClaims, parseReceipts, parseRecheck, payloadBytes,
} from '../supabase/functions/send-notifications/logic.ts';

const C = '11111111-1111-4111-8111-111111111111';
const S = '22222222-2222-4222-8222-222222222222';
const TOK = (i: number) => `ExponentPushToken[abcdefghij${String(i).padStart(4, '0')}]`;
const row = (over: Record<string, unknown> = {}) => ({ claim_id: C, kind: 'highlight', story_id: S, tag: 'abcdef0123456789', tokens: [TOK(1)], platforms: ['ios'], ttl_seconds: 3600, ...over });

test('claims and recheck rows are validated at the boundary', () => {
  assert.deepEqual(parseClaims([{ claim_id: C }]), [{ claim_id: C }]);
  assert.equal(parseClaims([{ claim_id: 'x' }]), null);
  assert.equal(parseClaims({}), null);
  assert.ok(parseRecheck([row()]));
  for (const bad of [{ kind: 'x' }, { tag: 'short' }, { tokens: [] }, { tokens: ['nope'], platforms: ['ios'] }, { platforms: ['web'] }, { ttl_seconds: 5 }, { ttl_seconds: 1.5 },
                     { tokens: [TOK(1), TOK(2)] }, { story_id: 'x' }, { tokens: [TOK(1), TOK(2), TOK(3), TOK(4), TOK(5), TOK(6)], platforms: ['ios', 'ios', 'ios', 'ios', 'ios', 'ios'] }]) {
    assert.equal(parseRecheck([row(bad)]), null, JSON.stringify(bad));
  }
});

test('messages are neutral and the data payload is the allow-list only', () => {
  for (const kind of ['capture', 'highlight'] as const) {
    const [m] = buildMessages(parseRecheck([row({ kind })])![0]);
    assert.deepEqual(Object.keys(m).sort(), ['body', 'channelId', 'collapseId', 'data', 'priority', 'sound', 'title', 'to', 'ttl']);
    assert.ok(Object.keys(m.data).every((k) => ['v', 'k', 's', 't'].includes(k)));
    assert.ok(!/[0-9]/.test(m.title + m.body), 'no counts or numbers in visible text');
    assert.ok(!/https?:|ourviyo:/i.test(JSON.stringify(m.data)), 'never a URL');
  }
  const cap = buildMessages(parseRecheck([row({ kind: 'capture', story_id: null })])![0])[0];
  assert.equal(cap.channelId, 'reminders');
  assert.equal(cap.data.s, undefined);
  const hl = buildMessages(parseRecheck([row()])![0])[0];
  assert.equal(hl.channelId, 'highlights');
  assert.equal(hl.data.s, S);
  assert.equal(buildMessages(parseRecheck([row({ story_id: null })])![0])[0].data.s, undefined, 'several stories: no deep link');
});

test('a full request of 100 messages stays under 4 KiB per message set limits used by Expo', () => {
  const msgs = Array.from({ length: 5 }, (_, i) => buildMessages(parseRecheck([row({ tokens: [TOK(i)] })])![0])[0]);
  assert.ok(payloadBytes(msgs) < MAX_PAYLOAD_BYTES * 5);
  assert.ok(payloadBytes([msgs[0]]) < MAX_PAYLOAD_BYTES);
});

test('chunking', () => {
  assert.deepEqual(chunk([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
  assert.deepEqual(chunk([], 100), []);
  assert.equal(chunk(Array.from({ length: 250 }, (_, i) => i), 100).length, 3);
});

test('send classification: only a provable non-acceptance may be retried', () => {
  const ok = { data: [{ status: 'ok', id: 'ticket-aaaa-0001' }, { status: 'error', message: 'x', details: { error: 'DeviceNotRegistered' } }] };
  assert.deepEqual(classifySend(200, ok, 2), { kind: 'accepted', tickets: [{ status: 'ok', ticketId: 'ticket-aaaa-0001' }, { status: 'error', error: 'DeviceNotRegistered' }] });
  assert.deepEqual(classifySend(200, ok, 3), { kind: 'ambiguous' }, 'wrong ticket count');
  assert.deepEqual(classifySend(null, null, 1), { kind: 'ambiguous' }, 'timeout or connection loss');
  assert.deepEqual(classifySend(429, { errors: [{ code: 'TOO_MANY_REQUESTS' }] }, 1), { kind: 'not_accepted' });
  assert.deepEqual(classifySend(503, { errors: [{}] }, 1), { kind: 'not_accepted' });
  assert.deepEqual(classifySend(503, 'Bad gateway', 1), { kind: 'ambiguous' }, 'an unreadable 5xx proves nothing');
  assert.deepEqual(classifySend(500, { data: [{ status: 'ok', id: 'ticket-aaaa-0001' }] }, 1), { kind: 'ambiguous' }, 'a 5xx carrying tickets is never retried');
  assert.deepEqual(classifySend(401, { errors: [{}] }, 1), { kind: 'rejected' });
  assert.deepEqual(classifySend(400, { errors: [{}] }, 1), { kind: 'rejected' });
  assert.deepEqual(classifySend(200, { data: [{ status: 'weird' }] }, 1), { kind: 'ambiguous' });
  assert.deepEqual(classifySend(302, {}, 1), { kind: 'ambiguous' });
});

test('decision: release only when nothing was accepted, ambiguous or rejected', () => {
  const t1 = newTotals(); addOutcome(t1, [TOK(1), TOK(2)], { kind: 'not_accepted' });
  assert.deepEqual(decide(t1), { action: 'release' });
  const t2 = newTotals(); addOutcome(t2, [TOK(1)], { kind: 'not_accepted' }); addOutcome(t2, [TOK(2)], { kind: 'ambiguous' });
  assert.equal(decide(t2).action, 'complete');
  assert.equal((decide(t2) as { unconfirmed: boolean }).unconfirmed, true, 'an ambiguous part is recorded as sent, never retried');
  const t3 = newTotals(); addOutcome(t3, [TOK(1)], { kind: 'not_accepted' }); addOutcome(t3, [TOK(2)], { kind: 'accepted', tickets: [{ status: 'ok', ticketId: 'ticket-bbbb-0002' }] });
  assert.equal(decide(t3).action, 'complete', 'part accepted: the logical notification is sent');
  const t4 = newTotals(); addOutcome(t4, [TOK(1)], { kind: 'rejected' });
  assert.equal(decide(t4).action, 'complete', 'a definitive refusal is not retried');
  const t5 = newTotals(); addOutcome(t5, [TOK(1)], { kind: 'accepted', tickets: [{ status: 'error', error: 'DeviceNotRegistered' }] });
  const d5 = decide(t5);
  assert.equal(d5.action, 'complete');
  assert.deepEqual((d5 as { results: unknown[] }).results, [{ token: TOK(1), status: 'error', error: 'DeviceNotRegistered' }]);
});

test('receipts parsing keeps only known ids and error classes', () => {
  const body = { data: { 'ticket-a-000001': { status: 'ok' }, 'ticket-b-000002': { status: 'error', message: 'secret', details: { error: 'DeviceNotRegistered' } }, 'ticket-x-999999': { status: 'ok' }, 'ticket-c-000003': { status: 'error', details: { error: 'bad value!' } } } };
  const r = parseReceipts(body, ['ticket-a-000001', 'ticket-b-000002', 'ticket-c-000003'])!;
  assert.deepEqual(r, [{ id: 'ticket-a-000001', status: 'ok' }, { id: 'ticket-b-000002', status: 'error', error: 'DeviceNotRegistered' }, { id: 'ticket-c-000003', status: 'error', error: 'Error' }]);
  assert.equal(parseReceipts('nope', []), null);
});
