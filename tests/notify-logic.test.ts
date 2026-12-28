import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  addOutcome, buildMessages, chunk, classifySend, decide, MAX_PAYLOAD_BYTES, newTotals, parseClaimContent, parseClaims, parseClaimTargets, parseReceipts, parseRecheckRows, payloadBytes, safeLabel, socialText,
} from '../supabase/functions/send-notifications/logic.ts';
import { webData, webPayload } from '../supabase/functions/send-notifications/webpush.ts';

const C = '11111111-1111-4111-8111-111111111111';
const S = '22222222-2222-4222-8222-222222222222';
const TOK = (i: number) => `ExponentPushToken[abcdefghij${String(i).padStart(4, '0')}]`;
const row = (over: Record<string, unknown> = {}) => ({ claim_id: C, kind: 'highlight', story_id: S, tag: 'abcdef0123456789', tokens: [TOK(1)], platforms: ['ios'], ttl_seconds: 3600, ...over });

test('claims and recheck rows are validated at the boundary', () => {
  assert.deepEqual(parseClaims([{ claim_id: C }]), [{ claim_id: C }]);
  assert.equal(parseClaims([{ claim_id: 'x' }]), null);
  assert.equal(parseClaims({}), null);
  assert.ok(parseRecheckRows([row()])!.rows.length === 1);
  for (const bad of [{ kind: 'x' }, { tag: 'short' }, { tokens: [] }, { tokens: ['nope'], platforms: ['ios'] }, { platforms: ['web'] }, { ttl_seconds: 5 }, { ttl_seconds: 1.5 },
                     { tokens: [TOK(1), TOK(2)] }, { story_id: 'x' }, { tokens: [TOK(1), TOK(2), TOK(3), TOK(4), TOK(5), TOK(6)], platforms: ['ios', 'ios', 'ios', 'ios', 'ios', 'ios'] }]) {
    const r = parseRecheckRows([row(bad)])!;
    assert.deepEqual([r.rows.length, r.badClaimIds], [0, [C]], JSON.stringify(bad));
  }
});

test('messages are neutral and the data payload is the allow-list only', () => {
  for (const kind of ['capture', 'highlight'] as const) {
    const [m] = buildMessages(parseRecheckRows([row({ kind })])!.rows[0]);
    assert.deepEqual(Object.keys(m).sort(), ['body', 'channelId', 'collapseId', 'data', 'priority', 'sound', 'tag', 'title', 'to', 'ttl']);
    assert.equal(m.priority, kind === 'capture' ? 'high' : 'default');
    assert.equal(m.tag, kind);
    assert.ok(Object.keys(m.data).every((k) => ['v', 'k', 's', 't'].includes(k)));
    // the owner-approved wording, and nothing that varies with the row: no counts, names or times other than the fixed "30 minutes" of the reminder
    const approved = kind === 'capture' ? ["Don't miss your moment!", 'Your photo window closes in 30 minutes.'] : ['Your memories are ready!', "Relive yesterday's moments together."];
    assert.deepEqual([m.title, m.body], approved);
    assert.ok(!/https?:|ourviyo:/i.test(JSON.stringify(m.data)), 'never a URL');
  }
  const cap = buildMessages(parseRecheckRows([row({ kind: 'capture', story_id: null })])!.rows[0])[0];
  assert.equal(cap.channelId, 'reminders');
  assert.equal(cap.data.s, undefined);
  const hl = buildMessages(parseRecheckRows([row()])!.rows[0])[0];
  assert.equal(hl.channelId, 'highlights');
  assert.equal(hl.data.s, S);
  assert.equal(buildMessages(parseRecheckRows([row({ story_id: null })])!.rows[0])[0].data.s, undefined, 'several stories: no deep link');
});

test('each message stays far below Expo\'s 4 KiB payload limit', () => {
  const msgs = Array.from({ length: 5 }, (_, i) => buildMessages(parseRecheckRows([row({ tokens: [TOK(i)] })])!.rows[0])[0]);
  for (const m of msgs) assert.ok(payloadBytes([m]) < MAX_PAYLOAD_BYTES / 4, 'a single message is a small fraction of the limit');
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
  assert.deepEqual(classifySend(401, { errors: [{ code: 'UNAUTHORIZED' }] }, 1), { kind: 'credentials' }, 'nothing was accepted: released and retried after the owner fixes the credential');
  assert.deepEqual(classifySend(403, null, 1), { kind: 'credentials' });
  assert.deepEqual(classifySend(429, null, 1), { kind: 'not_accepted' }, '429 is provably a refusal whatever the body');
  assert.deepEqual(classifySend(429, 'Too Many Requests', 1), { kind: 'not_accepted' });
  assert.deepEqual(classifySend(429, { data: [{ status: 'ok', id: 'ticket-aaaa-0001' }] }, 1), { kind: 'ambiguous' }, 'a 429 that carries tickets is never retried');
  assert.deepEqual(classifySend(200, { errors: [{ code: 'X' }] }, 1), { kind: 'ambiguous' }, 'a 200 with no tickets proves nothing');
  assert.deepEqual(classifySend(413, { errors: [{}] }, 1), { kind: 'rejected' });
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

test('credentials: released for a later retry, and flagged so the heartbeat goes red', () => {
  const t = newTotals(); addOutcome(t, [TOK(1)], { kind: 'credentials' });
  assert.equal(t.credential, true);
  assert.deepEqual(decide(t), { action: 'release' });
  const u = newTotals(); addOutcome(u, [TOK(1)], { kind: 'accepted', tickets: [{ status: 'error', error: 'MismatchSenderId' }] });
  assert.equal(u.credential, true, 'a ticket-level credential error is flagged too');
  const v = newTotals(); addOutcome(v, [TOK(1)], { kind: 'accepted', tickets: [{ status: 'error', error: 'DeviceNotRegistered' }] });
  assert.equal(v.credential, false);
});

test('one malformed recheck row costs only that claim; a non-list answer is reported', () => {
  const good = row();
  const bad = row({ claim_id: '33333333-3333-4333-8333-333333333333', tokens: ['nope'], platforms: ['ios'] });
  const r = parseRecheckRows([good, bad, 'junk', null])!;
  assert.equal(r.rows.length, 1);
  assert.deepEqual(r.badClaimIds, ['33333333-3333-4333-8333-333333333333']);
  assert.equal(parseRecheckRows({ not: 'a list' }), null);
});

test('mixed outcomes across a claim\'s tokens: any accepted part makes the logical notification sent', () => {
  const t = newTotals();
  addOutcome(t, [TOK(1)], { kind: 'accepted', tickets: [{ status: 'ok', ticketId: 'ticket-aaaa-0001' }] });
  addOutcome(t, [TOK(2)], { kind: 'accepted', tickets: [{ status: 'error', error: 'DeviceNotRegistered' }] });
  const d = decide(t) as { action: 'complete'; results: { token: string; status: string }[]; unconfirmed: boolean };
  assert.equal(d.action, 'complete');
  assert.deepEqual(d.results.map((x) => x.status).sort(), ['error', 'ok']);
  assert.equal(d.unconfirmed, false);
});

test('receipts: request-level errors and unknown shapes give nothing', () => {
  assert.equal(parseReceipts({ errors: [{ code: 'PUSH_TOO_MANY_RECEIPTS' }] }, ['ticket-a-000001']), null);
  assert.deepEqual(parseReceipts({ data: {} }, ['ticket-a-000001']), []);
  const r = parseReceipts({ data: { 'ticket-a-000001': { status: 'error', details: { error: 'MessageTooBig' } } } }, ['ticket-a-000001'])!;
  assert.deepEqual(r, [{ id: 'ticket-a-000001', status: 'error', error: 'MessageTooBig' }]);
});

const P = '33333333-3333-4333-8333-333333333333';
const M = '44444444-4444-4444-8444-444444444444';

test('comment and reply notifications: neutral fixed text, ids only, their own channel', () => {
  for (const kind of ['comment', 'reply'] as const) {
    const one = parseRecheckRows([row({ kind, story_id: S, tokens: [TOK(1)] })])!.rows[0];
    one.post_id = P; one.comment_id = M;
    const [m] = buildMessages(one);
    assert.equal(m.channelId, 'comments');
    assert.equal(m.priority, 'default');
    assert.deepEqual(m.data, { v: 1, k: kind, t: 'abcdef0123456789', s: S, p: P, m: M });
    assert.ok(Object.keys(m.data).every((k) => ['v', 'k', 's', 'p', 'm', 'i', 't'].includes(k)));
    assert.match(m.title, /^New (comment|reply)$/);
    assert.ok(!/\d/.test(m.title + m.body), 'no counts, names or text of the comment');
    const many = parseRecheckRows([row({ kind, story_id: null })])!.rows[0];
    const [g] = buildMessages(many);
    assert.deepEqual(g.data, { v: 1, k: kind, t: 'abcdef0123456789' }, 'several items: no target, opens Home');
    assert.match(g.title, /^New (comments|replies)$/);
  }
  const partial = parseRecheckRows([row({ kind: 'reply', story_id: S })])!.rows[0];
  partial.post_id = P;                                                     // comment id missing: never a half deep link
  assert.deepEqual(buildMessages(partial)[0].data, { v: 1, k: 'reply', t: 'abcdef0123456789' });
});

test('claim targets are validated; a bad row is ignored (the notification opens Home)', () => {
  const ok = { claim_id: C, story_id: S, post_id: P, comment_id: M };
  assert.deepEqual([...parseClaimTargets([ok, { ...ok, claim_id: 'x' }, { claim_id: C }, null, 5]).keys()], [C]);
  assert.equal(parseClaimTargets({}).size, 0);
  assert.equal(parseClaimTargets(null).size, 0);
});

test('web payloads for comments and replies carry ids only and fit the padded size', () => {
  for (const kind of ['comment', 'reply'] as const) {
    const msg = { kind, story_id: S, post_id: P, comment_id: M, tag: 'abcdef0123456789', claim_id: C };
    assert.deepEqual(webData(msg), { v: 1, k: kind, t: 'abcdef0123456789', s: S, p: P, m: M, c: C });
    const plain = webPayload(msg, 'https://app.example.test');
    assert.ok(plain.length <= 1500, `declarative payload is ${plain.length} bytes`);
    assert.ok(!/comment text|name/i.test(new TextDecoder().decode(plain)));
  }
});

test('the exact item id travels beside the thread id, and an older database still works', () => {
  const I = '99999999-9999-4999-8999-999999999999';
  const one = parseRecheckRows([row({ kind: 'reply', story_id: S, tokens: [TOK(1)] })])!.rows[0];
  one.post_id = P; one.comment_id = M; one.item_id = I;
  assert.deepEqual(buildMessages(one)[0].data, { v: 1, k: 'reply', t: 'abcdef0123456789', s: S, p: P, m: M, i: I });
  one.item_id = null;                                                      // database without item_id: the thread opens
  assert.deepEqual(buildMessages(one)[0].data, { v: 1, k: 'reply', t: 'abcdef0123456789', s: S, p: P, m: M });
  const t = parseClaimTargets([{ claim_id: C, story_id: S, post_id: P, comment_id: M, item_id: I }, { claim_id: '11111111-1111-4111-8111-111111111112', story_id: S, post_id: P, comment_id: M }]);
  assert.equal(t.get(C)?.item_id, I);
  assert.equal([...t.values()][1].item_id, null);
  const msg = { kind: 'reply' as const, story_id: S, post_id: P, comment_id: M, item_id: I, tag: 'abcdef0123456789', claim_id: C };
  assert.deepEqual(webData(msg), { v: 1, k: 'reply', t: 'abcdef0123456789', s: S, p: P, m: M, i: I, c: C });
  assert.ok(webPayload(msg, 'https://app.example.test').length <= 1500);
});

// ===== comment and reply notification text ===========================================================================================================
const PH = '33333333-3333-4333-8333-333333333333';
const RT = '44444444-4444-4444-8444-444444444444';
const IT = '55555555-5555-4555-8555-555555555555';
const content = (over: Record<string, unknown> = {}) => ({ claim_id: C, story_id: S, post_id: PH, comment_id: RT, item_id: IT, item_count: 1, post_count: 1, actor_name: 'Vikas', circle_name: 'aatagallu', ...over });

test('one comment names who wrote it and where, one reply names who answered', () => {
  assert.deepEqual(socialText('comment', { item_count: 1, post_count: 1, actor_name: 'Vikas', circle_name: 'aatagallu' }), { title: 'Vikas commented on your photo', body: 'In aatagallu \u00B7 Tap to join the conversation.' });
  assert.deepEqual(socialText('reply', { item_count: 1, post_count: 1, actor_name: 'Ashish', circle_name: 'Love \u2764\uFE0F' }), { title: 'Ashish replied to your comment', body: 'In Love \u2764\uFE0F \u00B7 Tap to see the reply.' });
});
test('several are counted, never named, and the circle is left out when it is not one circle', () => {
  assert.deepEqual(socialText('comment', { item_count: 3, post_count: 1, actor_name: null, circle_name: 'aatagallu' }), { title: '3 new comments on your photo', body: 'In aatagallu \u00B7 Tap to join the conversation.' });
  assert.deepEqual(socialText('comment', { item_count: 4, post_count: 2, actor_name: 'Vikas', circle_name: null }), { title: '4 new comments on your photos', body: 'Tap to see them.' });
  assert.deepEqual(socialText('reply', { item_count: 2, post_count: 1, actor_name: null, circle_name: null }), { title: '2 new replies to your comments', body: 'Tap to see the replies.' });
  assert.equal(socialText('comment', { item_count: 250, post_count: 1, actor_name: null, circle_name: null })?.title, '99+ new comments on your photo');
});
test('with no usable name or no real count the fixed generic text is used (null here)', () => {
  assert.equal(socialText('comment', { item_count: 1, post_count: 1, actor_name: null, circle_name: 'x' }), null);
  assert.equal(socialText('comment', { item_count: 1, post_count: 1, actor_name: '\u202E\u200B  ', circle_name: 'x' }), null);
  assert.equal(socialText('comment', { item_count: 0, post_count: 1, actor_name: 'V', circle_name: null }), null);
  assert.equal(socialText('comment', { item_count: 1.5, post_count: 1, actor_name: 'V', circle_name: null }), null);
});
test('names are cleaned: no control, direction or zero-width characters, one line, a limited length, emoji kept', () => {
  assert.equal(safeLabel('Vik\u202Eas\n\tKumar\u200B', 30), 'Vik as Kumar');
  assert.equal(safeLabel('  a   b  ', 30), 'a b');
  assert.equal(safeLabel('x'.repeat(50), 30), `${'x'.repeat(29)}\u2026`);
  assert.equal(safeLabel('\u{1F468}\u200D\u{1F469}\u200D\u{1F467}', 30), '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}', 'a joined emoji stays whole');
  assert.equal(safeLabel('\u{1F600}'.repeat(40), 5), `${'\u{1F600}'.repeat(4)}\u2026`, 'cut on whole characters, never in the middle of one');
  assert.equal(safeLabel(5, 30), null);
  assert.equal(safeLabel('', 30), null);
  assert.equal(socialText('comment', { item_count: 1, post_count: 1, actor_name: 'Vik\u202Eas', circle_name: 'a\u0007b' })?.title, 'Vik as commented on your photo');
});
test('the content answer is validated; one bad row is ignored and the rest still count', () => {
  const kinds = new Map<string, 'comment' | 'reply'>([[C, 'comment'], ['66666666-6666-4666-8666-666666666666', 'reply']]);
  const out = parseClaimContent([content(), content({ claim_id: '66666666-6666-4666-8666-666666666666', item_count: 'x' }), content({ claim_id: 'nope' }), null, { claim_id: '77777777-7777-4777-8777-777777777777' }], kinds);
  assert.equal(out.size, 2);
  assert.deepEqual(out.get(C), { target: { story_id: S, post_id: PH, comment_id: RT, item_id: IT }, text: { title: 'Vikas commented on your photo', body: 'In aatagallu \u00B7 Tap to join the conversation.' } });
  assert.equal(out.get('66666666-6666-4666-8666-666666666666')?.text, null);
  assert.deepEqual(parseClaimContent('nope', kinds).size, 0);
  assert.equal(parseClaimContent([content({ post_id: null, story_id: null, comment_id: null, item_id: null, item_count: 2, post_count: 2, actor_name: null })], kinds).get(C)?.target, null, 'several photos: no single target');
  assert.equal(parseClaimContent([content()], new Map([[C, 'capture' as never]])).size, 0, 'only comment and reply claims are described');
});
test('the Expo message carries the description, and the data stays ids only (comment text can never be in it)', () => {
  const r = parseRecheckRows([row({ kind: 'comment' })])!.rows[0];
  Object.assign(r, { story_id: S, post_id: PH, comment_id: RT, item_id: IT, text: socialText('comment', { item_count: 1, post_count: 1, actor_name: 'Vikas', circle_name: 'aatagallu' }) });
  const [m] = buildMessages(r);
  assert.equal(m.title, 'Vikas commented on your photo');
  assert.equal(m.body, 'In aatagallu \u00B7 Tap to join the conversation.');
  assert.deepEqual(m.data, { v: 1, k: 'comment', t: 'abcdef0123456789', s: S, p: PH, m: RT, i: IT });
  assert.doesNotMatch(JSON.stringify(m.data), /Vikas|aatagallu/);
  const plain = buildMessages(parseRecheckRows([row({ kind: 'comment' })])!.rows[0])[0];
  assert.deepEqual([plain.title, plain.body], ['New comments', 'You have new comments on your photos.'], 'without content: the fixed plural text, Home');
});
test('web payloads: the classic one carries the text, the declarative one shows it, and padding hides the length', () => {
  const text = socialText('reply', { item_count: 1, post_count: 1, actor_name: 'Ashish', circle_name: 'Love' })!;
  const msg = { kind: 'reply' as const, story_id: S, post_id: PH, comment_id: RT, item_id: IT, tag: 'abcdef0123456789', claim_id: C, text };
  const classic = JSON.parse(new TextDecoder().decode(webPayload(msg)));
  assert.deepEqual(classic.x, [text.title, text.body]);
  assert.equal(classic.i, IT);
  assert.equal(classic.c, C);
  const decl = JSON.parse(new TextDecoder().decode(webPayload(msg, 'https://app.example.test')));
  assert.equal(decl.notification.title, 'Ashish replied to your comment');
  assert.equal(decl.notification.body, 'In Love \u00B7 Tap to see the reply.');
  assert.doesNotMatch(decl.notification.navigate, /Ashish|Love/, 'the tap address holds ids only');
  assert.match(decodeURIComponent(decl.notification.navigate), new RegExp(`"i":"${IT}"`));
  const without = JSON.parse(new TextDecoder().decode(webPayload({ ...msg, text: undefined })));
  assert.equal('x' in without, false, 'no description: the classic payload keeps its old shape');
});
