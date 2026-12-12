import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import {
  canReleaseFiles, circleStatusText, createSubmission, isInFlight, isSettled, MAX_RECONCILE_ATTEMPTS, reduce, summarize,
  type BeginResult, type CommitResult, type Destination, type Effect, type Event, type StateResult, type SubmissionState, type UploadResult,
} from '../src/features/photos/submission-machine.ts';
import { infoForCode, SECTION_ENDED_MESSAGE, SERVER_ERROR_CODES, SERVER_ERROR_TABLE } from '../src/features/photos/submission-errors.ts';

const dest = (id: string, name = id, extra: Partial<Destination> = {}): Destination => ({ circleId: id, circleName: name, requestId: `req-${id}`, replacePostId: null, canReplace: false, ...extra });
const post = (id: string, status = 'pending', expiresAtMs: number | null = 10_000) => ({ postId: `post-${id}`, status, displayPath: `${id}/display.webp`, thumbPath: `${id}/thumb.webp`, expiresAtMs });

type Responder = {
  begin?: (e: Extract<Effect, { type: 'begin' }>) => BeginResult;
  upload?: (e: Extract<Effect, { type: 'upload' }>) => UploadResult;
  commit?: (e: Extract<Effect, { type: 'commit' }>) => CommitResult;
  reconcile?: (e: Extract<Effect, { type: 'reconcile' }>) => StateResult;
};
let fresh = 0;
/** Runs effects to completion with a scripted server; returns final state and the full effect transcript. */
function run(initial: SubmissionState, events: Event[], r: Responder): { state: SubmissionState; log: Effect[] } {
  let state = initial;
  const log: Effect[] = [];
  const queue: Effect[] = [];
  const apply = (e: Event) => {
    const s = reduce(state, e);
    state = s.state;
    queue.push(...s.effects);
  };
  events.forEach(apply);
  let guard = 0;
  while (queue.length && guard++ < 200) {
    const f = queue.shift() as Effect;
    log.push(f);
    if (f.type === 'begin') apply({ type: 'begin_result', circleId: f.circleId, requestId: f.requestId, result: (r.begin ?? ((x) => ({ ok: true as const, post: post(x.circleId) })))(f) });
    else if (f.type === 'upload') apply({ type: 'upload_result', circleId: f.circleId, requestId: f.requestId, variant: f.variant, result: (r.upload ?? (() => ({ kind: 'uploaded' as const })))(f) });
    else if (f.type === 'commit') apply({ type: 'commit_result', circleId: f.circleId, requestId: f.requestId, result: (r.commit ?? (() => ({ ok: true as const, status: 'ready' })))(f) });
    else apply({ type: 'state_result', circleId: f.circleId, requestId: f.requestId, nowMs: 1000, freshRequestId: `fresh-${++fresh}`, result: (r.reconcile ?? (() => ({ ok: true as const, row: null })))(f) });
  }
  return { state, log };
}
const send = (...ids: string[]): Event[] => ids.map((circleId) => ({ type: 'send' as const, circleId }));
const types = (log: Effect[], id?: string) => log.filter((e) => !id || e.circleId === id).map((e) => (e.type === 'upload' ? `upload:${e.variant}` : e.type));

test('success: begin, display, thumb, commit, then done; request ids are distinct per circle', () => {
  const s0 = createSubmission([dest('a'), dest('b')], 'hi');
  assert.notEqual(s0.circles.a.requestId, s0.circles.b.requestId);
  assert.throws(() => createSubmission([dest('a'), { ...dest('b'), requestId: 'req-a' }], null));
  const { state, log } = run(s0, send('a'), {});
  assert.deepEqual(types(log), ['begin', 'upload:display', 'upload:thumb', 'commit']);
  assert.equal(state.circles.a.phase, 'done');
  assert.equal(state.circles.b.phase, 'idle'); // never touched
  const commit = log.find((e) => e.type === 'commit');
  assert.ok(commit && commit.type === 'commit' && commit.caption === 'hi' && commit.postId === 'post-a');
});

test('no success before the server confirms the commit', () => {
  let s = createSubmission([dest('a')], null);
  s = reduce(s, { type: 'send', circleId: 'a' }).state;
  s = reduce(s, { type: 'begin_result', circleId: 'a', requestId: 'req-a', result: { ok: true, post: post('a') } }).state;
  s = reduce(s, { type: 'upload_result', circleId: 'a', requestId: 'req-a', variant: 'display', result: { kind: 'uploaded' } }).state;
  s = reduce(s, { type: 'upload_result', circleId: 'a', requestId: 'req-a', variant: 'thumb', result: { kind: 'uploaded' } }).state;
  assert.equal(s.circles.a.phase, 'committing');
  assert.equal(summarize(s).outcome, 'in_progress');
  assert.ok(isInFlight(s) && !isSettled(s));
  // commit answering with anything but ready is not success
  const bad = reduce(s, { type: 'commit_result', circleId: 'a', requestId: 'req-a', result: { ok: true, status: 'pending' } }).state;
  assert.equal(bad.circles.a.phase, 'failed');
});

test('three circles, one fails: independent outcomes, partial summary, replace offer', () => {
  const s0 = createSubmission([dest('a', 'Family'), dest('b', 'Friends', { canReplace: true }), dest('c', 'Work')], null);
  const { state, log } = run(s0, send('a', 'b', 'c'), {
    begin: (e) => (e.circleId === 'b' ? { ok: false, kind: 'server', code: 'daily_limit_reached' } : { ok: true, post: post(e.circleId) }),
  });
  assert.deepEqual([state.circles.a.phase, state.circles.b.phase, state.circles.c.phase], ['done', 'failed', 'done']);
  assert.equal(types(log, 'b').join(), 'begin');
  const sum = summarize(state);
  assert.equal(sum.outcome, 'partial');
  assert.equal(sum.text, "Sent to Family and Work. Couldn't send to Friends.");
  assert.ok(state.circles.b.failure?.offerReplace);
  assert.ok(circleStatusText(state.circles.b).length > 0);
  // the user chooses to replace: new request id, replacement target carried
  const r = reduce(state, { type: 'choose_replace', circleId: 'b', replacePostId: 'old-1', freshRequestId: 'fresh-r' });
  assert.equal(r.state.circles.b.requestId, 'fresh-r');
  assert.deepEqual(r.effects, [{ type: 'begin', circleId: 'b', requestId: 'fresh-r', replacePostId: 'old-1', expected: null }]);
  // other circles untouched
  assert.equal(r.state.circles.a, state.circles.a);
  // replace is refused when the server did not allow it
  const noReplace = run(createSubmission([dest('x')], null), send('x'), { begin: () => ({ ok: false, kind: 'server', code: 'daily_limit_reached' }) });
  assert.equal(noReplace.state.circles.x.failure?.offerReplace, false);
  assert.equal(reduce(noReplace.state, { type: 'choose_replace', circleId: 'x', replacePostId: 'p', freshRequestId: 'f' }).state, noReplace.state);
});

test('summaries: all sent, none, in progress', () => {
  const all = run(createSubmission([dest('a', 'Family'), dest('b', 'Friends'), dest('c', 'Work')], null), send('a', 'b', 'c'), {});
  assert.equal(summarize(all.state).text, 'Sent to Family, Friends and Work.');
  assert.equal(summarize(all.state).outcome, 'all_sent');
  const none = run(createSubmission([dest('a', 'Family')], null), send('a'), { begin: () => ({ ok: false, kind: 'server', code: 'window_closed' }) });
  assert.equal(summarize(none.state).outcome, 'none');
  assert.match(summarize(none.state).text, /Nothing was shared/);
  assert.equal(summarize(createSubmission([dest('a')], null)).outcome, 'in_progress');
});

test('lost commit response, then reconcile says ready: done with NO duplicate upload or commit', () => {
  const { state, log } = run(createSubmission([dest('a')], null), send('a'), {
    commit: () => ({ ok: false, kind: 'ambiguous' }),
    reconcile: () => ({ ok: true, row: { postId: 'post-a', status: 'ready', expiresAtMs: null } }),
  });
  assert.equal(state.circles.a.phase, 'done');
  assert.deepEqual(types(log), ['begin', 'upload:display', 'upload:thumb', 'commit', 'reconcile']);
  assert.equal(state.circles.a.requestId, 'req-a');
});

test('lost commit response, pending and alive: resumes the SAME request and commits again', () => {
  let n = 0;
  const { state, log } = run(createSubmission([dest('a')], null), send('a'), {
    commit: () => (n++ === 0 ? { ok: false, kind: 'ambiguous' } : { ok: true, status: 'ready' }),
    reconcile: () => ({ ok: true, row: { postId: 'post-a', status: 'pending', expiresAtMs: 5000 } }),
  });
  assert.equal(state.circles.a.phase, 'done');
  assert.deepEqual(types(log), ['begin', 'upload:display', 'upload:thumb', 'commit', 'reconcile', 'commit']);
  assert.ok(log.every((e) => e.requestId === 'req-a'));
});

test('lost commit response, then expired: a fresh request id only after reconciliation, old responses ignored', () => {
  let s = createSubmission([dest('a')], null);
  let lost = 0;
  const first = run(s, send('a'), { commit: () => (lost++ === 0 ? { ok: false, kind: 'ambiguous' } : { ok: true, status: 'ready' }), reconcile: () => ({ ok: true, row: { postId: 'post-a', status: 'expired', expiresAtMs: 5000 } }) });
  // run() continued automatically: after reconcile the fresh begin used the new id
  const begins = first.log.filter((e) => e.type === 'begin');
  assert.equal(begins.length, 2);
  assert.equal(begins[0].requestId, 'req-a');
  assert.notEqual(begins[1].requestId, 'req-a');
  assert.equal(first.state.circles.a.phase, 'done');
  assert.equal(first.state.circles.a.requestId, begins[1].requestId);
  // before reconciliation the id never changes
  s = reduce(s, { type: 'send', circleId: 'a' }).state;
  s = reduce(s, { type: 'begin_result', circleId: 'a', requestId: 'req-a', result: { ok: true, post: post('a') } }).state;
  s = reduce(s, { type: 'upload_result', circleId: 'a', requestId: 'req-a', variant: 'display', result: { kind: 'uploaded' } }).state;
  s = reduce(s, { type: 'upload_result', circleId: 'a', requestId: 'req-a', variant: 'thumb', result: { kind: 'uploaded' } }).state;
  s = reduce(s, { type: 'commit_result', circleId: 'a', requestId: 'req-a', result: { ok: false, kind: 'ambiguous' } }).state;
  assert.equal(s.circles.a.phase, 'reconciling');
  assert.equal(s.circles.a.requestId, 'req-a');
  const dead = reduce(s, { type: 'state_result', circleId: 'a', requestId: 'req-a', nowMs: 1, freshRequestId: 'NEW', result: { ok: true, row: null } });
  assert.equal(dead.state.circles.a.requestId, 'NEW');
  assert.deepEqual(dead.state.circles.a.uploaded, { display: false, thumb: false });
  // a late response for the old id changes nothing
  const stale = reduce(dead.state, { type: 'commit_result', circleId: 'a', requestId: 'req-a', result: { ok: true, status: 'ready' } });
  assert.equal(stale.state, dead.state);
});

test('client clock says pending is expired: starts fresh', () => {
  for (const row of [{ postId: 'p', status: 'pending', expiresAtMs: 500 }]) {
    let lost = 0;
    const { log } = run(createSubmission([dest('a')], null), send('a'), { commit: () => (lost++ === 0 ? { ok: false, kind: 'ambiguous' } : { ok: true, status: 'ready' }), reconcile: () => ({ ok: true, row }) });
    assert.equal(log.filter((e) => e.type === 'begin').length, 2);
  }
});

test('lost begin response: pending or no row re-begins with the SAME id (never a second row); ready is done', () => {
  let n = 0;
  const pending = run(createSubmission([dest('a')], null), send('a'), {
    begin: (e) => (n++ === 0 ? { ok: false, kind: 'ambiguous' } : { ok: true, post: post(e.circleId) }),
    reconcile: () => ({ ok: true, row: { postId: 'post-a', status: 'pending', expiresAtMs: null } }),
  });
  assert.equal(pending.state.circles.a.phase, 'done');
  assert.ok(pending.log.every((e) => e.requestId === 'req-a'));
  n = 0;
  const none = run(createSubmission([dest('a')], null), send('a'), { begin: (e) => (n++ === 0 ? { ok: false, kind: 'ambiguous' } : { ok: true, post: post(e.circleId) }) });
  assert.equal(none.state.circles.a.requestId, 'req-a'); // the original may still arrive: only the same id can be safe
  assert.ok(none.log.every((e) => e.requestId === 'req-a'));
  assert.equal(none.state.circles.a.phase, 'done');
  const ready = run(createSubmission([dest('a')], null), send('a'), { begin: () => ({ ok: false, kind: 'ambiguous' }), reconcile: () => ({ ok: true, row: { postId: 'p', status: 'ready', expiresAtMs: null } }) });
  assert.equal(ready.state.circles.a.phase, 'done');
  assert.deepEqual(types(ready.log), ['begin', 'reconcile']);
});

test('reconcile that stays ambiguous gives up as unknown_outcome, never success; retry checks again', () => {
  const { state, log } = run(createSubmission([dest('a')], null), send('a'), { commit: () => ({ ok: false, kind: 'ambiguous' }), reconcile: () => ({ ok: false, kind: 'ambiguous' }) });
  assert.equal(log.filter((e) => e.type === 'reconcile').length, MAX_RECONCILE_ATTEMPTS);
  assert.equal(state.circles.a.phase, 'failed');
  assert.equal(state.circles.a.failure?.kind, 'unknown_outcome');
  assert.equal(summarize(state).outcome, 'partial', 'an unconfirmed outcome is never reported as nothing shared (review M2)');
  assert.match(summarize(state).text, /may still have been sent/);
  const r = reduce(state, { type: 'retry', circleId: 'a', freshRequestId: 'x' });
  assert.deepEqual(r.effects, [{ type: 'reconcile', circleId: 'a', requestId: 'req-a' }]);
});

test('duplicate taps and duplicate or stale responses are ignored', () => {
  let s = createSubmission([dest('a')], null);
  const t1 = reduce(s, { type: 'send', circleId: 'a' });
  assert.equal(t1.effects.length, 1);
  s = t1.state;
  assert.equal(reduce(s, { type: 'send', circleId: 'a' }).effects.length, 0);
  const b = reduce(s, { type: 'begin_result', circleId: 'a', requestId: 'req-a', result: { ok: true, post: post('a') } });
  assert.equal(b.effects.length, 1);
  const dup = reduce(b.state, { type: 'begin_result', circleId: 'a', requestId: 'req-a', result: { ok: true, post: post('a') } });
  assert.equal(dup.state, b.state);
  assert.equal(reduce(b.state, { type: 'upload_result', circleId: 'a', requestId: 'req-a', variant: 'thumb', result: { kind: 'uploaded' } }).state, b.state); // wrong variant for the phase
  assert.equal(reduce(b.state, { type: 'upload_result', circleId: 'a', requestId: 'other', variant: 'display', result: { kind: 'uploaded' } }).state, b.state);
  // retry on a circle that has not failed does nothing; send after done does nothing
  assert.equal(reduce(b.state, { type: 'retry', circleId: 'a', freshRequestId: 'x' }).state, b.state);
  const finished = run(createSubmission([dest('a')], null), send('a'), {}).state;
  assert.equal(reduce(finished, { type: 'send', circleId: 'a' }).effects.length, 0);
});

test('events for an unselected circle never create or share anything', () => {
  const s = createSubmission([dest('a')], null);
  for (const e of [{ type: 'send', circleId: 'z' }, { type: 'retry', circleId: 'z', freshRequestId: 'q' }] as Event[]) {
    const r = reduce(s, e);
    assert.equal(r.state, s);
    assert.deepEqual(r.effects, []);
  }
  assert.deepEqual(s.order, ['a']);
});

test('upload retry: 409 (exists) counts as success and only the missing variant is uploaded', () => {
  let thumbTries = 0;
  const first = run(createSubmission([dest('a')], null), send('a'), { upload: (e) => (e.variant === 'thumb' && thumbTries++ === 0 ? { kind: 'network' } : { kind: 'uploaded' }) });
  assert.equal(first.state.circles.a.phase, 'failed');
  assert.equal(first.state.circles.a.failure?.kind, 'network');
  assert.deepEqual(first.state.circles.a.uploaded, { display: true, thumb: false });
  const r = reduce(first.state, { type: 'retry', circleId: 'a', freshRequestId: 'x' });
  assert.deepEqual(r.effects.map((e) => e.type === 'upload' && e.variant), ['thumb']); // display not repeated
  assert.equal(r.state.circles.a.requestId, 'req-a');
  // 409 on the display variant of a whole retry: success for that variant
  const ex = run(createSubmission([dest('a')], null), send('a'), { upload: () => ({ kind: 'exists' }) });
  assert.equal(ex.state.circles.a.phase, 'done');
});

test('deadline reached during upload: storage denies, retry re-asks the server which says the deadline passed', () => {
  const first = run(createSubmission([dest('a')], null), send('a'), { upload: (e) => (e.variant === 'thumb' ? { kind: 'denied' } : { kind: 'uploaded' }) });
  assert.equal(first.state.circles.a.failure?.kind, 'upload_denied');
  const r = reduce(first.state, { type: 'retry', circleId: 'a', freshRequestId: 'x' });
  assert.deepEqual(r.effects, [{ type: 'begin', circleId: 'a', requestId: 'req-a', replacePostId: null, expected: null }]);
  const end = reduce(r.state, { type: 'begin_result', circleId: 'a', requestId: 'req-a', result: { ok: false, kind: 'server', code: 'no_open_window' } }).state;
  assert.equal(end.circles.a.failure?.kind, 'deadline');
  assert.equal(end.circles.a.failure?.retryable, false);
  assert.equal(reduce(end, { type: 'retry', circleId: 'a', freshRequestId: 'y' }).state, end);
  // the deadline can also be hit at commit time
  const c = run(createSubmission([dest('a')], null), send('a'), { commit: () => ({ ok: false, kind: 'server', code: 'window_closed' }) });
  assert.equal(c.state.circles.a.failure?.kind, 'deadline');
  assert.ok(canReleaseFiles(c.state)); // final failure: nothing left to retry
});

test('membership removed during upload: commit says not_authorized, final, other circles unaffected', () => {
  const { state } = run(createSubmission([dest('a'), dest('b')], null), send('a', 'b'), { commit: (e) => (e.circleId === 'a' ? { ok: false, kind: 'server', code: 'not_authorized' } : { ok: true, status: 'ready' }) });
  assert.equal(state.circles.a.failure?.kind, 'not_member');
  assert.equal(state.circles.a.failure?.retryable, false);
  assert.equal(state.circles.b.phase, 'done');
});

test('capture-time rejections are final and point to the camera', () => {
  for (const code of ['capture_time_missing', 'capture_time_invalid', 'capture_time_ambiguous', 'capture_outside_window', 'capture_in_future']) {
    const { state } = run(createSubmission([dest('a')], null), send('a'), { begin: () => ({ ok: false, kind: 'server', code }) });
    const f = state.circles.a.failure;
    assert.ok(f && !f.retryable && f.offerCamera && /camera/.test(f.message), code);
  }
});

test('expired pending, idempotency conflict and not_pending restart with a new request id on retry', () => {
  for (const code of ['pending_expired', 'idempotency_conflict']) {
    const { state } = run(createSubmission([dest('a')], null), send('a'), { commit: () => ({ ok: false, kind: 'server', code }) });
    assert.equal(state.circles.a.phase, 'failed');
    const r = reduce(state, { type: 'retry', circleId: 'a', freshRequestId: 'NEW' });
    assert.equal(r.state.circles.a.requestId, 'NEW', code);
    assert.deepEqual(r.state.circles.a.uploaded, { display: false, thumb: false });
    assert.equal(r.effects[0].type, 'begin');
  }
});

test('begin returning an expired pending row restarts; begin returning ready is done', () => {
  const exp = run(createSubmission([dest('a')], null), send('a'), { begin: (e) => ({ ok: true, post: post(e.circleId, 'expired') }) });
  assert.equal(exp.state.circles.a.failure?.restart, true);
  const ready = run(createSubmission([dest('a')], null), send('a'), { begin: (e) => ({ ok: true, post: post(e.circleId, 'ready') }) });
  assert.equal(ready.state.circles.a.phase, 'done');
  assert.deepEqual(types(ready.log), ['begin']);
});

test('objects_missing re-uploads both variants; rate limits are retryable with the same id', () => {
  const m = run(createSubmission([dest('a')], null), send('a'), { commit: () => ({ ok: false, kind: 'server', code: 'objects_missing' }) });
  const r = reduce(m.state, { type: 'retry', circleId: 'a', freshRequestId: 'x' });
  assert.equal(r.effects[0].type === 'upload' && r.effects[0].variant, 'display');
  const rl = run(createSubmission([dest('a')], null), send('a'), { begin: () => ({ ok: false, kind: 'server', code: 'rate_limited' }) });
  const rr = reduce(rl.state, { type: 'retry', circleId: 'a', freshRequestId: 'x' });
  assert.deepEqual(rr.effects, [{ type: 'begin', circleId: 'a', requestId: 'req-a', replacePostId: null, expected: null }]);
});

test('abandon is final, ignores later responses, and does not touch other circles', () => {
  let s = createSubmission([dest('a'), dest('b')], null);
  s = reduce(s, { type: 'send', circleId: 'a' }).state;
  s = reduce(s, { type: 'abandon', circleId: 'a' }).state;
  assert.equal(s.circles.a.failure?.kind, 'abandoned');
  assert.equal(reduce(s, { type: 'begin_result', circleId: 'a', requestId: 'req-a', result: { ok: true, post: post('a') } }).state, s);
  assert.equal(s.circles.b.phase, 'idle');
  assert.equal(reduce(s, { type: 'retry', circleId: 'a', freshRequestId: 'x' }).state, s);
});

test('canReleaseFiles: false while a retryable failure or work remains', () => {
  const retryable = run(createSubmission([dest('a')], null), send('a'), { upload: () => ({ kind: 'network' }) });
  assert.equal(canReleaseFiles(retryable.state), false);
  assert.equal(canReleaseFiles(createSubmission([dest('a')], null)), false);
  assert.equal(canReleaseFiles(run(createSubmission([dest('a')], null), send('a'), {}).state), true);
});

test('every server error code has a message, a kind, and a defined retry rule', () => {
  assert.ok(SERVER_ERROR_CODES.length >= 25);
  for (const code of SERVER_ERROR_CODES) {
    const info = SERVER_ERROR_TABLE[code];
    assert.ok(info.message.length > 10, code);
    assert.ok(!/[_]/.test(info.message), `${code} message must not expose the code`);
    assert.equal(typeof info.retryable, 'boolean');
    if ('offerCamera' in info) assert.equal(info.retryable, false);
  }
  assert.equal(infoForCode('totally_new_code').retryable, true);
  assert.ok(infoForCode('totally_new_code').message.length > 10);
});

test('every code raised by the capture-eligibility and strict-sections migrations is in the table', () => {
  for (const file of ['20261203120000_capture_eligibility.sql', '20261204090000_strict_sections.sql']) {
    const sql = readFileSync(new URL(`../supabase/migrations/${file}`, import.meta.url), 'utf8');
    const raised = new Set([...sql.matchAll(/raise exception '([a-z_]+)'/g)].map((m) => m[1]));
    assert.ok(raised.size > 10, file);
    for (const code of raised) assert.ok((SERVER_ERROR_CODES as string[]).includes(code), `missing ${code} (${file})`);
  }
  for (const code of ['no_open_section', 'section_already_used', 'section_in_progress', 'capture_outside_section', 'section_closed', 'section_attempts_exhausted']) {
    assert.ok((SERVER_ERROR_CODES as string[]).includes(code), code);
  }
});

test('L6: a removed or deleted post is final and is never restarted under a new request id', () => {
  for (const status of ['deleted', 'removed']) {
    let lost = 0;
    const r = run(createSubmission([dest('a')], null), send('a'), { commit: () => (lost++ === 0 ? { ok: false, kind: 'ambiguous' } : { ok: true, status: 'ready' }), reconcile: () => ({ ok: true, row: { postId: 'p', status, expiresAtMs: null } }) });
    assert.equal(r.log.filter((e) => e.type === 'begin').length, 1, status);
    assert.equal(r.state.circles.a.phase, 'failed');
    assert.equal(r.state.circles.a.failure?.kind, 'removed');
    assert.equal(r.state.circles.a.requestId, 'req-a');
    assert.equal(reduce(r.state, { type: 'retry', circleId: 'a', freshRequestId: 'x' }).state, r.state);
    const b = run(createSubmission([dest('a')], null), send('a'), { begin: (e) => ({ ok: true, post: post(e.circleId, status) }) });
    assert.equal(b.state.circles.a.failure?.kind, 'removed');
  }
  const np = run(createSubmission([dest('a')], null), send('a'), { commit: () => ({ ok: false, kind: 'server', code: 'not_pending' }) });
  assert.equal(np.state.circles.a.failure?.retryable, false);
  assert.equal(reduce(np.state, { type: 'retry', circleId: 'a', freshRequestId: 'x' }).state, np.state);
});

test('M1: files are kept while replacement is offered; files_released is a final start-over, not a network failure', () => {
  const full = run(createSubmission([dest('a', 'A', { canReplace: true })], null), send('a'), { begin: () => ({ ok: false, kind: 'server', code: 'daily_limit_reached' }) });
  assert.equal(full.state.circles.a.failure?.offerReplace, true);
  assert.equal(canReleaseFiles(full.state), false);
  const released = reduce(full.state, { type: 'files_released', circleId: 'a' }).state;
  assert.equal(released.circles.a.failure?.kind, 'start_over');
  assert.equal(released.circles.a.failure?.retryable, false);
  assert.equal(reduce(released, { type: 'retry', circleId: 'a', freshRequestId: 'x' }).state, released);
  assert.equal(reduce(released, { type: 'choose_replace', circleId: 'a', replacePostId: 'p', freshRequestId: 'x' }).state, released);
  assert.equal(canReleaseFiles(released), true);
});

test('give_up records an unconfirmed outcome and the summary never says nothing was sent', () => {
  let s = createSubmission([dest('a', 'Family'), dest('b', 'Friends')], null);
  s = run(s, send('a'), {}).state;
  s = reduce(s, { type: 'give_up', circleId: 'b' }).state;
  assert.equal(s.circles.b.failure?.code, 'may_have_sent');
  const sum = summarize(s);
  assert.deepEqual(sum.unconfirmed, ['Friends']);
  assert.match(sum.text, /may still have been sent, check My photos/);
  assert.ok(!/Nothing was shared/.test(sum.text));
});

test('strict sections: final codes are not retryable; section_in_progress reconciles first', () => {
  for (const code of ['no_open_section', 'section_closed', 'section_attempts_exhausted', 'capture_outside_section', 'section_already_used']) {
    const { state } = run(createSubmission([dest('a')], null), send('a'), { begin: () => ({ ok: false, kind: 'server', code }) });
    assert.equal(state.circles.a.failure?.retryable, false, code);
    assert.equal(reduce(state, { type: 'retry', circleId: 'a', freshRequestId: 'x' }).state, state);
  }
  const { state } = run(createSubmission([dest('a')], null), send('a'), { begin: () => ({ ok: false, kind: 'server', code: 'section_in_progress' }) });
  assert.equal(state.circles.a.failure?.retryable, true);
  const r = reduce(state, { type: 'retry', circleId: 'a', freshRequestId: 'x' });
  assert.deepEqual(r.effects, [{ type: 'reconcile', circleId: 'a', requestId: 'req-a' }]); // asks the server before anything else
});

test('strict sections: replace is offered for section_already_used only when the server allows it; not for other codes', () => {
  const used = (canReplace: boolean) => run(createSubmission([dest('a', 'A', { canReplace })], null), send('a'), { begin: () => ({ ok: false, kind: 'server', code: 'section_already_used' }) }).state;
  assert.equal(used(true).circles.a.failure?.offerReplace, true);
  assert.equal(used(false).circles.a.failure?.offerReplace, false);
  const closed = run(createSubmission([dest('a', 'A', { canReplace: true })], null), send('a'), { begin: () => ({ ok: false, kind: 'server', code: 'section_closed' }) }).state;
  assert.equal(closed.circles.a.failure?.offerReplace, false);
});

test('a pending post that outlived its section: the server is asked, then it decides at commit (never a client verdict, never success)', () => {
  let n = 0;
  const r = run(createSubmission([dest('a')], null), send('a'), {
    commit: () => (n++ === 0 ? { ok: false, kind: 'ambiguous' } : { ok: false, kind: 'server', code: 'section_closed' }),
    reconcile: () => ({ ok: true, row: { postId: 'p', status: 'pending', expiresAtMs: 900, sectionEndsAtMs: 900 } }),
  });
  assert.deepEqual(types(r.log).slice(-3), ['commit', 'reconcile', 'commit']);
  assert.equal(r.state.circles.a.failure?.code, 'section_closed');
  assert.equal(r.state.circles.a.failure?.retryable, false);
});

test('section_changed is final for the attempt: never success, no restart into another section', () => {
  const { state, log } = run(createSubmission([dest('a', 'A', { expected: { section: 2, date: '2026-12-01' } })], null), send('a'), { begin: () => ({ ok: false, kind: 'server', code: 'section_changed' }) });
  assert.equal(state.circles.a.phase, 'failed');
  assert.equal(state.circles.a.failure?.retryable, false);
  assert.equal(state.circles.a.failure?.offerReplace, false);
  assert.equal(state.circles.a.failure?.message, SECTION_ENDED_MESSAGE);
  assert.equal(log.length, 1);
  assert.equal(reduce(state, { type: 'retry', circleId: 'a', freshRequestId: 'x' }).state, state);
  assert.equal(summarize(state).outcome, 'none');
  for (const code of ['no_open_section', 'no_open_window']) assert.match(infoForCode(code).message, /not (shared|be added)/, code);
  for (const code of ['section_closed', 'section_changed']) assert.equal(infoForCode(code).message, SECTION_ENDED_MESSAGE, code);
});

test('original request retried after the boundary with no server row: section_changed, failed, not sent', () => {
  const expected = { section: 2, date: '2026-12-01' };
  let n = 0;
  const { state, log } = run(createSubmission([dest('a', 'A', { expected })], null), send('a'), {
    begin: () => (n++ === 0 ? { ok: false, kind: 'ambiguous' } : { ok: false, kind: 'server', code: 'section_changed' }),
    reconcile: () => ({ ok: true, row: null }), // the first attempt never landed
  });
  const begins = log.filter((e) => e.type === 'begin');
  assert.equal(begins.length, 2);
  for (const b of begins) assert.deepEqual(b.type === 'begin' && b.expected, expected); // never recomputed
  assert.equal(state.circles.a.failure?.code, 'section_changed');
  assert.equal(summarize(state).sent.length, 0);
});

test('a slow first attempt that arrives after the boundary fails; a retry of the same id resends the same expectation', () => {
  const expected = { section: 4, date: '2026-12-01' };
  const late = run(createSubmission([dest('a', 'A', { expected })], null), send('a'), { begin: () => ({ ok: false, kind: 'server', code: 'section_changed' }) });
  assert.equal(late.state.circles.a.phase, 'failed');
  const rl = run(createSubmission([dest('a', 'A', { expected })], null), send('a'), { begin: () => ({ ok: false, kind: 'server', code: 'rate_limited' }) });
  const r = reduce(rl.state, { type: 'retry', circleId: 'a', freshRequestId: 'unused' });
  assert.deepEqual(r.effects, [{ type: 'begin', circleId: 'a', requestId: 'req-a', replacePostId: null, expected }]);
});

test('restarts and replacements keep the original expectation, so the server refuses another moment', () => {
  const expected = { section: 2, date: '2026-12-01' };
  const exp = run(createSubmission([dest('a', 'A', { expected })], null), send('a'), { commit: () => ({ ok: false, kind: 'server', code: 'pending_expired' }) });
  const again = reduce(exp.state, { type: 'retry', circleId: 'a', freshRequestId: 'NEW' });
  assert.deepEqual(again.effects, [{ type: 'begin', circleId: 'a', requestId: 'NEW', replacePostId: null, expected }]);
  const used = run(createSubmission([dest('a', 'A', { expected, canReplace: true })], null), send('a'), { begin: () => ({ ok: false, kind: 'server', code: 'section_already_used' }) });
  const rep = reduce(used.state, { type: 'choose_replace', circleId: 'a', replacePostId: 'p', freshRequestId: 'R' });
  assert.deepEqual(rep.effects, [{ type: 'begin', circleId: 'a', requestId: 'R', replacePostId: 'p', expected }]);
  // legacy circles send nothing
  const legacy = reduce(createSubmission([dest('a')], null), { type: 'send', circleId: 'a' });
  assert.equal(legacy.effects[0].type === 'begin' && legacy.effects[0].expected, null);
});

test('a begin that keeps getting lost never loops and never makes a new id: one automatic repeat, then a user retry with the same id', () => {
  const stuck = run(createSubmission([dest('a')], null), send('a'), { begin: () => ({ ok: false, kind: 'ambiguous' }), reconcile: () => ({ ok: true, row: null }) });
  assert.equal(stuck.log.filter((e) => e.type === 'begin').length, 2);
  assert.ok(stuck.log.every((e) => e.requestId === 'req-a'));
  assert.equal(stuck.state.circles.a.phase, 'failed');
  assert.equal(stuck.state.circles.a.failure?.retryable, true);
  const again = reduce(stuck.state, { type: 'retry', circleId: 'a', freshRequestId: 'x' });
  assert.deepEqual(again.effects.map((e) => ('requestId' in e ? e.requestId : '')), ['req-a']);
});

test('using up the section tries is a final, honest failure: not retryable, no restart, no "moment ended" wording', () => {
  const r = run(createSubmission([dest('a')], null), send('a'), { begin: () => ({ ok: false, kind: 'server', code: 'section_attempts_exhausted' }) });
  const f = r.state.circles.a.failure;
  assert.equal(f?.kind, 'limit');
  assert.equal(f?.retryable, false);
  assert.equal(f?.restart, false);
  assert.match(f?.message ?? '', /used all the tries for this moment, including photos you removed or replaced/);
  assert.deepEqual(r.log.map((e) => e.type), ['begin']);
});

test('a server that keeps answering ambiguously while the row stays pending cannot loop forever (review M1)', () => {
  let commits = 0;
  const { state } = run(createSubmission([dest('a')], null), send('a'), {
    commit: () => { commits++; return { ok: false, kind: 'ambiguous' }; },
    reconcile: () => ({ ok: true, row: { postId: 'p', status: 'pending', expiresAtMs: null, sectionEndsAtMs: null } }),
  });
  assert.equal(state.circles.a.phase, 'failed');
  assert.equal(state.circles.a.failure?.kind, 'unknown_outcome');
  assert.ok(commits <= 5, `commits ${commits}`);
});

test('a user retry after a re-begun outcome starts a fresh bounded series (review L8)', () => {
  const failedState = run(createSubmission([dest('a')], null), send('a'), { begin: () => ({ ok: false, kind: 'ambiguous' }), reconcile: () => ({ ok: true, row: null }) }).state;
  assert.equal(failedState.circles.a.phase, 'failed');
  const r = reduce(failedState, { type: 'retry', circleId: 'a', freshRequestId: 'x' });
  assert.equal(r.state.circles.a.rebegun, false);
  assert.equal(r.state.circles.a.resumes, 0);
});

test('after an ambiguous commit a refused status check is never reported as "nothing was shared" (review C5)', () => {
  const { state } = run(createSubmission([dest('a')], null), send('a'), {
    commit: () => ({ ok: false, kind: 'ambiguous' }),
    reconcile: () => ({ ok: false, kind: 'server', code: 'rate_limited' }),
  });
  assert.equal(state.circles.a.phase, 'failed');
  assert.equal(state.circles.a.failure?.kind, 'unknown_outcome');
  assert.equal(summarize(state).outcome, 'partial');
  assert.doesNotMatch(summarize(state).text, /Nothing was shared/);
});

test('fresh-id restarts after dead requests are bounded (review A5)', () => {
  let begins = 0;
  const { state } = run(createSubmission([dest('a')], null), send('a'), {
    begin: () => { begins++; return { ok: true, post: post('a') }; },
    commit: () => ({ ok: false, kind: 'ambiguous' }),
    reconcile: () => ({ ok: true, row: { postId: 'post-a', status: 'expired', expiresAtMs: 1 } }),
  });
  assert.equal(state.circles.a.phase, 'failed');
  assert.equal(state.circles.a.failure?.kind, 'unknown_outcome');
  assert.ok(begins <= 3, `begins ${begins}`);
});

test('a resumed commit that finds the first one landed ends as sent, never "no longer waiting" (review A5)', () => {
  let commits = 0, checks = 0;
  const { state } = run(createSubmission([dest('a')], null), send('a'), {
    commit: () => (++commits === 1 ? { ok: false, kind: 'ambiguous' } : { ok: false, kind: 'server', code: 'not_pending' }),
    reconcile: () => (++checks === 1 ? { ok: true, row: { postId: 'post-a', status: 'pending', expiresAtMs: null, sectionEndsAtMs: null } } : { ok: true, row: { postId: 'post-a', status: 'ready', expiresAtMs: null } }),
  });
  assert.equal(state.circles.a.phase, 'done');
});
