import { runInNewContext } from 'node:vm';
import { after } from 'node:test';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
// The service worker (run in a sandbox with a fake worker global) and the build script's refusal to build without its variables.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const source = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');
const STORY = '55555555-5555-4555-8555-555555555555';
const TAG = '0123456789abcdef';

function worker(windows: { posted: unknown[]; focused: boolean }[]) {
  const handlers = new Map<string, (event: object) => void>();
  const shown: { title: string; body: string; data: unknown }[] = [];
  const opened: string[] = [];
  const clients = windows.map((w) => ({ postMessage: (m: unknown) => void w.posted.push(JSON.parse(JSON.stringify(m))), focus: () => ((w.focused = true), Promise.resolve()) }));
  const self = {
    addEventListener: (type: string, fn: (event: object) => void) => void handlers.set(type, fn),
    skipWaiting: () => undefined,
    registration: { showNotification: (title: string, o: { body: string; data: unknown }) => (shown.push({ title, body: o.body, data: JSON.parse(JSON.stringify(o.data)) }), Promise.resolve()) },
    clients: { claim: () => Promise.resolve(), matchAll: () => Promise.resolve(clients), openWindow: (url: string) => (opened.push(url), Promise.resolve()) },
  };
  vm.runInNewContext(source, { self });
  const fire = async (type: string, event: object) => {
    let work: Promise<unknown> = Promise.resolve();
    handlers.get(type)?.({ ...event, waitUntil: (p: Promise<unknown>) => void (work = p) });
    await work;
  };
  return {
    handlers, shown, opened,
    push: (payload: string | null) => fire('push', { data: payload === null ? null : { json: (): unknown => JSON.parse(payload) } }),
    click: (data: unknown) => fire('notificationclick', { notification: { data, close: () => undefined } }),
  };
}

test('service worker: no fetch handler and no cache', () => {
  assert.equal(worker([]).handlers.has('fetch'), false);
  assert.doesNotMatch(source, /caches\.|cache\.put/);
});
test('service worker: fixed text per kind, whatever the payload says', async () => {
  const w = worker([]);
  await w.push(JSON.stringify({ v: 1, k: 'highlight', s: STORY, t: TAG, title: 'injected', body: 'injected', url: 'https://example.test' }));
  await w.push(JSON.stringify({ v: 1, k: 'capture', t: TAG }));
  assert.deepEqual(w.shown, [
    { title: 'Your highlights are ready', body: 'Open Ourviyo to watch.', data: { v: 1, k: 'highlight', s: STORY, t: TAG } },
    { title: 'Time for a moment', body: 'Your photo window is open.', data: { v: 1, k: 'capture', t: TAG } },
  ]);
});
test('service worker: every push shows a notification, also a malformed or empty one', async () => {
  const w = worker([]);
  for (const p of ['not json', null, JSON.stringify({ v: 2 }), JSON.stringify({ v: 1, k: 'highlight', s: '../x', t: TAG })]) await w.push(p);
  assert.equal(w.shown.length, 4);
  assert.ok(w.shown.every((n) => n.title === 'Ourviyo' && n.data === null));
});
test('service worker: a click hands the data to an open app window and focuses it', async () => {
  const win = { posted: [] as unknown[], focused: false };
  const w = worker([win]);
  await w.click({ v: 1, k: 'highlight', s: STORY, t: TAG });
  assert.deepEqual(win, { posted: [{ type: 'ourviyo-push-click', data: { v: 1, k: 'highlight', s: STORY, t: TAG } }], focused: true });
  assert.deepEqual(w.opened, []);
});
test('service worker: without a window the app is opened at Home with the data in the fragment, so the tag is checked before any routing', async () => {
  const w = worker([]);
  const data = { v: 1, k: 'highlight', s: STORY, t: TAG };
  await w.click(data);
  await w.click({ v: 1, k: 'highlight', s: '//evil.example', t: TAG });
  assert.deepEqual(w.opened, ['/#ovn=' + encodeURIComponent(JSON.stringify(data)), '/']);
});

const refDir = mkdtempSync(join(tmpdir(), 'ourviyo-pwa-test-'));
const refFile = join(refDir, 'project-ref');
writeFileSync(refFile, 'fakedevelopmentref00\n');
after(() => rmSync(refDir, { recursive: true, force: true }));
const build = (env: Record<string, string>) => spawnSync(process.execPath, [fileURLToPath(new URL('../scripts/pwa/build.mjs', import.meta.url))], { env, encoding: 'utf8' });
const good = {
  OURVIYO_DEV_PROJECT_REF_FILE: refFile,
  EXPO_PUBLIC_SUPABASE_URL: 'https://fakedevelopmentref00.supabase.co',
  EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_placeholder_for_tests',
  EXPO_PUBLIC_TURNSTILE_SITE_KEY: '1x00000000000000000000AA',
  EXPO_PUBLIC_VAPID_PUBLIC_KEY: Buffer.from([4, ...new Array<number>(64).fill(9)]).toString('base64url'),
};
for (const name of Object.keys(good).filter((key) => key.startsWith('EXPO_PUBLIC_'))) {
  test(`build: refuses without ${name}`, () => {
    const r = build({ ...good, [name]: '' });
    assert.equal(r.status, 1);
    assert.match(r.stderr, new RegExp(`missing ${name}`));
  });
}
test('build: refuses a secret key, a non-https backend and a malformed VAPID key, without printing the value', () => {
  for (const [name, value] of [['EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY', 'sb_secret_do_not_print'], ['EXPO_PUBLIC_SUPABASE_URL', 'http://do-not-print.test'], ['EXPO_PUBLIC_VAPID_PUBLIC_KEY', 'do_not_print']] as const) {
    const r = build({ ...good, [name]: value });
    assert.equal(r.status, 1);
    assert.doesNotMatch(r.stdout + r.stderr, /do.not.print/);
  }
});

test('build: refuses a backend that is not the development project, and a missing or empty ref file, without printing the ref', () => {
  const empty = join(refDir, 'empty');
  writeFileSync(empty, '');
  const cases: Record<string, string>[] = [
    { EXPO_PUBLIC_SUPABASE_URL: 'https://someotherproject0000.supabase.co' },
    { EXPO_PUBLIC_SUPABASE_URL: 'https://fakedevelopmentref00.supabase.co.evil.test' },
    { EXPO_PUBLIC_SUPABASE_URL: 'https://fakedevelopmentref00.example.test' },
    { EXPO_PUBLIC_SUPABASE_URL: 'https://fakedevelopmentref00.supabase.co:8443' },
    { OURVIYO_DEV_PROJECT_REF_FILE: join(refDir, 'absent') },
    { OURVIYO_DEV_PROJECT_REF_FILE: empty },
  ];
  for (const override of cases) {
    const r = build({ ...good, ...override });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /development project/);
    assert.doesNotMatch(r.stdout + r.stderr, /fakedevelopmentref00|someotherproject0000/);
  }
});

/** Runs public/start.js against a minimal window: the scripts it would load. */
function started(framed: boolean): string[] {
  const appended: string[] = [];
  const self = {};
  runInNewContext(readFileSync(new URL('../public/start.js', import.meta.url), 'utf8'), {
    window: { self, top: framed ? {} : self },
    document: {
      currentScript: { dataset: { app: '/_expo/a.js /_expo/b.js' } },
      createElement: () => ({ src: '', async: true }),
      body: { append: (el: { src: string }) => appended.push(el.src) },
    },
  });
  return appended;
}
test('frame guard: the app scripts are loaded in a top-level window and not at all inside a frame', () => {
  assert.deepEqual(started(false), ['/_expo/a.js', '/_expo/b.js']);
  assert.deepEqual(started(true), []);
});
