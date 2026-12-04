import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { classifyOrigin, countLog, describeConflicts, originProbe, parseLogEntries, runAllCleanupSteps, scopePred, settleExpectation, sumLog } from '../scripts/lib/storage-verify.mjs';

const U1 = '11111111-1111-4111-8111-111111111111';
const U2 = '22222222-2222-4222-8222-222222222222';
const U3 = '33333333-3333-4333-8333-333333333333';
const PATH = `${U1}/2026-12-02/${U2}/${U3}/display.webp`;

// ---------- scopePred ----------
test('scopePred builds each form', () => {
  assert.equal(scopePred('o.name', { circles: [U1] }), `(split_part(o.name, '/', 1) = any(array['${U1}']::text[]))`);
  assert.equal(scopePred('name', { paths: [PATH] }), `(name = any(array['${PATH}']::text[]))`);
  assert.equal(scopePred('q.path', { users: [U2] }), `(split_part(q.path, '/', 3) = any(array['${U2}']::text[]))`);
  const all = scopePred('path', { circles: [U1], paths: [PATH], users: [U2, U3] });
  assert.match(all, /split_part\(path, '\/', 1\) = any\(array\['1/);
  assert.match(all, / or path = any\(array\['/);
  assert.match(all, / or split_part\(path, '\/', 3\) = any\(array\['2.*','3/);
});
test('scopePred throws on an empty scope (a vacuous predicate must never pass)', () => {
  assert.throws(() => scopePred('name', {}), /empty scope/);
  assert.throws(() => scopePred('name', { circles: [], paths: [], users: [] }), /empty scope/);
  assert.throws(() => scopePred('name', undefined as never), /empty scope/);
});
test('scopePred refuses injection attempts and malformed elements', () => {
  for (const bad of [`${U1}'); drop table x; --`, `' or '1'='1`, `${U1}' or true or '`, '', 'not-a-uuid', `${U1}\n`, 'AAAAAAAA-1111-4111-8111-111111111111']) {
    assert.throws(() => scopePred('name', { circles: [bad] }), /invalid circles element/, bad);
    assert.throws(() => scopePred('name', { users: [bad] }), /invalid users element/, bad);
  }
  for (const bad of [`${PATH}' or true --`, `${U1}/x/${U2}/${U3}/display.webp`, `${PATH}.jpg`, `../${PATH}`, `${PATH}\n`]) assert.throws(() => scopePred('name', { paths: [bad] }), /invalid paths element/, bad);
  assert.throws(() => scopePred('name; drop table x', { circles: [U1] }), /invalid column/);
  assert.throws(() => scopePred('name', { circles: [U1, `x'`] }), /invalid/, 'one bad element among good ones');
  assert.throws(() => scopePred('name', { circles: U1 as never }), /must be an array/);
});

// ---------- classifyOrigin ----------
const NF = (status = 404) => ({ status, headers: {}, bodyText: JSON.stringify({ statusCode: '404', error: 'not_found', message: 'Object not found' }) });
const OK = { status: 200, headers: {}, bodyText: '' };
const ERR = (status: number) => ({ status, headers: {}, bodyText: status ? 'boom' : 'network Error' });
test('stale cache: plain 200 + busted 404 + info 404 is absent, with stale-cache evidence', () => {
  const r = classifyOrigin({ plain: { status: 200, headers: { 'cf-cache-status': 'HIT', age: '240', 'cache-control': 'max-age=3600' }, bodyText: '' }, busted: NF(), info: NF() });
  assert.equal(r.state, 'absent');
  assert.deepEqual(r.staleCache, { plainStatus: 200, cacheStatus: 'HIT', age: '240', cacheControl: 'max-age=3600' });
});
test('absent without a stale cache has no staleCache evidence; 400 with a not-found body counts', () => {
  const r = classifyOrigin({ plain: NF(), busted: NF(400), info: NF() });
  assert.equal(r.state, 'absent');
  assert.equal(r.staleCache, undefined);
});
test('origin 200 is present, even when the plain GET says 404', () => {
  assert.equal(classifyOrigin({ plain: NF(), busted: OK, info: OK }).state, 'present');
  assert.equal(classifyOrigin({ plain: NF(), busted: OK, info: ERR(500) }).state, 'present');
});
test('busted 404 but info 200 (or the reverse) is unknown with a conflict reason', () => {
  const a = classifyOrigin({ plain: OK, busted: NF(), info: OK });
  assert.equal(a.state, 'unknown'); assert.match(a.reason ?? '', /^conflict/);
  const b = classifyOrigin({ plain: OK, busted: OK, info: NF() });
  assert.equal(b.state, 'unknown'); assert.match(b.reason ?? '', /^conflict/);
});
test('5xx, network errors and one-sided answers are unknown, never absent', () => {
  for (const [busted, info] of [[ERR(500), ERR(500)], [ERR(0), ERR(0)], [NF(), ERR(503)], [ERR(401), NF()], [ERR(403), ERR(403)]] as const) {
    assert.equal(classifyOrigin({ plain: NF(), busted, info }).state, 'unknown');
  }
});
test('400/404 without a Storage not-found body is unknown', () => {
  const bare = (status: number, bodyText: string) => ({ status, headers: {}, bodyText });
  assert.equal(classifyOrigin({ plain: NF(), busted: bare(400, 'Bad Request'), info: NF() }).state, 'unknown');
  assert.equal(classifyOrigin({ plain: NF(), busted: bare(404, '<html>gateway</html>'), info: bare(404, '') }).state, 'unknown');
  assert.equal(classifyOrigin({ plain: NF(), busted: bare(400, JSON.stringify({ message: 'invalid input' })), info: NF() }).state, 'unknown');
  assert.equal(classifyOrigin({ plain: NF(), busted: undefined as never, info: undefined as never }).state, 'unknown');
});
test('originProbe busts the cache, only does the plain GET once the origin says gone, and never calls anything but GET', async () => {
  const calls: { path: string; headers: Record<string, string> }[] = [];
  const get = async (method: string, path: string, headers: Record<string, string>) => {
    assert.equal(method, 'GET'); calls.push({ path, headers });
    return path.includes('?cb=') ? NF() : { status: 200, headers: { 'cf-cache-status': 'HIT' }, bodyText: '' };
  };
  let n = 0;
  const r = await originProbe(get, PATH, { random: () => `r${n++}` });
  assert.equal(r.state, 'absent'); assert.ok(r.staleCache);
  assert.equal(calls.length, 3);
  assert.match(calls[0].path, /\/object\/authenticated\/photos\/.*\?cb=r0$/); assert.equal(calls[0].headers['Cache-Control'], 'no-cache');
  assert.match(calls[1].path, /\/object\/info\/authenticated\/photos\/.*\?cb=r1$/);
  assert.doesNotMatch(calls[2].path, /cb=/);
  const present = await originProbe(async () => OK, PATH);
  assert.equal(present.state, 'present');
});
test('describeConflicts names origin/database/listing disagreements and stale cache as INFO', () => {
  const lines = describeConflicts({ presentCount: 2, listedCount: 0, dbObjs: 0, staleCount: 1, staleExample: { cacheStatus: 'HIT', age: '9', cacheControl: 'max-age=1' } });
  assert.ok(lines.some((l) => /origin check says 2 path\(s\) are present but the database has storage.objects rows=0/.test(l)));
  assert.ok(lines.some((l) => /^INFO \(not a failure\)/.test(l)));
  assert.deepEqual(describeConflicts({ presentCount: 0, listedCount: 0, dbObjs: 0 }), []);
  assert.ok(describeConflicts({ presentCount: 0, listedCount: 0, dbObjs: 3 }).some((l) => /empty listing alone is never proof/.test(l)));
});

// ---------- settleExpectation with a fake clock ----------
function clock(start = 1_000_000) {
  let t = start;
  return { now: () => t, sleep: async (ms: number) => { t += ms; }, set: (v: number) => { t = v; }, advance: (v: number) => { t += v; } };
}
test('settle passes before the deadline without a final verification', async () => {
  const c = clock(); let polls = 0;
  const r = await settleExpectation({ label: 'x', triggeredAt: c.now(), limitMs: 60000, now: c.now, sleep: c.sleep, poll: async () => ({ ok: ++polls >= 3, evidence: { polls } }), finalPoll: async () => { throw new Error('final must not run'); } });
  assert.equal(r.passed, true); assert.equal(r.final, false); assert.equal(r.elapsedMs, 10000);
});
test('settle fails only after the final fresh verification also fails, and carries both evidences', async () => {
  const c = clock(); let polls = 0, finals = 0;
  const r = await settleExpectation({ label: 'x', triggeredAt: c.now(), limitMs: 20000, now: c.now, sleep: c.sleep, poll: async () => ({ ok: false, evidence: { poll: ++polls } }), finalPoll: async () => ({ ok: false, evidence: { final: ++finals } }) });
  assert.equal(r.passed, false); assert.equal(finals, 1); assert.deepEqual(r.evidence, { final: 1 }); assert.ok(r.lastPollEvidence);
  assert.ok(polls >= 4 && r.elapsedMs >= 20000);
});
test('settle passes at the final verification and reports the true elapsed time', async () => {
  const c = clock(); const t0 = c.now();
  const r = await settleExpectation({ label: 'x', triggeredAt: t0, limitMs: 20000, now: c.now, sleep: c.sleep, poll: async () => ({ ok: false, evidence: null }), finalPoll: async () => { c.advance(3000); return { ok: true, evidence: 'late' }; } });
  assert.equal(r.passed, true); assert.equal(r.final, true); assert.equal(r.elapsedMs, 23000); assert.equal(r.evidence, 'late');
});
test('the deadline is measured from the trigger, not from registration', async () => {
  const c = clock(); const trigger = c.now(); c.advance(50000);   // registered/started 50 s after the trigger
  let polls = 0;
  const r = await settleExpectation({ label: 'x', triggeredAt: trigger, limitMs: 60000, now: c.now, sleep: c.sleep, poll: async () => ({ ok: false, evidence: ++polls }), finalPoll: async () => ({ ok: false, evidence: 'f' }) });
  assert.equal(r.passed, false); assert.ok(r.elapsedMs >= 60000 && r.elapsedMs < 60000 + 5001, `elapsed ${r.elapsedMs}`);
  assert.ok(polls >= 2 && polls <= 4, `polls ${polls}`);   // ~10 s of polling left, not 60
});
test('the poll is never skipped when the first poll happens after the deadline', async () => {
  const c = clock(); const trigger = c.now(); c.advance(999_999);
  let polls = 0, finals = 0;
  const r = await settleExpectation({ label: 'x', triggeredAt: trigger, limitMs: 1000, now: c.now, sleep: c.sleep, poll: async () => ({ ok: ++polls > 5, evidence: null }), finalPoll: async () => ({ ok: ++finals > 99, evidence: null }) });
  assert.equal(polls, 1); assert.equal(finals, 1); assert.equal(r.passed, false);
  const ok = await settleExpectation({ label: 'y', triggeredAt: trigger, limitMs: 1000, now: c.now, sleep: c.sleep, poll: async () => ({ ok: true, evidence: 'first' }) });
  assert.equal(ok.passed, true); assert.equal(ok.final, false);
});
test('a throwing poll is a failed poll (the final verification still runs), not an abort', async () => {
  const c = clock(); let finals = 0;
  const r = await settleExpectation({ label: 'x', triggeredAt: c.now(), limitMs: 6000, now: c.now, sleep: c.sleep, poll: async () => { throw new Error('boom'); }, finalPoll: async () => ({ ok: ++finals > 0, evidence: 'recovered' }) });
  assert.equal(r.passed, true); assert.equal(r.final, true);
  const bad = await settleExpectation({ label: 'x', triggeredAt: c.now(), limitMs: 0, now: c.now, sleep: c.sleep, poll: async () => { throw new Error('boom'); } });
  assert.equal(bad.passed, false); assert.deepEqual(bad.evidence, { error: 'boom' });
});

// ---------- runAllCleanupSteps ----------
test('a throwing step does not stop later steps and outcomes are reported', async () => {
  const ran: string[] = [];
  const out = await runAllCleanupSteps([
    { name: 'a', fn: async () => { ran.push('a'); return { ok: true }; } },
    { name: 'b', fn: async () => { ran.push('b'); throw new Error('verification exploded'); } },
    { name: 'c', fn: () => { ran.push('c'); throw new Error('sync throw'); } },
    { name: 'd', fn: async () => { ran.push('d'); return { ok: false }; } },
    { name: 'e', fn: async () => { ran.push('e'); return 42; } },
  ]);
  assert.deepEqual(ran, ['a', 'b', 'c', 'd', 'e']);
  assert.deepEqual(out.map((o) => [o.name, o.ok]), [['a', true], ['b', false], ['c', false], ['d', false], ['e', true]]);
  assert.match(out[1].error ?? '', /exploded/); assert.match(out[2].error ?? '', /sync throw/);
});

// ---------- log helpers ----------
test('parseLogEntries accepts arrays, enveloped arrays and JSON lines; garbage is null', () => {
  assert.equal(parseLogEntries('not json at all'), null);
  assert.equal(parseLogEntries(''), null);
  const arr = parseLogEntries(JSON.stringify([{ timestamp: 1_700_000_000_000_000, event_message: 'cleanup-storage: claimed=3 deleted=3' }]));
  assert.equal(arr?.length, 1); assert.equal(arr?.[0].ts, 1_700_000_000_000);
  assert.equal(parseLogEntries(JSON.stringify({ result: [{ timestamp: '2026-12-02T10:00:00Z', m: 'x' }] }))?.[0].ts, Date.parse('2026-12-02T10:00:00Z'));
  assert.equal(parseLogEntries('{"m":"a"}\n{"m":"b"}\n')?.length, 2);
  const e = parseLogEntries(JSON.stringify([{ m: 'cleanup-storage claimed=40 deleted=40' }, { m: 'cleanup-storage claimed=2 deleted=1' }, { m: 'other' }])) ?? [];
  assert.deepEqual(countLog(e, { runs: /cleanup-storage/ }), { runs: 2 });
  assert.equal(sumLog(e, /deleted=(\d+)/), 41);
});

// ---------- static: both owner-run scripts use the shared module ----------
const probe = readFileSync(new URL('../scripts/integration/storage-probe.mjs', import.meta.url), 'utf8');
const e2e = readFileSync(new URL('../scripts/integration/photos-e2e.mjs', import.meta.url), 'utf8');
const timeline = readFileSync(new URL('../scripts/ops/cleanup-timeline.mjs', import.meta.url), 'utf8');
for (const [name, src] of [['storage-probe.mjs', probe], ['photos-e2e.mjs', e2e]] as const) {
  test(`${name} imports scripts/lib/storage-verify.mjs and uses the origin probe`, () => {
    assert.match(src, /from '\.\.\/lib\/storage-verify\.mjs'/);
    assert.match(src, /originProbe\(/);
    assert.match(src, /runAllCleanupSteps\(/);
  });
  test(`${name} has no plain, unbusted privileged GET of an object`, () => {
    assert.doesNotMatch(src, /\.download\(/, 'storage-js download() is a plain cacheable GET');
    for (const m of src.matchAll(/adminHttp\(\s*'GET'[^\n]*/g)) assert.match(m[0], /cb=/, `every privileged GET must be cache-busted: ${m[0].slice(0, 80)}`);
  });
  test(`${name} uses scopePred only with an import`, () => {
    if (/scopePred\(/.test(src)) assert.match(src, /import \{[^}]*\bscopePred\b[^}]*\} from '\.\.\/lib\/storage-verify\.mjs'/);
  });
}
test('photos-e2e.mjs defines dbRow, uses settleExpectation and a trigger time', () => {
  assert.match(e2e, /function dbRow\(/);
  assert.match(e2e, /settleExpectation\(/);
  assert.match(e2e, /triggeredAt/);
});
test('cleanup-timeline.mjs needs no key and prints counts only', () => {
  assert.doesNotMatch(timeline, /serviceKey|SERVICE_ROLE|promptHidden/);
  assert.match(timeline, /hours > 24/);
});

test('every script that reads hosted logs raises the capture buffer (an hour of storage logs is several MB; the default is 1 MB)', () => {
  for (const f of ['scripts/lib/logs.mjs', 'scripts/ops/cleanup-timeline.mjs', 'scripts/integration/photos-e2e.mjs', 'scripts/integration/storage-probe.mjs']) {
    const src = readFileSync(f, 'utf8');
    for (const m of src.matchAll(/spawnSync\('supabase',\s*\['logs'[\s\S]*?\}\)/g)) {
      assert.match(m[0], /maxBuffer:\s*\d+/, `${f}: a supabase logs call must set maxBuffer`);
    }
  }
});

test('the timeline tool fetches in bounded ranges at the platform maximum and counts a cache-purge webhook before a lifecycle removal', () => {
  const src = readFileSync('scripts/ops/cleanup-timeline.mjs', 'utf8');
  const lib = readFileSync('scripts/lib/logs.mjs', 'utf8');
  assert.match(lib, /'--limit', String\(LIMIT\)/);
  assert.match(lib, /LIMIT = 1000/);
  assert.match(src, /fetchLogs\(/);
  assert.ok(src.indexOf('Webhook\\]: ObjectRemoved') < src.indexOf('Lifecycle\\]: ObjectRemoved'), 'purge webhooks also contain "ObjectRemoved" and must be matched first');
});
