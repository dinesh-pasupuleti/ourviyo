import assert from 'node:assert/strict';
import { test } from 'node:test';

import { stripAddPhotoParams } from '../src/features/photos/external-link.ts';
import { createReplaceIntentStore } from '../src/features/photos/replace-intent.ts';
import { endPhotoSession } from '../src/features/photos/session-cleanup.ts';
import type { ProcessedPhoto } from '../src/features/photos/processing.ts';
import { createRunner, type RunnerApi, type RunnerDeps } from '../src/features/photos/submission-runner.ts';
import type { BeginResult, CommitResult, Destination, StateResult, SubmissionState, UploadResult } from '../src/features/photos/submission-machine.ts';
import { createTempFiles } from '../src/features/photos/temp-files.ts';
import { CACHE, fakeFs } from './photo-fixtures.ts';

const flush = () => new Promise<void>((r) => setImmediate(r));
const settle = async (n = 30) => {
  for (let i = 0; i < n; i++) await flush();
};
const dest = (id: string, extra: Partial<Destination> = {}): Destination => ({ circleId: id, circleName: id, requestId: `r-${id}`, replacePostId: null, canReplace: false, ...extra });
const pendingPost = (id: string) => ({ postId: `p-${id}`, status: 'pending', displayPath: `${id}/d`, thumbPath: `${id}/t`, expiresAtMs: null });

function harness(over: Partial<RunnerApi>, ids: string[], destExtra: Partial<Destination> = {}) {
  const fs = fakeFs();
  const group = createTempFiles(fs.api, () => 0).group();
  const uri = `${CACHE}ImageManipulator/x.webp`;
  fs.files.set(uri, 0);
  group.add(uri, 'app');
  const photo: ProcessedPhoto = { display: { bytes: new Uint8Array([1, 2]), width: 8, height: 8 }, thumb: { bytes: new Uint8Array([3]), width: 4, height: 4 }, dispose: () => void group.dispose() };
  const uploaded: number[] = [];
  const api: RunnerApi = {
    begin: async (a) => ({ ok: true, post: pendingPost(a.circleId) }) as BeginResult,
    upload: async (_p, bytes) => (uploaded.push(bytes.length), { kind: 'uploaded' } as UploadResult),
    commit: async () => ({ ok: true, status: 'ready' }) as CommitResult,
    getState: async () => ({ ok: true, row: null }) as StateResult,
    ...over,
  };
  const timers: { fn: () => void; ms: number; cancelled: boolean }[] = [];
  let n = 0;
  const changes: SubmissionState[] = [];
  const deps: RunnerDeps = {
    api, newId: () => `fresh-${++n}`, now: () => 1, onChange: (s) => changes.push(s),
    setTimer: (fn, ms) => { const t = { fn, ms, cancelled: false }; timers.push(t); return () => void (t.cancelled = true); },
  };
  const runner = createRunner(photo, { source: 'camera' }, ids.map((i) => dest(i, destExtra)), null, deps);
  return { runner, fs, uploaded, timers };
}

test('M1: limit failure -> offer replace -> replace succeeds using the HELD bytes (files not released early)', async () => {
  let first = true;
  const h = harness({ begin: async (a) => (first ? ((first = false), { ok: false, kind: 'server', code: 'daily_limit_reached' } as BeginResult) : { ok: true, post: pendingPost(a.circleId) }) }, ['a'], { canReplace: true });
  h.runner.start();
  await settle();
  assert.equal(h.runner.state().circles.a.failure?.offerReplace, true);
  assert.equal(h.fs.files.size, 1); // still on disk
  h.runner.chooseReplace('a', 'old-post');
  await settle();
  assert.equal(h.runner.state().circles.a.phase, 'done');
  assert.deepEqual(h.uploaded, [2, 1]); // real bytes uploaded
  assert.equal(h.fs.files.size, 0); // released after success
});

test('M1: once released after success, retry or replace changes nothing and calls nothing', async () => {
  const h = harness({}, ['a']);
  h.runner.start();
  await settle();
  assert.equal(h.runner.state().circles.a.phase, 'done');
  const before = h.uploaded.length;
  h.runner.retry('a');
  h.runner.chooseReplace('a', 'p');
  await settle();
  assert.equal(h.runner.state().circles.a.phase, 'done'); // a confirmed send is never undone by a late tap
  assert.equal(h.uploaded.length, before);
});

test('M2: leaving while a commit is in flight keeps confirming it; a late success is recorded as sent', async () => {
  const releases: (() => void)[] = [];
  const h = harness({ commit: () => new Promise((res) => releases.push(() => res({ ok: true, status: 'ready' }))) }, ['a', 'b']);
  h.runner.start();
  await settle();
  h.runner.cancel(); // leave
  assert.equal(h.timers.length, 1);
  assert.equal(h.timers[0].ms, 20_000);
  assert.notEqual(h.runner.state().circles.a.phase, 'failed'); // not discarded
  releases.forEach((r) => r());
  await settle();
  const s = h.runner.state();
  assert.ok(Object.values(s.circles).every((c) => c.phase === 'done'));
  assert.equal(h.fs.files.size, 0);
  assert.ok(h.timers[0].cancelled);
});

test('M2: ambiguous commit after leaving is reconciled in the background (bounded) and a ready answer means done', async () => {
  const seen: string[] = [];
  const h = harness({ commit: async () => (seen.push('commit'), { ok: false, kind: 'ambiguous' }), getState: async () => (seen.push('state'), { ok: true, row: { postId: 'p-a', status: 'ready', expiresAtMs: null } }) }, ['a']);
  h.runner.start();
  h.runner.pause();
  await flush();
  h.runner.resume();
  await flush();
  h.runner.cancel();
  await settle();
  assert.equal(h.runner.state().circles.a.phase, 'done');
  assert.ok(seen.includes('state') || seen.includes('commit'));
});

test('M2: if the drain time runs out the circle is recorded as possibly sent, never as not sent', async () => {
  const h = harness({ commit: () => new Promise(() => undefined) }, ['a']);
  h.runner.start();
  await settle();
  h.runner.cancel();
  assert.equal(h.fs.files.size, 1); // still draining
  h.timers[0].fn(); // 20 s elapsed
  const c = h.runner.state().circles.a;
  assert.equal(c.phase, 'failed');
  assert.equal(c.failure?.code, 'may_have_sent');
  assert.match(c.failure?.message ?? '', /check My photos/);
  assert.equal(h.fs.files.size, 0);
});

test('M2: sign-out cancels at once, marks an in-flight commit unconfirmed and starts no background work', async () => {
  const h = harness({ commit: () => new Promise(() => undefined) }, ['a', 'b']);
  h.runner.start();
  await settle();
  h.runner.cancel('now');
  assert.equal(h.timers.length, 0);
  const s = h.runner.state();
  assert.ok(Object.values(s.circles).every((c) => c.phase === 'failed'));
  assert.ok(Object.values(s.circles).some((c) => c.failure?.code === 'may_have_sent'));
  assert.equal(h.fs.files.size, 0);
});

test('M2: circles with no call in flight are abandoned when leaving', async () => {
  const h = harness({ begin: () => new Promise(() => undefined) }, ['a']);
  h.runner.start();
  await settle(3);
  h.runner.cancel();
  assert.equal(h.runner.state().circles.a.failure?.kind, 'abandoned');
  assert.equal(h.timers.length, 0);
});

test('L5: replacement intent is one-time, in memory and expires; deep links cannot carry it', () => {
  let now = 0;
  const s = createReplaceIntentStore(() => now, 60_000);
  assert.equal(s.take(), null);
  s.set({ circleId: 'c', postId: 'p' });
  assert.deepEqual(s.take(), { circleId: 'c', postId: 'p' });
  assert.equal(s.take(), null);
  s.set({ circleId: 'c', postId: 'p' });
  now = 60_001;
  assert.equal(s.take(), null);
  s.set({ circleId: 'c', postId: 'p' });
  s.clear();
  assert.equal(s.take(), null);
  for (const [i, o] of [['add-photo?circleId=a&replacePostId=b', 'add-photo'], ['/add-photo?x=1#f', '/add-photo'], ['ourviyo://add-photo?replacePostId=b', 'ourviyo://add-photo'], ['/circles/join?code=1', '/circles/join?code=1'], ['/my-photos?replacePostId=b', '/my-photos?replacePostId=b']]) {
    assert.equal(stripAddPhotoParams(i), o);
  }
});

test('session end: every cleanup step runs even if one throws, and the send is cancelled', () => {
  const calls: string[] = [];
  endPhotoSession({
    cancelSend: () => calls.push('cancel'),
    clearUrls: () => { calls.push('urls'); throw new Error('x'); },
    clearImageMemory: () => calls.push('image'),
    clearTempFiles: () => calls.push('temp'),
    clearReplaceIntent: () => calls.push('intent'),
  });
  assert.deepEqual(calls, ['cancel', 'urls', 'image', 'temp', 'intent']);
});
