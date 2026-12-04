import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createRunner, type RunnerApi, type RunnerDeps } from '../src/features/photos/submission-runner.ts';
import type { ProcessedPhoto } from '../src/features/photos/processing.ts';
import { createTempFiles } from '../src/features/photos/temp-files.ts';
import type { BeginResult, CommitResult, Destination, StateResult, SubmissionState, UploadResult } from '../src/features/photos/submission-machine.ts';
import { CACHE, fakeFs } from './photo-fixtures.ts';

const flush = () => new Promise<void>((r) => setImmediate(r));
const settle = async (n = 30) => {
  for (let i = 0; i < n; i++) await flush();
};
const dest = (id: string, extra: Partial<Destination> = {}): Destination => ({ circleId: id, circleName: id, requestId: `r-${id}`, replacePostId: null, canReplace: false, ...extra });

function photoWithFiles() {
  const fs = fakeFs();
  const t = createTempFiles(fs.api, () => 0);
  const group = t.group();
  const uri = `${CACHE}ImageManipulator/x.webp`;
  fs.files.set(uri, 0);
  group.add(uri, 'app');
  const photo: ProcessedPhoto = {
    display: { bytes: new Uint8Array([1, 2]), width: 810, height: 1440 },
    thumb: { bytes: new Uint8Array([3]), width: 203, height: 360 },
    dispose: () => void group.dispose(),
  };
  return { photo, fs };
}

function fakeApi(over: Partial<RunnerApi> = {}) {
  const calls: string[] = [];
  let live = 0;
  let maxLive = 0;
  const track = async <T,>(name: string, v: T, delay = true): Promise<T> => {
    calls.push(name);
    live++;
    maxLive = Math.max(maxLive, live);
    if (delay) await flush();
    live--;
    return v;
  };
  const api: RunnerApi = {
    begin: (a) => track(`begin:${a.circleId}:${a.requestId}`, { ok: true, post: { postId: `p-${a.circleId}`, status: 'pending', displayPath: `${a.circleId}/d`, thumbPath: `${a.circleId}/t`, expiresAtMs: null } } as BeginResult),
    upload: (path) => track(`upload:${path}`, { kind: 'uploaded' } as UploadResult),
    commit: (a) => track(`commit:${a.postId}`, { ok: true, status: 'ready' } as CommitResult),
    getState: (id) => track(`state:${id}`, { ok: true, row: null } as StateResult),
    ...over,
  };
  return { api, calls, maxLive: () => maxLive };
}
const mk = (api: RunnerApi, onChange: (s: SubmissionState) => void = () => undefined, ids = ['a', 'b', 'c', 'd', 'e']) => {
  const { photo, fs } = photoWithFiles();
  let n = 0;
  const deps: RunnerDeps = { api, newId: () => `fresh-${++n}`, now: () => 1000, onChange };
  const runner = createRunner(photo, { source: 'camera' }, ids.map((i) => dest(i)), 'cap', deps);
  return { runner, fs };
};

test('never more than two calls in flight; every circle ends done; files and bytes released', async () => {
  const f = fakeApi();
  const { runner, fs } = mk(f.api);
  runner.start();
  await settle();
  assert.ok(f.maxLive() <= 2, `max ${f.maxLive()}`);
  assert.ok(runner.state().order.every((id) => runner.state().circles[id].phase === 'done'));
  assert.equal([...fs.files.keys()].length, 0); // temp files deleted once everything is sent
});

test('success is only reported after the commit call returns ready', async () => {
  let release: (() => void) | null = null;
  const f = fakeApi({ commit: () => new Promise((res) => (release = () => res({ ok: true, status: 'ready' }))) });
  const { runner } = mk(f.api, undefined, ['a']);
  runner.start();
  await settle();
  assert.equal(runner.state().circles.a.phase, 'committing');
  release?.();
  await settle();
  assert.equal(runner.state().circles.a.phase, 'done');
});

test('lost commit response is reconciled before anything is retried; ready means done with no second commit', async () => {
  const seen: string[] = [];
  const f = fakeApi({ commit: async () => (seen.push('commit'), { ok: false, kind: 'ambiguous' }), getState: async () => (seen.push('state'), { ok: true, row: { postId: 'p-a', status: 'ready', expiresAtMs: null } }) });
  const { runner } = mk(f.api, undefined, ['a']);
  runner.start();
  await settle();
  assert.equal(runner.state().circles.a.phase, 'done');
  assert.deepEqual(seen, ['commit', 'state']); // reconciled once, never committed twice
});

test('lost commit then expired: a NEW request id is used for the fresh begin', async () => {
  const begins: string[] = [];
  let lost = 0;
  const f = fakeApi({
    begin: async (a) => (begins.push(a.requestId), { ok: true, post: { postId: 'p', status: 'pending', displayPath: 'd', thumbPath: 't', expiresAtMs: null } }),
    commit: async () => (lost++ === 0 ? { ok: false, kind: 'ambiguous' } : { ok: true, status: 'ready' }),
    getState: async () => ({ ok: true, row: { postId: 'p', status: 'expired', expiresAtMs: 1 } }),
  });
  const { runner } = mk(f.api, undefined, ['a']);
  runner.start();
  await settle();
  assert.deepEqual(begins, ['r-a', 'fresh-1']);
  assert.equal(runner.state().circles.a.phase, 'done');
});

test('independent circles: one failing does not stop the others, and retry reuses the request id', async () => {
  let failB = true;
  const f = fakeApi({ commit: async (a) => (a.postId === 'p-b' && failB ? { ok: false, kind: 'server', code: 'rate_limited' } : { ok: true, status: 'ready' }) });
  const { runner } = mk(f.api, undefined, ['a', 'b', 'c']);
  runner.start();
  await settle();
  const s = runner.state();
  assert.deepEqual([s.circles.a.phase, s.circles.b.phase, s.circles.c.phase], ['done', 'failed', 'done']);
  failB = false;
  runner.retry('b');
  await settle();
  assert.equal(runner.state().circles.b.phase, 'done');
  assert.equal(runner.state().circles.b.requestId, 'r-b');
});

test('pause stops new calls (background); resume continues', async () => {
  const f = fakeApi();
  const { runner } = mk(f.api, undefined, ['a']);
  runner.pause();
  runner.start();
  await settle();
  assert.equal(f.calls.length, 0);
  runner.resume();
  await settle();
  assert.equal(runner.state().circles.a.phase, 'done');
});

test('cancel abandons unfinished circles, ignores late results and deletes temp files', async () => {
  let release: (() => void) | null = null;
  const f = fakeApi({ begin: () => new Promise((res) => (release = () => res({ ok: true, post: { postId: 'p', status: 'pending', displayPath: 'd', thumbPath: 't', expiresAtMs: null } }))) });
  const { runner, fs } = mk(f.api, undefined, ['a', 'b']);
  runner.start();
  await settle(3);
  runner.cancel();
  assert.equal(fs.files.size, 0);
  release?.();
  await settle();
  const s = runner.state();
  assert.ok(['a', 'b'].every((id) => s.circles[id].phase === 'failed' && s.circles[id].failure?.kind === 'abandoned'));
  assert.ok(!f.calls.some((c) => c.startsWith('upload')));
});

test('a retryable failure keeps the files; abandoning it releases them', async () => {
  const f = fakeApi({ upload: async () => ({ kind: 'network' }) });
  const { runner, fs } = mk(f.api, undefined, ['a']);
  runner.start();
  await settle();
  assert.equal(runner.state().circles.a.phase, 'failed');
  assert.equal(fs.files.size, 1);
  runner.abandon('a');
  assert.equal(fs.files.size, 0);
});

test('the capture parameters given to the runner reach begin unchanged', async () => {
  const seen: unknown[] = [];
  const f = fakeApi({ begin: async (a) => (seen.push(a.capture), { ok: false, kind: 'server', code: 'window_closed' }) });
  const { runner } = mk(f.api, undefined, ['a']);
  runner.start();
  await settle();
  assert.deepEqual(seen, [{ source: 'camera' }]);
});

test('every begin (original and restart) carries the expectation captured at selection; the server refusal ends it', async () => {
  const { photo } = photoWithFiles();
  const begins: [string, unknown][] = [];
  const expected = { section: 2, date: '2026-12-01' };
  const f = fakeApi({
    begin: async (a) => {
      begins.push([a.requestId, a.expected]);
      return begins.length === 1 ? { ok: false, kind: 'ambiguous' } : { ok: false, kind: 'server', code: 'section_changed' };
    },
    getState: async () => ({ ok: true, row: null }),
  });
  let n = 0;
  const runner = createRunner(photo, { source: 'camera' }, [dest('a', { expected })], null, { api: f.api, newId: () => `fresh-${++n}`, now: () => 0, onChange: () => undefined });
  runner.start();
  await settle();
  assert.deepEqual(begins, [['r-a', expected], ['r-a', expected]]); // the lost begin is repeated with the same id and expectation
  assert.equal(runner.state().circles.a.phase, 'failed');
  assert.equal(runner.state().circles.a.failure?.code, 'section_changed');
});
