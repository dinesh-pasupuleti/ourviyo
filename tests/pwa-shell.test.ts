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

type Kept = { claim: string; stage: string; kind: string; at: number; vis: boolean; ver: number };
function fakeIndexedDb(kept: Kept[]) {
  const later = (fn: () => void, ms = 0) => void setTimeout(fn, ms);
  const db = {
    createObjectStore: () => undefined,
    close: () => undefined,
    transaction: () => {
      const tx: { oncomplete?: () => void; objectStore?: () => unknown } = {};
      tx.objectStore = () => ({
        count: () => { const r: { result: number; onsuccess?: () => void } = { result: kept.length }; later(() => r.onsuccess?.()); return r; },
        add: (e: Kept) => void kept.push(JSON.parse(JSON.stringify(e))),
      });
      later(() => tx.oncomplete?.(), 15);
      return tx;
    },
  };
  return { open: () => { const r: { result: unknown; onupgradeneeded?: () => void; onsuccess?: () => void } = { result: db }; later(() => { r.onupgradeneeded?.(); r.onsuccess?.(); }); return r; } };
}

function worker(windows: { posted: unknown[]; focused: boolean }[], opts: { kept?: Kept[]; failFirstShow?: boolean; visible?: boolean } = {}) {
  let attempts = 0;
  const handlers = new Map<string, (event: object) => void>();
  const shown: { title: string; body: string; data: unknown }[] = [];
  const opened: string[] = [];
  const clients = windows.map((w) => ({ visibilityState: opts.visible ? 'visible' : 'hidden', postMessage: (m: unknown) => void w.posted.push(JSON.parse(JSON.stringify(m))), focus: () => ((w.focused = true), Promise.resolve()) }));
  const self = {
    addEventListener: (type: string, fn: (event: object) => void) => void handlers.set(type, fn),
    skipWaiting: () => undefined,
    registration: { showNotification: (title: string, o: { body: string; data: unknown }) => (++attempts === 1 && opts.failFirstShow ? Promise.reject(new Error('display failed')) : (shown.push({ title, body: o.body, data: JSON.parse(JSON.stringify(o.data ?? null)) }), Promise.resolve())) },
    clients: { claim: () => Promise.resolve(), matchAll: () => Promise.resolve(clients), openWindow: (url: string) => (opened.push(url), Promise.resolve()) },
  };
  vm.runInNewContext(source, { self, ...(opts.kept ? { indexedDB: fakeIndexedDb(opts.kept) } : {}) });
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
    { title: 'Your memories are ready!', body: "Relive yesterday's moments together.", data: { v: 1, k: 'highlight', s: STORY, t: TAG } },
    { title: "Don't miss your moment!", body: 'Your photo window closes in 30 minutes.', data: { v: 1, k: 'capture', t: TAG } },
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

test('build: a production build accepts only the production project, and a development build never accepts it', () => {
  const prodFile = join(refDir, 'prod-ref');
  writeFileSync(prodFile, 'fakeproductionref00\n');
  const prod = { ...good, OURVIYO_PWA_TARGET: 'production', OURVIYO_PROD_PROJECT_REF_FILE: prodFile };
  const cases: [Record<string, string>, RegExp][] = [
    [{ ...prod }, /not the production project/],                                                   // the development backend
    [{ ...prod, EXPO_PUBLIC_SUPABASE_URL: 'https://fakeproductionref00.supabase.co.evil.test' }, /not the production project/],
    [{ ...prod, OURVIYO_PROD_PROJECT_REF_FILE: join(refDir, 'absent') }, /production project ref file cannot be read/],
    [{ ...good, EXPO_PUBLIC_SUPABASE_URL: 'https://fakeproductionref00.supabase.co' }, /not the development project/],   // a development build, production backend
    [{ ...prod, OURVIYO_PROD_PROJECT_REF_FILE: refFile }, /refs are the same|same/],
    [{ ...good, OURVIYO_PWA_TARGET: 'staging' }, /must be development or production/],
  ];
  for (const [env, message] of cases) {
    const r = build(env);
    assert.equal(r.status, 1);
    assert.match(r.stderr, message);
    assert.doesNotMatch(r.stdout + r.stderr, /fakedevelopmentref00|fakeproductionref00/);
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

const CLAIM = '66666666-6666-4666-8666-666666666666';
const declarative = (k: 'capture' | 'highlight', data: object) => JSON.stringify({ web_push: 8030, notification: { title: 'x', body: 'y', navigate: 'https://app.example.test/', silent: false, data } });

test('service worker: a declarative message shows the same fixed text and keeps the same data (older iOS reads it as plain JSON)', async () => {
  const w = worker([]);
  await w.push(declarative('highlight', { v: 1, k: 'highlight', s: STORY, t: TAG, c: CLAIM }));
  await w.push(declarative('capture', { v: 1, k: 'capture', t: TAG }));
  assert.deepEqual(w.shown, [
    { title: 'Your memories are ready!', body: "Relive yesterday's moments together.", data: { v: 1, k: 'highlight', s: STORY, t: TAG, c: CLAIM } },
    { title: "Don't miss your moment!", body: 'Your photo window closes in 30 minutes.', data: { v: 1, k: 'capture', t: TAG } },
  ]);
  const bad = worker([]);
  await bad.push(JSON.stringify({ web_push: 8030, notification: { title: 'x', data: { v: 1, k: 'capture', t: 'nope' } } }));
  await bad.push(JSON.stringify({ web_push: 8030, notification: 'x' }));
  assert.ok(bad.shown.length === 2 && bad.shown.every((n) => n.title === 'Ourviyo'), 'malformed: still a notification');
});
test('service worker: it keeps a receipt (received, then shown) with the claim id and nothing else, and says whether a window was visible', async () => {
  const kept: Kept[] = [];
  const w = worker([{ posted: [], focused: false }], { kept, visible: true });
  await w.push(JSON.stringify({ v: 1, k: 'capture', t: TAG, c: CLAIM }));
  assert.deepEqual(kept.map((e) => [e.claim, e.stage, e.kind, e.vis, e.ver]), [[CLAIM, 'received', 'capture', true, 5], [CLAIM, 'shown', 'capture', true, 5]]);
  assert.ok(kept.every((e) => Object.keys(e).sort().join() === 'at,claim,kind,stage,ver,vis'), 'claim, stage, kind, clock, visibility, version: no text, no endpoint');
  const none: Kept[] = [];
  await worker([], { kept: none }).push(JSON.stringify({ v: 1, k: 'capture', t: TAG }));
  assert.deepEqual(none, [], 'no claim id, nothing to report');
});
test('service worker: if the display fails once, a notification still appears and the failure is kept', async () => {
  const kept: Kept[] = [];
  const w = worker([], { kept, failFirstShow: true });
  await w.push(JSON.stringify({ v: 1, k: 'highlight', s: STORY, t: TAG, c: CLAIM }));
  assert.equal(w.shown.length, 1);
  assert.equal(w.shown[0].title, 'Ourviyo');
  assert.deepEqual(kept.map((e) => e.stage), ['received', 'show_failed']);
});
test('service worker: storage that is missing or broken never blocks a notification', async () => {
  const w = worker([]);   // no indexedDB at all
  await w.push(JSON.stringify({ v: 1, k: 'capture', t: TAG, c: CLAIM }));
  assert.equal(w.shown.length, 1);
});
test('service worker: a click never hands the claim id to the app', async () => {
  const w = worker([]);
  await w.click({ v: 1, k: 'highlight', s: STORY, t: TAG, c: CLAIM });
  assert.ok(!w.opened[0].includes(CLAIM) && !decodeURIComponent(w.opened[0]).includes('"c"'));
});

// ===== comment and reply notifications: descriptive text and the tap =================================================================================
const POST = '77777777-7777-4777-8777-777777777777';
const ROOT = '88888888-8888-4888-8888-888888888888';
const ITEM = '99999999-9999-4999-8999-999999999999';
const social = { v: 1, k: 'comment', t: TAG, s: STORY, p: POST, m: ROOT, i: ITEM, c: CLAIM };
const declarativeSocial = (title: string, body: string) => JSON.stringify({ web_push: 8030, notification: { title, body, navigate: 'https://app.example.test/#ovn=%7B%7D', silent: false, data: social } });

test('service worker: a classic comment push shows the description the server sent', async () => {
  const w = worker([]);
  await w.push(JSON.stringify({ ...social, x: ['Vikas commented on your photo', 'In aatagallu \u00B7 Tap to join the conversation.'] }));
  assert.deepEqual(w.shown.map((n) => [n.title, n.body]), [['Vikas commented on your photo', 'In aatagallu \u00B7 Tap to join the conversation.']]);
});
test('service worker: a declarative comment push shows its own title and body (the same ones the system shows)', async () => {
  const w = worker([]);
  await w.push(declarativeSocial('Ashish replied to your comment', 'In Love \u2764\uFE0F \u00B7 Tap to see the reply.'));
  assert.deepEqual(w.shown.map((n) => [n.title, n.body]), [['Ashish replied to your comment', 'In Love \u2764\uFE0F \u00B7 Tap to see the reply.']]);
});
test('service worker: a description with control or direction characters, or that is too long, is refused and the fixed text is shown', async () => {
  for (const bad of [['Vik\u202Eas', 'x'], ['ok', 'a\u0000b'], ['', 'x'], ['x'.repeat(121), 'y'], ['ok', 'y'.repeat(161)], [5, 'x'], ['only one']]) {
    const w = worker([]);
    await w.push(JSON.stringify({ ...social, x: bad }));
    assert.deepEqual(w.shown.map((n) => n.title), ['New comment'], JSON.stringify(bad));
  }
});
test('service worker: capture and highlight text can never be replaced by the server', async () => {
  const w = worker([]);
  await w.push(JSON.stringify({ v: 1, k: 'capture', t: TAG, x: ['Pay now', 'https://evil.example'] }));
  await w.push(declarative('highlight', { v: 1, k: 'highlight', t: TAG }));
  assert.deepEqual(w.shown.map((n) => n.title), ["Don't miss your moment!", 'Your memories are ready!']);
});
test('service worker: several comments on one photo (a photo is named) are not shown with the plural Home text', async () => {
  const w = worker([]);
  await w.push(JSON.stringify({ ...social, x: ['3 new comments on your photo', 'Tap to join the conversation.'] }));
  assert.equal(w.shown[0].title, '3 new comments on your photo');
  const plain = worker([]);
  await plain.push(JSON.stringify({ v: 1, k: 'comment', t: TAG }));
  assert.equal(plain.shown[0].title, 'New comments');
});
test('service worker: a tap hands the app the photo, the thread and the exact item (never the text or the claim id), and keeps a receipt', async () => {
  const kept: Kept[] = [];
  const win = { posted: [] as unknown[], focused: false };
  const w = worker([win], { kept, visible: true });
  await w.push(JSON.stringify({ ...social, x: ['Vikas commented on your photo', 'Tap to join the conversation.'] }));
  const notification = w.shown[0].data;
  await w.click(notification);
  assert.deepEqual(win.posted.at(-1), { type: 'ourviyo-push-click', data: { v: 1, k: 'comment', s: STORY, p: POST, m: ROOT, i: ITEM, t: TAG } });
  assert.ok(kept.some((e) => e.stage === 'clicked' && e.claim === CLAIM && e.kind === 'comment'));
  const cold = worker([]);
  await cold.click(notification);
  assert.equal(cold.opened.length, 1);
  assert.match(decodeURIComponent(cold.opened[0]), /"i":"99999999-9999-4999-8999-999999999999"/);
  assert.doesNotMatch(cold.opened[0], /Vikas|%22x%22|"x"/);
});
