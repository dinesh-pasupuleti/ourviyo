#!/usr/bin/env node
// Phase 4 photos END-TO-END suite. OWNER-RUN; NOT RUN yet. Needs migrations 16 to 20 AND the camera-capture-eligibility migration
// (docs/PHASE4_PLAN.md section 0.11) deployed, the `sign-images` and `cleanup-storage` Edge Functions deployed, and the per-minute scheduler running (docs/PHASE4_PLAN.md).
//   node --env-file=.env.local scripts/integration/photos-e2e.mjs
// Reads EXPO_PUBLIC_SUPABASE_URL and EXPO_PUBLIC_SUPABASE_ANON_KEY from .env.local and asks for the privileged (service-role) key at a
// HIDDEN prompt: held in memory only, never printed, logged or written. The privileged key is used only to create and delete confirmed
// synthetic users (zz-int-*@example.invalid), to read objects as a positive control / verification, and to remove the objects this run
// uploaded (Storage API, never SQL). Every behavioural assertion runs as an ordinary signed-in user against the REAL Storage REST API,
// PostgREST (RPC) and the `sign-images` Edge Function, with real tiny valid WebP bytes. Output has HTTP statuses and sanitized error
// classes only: no keys, URLs, tokens or ids.
//
// STRICT TIME SECTIONS (migration 19, docs/ARCHITECTURE.md "Strict time sections"): the active day is the member's local 06:00 to midnight split
// into N equal sections (N = 4 here), ONE contribution per member, circle and section, nothing 00:00-06:00 local, a gallery photo must be captured
// inside the ACTIVE section, and so must a CAMERA capture (docs/PHASE4_PLAN.md section 0.11: camera begins send p_captured_local as a UTC wall
// clock with offset 0, computed from the server's server_now and section bounds, never from the local clock alone). The suite therefore depends on the TIME OF DAY: it picks, at run time, a zone for every synthetic user that is in the
// middle of a section with at least 90 minutes left (and a zone in quiet hours for the quiet-hours user), prints the choice, checks the backend's
// section numbers against that computation, aborts with exit 2 and nothing created when no suitable zone exists, and re-checks the minutes left
// before every posting section (aborting cleanly with cleanup when fewer than 12 are left). All submissions must finish inside the active section.
//
// Sections: A capture eligibility in the active section, Q quiet hours, A2 same photo against two circles with different sections, A3 churn cap,
// B full submission, C replacement, D remove/delete + cross-circle independence, G account deletion, F circle deletion, E former and removed
// members, H membership removal during a pending submission. Physical removal
// is verified with FOUR independent checks (Storage API per path, directory listing, database storage.objects, database dead queue rows);
// unknown = failure. Those waits are deferred to one shared polling phase at the end so the scheduled workers run once for everything.
// Not constructible inside a run (a section lasts hours): section_closed for replace/remove after the section ended; covered by pgTAP, printed as SKIP.
//
// FIXTURE FACTS this script relies on (read from migrations 1-20 and docs/PHASE4_PLAN.md section 0.11):
//   * a circle's creator is eligible on the creation day; a JOINER is first eligible on the next unfrozen date, so only creators can post
//     on the day of creation (hence each poster creates their own circle, and ownership is transferred where a member is needed);
//   * a joiner whose local DATE is already one day ahead of the circle's frozen date gets a section the same day: used only to give the
//     account-deletion fixture "another member's contribution in the same circle" (zones chosen at run time; skipped with a printed reason
//     when no such pair of zones has an open section right now);
//   * a member owns at most 5 circles and one live contribution per circle and section, so posts are spread over circles.
import { createClient } from '@supabase/supabase-js';
import { spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runDbQuery as runDbQueryShared, SYNC_SLEEP } from '../lib/db-query.mjs';
import { UUID_RE as UUID_STRICT, countLog, describeConflicts, originProbe, runAllCleanupSteps, scopePred, settleExpectation, sumLog } from '../lib/storage-verify.mjs';
import { fetchLogs } from '../lib/logs.mjs';
import { resolveZoneLess, zoneLessLocal } from '../lib/capture-times.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const URL_ = process.env.EXPO_PUBLIC_SUPABASE_URL;
const ANON = (process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY || process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY);
if (!URL_ || !ANON) { console.error('Set EXPO_PUBLIC_SUPABASE_URL and EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY in .env.local'); process.exit(2); }
const BASE = URL_.replace(/\/+$/, '');

function promptHidden(label) {
  return new Promise((resolve) => {
    process.stdout.write(label);
    const stdin = process.stdin; let buf = '';
    stdin.setRawMode?.(true); stdin.resume(); stdin.setEncoding('utf8');
    const onData = (ch) => {
      for (const c of ch) {
        if (c === '\r' || c === '\n') { stdin.setRawMode?.(false); stdin.pause(); stdin.off('data', onData); process.stdout.write('\n'); return resolve(buf.trim()); }
        if (c === '\u0003') { process.exit(130); }
        if (c === '\u007f') buf = buf.slice(0, -1); else buf += c;
      }
    };
    stdin.on('data', onData);
  });
}

let pass = 0, fail = 0, skipped = 0;
function check(name, cond, detail = '') { (cond ? pass++ : fail++); console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond || !detail ? '' : `  [${detail}]`}`); }
const note = (s) => console.log(`      ${s}`);
const err = (r) => (r.error ? `${r.error.code ?? ''} ${r.error.message ?? ''}`.trim() : '');
const newClient = (key) => createClient(URL_, key, { auth: { persistSession: false, autoRefreshToken: false } });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
class Skip extends Error {}    // a part of the suite cannot be built: printed as SKIP with the reason, not a failure
class Abort extends Error {}   // the premise of the whole run is broken: stop, clean up, report

// ---------- valid tiny WebP bytes (both verified to decode as 1x1 images; same builders as storage-probe.mjs) ----------
const LOSSY = Buffer.from('UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA', 'base64');  // 1x1 lossy (VP8), 42 bytes
const LOSSLESS = Buffer.from('UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==', 'base64');         // 1x1 lossless (VP8L), 34 bytes
function isWebp(b) { return b.length > 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP' && b.readUInt32LE(4) + 8 === b.length; }
if (!isWebp(LOSSY) || !isWebp(LOSSLESS)) { console.error('internal: test WebP bytes are not well formed'); process.exit(2); }
const DISPLAY_BYTES = LOSSY, THUMB_BYTES = LOSSLESS; // different bytes, so a wrong-variant URL is detectable

// ---------- sanitizing ----------
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const clean = (s) => String(s).replace(/https?:\/\/\S+/g, '<url>').replace(/eyJ[\w.-]+/g, '<jwt>').replace(UUID_RE, '<uuid>').replace(/\s+/g, ' ').slice(0, 110);
function errClass(r) {
  let j = null; try { j = JSON.parse(r.text); } catch { /* not JSON */ }
  if (j && typeof j === 'object' && !Array.isArray(j)) return clean(`${r.status} ${j.statusCode ? `(${j.statusCode}) ` : ''}${j.error ?? ''} ${j.message ?? ''}`.trim());
  return clean(`${r.status} ${r.text.slice(0, 60)}`);
}
const json = (r) => { try { return JSON.parse(r.text); } catch { return null; } };
const enc = (p) => p.split('/').map(encodeURIComponent).join('/');
const UUIDR = UUID_STRICT;
const dirOf = (p) => p.split('/').slice(0, -1).join('/');
const tail8 = (p) => p.split('/').slice(-2, -1)[0]?.slice(-8) ?? '?';
const fmtLocal = (ms) => new Date(ms).toISOString().slice(0, 19);   // YYYY-MM-DDTHH:MM:SS (UTC wall clock)
const fmtLocalMs = (ms) => new Date(ms).toISOString().slice(0, 23);  // the same with milliseconds
const cps = (s) => [...s].length;

// ---------- raw HTTP (no client library: exact statuses) ----------
async function http(method, path, { token, headers = {}, body, json: jbody, noApikey = false } = {}) {
  const h = { ...headers };
  if (!noApikey) h.apikey = ANON;
  if (token) h.Authorization = `Bearer ${token}`;
  let payload = body;
  if (jbody !== undefined) { payload = JSON.stringify(jbody); h['Content-Type'] = 'application/json'; }
  try {
    const res = await fetch(`${BASE}${path}`, { method, headers: h, body: payload, signal: AbortSignal.timeout(30000), redirect: 'manual' });
    const buf = Buffer.from(await res.arrayBuffer());
    return { status: res.status, headers: res.headers, buf, text: buf.toString('utf8', 0, Math.min(buf.length, 4000)) };
  } catch (e) {
    return { status: 0, headers: new Headers(), buf: Buffer.alloc(0), text: `network ${e?.name ?? 'error'}` };
  }
}

// ---------- state ----------
const circleSet = new Set();        // every synthetic circle id (also the scope of the final database cross-check)
const touched = new Set();          // every object path this run created or tried to write (removed through the Storage API at the end)
const postDirs = new Set();         // circle/date/user/post directories, re-listed after cleanup to prove nothing is left
const accountSubjects = [];         // ids of synthetic accounts removed by the deletion worker (their job rows survive the account)
const stamp = randomBytes(3).toString('hex');
const serviceKey = await promptHidden('Privileged key (hidden, not stored): ');
const admin = newClient(serviceKey);
const ref = readFileSync(join(root, 'supabase', '.temp', 'project-ref'), 'utf8').trim();

const KEEP_HEADERS = ['cf-cache-status', 'age', 'cache-control', 'etag', 'last-modified', 'x-cache'];
async function adminHttp(method, path, { json: jbody, headers: extra = {} } = {}) {
  const h = { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, ...extra };
  let payload;
  if (jbody !== undefined) { payload = JSON.stringify(jbody); h['Content-Type'] = 'application/json'; }
  try {
    const res = await fetch(`${BASE}${path}`, { method, headers: h, body: payload, signal: AbortSignal.timeout(30000), redirect: 'manual' });
    const buf = Buffer.from(await res.arrayBuffer());
    const hdrs = {}; for (const k of KEEP_HEADERS) { const v = res.headers.get(k); if (v !== null) hdrs[k] = v.slice(0, 80); }
    return { status: res.status, hdrs, buf, text: buf.toString('utf8', 0, Math.min(buf.length, 4000)) };
  } catch (e) {
    return { status: 0, hdrs: {}, buf: Buffer.alloc(0), text: `network ${e?.name ?? 'error'}` };
  }
}
// ORIGIN truth about one object: a cache-busted GET plus the metadata endpoint (see scripts/lib/storage-verify.mjs). A plain cacheable GET is
// only evidence of a stale cache. 'present' | 'absent' (both origin answers are an explicit Storage not-found) | 'unknown' (a failure).
const originGet = async (method, path, headers) => { const r = await adminHttp(method, path, { headers }); return { status: r.status, headers: r.hdrs, bodyText: r.text }; };
async function objState(path) { const r = await originProbe(originGet, path); return { s: r.state, code: r.busted, detail: r }; }
// exact bytes from the ORIGIN (cache-busted), for positive controls
async function intact(path, expected) {
  const r = await adminHttp('GET', `/storage/v1/object/authenticated/photos/${enc(path)}?cb=${randomBytes(8).toString('hex')}`, { headers: { 'Cache-Control': 'no-cache' } });
  return r.status === 200 && r.buf.equals(expected);
}
async function listDir(d) {
  const r = await adminHttp('POST', '/storage/v1/object/list/photos', { json: { prefix: d, limit: 100 } });
  const j = json(r);
  if (r.status !== 200 || !Array.isArray(j)) return { ok: false, code: r.status, names: [] };
  return { ok: true, code: 200, names: j.map((f) => String(f.name)) };
}
async function removeObjects(extra = []) {
  const all = new Set([...touched, ...extra]);
  let listFailures = 0;
  for (const d of postDirs) {
    const l = await listDir(d);
    if (!l.ok) listFailures++;
    for (const n of l.names) all.add(`${d}/${n}`);
  }
  if (all.size === 0) return { ok: listFailures === 0, code: null, listFailures };
  const r = await adminHttp('DELETE', '/storage/v1/object/photos', { json: { prefixes: [...all] } });
  return { ok: r.status === 200 && listFailures === 0, code: r.status, listFailures };
}

// ---------- authoritative database cross-check (read-only SQL via the CLI; classified, retried, preflighted; unknown = failure) ----------
// Output format is requested explicitly (JSON) and parsed fail-closed by the shared module; see scripts/lib/db-query.mjs.
function runDbQuery(sql) {
  const r = runDbQueryShared(ref, sql);
  return r.ok ? { ok: true, row: r.rows[0] ?? null } : { ok: false, reason: r.reason };
}
// One query, up to 3 attempts; the row must contain integers for every key in `ints`. Fail-closed: anything else is { ok:false, reason }.
function dbRow(sql, ints) {
  let last = { ok: false, reason: 'not_run' };
  for (let attempt = 1; attempt <= 3; attempt++) {
    const res = runDbQuery(sql);
    if (res.ok) {
      if (res.row && ints.every((k) => Number.isInteger(res.row[k]))) return { ok: true, row: res.row };
      last = { ok: false, reason: 'unexpected_row_shape' };
    } else last = res;
    if (attempt < 3) SYNC_SLEEP(attempt * 3);
  }
  return last;
}
// scope = { paths, circles, users } (validated by scopePred, which THROWS on an empty scope or an invalid element). Callers that may have
// nothing to verify (no circle and no path was ever created) use `noScope` first.
const noScope = (s) => !(s.paths?.length || s.circles?.length || s.users?.length);
function dbState(scope) {
  const sql = `select (select count(*) from storage.objects o where o.bucket_id = 'photos' and ${scopePred('o.name', scope)}) as objs,
    (select count(*) from public.storage_cleanup_queue q where ${scopePred('q.path', scope)}) as queue,
    (select count(*) from public.storage_cleanup_queue q where q.dead_at is not null and ${scopePred('q.path', scope)}) as dead,
    (select coalesce(json_agg(right(split_part(o.name, '/', 4), 8)), '[]'::json) from (select name from storage.objects where bucket_id = 'photos' and ${scopePred('name', scope)} limit 8) o) as obj_ids,
    (select coalesce(json_agg(right(split_part(q.path, '/', 4), 8)), '[]'::json) from (select path from public.storage_cleanup_queue where ${scopePred('path', scope)} limit 8) q) as queue_ids`;
  const r = dbRow(sql, ['objs', 'queue', 'dead']);
  if (!r.ok) return { ok: false, objs: -1, queue: -1, dead: -1, objIds: [], queueIds: [], reason: r.reason };
  const row = r.row;
  return { ok: true, objs: row.objs, queue: row.queue, dead: row.dead, objIds: Array.isArray(row.obj_ids) ? row.obj_ids : [], queueIds: Array.isArray(row.queue_ids) ? row.queue_ids : [] };
}

// Storage half of a verification round: ORIGIN state per path (cache-busted GET + metadata endpoint) and directory listings.
// A listing is database backed; an empty listing alone is never proof of deletion (the origin and the database must agree too).
async function apiRound(paths, dirs) {
  const present = new Map(), unknown = new Map(), stale = new Map(); let conflicts = 0;
  for (const p of paths) {
    const o = await objState(p);
    if (o.s === 'present') present.set(p, o.code);
    else if (o.s === 'unknown') { unknown.set(p, o.code); if (/^conflict/.test(o.detail.reason ?? '')) conflicts++; }
    if (o.detail.staleCache) stale.set(p, o.detail.staleCache);
  }
  const listed = new Set(); let listUnknown = 0, listCode = null;
  for (const d of dirs) { const l = await listDir(d); if (!l.ok) { listUnknown++; listCode = l.code; } for (const n of l.names) listed.add(`${d}/${n}`); }
  return { present, unknown, stale, conflicts, listed, listUnknown, listCode, checked: paths.length, dirs: dirs.size };
}
const apiClean = (v) => v.present.size === 0 && v.unknown.size === 0 && v.listed.size === 0 && v.listUnknown === 0;
function report(v, db) {
  const codes = (m) => [...new Set(m.values())].join('/');
  note(`storage origin (cache-busted GET + metadata): checked ${v.checked} paths; present=${v.present.size}${v.present.size ? ` [${[...v.present.keys()].slice(0, 8).map(tail8).join(',')}] status ${codes(v.present)}` : ''}; UNKNOWN=${v.unknown.size}${v.unknown.size ? ` [${[...v.unknown.keys()].slice(0, 8).map(tail8).join(',')}] status ${codes(v.unknown)}` : ''}; stale-cache evidence=${v.stale.size}`);
  note(`directory listings: ${v.dirs} dirs; objects listed=${v.listed.size}${v.listed.size ? ` [${[...v.listed].slice(0, 8).map(tail8).join(',')}]` : ''}; listing calls that failed=${v.listUnknown}${v.listUnknown ? ` (status ${v.listCode})` : ''}`);
  if (!db) note('database: cross-check not run yet');
  else note(db.ok ? `database: storage.objects rows=${db.objs}${db.objIds.length ? ` [${db.objIds.join(',')}]` : ''}; queue rows=${db.queue}${db.queueIds.length ? ` [${db.queueIds.join(',')}]` : ''}; DEAD queue rows=${db.dead}` : `database: cross-check query FAILED (${db.reason ?? 'unknown'}) (unknown = failure)`);
  const lines = describeConflicts({ presentCount: v.present.size, unknownConflictCount: v.conflicts, staleCount: v.stale.size, listedCount: v.listed.size, dbObjs: db?.ok ? db.objs : null, dbDead: db?.ok ? db.dead : null, staleExample: [...v.stale.values()][0] ?? null });
  for (const l of lines) note(l);
}

// ---------- deferred waits: every "physically removed by the worker" expectation is settled together after the last section ----------
// The deadline is measured from the deletion TRIGGER; at the deadline one final fresh verification (new origin round + new database check) decides.
const waiters = [];
const DB_EVERY_MS = 8000;
function waitFor(label, triggeredAt, limitMs, poll, onReport) { waiters.push({ label, triggeredAt, limitMs, poll, finalPoll: poll, onReport }); }
// Four independent checks for a set of paths that must disappear, ALL required: origin per path, directory listing, database objects, DEAD queue rows.
// The database cross-check runs on EVERY poll round (at most once per ~8 s), whatever the Storage side says, so conflicts are always visible.
function expectGone(label, limitMs, scope, triggeredAt = Date.now()) {
  const paths = [...new Set(scope.paths)];
  const dirs = new Set(paths.map(dirOf));
  for (const p of paths) touched.add(p);
  for (const d of dirs) postDirs.add(d);
  const st = { v: null, db: null, dbAt: 0 };
  const round = (fresh) => async () => {
    const v = await apiRound(paths, dirs);
    if (fresh || !st.db || Date.now() - st.dbAt >= DB_EVERY_MS) { st.db = dbState({ ...scope, paths }); st.dbAt = Date.now(); }
    st.v = v;
    const ok = apiClean(v) && st.db.ok && st.db.objs === 0 && st.db.dead === 0;
    return { ok, evidence: { v, db: st.db } };
  };
  waiters.push({ label, triggeredAt, limitMs, poll: round(false), finalPoll: round(true), onReport: (ev) => { if (ev?.v) report(ev.v, ev.db); else if (ev?.error) note(`verification error: ${clean(ev.error)}`); } });
}
async function runWaiters() {
  if (waiters.length === 0) return;
  console.log(`\n=== waiting for the scheduled workers (${waiters.length} expectations; deadlines run from each deletion trigger; one final fresh verification at each deadline) ===`);
  await Promise.all(waiters.map(async (w) => {
    const res = await settleExpectation({ label: w.label, triggeredAt: w.triggeredAt, limitMs: w.limitMs, poll: w.poll, finalPoll: w.finalPoll });
    const secs = Math.round(res.elapsedMs / 1000), lim = Math.round(w.limitMs / 1000);
    if (res.passed) check(`${w.label} (passed ${secs} s after the trigger${res.final ? ', at the final fresh verification' : ''}${secs > lim ? `; NOTE the limit was ${lim} s` : ''})`, true);
    else {
      check(w.label, false, `NOT satisfied ${secs} s after the trigger (limit ${lim} s); the final fresh verification also failed`);
      w.onReport?.(res.evidence);
      if (res.lastPollEvidence && w.onReport) { note('evidence of the last regular poll:'); w.onReport(res.lastPollEvidence); }
    }
  }));
}

// ---------- cleanup (every step always runs; see runAllCleanupSteps) ----------
function runCleanupFile() {
  const r = spawnSync('supabase', ['db', 'query', `--remote=${ref}`, '--yes', '-f', join(root, 'scripts', 'integration', 'cleanup.sql')], { encoding: 'utf8' });
  return { ok: r.status === 0 };
}
// finished deletion-job rows of removed accounts and circles (their subject no longer exists, so cleanup.sql cannot match them); ids validated
function deleteJobRows() {
  const jobs = [...accountSubjects.map((id) => ['account', id]), ...[...circleSet].map((id) => ['circle', id])].filter(([, id]) => UUIDR.test(id));
  let ok = true;
  for (const [kind, id] of jobs) {
    const j = spawnSync('supabase', ['db', 'query', `--remote=${ref}`, '--yes', `delete from public.deletion_jobs where kind = '${kind}' and subject_id = '${id}'`], { encoding: 'utf8' });
    ok = ok && j.status === 0;
  }
  return { ok };
}
const removeStep = { name: 'remove every uploaded object through the Storage API', fn: () => removeObjects() };
const sqlStep = { name: 'run the guarded cleanup.sql', fn: async () => runCleanupFile() };
const jobsStep = { name: 'delete the finished deletion-job rows', fn: async () => deleteJobRows() };
async function verifyRoundAll() {
  const paths = [...touched];
  const v = await apiRound(paths, postDirs);
  const scope = { circles: [...circleSet], paths };
  // nothing was ever created: there is nothing to verify (the only case where no database scope exists)
  const db = noScope(scope) ? { ok: true, objs: 0, queue: 0, dead: 0, objIds: [], queueIds: [] } : dbState(scope);
  return { v, db, clean_: apiClean(v) && db.ok && db.objs === 0 && db.dead === 0 };
}
async function verifyGone() {
  const deadline = Date.now() + 120000;
  let r = await verifyRoundAll(), rounds = 1;
  for (;;) {
    if (r.clean_ && r.db.queue === 0) break;
    if (Date.now() >= deadline) break;
    if (r.v.present.size || r.v.listed.size) await removeObjects([...r.v.present.keys(), ...r.v.listed]);
    await sleep(5000);
    r = await verifyRoundAll(); rounds++;
  }
  return { ok: r.clean_, r, rounds, pendingQueue: r.clean_ && r.db.queue > 0 };
}
let cleaningUp = false;
process.on('SIGINT', () => {
  if (cleaningUp) return; cleaningUp = true;
  console.log('\ninterrupted: cleaning up synthetic data...');
  runAllCleanupSteps([removeStep, sqlStep, jobsStep]).finally(() => process.exit(130));
});
const runStart = Date.now();
// Best-effort evidence from the hosted logs during this run (counts only; a failure is "unavailable", never pass or fail).
function logCounts(service, patterns, sums = {}) {
  const f = fetchLogs(ref, service, runStart - 60000, Date.now());
  if (f.failed === f.calls) return null;
  const e = f.entries;
  return { ...countLog(e, patterns), ...Object.fromEntries(Object.entries(sums).map(([k, re]) => [k, sumLog(e, re)])), incomplete: f.failed + f.truncated };
}
function printLogEvidence() {
  const f = logCounts('functions', { cleanupRuns: /cleanup-storage/ }, { claimed: /claimed=(\d+)/, deleted: /deleted=(\d+)/, acknowledged: /acknowledged=(\d+)/, failed: /failed=(\d+)/ });
  const s = logCounts('storage', { objectRemoved: /Lifecycle\]: ObjectRemoved/, deleteRequests: /\|\s*DELETE\s*\|/ });
  const note_ = (x) => (x.incomplete ? ' (some ranges failed or were truncated: lower bounds)' : '');
  note(f ? `log evidence (functions, run window): cleanup-storage log lines=${f.cleanupRuns}; claimed=${f.claimed} deleted=${f.deleted} acknowledged=${f.acknowledged} failed=${f.failed}${note_(f)}` : 'log evidence unavailable (functions)');
  note(s ? `log evidence (storage, run window): ObjectRemoved events=${s.objectRemoved}; DELETE request lines=${s.deleteRequests}${note_(s)}` : 'log evidence unavailable (storage)');
  note('log ingestion lags by minutes: zero here proves nothing either way; re-check later with: node scripts/ops/cleanup-timeline.mjs 3');
}

// Preflight BEFORE anything is created: the authoritative database check must work (a verifier that cannot run can never prove a clean state).
{
  let ok = false, why = 'not_run';
  for (let attempt = 1; attempt <= 3 && !ok; attempt++) {
    const r = runDbQuery("select (select count(*) from storage.objects where bucket_id = 'photos') as objs, (select count(*) from public.storage_cleanup_queue) as queue");
    ok = r.ok && r.row && Number.isInteger(r.row.objs) && Number.isInteger(r.row.queue); why = r.ok ? (ok ? 'ok' : 'unexpected_row_shape') : r.reason;
    if (!ok && attempt < 3) await sleep(attempt * 3000);
  }
  if (!ok) { console.error(`Preflight failed: the database verification query cannot run (${why}). Nothing was created. Check that the Supabase CLI is logged in (supabase projects list) and retry.`); process.exit(2); }
  console.log('preflight: database verification query works');
}
// ---------- time-of-day: dynamic zone selection for strict time sections ----------
// Policy (docs/ARCHITECTURE.md "Strict time sections"): the active day is the member's local 06:00 to midnight, split into N equal elapsed-time
// sections (N = the circle's frozen photo limit; this suite assumes the default 4, i.e. 4.5 h sections: 06:00-10:30, 10:30-15:00, 15:00-19:30,
// 19:30-24:00), one contribution per member, circle and section, and nothing 00:00-06:00. So the suite cannot run in a fixed zone at any time of
// day: each synthetic user gets, at run time, a zone from the project's allowed list whose local time is in the MIDDLE of a section with at least
// 90 minutes left. Zones whose UTC offset changes within 30 h of now (DST transition days: 17 or 19 hour days) are excluded.
const DAY_START_S = 6 * 3600, N_SECTIONS = 4, SEC_S = (24 * 3600 - DAY_START_S) / N_SECTIONS;
const TZ_SRC = readFileSync(join(root, 'src', 'features', 'profile', 'timezone-list.ts'), 'utf8');
const ALL_ZONES = [...TZ_SRC.matchAll(/"([A-Za-z_]+\/[A-Za-z0-9_+\-/]+)"/g)].map((m) => m[1]).filter((z) => /^(Africa|America|Asia|Atlantic|Australia|Europe|Indian|Pacific)\//.test(z));
function zoneNow(tz, atMs = Date.now()) {
  const f = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const p = Object.fromEntries(f.formatToParts(new Date(atMs)).map((x) => [x.type, x.value]));
  const localAsUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return { offsetMs: localAsUtc - Math.floor(atMs / 1000) * 1000, todS: +p.hour * 3600 + +p.minute * 60 + +p.second, date: `${p.year}-${p.month}-${p.day}` };
}
function zoneStatus(tz) {
  let z; try { z = zoneNow(tz); if (![-30, 30].every((h) => zoneNow(tz, Date.now() + h * 3600000).offsetMs === z.offsetMs)) return null; } catch { return null; }
  const el = z.todS - DAY_START_S;
  if (el < 0) return { ...z, tz, k: null, quiet: true };
  const k = Math.floor(el / SEC_S) + 1, into = el - (k - 1) * SEC_S, left = SEC_S - into;
  return { ...z, tz, k, intoS: into, leftS: left, startMs: Date.now() - into * 1000, endMs: Date.now() + left * 1000, quiet: false };
}
const PICK = (() => {
  const all = ALL_ZONES.map(zoneStatus).filter(Boolean);
  const good = (kMin = 1) => all.filter((z) => !z.quiet && z.k >= kMin && z.leftS >= 90 * 60 && z.intoS >= 20 * 60).sort((a, b) => Math.min(b.intoS, b.leftS) - Math.min(a.intoS, a.leftS));
  const g1 = good(1), g2 = good(2);
  const A = g2[0], G = g1[0];
  const T1 = G, T2 = G && g1.find((z) => z.tz !== G.tz && Math.abs(z.startMs - G.startMs) >= 30 * 60000);
  const dayMs = (d) => Date.parse(`${d}T00:00:00Z`);
  let D = G, X = G, trick = false;
  outer: for (const d of g1) for (const x of g1) if (dayMs(x.date) - dayMs(d.date) === 86400000) { D = d; X = x; trick = true; break outer; }
  const Q = all.filter((z) => z.quiet && z.todS >= 1200 && z.todS <= 4 * 3600).sort((a, b) => Math.abs(a.todS - 10800) - Math.abs(b.todS - 10800))[0];
  return { A, G, T1, T2, D, X, Q, trick };
})();
if (!PICK.A || !PICK.G || !PICK.T2 || !PICK.Q) {
  console.error(`Zone selection: no suitable zone exists right now (need a zone in section 2 to 4 with at least 90 minutes left: ${!!PICK.A}; any such zone: ${!!PICK.G}; a second one whose section starts at least 30 minutes apart: ${!!PICK.T2}; a zone in quiet hours 00:20-04:00 local: ${!!PICK.Q}). Nothing was created. Run again at another time of day.`);
  process.exit(2);
}
{
  const used = [PICK.A, PICK.G, PICK.T1, PICK.T2, PICK.D, PICK.X];
  const minLeft = Math.floor(Math.min(...used.map((z) => z.leftS)) / 60);
  console.log(`preflight: zones chosen at run time (A ${PICK.A.tz} section ${PICK.A.k}, general ${PICK.G.tz} section ${PICK.G.k}, two-sections pair ${PICK.T1.tz} + ${PICK.T2.tz}, deleted-account pair ${PICK.D.tz} + ${PICK.X.tz} (date-ahead trick ${PICK.trick ? 'available' : 'NOT available now'}), quiet hours ${PICK.Q.tz} at ${Math.floor(PICK.Q.todS / 3600)}:${String(Math.floor((PICK.Q.todS % 3600) / 60)).padStart(2, '0')} local)`);
  console.log(`preflight: the whole suite must fit inside the remaining section time; the tightest active section has ${minLeft} more minutes (at least 90 required). Submissions stop being possible then; a checkpoint before every posting section aborts cleanly (with cleanup) when fewer than 12 minutes are left.`);
}

// ---------- helpers ----------
const mk = (n, tz = 'UTC') => ({ n, tz, email: `zz-int-${n}-${stamp}@example.invalid`, client: newClient(ANON), id: '', token: '' });
async function signIn(u, client = u.client) {
  const link = await admin.auth.admin.generateLink({ type: 'magiclink', email: u.email });
  const s = await client.auth.verifyOtp({ email: u.email, token: link.data?.properties?.email_otp ?? '', type: 'email' });
  return { ok: !s.error && !!s.data?.session?.access_token, token: s.data?.session?.access_token ?? '', detail: clean(err(link) || err(s)) };
}
async function mkCircle(u, name) {
  const r = await u.client.rpc('create_circle', { p_name: name });
  if (r.error || typeof r.data !== 'string') throw new Error(`create_circle failed: ${clean(err(r))}`);
  circleSet.add(r.data);
  return r.data;
}
async function joinCircle(owner, member, circle) {
  const inv = await owner.client.rpc('create_invite', { p_circle: circle, p_ttl_hours: 1, p_max_uses: 3 });
  const red = await member.client.rpc('redeem_invite', { p_code: inv.data });
  return red.data?.[0]?.status === 'ok';
}
async function transfer(owner, to, circle) {
  const q = await owner.client.rpc('request_ownership_transfer', { p_circle: circle, p_to: to.id });
  const a = q.error ? null : await to.client.rpc('accept_ownership_transfer', { p_request: q.data });
  return a?.data === 'accepted';
}
// ---------- server clock: every capture time is derived from the server's server_now, so a skewed local clock cancels out ----------
let serverSkewMs = null;   // server_now minus the local clock at the moment the answer arrived (slightly behind the server: never in its future)
function learnClock(serverNowText) { const t = Date.parse(serverNowText ?? ''); if (Number.isFinite(t)) serverSkewMs = t - Date.now(); }
function serverNow() {
  if (serverSkewMs === null) throw new Error('no server clock yet (server_now never received): a capture time cannot be built');
  return Date.now() + serverSkewMs;
}
// a camera capture of the given instant in the app's wire form: UTC wall clock, offset 0
const camAt = (ms) => ({ source: 'camera', local: fmtLocalMs(ms), offset: 0 });
async function opts(u, circle) {
  const r = await u.client.rpc('get_submission_options');
  learnClock(r.data?.[0]?.server_now);
  const o = (r.data ?? []).find((x) => x.circle_id === circle);
  return o ? { ...o, opens: Date.parse(o.opens_at), closes: Date.parse(o.closes_at) } : null;
}
async function upload(token, path, bytes, { type = 'image/webp', upsert = false } = {}) {
  touched.add(path);
  return http('POST', `/storage/v1/object/photos/${enc(path)}`, { token, headers: { 'Content-Type': type, 'x-upsert': String(upsert), 'cache-control': 'max-age=3600' }, body: bytes });
}
const isDuplicate = (r) => r.status === 409 || /duplicate|already exists/i.test(r.text) || (json(r)?.statusCode === '409');
// "captured just now" for this circle: one second before the server's now, clamped into the active section when there is one. Without a row
// for the circle (quiet hours has no section; a removed or deleting member has no row) it is simply the server's now minus one second, so the
// refusal under test is the real one and never capture_time_missing.
async function captureNow(u, circle) {
  const o = await opts(u, circle);
  const start = Date.parse(o?.section_starts_at ?? '');
  const t = serverNow() - 1000;
  return camAt(Number.isFinite(start) ? Math.max(t, start + 1) : t);
}
// begin_submission with named options; registers every returned path for cleanup and verification. A camera begin (source omitted or 'camera')
// without an explicit time gets captureNow(); noCapture: true sends none. The sent time is returned so an idempotent retry can repeat it.
async function begin(u, circle, o = {}) {
  const request = o.request ?? randomUUID();
  const args = { p_circle: circle, p_request: request };
  if (o.replaces) args.p_replaces = o.replaces;
  if (o.source !== undefined) args.p_capture_source = o.source;
  let { local, offset } = o;
  if ((o.source === undefined || o.source === 'camera') && local === undefined && !o.noCapture) ({ local, offset } = await captureNow(u, circle));
  if (local !== undefined) args.p_captured_local = local;
  if (offset !== undefined) args.p_captured_offset_minutes = offset;
  if (o.expectSection !== undefined) args.p_expected_section = o.expectSection;
  if (o.expectDate !== undefined) args.p_expected_date = o.expectDate;
  const r = await u.client.rpc('begin_submission', args);
  const row = r.data?.[0];
  let post = null;
  if (!r.error && row) {
    post = { id: row.post_id, display: row.display_path, thumb: row.thumb_path, circle, request, owner: u, status: row.status, expires: Date.parse(row.expires_at) };
    touched.add(post.display); touched.add(post.thumb); postDirs.add(dirOf(post.display)); circleSet.add(circle);
  }
  return { r, post, request, local, offset };
}
async function putBoth(u, post) {
  const d = await upload(u.token, post.display, DISPLAY_BYTES), t = await upload(u.token, post.thumb, THUMB_BYTES);
  return { ok: d.status === 200 && t.status === 200, d, t };
}
const commit = (u, post, caption = null, w = 1, h = 1) => u.client.rpc('commit_submission', { p_post: post.id, p_width: w, p_height: h, p_caption: caption });
// begin + upload both + commit; throws with a sanitized reason when a step fails (the section reports it)
async function readyPost(u, circle, caption = null, o = {}) {
  const b = await begin(u, circle, o);
  if (!b.post) throw new Error(`begin_submission failed: ${clean(err(b.r))}`);
  const up = await putBoth(u, b.post);
  if (!up.ok) throw new Error(`upload failed: ${errClass(up.d)} / ${errClass(up.t)}`);
  const c = await commit(u, b.post, caption);
  if (c.error || c.data !== 'ready') throw new Error(`commit failed: ${clean(err(c))}`);
  return b.post;
}
async function sign(u, ids, variant = 'display') {
  const r = await http('POST', '/functions/v1/sign-images', { token: u.token, json: { post_ids: ids, variant } });
  const j = json(r);
  return { status: r.status, urls: j && typeof j.urls === 'object' && j.urls ? j.urls : {}, expires_in: j?.expires_in, r };
}
const dlUrl = (url) => fetch(url, { signal: AbortSignal.timeout(30000) }).then(async (r) => ({ status: r.status, buf: Buffer.from(await r.arrayBuffer()) })).catch(() => ({ status: 0, buf: Buffer.alloc(0) }));
async function signedBytes(u, id, variant = 'display') {
  const s = await sign(u, [id], variant); const url = s.urls[id];
  if (typeof url !== 'string') return { has: false, exact: false, status: s.status };
  const d = await dlUrl(url);
  return { has: true, exact: d.status === 200 && d.buf.equals(variant === 'display' ? DISPLAY_BYTES : THUMB_BYTES), status: s.status };
}
// "gets nothing" must be a real answer (200 empty or 403), never a vacuous 429 / 5xx / network error
async function getsNothing(u, id) { const s = await sign(u, [id]); return [200, 403].includes(s.status) && !s.urls[id]; }
const listOnce = (u, args = {}) => u.client.rpc('list_my_contributions', args);
async function pageAll(u) {
  const ids = []; let args = { p_limit: 1 };
  for (let i = 0; i < 60; i++) {
    const r = await listOnce(u, args); const row = r.data?.[0];
    if (r.error || !row) { if (r.error) ids.push(`ERR:${clean(err(r))}`); break; }
    ids.push(row.post_id);
    args = { p_limit: 1, p_before_date: row.local_date, p_before_committed: row.committed_at, p_before_id: row.post_id };
  }
  return ids;
}
const stateOf = async (u, request) => (await u.client.rpc('get_submission_state', { p_request: request })).data ?? [];
const lifetimeOf = (url) => { try { const tok = new URL(url).searchParams.get('token') ?? ''; const p = JSON.parse(Buffer.from(tok.split('.')[1] ?? '', 'base64url').toString('utf8')); return typeof p.iat === 'number' ? p.exp - p.iat : p.exp - Math.floor(Date.now() / 1000); } catch { return null; } };
async function section(name, fn) {
  console.log(`\n=== ${name} ===`);
  try { await fn(); }
  catch (e) {
    if (e instanceof Abort) throw e;
    if (e instanceof Skip) { skipped++; console.log(`SKIP  ${e.message}`); }
    else { fail++; console.log(`FAIL  section aborted: ${clean(e?.message ?? e)}`); }
  }
}

// ---------- the suite ----------
const mkz = (n, z) => ({ ...mk(n, z.tz), zone: z, endMs: z.endMs });
const [A, B, C, E, R] = [mkz('a', PICK.A), mkz('b', PICK.G), mkz('c', PICK.G), mkz('e', PICK.G), mkz('r', PICK.G)];
const T = { ...mkz('t', PICK.T1), endMs: Math.min(PICK.T1.endMs, PICK.T2.endMs) };
const X = mkz('x', PICK.X), D = mkz('d', PICK.D), Q = { ...mk('q', PICK.Q.tz), zone: PICK.Q, endMs: Infinity };
const users = [A, B, C, T, E, R, X, D, Q];
const S = {};          // posts and circles shared between sections
const endChecks = [];  // objects that must STILL exist (and be signable) after the whole wait phase
let aborted = null;
// Checkpoint before every posting section: the suite must finish its submissions inside the active section of every user.
function checkpoint(label) {
  const m = Math.floor((Math.min(...users.map((u) => u.endMs)) - Date.now()) / 60000);
  note(`checkpoint (${label}): ${m} minutes left in the tightest active section`);
  if (m < 12) throw new Abort(`section margin gone before ${label}: only ${m} minutes left in the tightest active section; stopping and cleaning up. Run again at another time of day.`);
}
// the backend's section arithmetic must match the zone-selection assumption (06:00 start, 4 equal sections), else the picks are meaningless
function assertSections(o, z, who) {
  const ok = !!o && o.section_count === N_SECTIONS && o.current_section === z.k && o.section_available === true
    && Math.abs(Date.parse(o.section_starts_at) - z.startMs) <= 3000 && Math.abs(Date.parse(o.section_ends_at) - z.endMs) <= 3000;
  check(`${who}: the backend's current section (number, start, end, count 4) matches the 06:00-midnight, 4-equal-sections computation for zone ${z.tz}`, ok,
    `section=${o?.current_section} expected ${z.k}; count=${o?.section_count}; available=${o?.section_available}; start off by ${o ? Math.round((Date.parse(o.section_starts_at) - z.startMs) / 1000) : '?'} s; end off by ${o ? Math.round((Date.parse(o.section_ends_at) - z.endMs) / 1000) : '?'} s`);
  if (!ok) throw new Abort(`the backend's section arithmetic does not match the assumed policy (active day from 06:00, ${N_SECTIONS} equal sections) for zone ${z.tz}; the rest of the suite would be meaningless`);
}
const todaySections = async (u, circle) => ((await u.client.rpc('get_today_sections')).data ?? []).filter((r) => r.circle_id === circle).sort((a, b) => a.section - b.section);

try {
  const existing = await admin.auth.admin.listUsers({ perPage: 200 });
  if ((existing.data?.users ?? []).some((u) => (u.email ?? '').startsWith('zz-int-'))) { console.error('Leftover synthetic users exist; run cleanup first (cleanup.sql).'); process.exit(2); }

  console.log('=== setup: nine synthetic users with real sessions (A author, B member, C churn/in-flight, T two-sections, E former, R removed, X other member, D deleted account, Q quiet hours), each in a zone chosen for its time of day ===');
  for (const u of users) {
    const r = await admin.auth.admin.createUser({ email: u.email, email_confirm: true, user_metadata: { timezone: u.tz } });
    u.id = r.data?.user?.id ?? '';
    const s = await signIn(u); u.token = s.token;
    const on = await u.client.rpc('complete_onboarding', { p_display_name: `E2E ${u.n}`, p_time_zone: u.tz, p_age_confirmed: true });
    check(`setup: user ${u.n} (${u.tz}) created, signed in with a real session and onboarded`, !r.error && s.ok && !on.error, clean(err(r) || s.detail || err(on)));
  }
  if (!users.every((u) => u.id && u.token)) throw new Abort('a synthetic user could not be created or signed in');
  accountSubjects.push(D.id);

  // =====================================================================================================================
  await section('A. capture eligibility in the ACTIVE SECTION through PostgREST (text argument p_captured_local)', async () => {
    checkpoint('section A');
    const cA = S.ka = await mkCircle(A, 'E2E capture');
    const o = await opts(A, cA);
    if (!o || o.current_section === null || o.current_section === undefined) throw new Abort(`a freshly created circle has NO current submission section for its creator (zone ${A.tz}, expected section ${A.zone.k}); the zone selection or the policy assumption is wrong`);
    assertSections(o, A.zone, 'A');
    const k = o.current_section, secStart = Date.parse(o.section_starts_at), secEnd = Date.parse(o.section_ends_at), sLen = SEC_S * 1000;
    const sNow = serverNow();                                                        // learned from the options call above
    const zNow = zoneNow(A.tz, sNow), offMin = Math.round(zNow.offsetMs / 60000);
    const localStr = (ms) => zoneLessLocal(ms, A.tz);                                // wall clock of A's zone
    const quietInstant = sNow - zNow.todS * 1000 + 3 * 3600000;                      // 03:00 local today: before the active day
    note(`A: zone ${A.tz}, section ${k} of ${o.section_count}, ${Math.round((secEnd - Date.now()) / 60000)} minutes left`);
    const tIn = Math.max(Math.ceil(secStart / 1000) * 1000, Math.floor(serverNow() / 1000) * 1000 - 120000);  // inside the active section, never in the future
    // zone-less captures are read in the circle's frozen zone: `base` must be A's wall clock, never the UTC one
    const base = localStr(tIn);
    const baseAt = resolveZoneLess(base, A.tz);
    check('fixture: the zone-less base capture time resolves, in the user zone, to an instant inside the active section', baseAt >= secStart && baseAt < secEnd && Math.abs(baseAt - tIn) < 1000, `base=${base} resolves to ${new Date(baseAt).toISOString()}, section ${new Date(secStart).toISOString()}..${new Date(secEnd).toISOString()}`);
    const lib = (local, offset) => ({ source: 'library', local, offset });
    const rejects = [
      ['the PREVIOUS section (its middle, explicit offset)', lib(localStr(secStart - sLen / 2), offMin), /capture_outside_section/],
      ['one second before the active section started (offset 0)', lib(fmtLocal(Math.floor(secStart / 1000) * 1000 - 1000), 0), /capture_outside_section/],
      ['the previous section as a zone-less local time (resolved in the frozen window zone)', lib(localStr(secStart - sLen / 2)), /capture_outside_section/],
      ['00:00-06:00 local today (03:00, explicit offset): outside the active day', lib(localStr(quietInstant), offMin), /capture_outside_section/],
      ['00:00-06:00 local today (03:00, zone-less)', lib(localStr(quietInstant)), /capture_outside_section/],
      ...(k >= 3 ? [['earlier today, two sections back (explicit offset)', lib(localStr(secStart - sLen - sLen / 2), offMin), /capture_outside_section/]] : []),
      ['10 minutes in the future (beyond the 2-minute skew)', lib(fmtLocal(serverNow() + 600000), 0), /capture_in_future/],
      ['library with no captured time at all', { source: 'library' }, /capture_time_missing/],
      ['trailing Z', lib(`${base}Z`), /capture_time_invalid/],
      ['trailing +05:30', lib(`${base}+05:30`), /capture_time_invalid/],
      ["the word 'now'", lib('now'), /capture_time_invalid/],
      ["the word 'today'", lib('today'), /capture_time_invalid/],
      ["the word 'epoch'", lib('epoch'), /capture_time_invalid/],
      ['empty string', lib(''), /capture_time_invalid/],
      ['date only', lib(base.slice(0, 10)), /capture_time_invalid/],
      ['slashes instead of dashes', lib(base.replace(/-/g, '/')), /capture_time_invalid/],
      ['7 fractional digits', lib(`${base}.1234567`), /capture_time_invalid/],
      ['leading space', lib(` ${base}`), /capture_time_invalid/],
      ['impossible date (Feb 30)', lib('2026-02-30T10:00:00'), /capture_time_invalid/],
      ['impossible month 13', lib('2026-13-01T10:00:00'), /capture_time_invalid/],
      ['hour 24 (the cast would silently roll to the next day)', lib(`${base.slice(0, 10)}T24:00:00`), /capture_time_invalid/],
      ['offset +841 minutes', lib(base, 841), /capture_time_invalid/],
      ['offset -841 minutes', lib(base, -841), /capture_time_invalid/],
      ['offset 7 (not a multiple of 15)', lib(base, 7), /capture_time_invalid/],
      ["capture source 'gallery'", { source: 'gallery', local: base }, /invalid_capture_source/],
      ['capture source null', { source: null, local: base }, /invalid_capture_source/],
      // camera captures follow the same strict rule (docs/PHASE4_PLAN.md section 0.11)
      ['camera with no capture time (source omitted)', { noCapture: true }, /capture_time_missing/],
      ["camera with no capture time (source 'camera')", { source: 'camera', noCapture: true }, /capture_time_missing/],
      ['camera with only an offset and no capture time', { source: 'camera', offset: 0, noCapture: true }, /capture_time_missing/],
      ['camera with a garbage time and offset (no longer ignored)', { source: 'camera', local: 'not a time', offset: 9999 }, /capture_time_invalid/],
      ['camera captured in the PREVIOUS section (its middle), no expected section', camAt(secStart - sLen / 2), /capture_outside_section/],
      ['camera captured one second before the active section started, no expected section', camAt(secStart - 1000), /capture_outside_section/],
      ['camera captured 3 minutes in the future (beyond the 2-minute skew)', () => camAt(serverNow() + 180000), /capture_in_future/],
    ];
    for (const [label, o2, re] of rejects) {
      const b = await begin(A, cA, typeof o2 === 'function' ? o2() : o2);   // a function is evaluated at send time
      const st = await stateOf(A, b.request);
      const msg = `${b.r.error?.message ?? ''} ${b.r.error?.details ?? ''}`;
      check(`rejected: ${label}; and it left no daily_posts row`, !b.post && re.test(msg) && st.length === 0, `post=${!!b.post} err=${clean(err(b.r))} stateRows=${st.length}`);
    }
    const after = await opts(A, cA);
    const listed = (await listOnce(A)).data ?? [];
    check('all rejections together consumed nothing: the section is still the same, still available, nothing used, nothing listed', after?.current_section === k && after?.section_available === true && after?.used === o.used && listed.every((x) => x.circle_id !== cA), `section=${after?.current_section} available=${after?.section_available} used ${o.used}->${after?.used}`);
    const ts0 = await todaySections(A, cA);
    check('get_today_sections: four sections numbered 1-4; earlier ones missed, the current one open, later ones upcoming; the next opening is the end of the current section', ts0.length === N_SECTIONS && ts0.every((r) => r.section_count === N_SECTIONS && r.state === (r.section < k ? 'missed' : r.section === k ? 'open' : 'upcoming')) && (k === N_SECTIONS ? after?.next_section_starts_at === null : Math.abs(Date.parse(after?.next_section_starts_at) - secEnd) <= 2000), ts0.map((r) => `${r.section}:${r.state}`).join(' '));

    // expected section and date (migration 20): reject-only; a mismatch creates nothing, a match behaves normally
    const today = (await opts(A, cA))?.local_date;
    const shiftDay = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
    for (const [label, o3, re] of [
      ['another section than the active one', { expectSection: (k % N_SECTIONS) + 1, expectDate: today }, /section_changed/],
      ['yesterday as the expected story date', { expectSection: k, expectDate: shiftDay(today, -1) }, /section_changed/],
      ['an expected section outside 1..6', { expectSection: 7, expectDate: today }, /invalid_request/],
      ['camera captured in the previous section, expecting the ACTIVE section', { ...camAt(secStart - sLen / 2), expectSection: k, expectDate: today }, /capture_outside_section/],
      ['camera captured one second before the active section, expecting the ACTIVE section', { ...camAt(secStart - 1000), expectSection: k, expectDate: today }, /capture_outside_section/],
      ['camera captured in the previous section, expecting that PREVIOUS section (the expectation is checked first)', { ...camAt(secStart - sLen / 2), expectSection: k === 1 ? N_SECTIONS : k - 1, expectDate: today }, /section_changed/],
    ]) {
      const b = await begin(A, cA, o3);
      const msg = `${b.r.error?.message ?? ''} ${b.r.error?.details ?? ''}`;
      check(`rejected expectation: ${label}; nothing created`, !b.post && re.test(msg) && (await stateOf(A, b.request)).length === 0, `post=${!!b.post} err=${clean(err(b.r))}`);
    }
    const serverRows = await todaySections(A, cA);
    check('get_today_sections and get_submission_options report the server clock', serverRows.every((r) => Number.isFinite(Date.parse(r.server_now))) && Number.isFinite(Date.parse((await opts(A, cA))?.server_now)));

    const afterExp = await opts(A, cA);
    check('the refused expectations and previous-section camera captures used nothing: same used count, section still available', afterExp?.used === o.used && afterExp?.section_available === true, `used ${o.used}->${afterExp?.used} available=${afterExp?.section_available}`);

    // accepted cases: ONE live contribution per section, so each case replaces the previous one (privacy delete frees the open section)
    const cam = await begin(A, cA, { expectSection: k, expectDate: today });
    check('camera captured now (inside the active section) is accepted and is pending', !!cam.post && cam.post.status === 'pending', clean(err(cam.r)));
    const stCam = (await stateOf(A, cam.request))[0];
    check('the camera capture is stored with source camera_client', stCam?.captured_at_source === 'camera_client', `source=${stCam?.captured_at_source}`);
    if (cam.post) {
      const retry = { request: cam.request, source: 'camera', local: cam.local, offset: cam.offset, expectSection: k, expectDate: today };
      const same = await begin(A, cA, retry);
      check('idempotent camera retry with the SAME request id and the SAME instant returns the same post', same.post?.id === cam.post.id, clean(err(same.r)));
      const other = await begin(A, cA, { ...retry, ...camAt(Date.parse(`${cam.local}Z`) - 1000) });
      check('the same camera request id with a DIFFERENT instant (still inside the section) is an idempotency_conflict', !other.post && /idempotency_conflict/.test(err(other.r)), clean(err(other.r)));
      const bare = await begin(A, cA, { ...retry, local: undefined, offset: undefined, noCapture: true });
      check('a camera retry without a capture time is refused (capture_time_missing)', !bare.post && /capture_time_missing/.test(err(bare.r)), clean(err(bare.r)));
      const kept = await stateOf(A, cam.request);
      check('the retries left exactly the original pending post', kept.length === 1 && kept[0].post_id === cam.post.id && kept[0].status === 'pending', `rows=${kept.length} status=${kept[0]?.status}`);
    }
    check('the pending post belongs to the active section and expires no later than the section end', cam.post && stCam?.section === k && Math.abs(Date.parse(stCam.section_ends_at) - secEnd) <= 2000 && cam.post.expires <= secEnd + 1500 && cam.post.expires > Date.now(), `section=${stCam?.section} expires-end=${cam.post ? Math.round((cam.post.expires - secEnd) / 1000) : '?'} s`);
    const dup1 = await begin(A, cA);
    check('a second camera capture in the same section is refused while the first is pending (section_in_progress) and leaves no row', !dup1.post && /section_in_progress/.test(err(dup1.r)) && (await stateOf(A, dup1.request)).length === 0, clean(err(dup1.r)));
    const dup2 = await begin(A, cA, { source: 'library', local: base });
    check('a valid library capture in the same section is refused as well (section_in_progress)', !dup2.post && /section_in_progress/.test(err(dup2.r)), clean(err(dup2.r)));
    const mid = await opts(A, cA);
    check('options while the section is in progress: section_available false, used 1', mid?.section_available === false && mid?.used === 1, `available=${mid?.section_available} used=${mid?.used}`);
    if (cam.post) check('the pending post is abandoned with delete_contribution and the OPEN section is available again', !(await A.client.rpc('delete_contribution', { p_post: cam.post.id })).error && (await opts(A, cA))?.section_available === true);
    const libOff = await begin(A, cA, { source: 'library', local: fmtLocal(tIn + 330 * 60000), offset: 330 });
    check('library photo with an explicit +05:30 offset (local = instant + 330 min) is accepted for a time inside the active section', !!libOff.post, clean(err(libOff.r)));
    if (libOff.post) {
      const again = await begin(A, cA, { request: libOff.request, source: 'library', local: fmtLocal(tIn + 330 * 60000), offset: 330 });
      check('idempotent retry with the SAME request id and SAME capture inputs returns the same post (checked before any section rule) and uses nothing more', again.post?.id === libOff.post.id, clean(err(again.r)));
      const diffTime = await begin(A, cA, { request: libOff.request, source: 'library', local: fmtLocal(tIn + 330 * 60000 + 1000), offset: 330 });
      check('the same request id with a different capture time (still inside the section) is an idempotency_conflict', !diffTime.post && /idempotency_conflict/.test(err(diffTime.r)), clean(err(diffTime.r)));
      const diffSrc = await begin(A, cA, { request: libOff.request, source: 'camera', local: libOff.local, offset: libOff.offset });
      check('the same request id re-sent as a camera capture of the same instant is an idempotency_conflict', !diffSrc.post && /idempotency_conflict/.test(err(diffSrc.r)), clean(err(diffSrc.r)));
      const diffOff = await begin(A, cA, { request: libOff.request, source: 'library', local: base });
      check('the same request id re-sent without the offset (different source) is an idempotency_conflict', !diffOff.post && /idempotency_conflict/.test(err(diffOff.r)), clean(err(diffOff.r)));
      check('the offset capture is stored as library_exif_offset', (await stateOf(A, libOff.request))[0]?.captured_at_source === 'library_exif_offset');
      await A.client.rpc('delete_contribution', { p_post: libOff.post.id });
    }
    const libLocal = await begin(A, cA, { source: 'library', local: localStr(tIn) });
    check('library photo with a zone-less local time inside the active section is accepted (resolved in the frozen zone of the window)', !!libLocal.post, clean(err(libLocal.r)));
    if (libLocal.post) {
      check('the zone-less capture is stored as library_exif_local', (await stateOf(A, libLocal.request))[0]?.captured_at_source === 'library_exif_local');
      await A.client.rpc('delete_contribution', { p_post: libLocal.post.id });
    }
    // a READY contribution uses the section up
    const shot = await begin(A, cA, { source: 'camera' });
    check('a camera capture taken now is accepted again in the freed section', !!shot.post, clean(err(shot.r)));
    if (!shot.post) throw new Error('cannot continue the section A flow without a pending post');
    check('setup: both objects uploaded', (await putBoth(A, shot.post)).ok);
    const done = await commit(A, shot.post, 'g');
    check('commit makes the contribution ready', !done.error && done.data === 'ready', clean(err(done)));
    const storedShot = ((await listOnce(A, { p_limit: 50 })).data ?? []).find((x) => x.post_id === shot.post.id);
    check('the ready camera post keeps source camera_client and exactly the capture instant that was sent', (await stateOf(A, shot.request))[0]?.captured_at_source === 'camera_client' && Date.parse(storedShot?.captured_at) === Date.parse(`${shot.local}Z`), `off by ${storedShot ? Date.parse(storedShot.captured_at) - Date.parse(`${shot.local}Z`) : '?'} ms`);
    const used1 = await begin(A, cA), used2 = await begin(A, cA, { source: 'library', local: base });
    check('a second contribution in an already used section is refused (section_already_used), for camera and for library, leaving no row', !used1.post && !used2.post && /section_already_used/.test(err(used1.r)) && /section_already_used/.test(err(used2.r)) && (await stateOf(A, used1.request)).length === 0, `${clean(err(used1.r))} / ${clean(err(used2.r))}`);
    const full = await opts(A, cA);
    check('options after a ready post: section_available false, used 1', full?.section_available === false && full?.used === 1);
    const ts1 = await todaySections(A, cA);
    check('get_today_sections shows the current section as used with the post, the others unchanged', ts1.find((r) => r.section === k)?.state === 'used' && ts1.find((r) => r.section === k)?.post_id === shot.post.id && ts1.filter((r) => r.section !== k).every((r) => r.state === (r.section < k ? 'missed' : 'upcoming')), ts1.map((r) => `${r.section}:${r.state}`).join(' '));
    check('list_my_contributions reports the section of the post', ((await listOnce(A, { p_limit: 50 })).data ?? []).find((x) => x.post_id === shot.post.id)?.section === k);
    const rm = await A.client.rpc('remove_submission', { p_post: shot.post.id });
    check('remove_submission works while the original section is open', !rm.error, clean(err(rm)));
    check('after the removal the same still-open section can be used again (remove-then-resubmit)', (await opts(A, cA))?.section_available === true);
    const resub = await begin(A, cA);
    check('remove-then-resubmit in the same open section succeeds', !!resub.post, clean(err(resub.r)));
    if (resub.post) await A.client.rpc('delete_contribution', { p_post: resub.post.id });
    expectGone('section A: the abandoned/removed test post objects are physically removed by the scheduled worker', 180000, { paths: [shot.post.display, shot.post.thumb] });
  });

  // =====================================================================================================================
  await section('Q. quiet hours (00:00-06:00 local): nothing can be submitted and nothing is created', async () => {
    const zq = zoneNow(Q.tz);
    if (zq.todS >= DAY_START_S) throw new Skip(`the quiet-hours zone moved out of 00:00-06:00 during the run (local time is now ${Math.floor(zq.todS / 3600)}h)`);
    const kq = await mkCircle(Q, 'E2E quiet');
    const o = await opts(Q, kq);
    const next6 = Date.now() - zq.todS * 1000 + DAY_START_S * 1000;
    check('quiet hours: options have no current section, nothing is available, the next section opens at local 06:00 and the day has 4 sections', !!o && (o.current_section === null || o.current_section === undefined) && o.section_available === false && o.section_count === N_SECTIONS && Math.abs(Date.parse(o.next_section_starts_at) - next6) <= 3000, `section=${o?.current_section} available=${o?.section_available} count=${o?.section_count} next off by ${o?.next_section_starts_at ? Math.round((Date.parse(o.next_section_starts_at) - next6) / 1000) : '?'} s`);
    const ts = await todaySections(Q, kq);
    check('get_today_sections in quiet hours: all four sections are upcoming, the first starts at local 06:00', ts.length === N_SECTIONS && ts.every((r) => r.state === 'upcoming') && Math.abs(Date.parse(ts[0]?.starts_at) - next6) <= 3000, ts.map((r) => `${r.section}:${r.state}`).join(' '));
    const cam = await begin(Q, kq);
    check('a camera capture in quiet hours is refused (no_open_section) and creates nothing', !cam.post && /no_open_section/.test(err(cam.r)) && (await stateOf(Q, cam.request)).length === 0, clean(err(cam.r)));
    const libr = await begin(Q, kq, { source: 'library', local: fmtLocal(serverNow() - 60000 + zq.offsetMs), offset: Math.round(zq.offsetMs / 60000) });
    check('a library capture in quiet hours is refused (no_open_section) and creates nothing', !libr.post && /no_open_section/.test(err(libr.r)) && (await stateOf(Q, libr.request)).length === 0, clean(err(libr.r)));
    check('nothing was used or listed for the quiet-hours member', (await opts(Q, kq))?.used === 0 && ((await listOnce(Q)).data ?? []).length === 0);
  });

  // =====================================================================================================================
  await section('A2. the same photo against two circles whose sections differ (the author changes zone between creating them)', async () => {
    checkpoint('section A2');
    const k1 = await mkCircle(T, 'E2E section one');
    const o1 = await opts(T, k1);
    assertSections(o1, PICK.T1, 'T circle 1');
    const tz = await T.client.rpc('set_timezone', { p_time_zone: PICK.T2.tz });
    if (tz.error) throw new Skip(`cannot change the time zone to build circles with different sections: ${clean(err(tz))}`);
    const k2 = await mkCircle(T, 'E2E section two');
    const o2 = await opts(T, k2);
    assertSections(o2, PICK.T2, 'T circle 2');
    const s1 = Date.parse(o1.section_starts_at), s2 = Date.parse(o2.section_starts_at);
    const t = Math.floor(Math.max(s1, s2) / 1000) * 1000 - 1000;     // a second before the later section opened: inside the earlier one only
    const inSec = (o) => t >= Date.parse(o.section_starts_at) && t < Date.parse(o.section_ends_at);
    const local = fmtLocal(t);
    const b1 = await begin(T, k1, { source: 'library', local, offset: 0 });
    const b2 = await begin(T, k2, { source: 'library', local, offset: 0 });
    check('the same photo (same instant) is accepted exactly where its instant lies inside that circle\'s ACTIVE section and rejected (capture_outside_section) where it does not (circle 1)', !!b1.post === inSec(o1) && (!!b1.post || /capture_outside_section/.test(err(b1.r))), `expected ${inSec(o1)} got ${!!b1.post} ${clean(err(b1.r))}`);
    check('the same photo (same instant) is accepted exactly where its instant lies inside that circle\'s ACTIVE section and rejected (capture_outside_section) where it does not (circle 2)', !!b2.post === inSec(o2) && (!!b2.post || /capture_outside_section/.test(err(b2.r))), `expected ${inSec(o2)} got ${!!b2.post} ${clean(err(b2.r))}`);
    check('the pair really differs (one accepted, one rejected)', !!b1.post !== !!b2.post);
    const rejectedCircle = b1.post ? k2 : k1, rejectedReq = b1.post ? b2.request : b1.request;
    check('the rejected request left no row', (await stateOf(T, rejectedReq)).length === 0);
    const camOther = await begin(T, rejectedCircle);
    check('sections are independent per circle: the rejection consumed nothing, a camera capture in the rejected circle succeeds while the other circle has its own pending post', !!camOther.post, clean(err(camOther.r)));
    for (const b of [b1, b2, camOther]) if (b.post) await T.client.rpc('delete_contribution', { p_post: b.post.id });
    // the same CAMERA capture (same instant) against both circles
    const m1 = await begin(T, k1, camAt(t)), m2 = await begin(T, k2, camAt(t));
    for (const [n, b, o] of [[1, m1, o1], [2, m2, o2]]) {
      check(`the same camera capture is accepted exactly where it lies inside that circle's ACTIVE section and rejected (capture_outside_section) where it does not (circle ${n})`, !!b.post === inSec(o) && (!!b.post || /capture_outside_section/.test(err(b.r))), `expected ${inSec(o)} got ${!!b.post} ${clean(err(b.r))}`);
      const st = await stateOf(T, b.request);
      check(`circle ${n}: ${b.post ? 'the accepted camera capture is stored as camera_client' : 'the rejected camera capture left no row'}`, b.post ? st[0]?.captured_at_source === 'camera_client' : st.length === 0, `rows=${st.length} source=${st[0]?.captured_at_source}`);
    }
    check('the camera pair really differs (one accepted, one rejected)', !!m1.post !== !!m2.post);
    for (const b of [m1, m2]) if (b.post) await T.client.rpc('delete_contribution', { p_post: b.post.id });
  });

  // =====================================================================================================================
  await section('A3. churn cap: at most 5 rows per circle, member, date and section', async () => {
    checkpoint('section A3');
    const cc = await mkCircle(C, 'E2E churn');
    // more previous-section camera captures than the cap of 5, with and without an expected section: none may count
    const co = await opts(C, cc);
    if (!co?.section_starts_at) throw new Error('no active section for the churn circle');
    let refused = 0, rows = 0;
    for (let i = 0; i < 6; i++) {
      const b = await begin(C, cc, { ...camAt(Date.parse(co.section_starts_at) - 1000), ...(i % 2 ? { expectSection: co.current_section, expectDate: co.local_date } : {}) });
      if (!b.post && /capture_outside_section/.test(err(b.r))) refused++;
      rows += (await stateOf(C, b.request)).length;
    }
    const co2 = await opts(C, cc);
    check('six previous-section camera captures (with and without expected section) are all refused (capture_outside_section), create nothing and use nothing', refused === 6 && rows === 0 && co2?.used === 0 && co2?.section_available === true, `refused=${refused} rows=${rows} used=${co2?.used} available=${co2?.section_available}`);
    let ok = 0;
    for (let i = 0; i < 5; i++) {
      const b = await begin(C, cc);
      if (b.post && !(await C.client.rpc('delete_contribution', { p_post: b.post.id })).error) ok++;
    }
    check('five begin-then-abandon cycles in one section are allowed (the refused previous-section captures did not count)', ok === 5, `cycles=${ok}`);
    const sixth = await begin(C, cc);
    check('the sixth row in the same circle and section is refused (section_attempts_exhausted) and creates nothing', !sixth.post && /section_attempts_exhausted/.test(err(sixth.r)) && (await stateOf(C, sixth.request)).length === 0, clean(err(sixth.r)));
  });

  // =====================================================================================================================
  await section('B. full submission: begin, upload (no upsert), commit, reconcile, sign, list, captions', async () => {
    checkpoint('section B');
    const k1 = S.k1 = await mkCircle(A, 'E2E main');
    check('setup: B joins circle 1 as a member', await joinCircle(A, B, k1));
    const o1 = await opts(A, k1);
    const b1 = await begin(A, k1);
    if (!b1.post) throw new Error(`begin failed: ${clean(err(b1.r))}`);
    const P1 = S.P1 = b1.post;
    const early = await commit(A, P1, null);
    check('commit with no objects uploaded is refused (objects_missing)', /objects_missing/.test(err(early)), clean(err(early)));
    const d1 = await upload(A.token, P1.display, DISPLAY_BYTES);
    check('author uploads the display WebP without upsert', d1.status === 200, errClass(d1));
    const dup = await upload(A.token, P1.display, THUMB_BYTES);
    check('a second upload to the same path returns "already exists"', isDuplicate(dup), errClass(dup));
    check('the duplicate did not change the stored bytes', await intact(P1.display, DISPLAY_BYTES));
    const t1 = await upload(A.token, P1.thumb, THUMB_BYTES);
    check('author uploads the thumb WebP without upsert', t1.status === 200, errClass(t1));
    const stPending = await stateOf(A, b1.request);
    check('get_submission_state for a request that began but never committed shows pending', stPending.length === 1 && stPending[0].status === 'pending' && stPending[0].post_id === P1.id);
    const again = await begin(A, k1);
    check('a second contribution in the same circle and section is refused while this one is pending (section_in_progress)', !again.post && /section_in_progress/.test(err(again.r)), clean(err(again.r)));
    // captions are counted in code points (never bytes or UTF-16 units); the configured limit is 100
    const over1 = await commit(A, P1, '\u{1F600}'.repeat(101));
    check('a caption of 101 emoji is refused (invalid_caption)', /invalid_caption/.test(err(over1)), clean(err(over1)));
    const over2 = await commit(A, P1, 'a'.repeat(101));
    check('a caption of 101 ASCII characters is refused (invalid_caption)', /invalid_caption/.test(err(over2)), clean(err(over2)));
    check('after the refusals the post is still pending and holds its section', (await stateOf(A, b1.request))[0]?.status === 'pending');
    const c1 = await commit(A, P1, '\u{1F600}'.repeat(100));
    check('a caption of exactly 100 emoji (200 UTF-16 units, 400 bytes) is accepted: code points are counted', !c1.error && c1.data === 'ready', clean(err(c1)));
    check('commit is idempotent for identical input and refuses different input (already_committed)', (await commit(A, P1, '\u{1F600}'.repeat(100))).data === 'ready' && /already_committed/.test(err(await commit(A, P1, 'different'))));
    const stReady = await stateOf(A, b1.request);
    check('get_submission_state reconciles to ready for the committed request (same post id, section of the active section)', stReady.length === 1 && stReady[0].status === 'ready' && stReady[0].post_id === P1.id && stReady[0].section === o1?.current_section);
    const used = await begin(A, k1);
    check('a new contribution in the used section is refused (section_already_used)', !used.post && /section_already_used/.test(err(used.r)), clean(err(used.r)));
    check('a request id that was never begun returns no row', (await stateOf(A, randomUUID())).length === 0);
    check("another user's request id returns no row (B and C ask for A's request)", (await stateOf(B, b1.request)).length === 0 && (await stateOf(C, b1.request)).length === 0);

    const s1 = await sign(A, [P1.id], 'display');
    const u1 = s1.urls[P1.id];
    check('sign-images returns a URL for the author\'s ready post with expires_in 300', s1.status === 200 && typeof u1 === 'string' && s1.expires_in === 300, errClass(s1.r));
    if (typeof u1 === 'string') {
      const life = lifetimeOf(u1);
      check('the signed URL token has a 300 second lifetime (exp - iat, or exp - now within 5 s of 300)', life === 300 || (life !== null && life >= 295 && life <= 300), `lifetime=${life}`);
      const dl = await dlUrl(u1);
      check('the display URL downloads the exact display bytes', dl.status === 200 && dl.buf.equals(DISPLAY_BYTES), `status=${dl.status}`);
    }
    check('the thumb URL downloads the exact thumb bytes (not the display bytes)', (await signedBytes(A, P1.id, 'thumb')).exact);
    check('B (member of the same circle) gets no URL for A\'s post', await getsNothing(B, P1.id));
    check('C (stranger) gets no URL for A\'s post', await getsNothing(C, P1.id));

    // a second ready post in ANOTHER circle (sections are per circle); its caption has an emoji and an accent
    const k2 = S.k2 = await mkCircle(A, 'E2E second');
    const P2 = S.P2 = await readyPost(A, k2, 'Hello \u{1F600} é');
    check('a second circle has its own section: the same member contributes there independently', !!P2);

    const full = await listOnce(A, { p_limit: 50 });
    const rows = full.data ?? [];
    const byId = new Map(rows.map((r) => [r.post_id, r]));
    check('list_my_contributions shows both ready posts with width, height, circle, section and can_remove', [P1, P2].every((p) => byId.has(p.id)) && byId.get(P1.id)?.width === 1 && byId.get(P1.id)?.height === 1 && byId.get(P1.id)?.circle_id === k1 && byId.get(P1.id)?.can_remove === true && byId.get(P1.id)?.section === o1?.current_section, clean(err(full)));
    check('captions round-trip exactly (100 emoji = 100 code points; emoji + accent)', cps(byId.get(P1.id)?.caption ?? '') === 100 && byId.get(P2.id)?.caption === 'Hello \u{1F600} é');
    const paged = await pageAll(A);
    check('keyset pagination with limit 1 visits every post exactly once, in the same order as one full page (two posts, two circles)', paged.length >= 2 && JSON.stringify(paged) === JSON.stringify(rows.map((r) => r.post_id)) && new Set(paged).size === paged.length, `paged=${paged.length} full=${rows.length}`);
    check('a partial keyset (only the date) is refused (invalid_request)', /invalid_request/.test(err(await listOnce(A, { p_before_date: rows[0]?.local_date ?? '2026-01-01' }))));
    check("B lists none of A's contributions", ((await listOnce(B)).data ?? []).length === 0);
    check('list_my_contributions needs a signed-in user (anon key gets an error or nothing)', await (async () => { const r = await newClient(ANON).rpc('list_my_contributions', {}); return !!r.error || (r.data ?? []).length === 0; })());
  });

  // =====================================================================================================================
  await section('C. replacement: a failed replacement keeps the old photo, a successful one retires it', async () => {
    checkpoint('section C');
    const { k1, k2, P1, P2 } = S;
    if (!k1 || !k2 || !P1 || !P2) throw new Skip('section B did not build its posts');
    // failed replacement of P2 (circle 2): begin + upload, never commit
    const used2 = (await opts(A, k2))?.used;
    const r2 = await begin(A, k2, { replaces: P2.id });
    check('begin a replacement of post 2 (in its own, still open section)', !!r2.post && r2.post.id !== P2.id, clean(err(r2.r)));
    if (r2.post) {
      check('the replacement uploads succeed', (await putBoth(A, r2.post)).ok);
      const st = await stateOf(A, r2.request);
      check('get_submission_state shows the abandoned replacement as pending', st.length === 1 && st[0].status === 'pending');
      const old = await signedBytes(A, P2.id);
      check('the OLD photo is still signable and downloads its exact bytes while the replacement is pending', old.has && old.exact);
      check('the pending replacement itself is NOT signable', await getsNothing(A, r2.post.id));
      check('the pending replacement used nothing extra', (await opts(A, k2))?.used === used2, `used ${used2} -> ${(await opts(A, k2))?.used}`);
      const rows = (await listOnce(A, { p_limit: 50 })).data ?? [];
      check('the old post is still listed and the pending replacement is not', rows.some((x) => x.post_id === P2.id) && !rows.some((x) => x.post_id === r2.post.id));
      const abandon = await A.client.rpc('delete_contribution', { p_post: r2.post.id });
      check('the client abandons the pending replacement (delete_contribution) and the old photo is untouched', !abandon.error && (await signedBytes(A, P2.id)).exact, clean(err(abandon)));
      expectGone('the abandoned replacement\'s two objects are physically removed by the scheduled worker', 180000, { paths: [r2.post.display, r2.post.thumb] });
      endChecks.push({ label: 'the old post 2 objects still exist after its failed replacement was abandoned', post: P2, user: A });
    }
    // successful replacement of P1 (circle 1)
    const used1 = (await opts(A, k1))?.used;
    const rep = S.rep = (await begin(A, k1, { replaces: P1.id })).post;
    check('begin a replacement of post 1', !!rep);
    if (rep) {
      check('the replacement uploads succeed', (await putBoth(A, rep)).ok);
      const c = await commit(A, rep, 'replaced');
      check('the replacement commits (ready) inside the original section', !c.error && c.data === 'ready', clean(err(c)));
      check('the OLD post is no longer signable', await getsNothing(A, P1.id));
      check('the NEW post is signable and downloads its exact bytes', (await signedBytes(A, rep.id)).exact);
      const rows = (await listOnce(A, { p_limit: 50 })).data ?? [];
      check('the list shows the new post (same section) and not the replaced one', rows.some((x) => x.post_id === rep.id) && !rows.some((x) => x.post_id === P1.id));
      check('the replacement kept the section occupied (used unchanged)', (await opts(A, k1))?.used === used1);
      expectGone('the replaced post\'s two objects are physically removed by the scheduled worker', 180000, { paths: [P1.display, P1.thumb] });
    }
    console.log('SKIP  section_closed for a replacement after the original section ended: a section lasts 4.5 hours and cannot be ended inside a run without a clock change or waiting hours; covered by the pgTAP suite (migration 19).');
    skipped++;
  });

  // =====================================================================================================================
  await section('D. remove_submission, delete_contribution and cross-circle independence', async () => {
    checkpoint('section D');
    const { k1, P2, rep } = S;
    if (!k1 || !P2 || !rep) throw new Skip('sections B and C did not build their posts');
    const k3 = S.k3 = await mkCircle(A, 'E2E third');
    const PY = await readyPost(A, k3, 'to remove');
    check('setup: the same photo (identical bytes) is ready in circle 1 and circle 2', await intact(rep.display, DISPLAY_BYTES) && await intact(P2.display, DISPLAY_BYTES) && rep.display !== P2.display);
    check("another member (B) cannot remove or delete A's post in circle 1", !!(await B.client.rpc('remove_submission', { p_post: rep.id })).error && !!(await B.client.rpc('delete_contribution', { p_post: rep.id })).error && (await signedBytes(A, rep.id)).exact);
    check("a stranger (C) cannot remove or delete A's post", !!(await C.client.rpc('remove_submission', { p_post: rep.id })).error && !!(await C.client.rpc('delete_contribution', { p_post: rep.id })).error);
    const del = await A.client.rpc('delete_contribution', { p_post: rep.id });
    check('delete_contribution of the circle-1 copy succeeds', !del.error, clean(err(del)));
    check('the deleted copy is no longer signable or listed', await getsNothing(A, rep.id) && !((await listOnce(A, { p_limit: 50 })).data ?? []).some((x) => x.post_id === rep.id));
    check('the circle-2 copy of the same photo is intact: still signable with exact bytes and still listed', (await signedBytes(A, P2.id)).exact && ((await listOnce(A, { p_limit: 50 })).data ?? []).some((x) => x.post_id === P2.id));
    check('the circle-2 copy objects are still physically present', (await objState(P2.display)).s === 'present' && (await objState(P2.thumb)).s === 'present');
    expectGone('delete_contribution: the circle-1 copy objects are physically removed by the scheduled worker', 180000, { paths: [rep.display, rep.thumb] });
    endChecks.push({ label: 'cross-circle independence: the circle-2 copy objects still exist after the circle-1 copy was removed', post: P2, user: A });
    const rm = await A.client.rpc('remove_submission', { p_post: PY.id });
    check('remove_submission (while the original section is open) succeeds', !rm.error, clean(err(rm)));
    check('the removed post is no longer signable or listed', await getsNothing(A, PY.id) && !((await listOnce(A, { p_limit: 50 })).data ?? []).some((x) => x.post_id === PY.id));
    check('removing it again is refused (not_found)', /not_found/.test(err(await A.client.rpc('remove_submission', { p_post: PY.id }))));
    expectGone('remove_submission: the removed post objects are physically removed by the scheduled worker', 180000, { paths: [PY.display, PY.thumb] });
    console.log('SKIP  remove_submission after the section ended (section_closed) while delete_contribution still works and does not reopen the section: a section lasts 4.5 hours and cannot be ended inside a run; covered by the pgTAP suite (migration 19).');
    skipped++;
  });

  // =====================================================================================================================
  await section('G. ACCOUNT DELETION: sessions revoked, every photo object physically removed, another member intact, Auth user disappears', async () => {
    checkpoint('section G');
    const dc1 = await mkCircle(D, 'E2E del one'), dc2 = await mkCircle(D, 'E2E del two');
    const ok1 = await joinCircle(D, X, dc1), ok2 = await joinCircle(D, X, dc2);
    check(`setup: X (zone ${X.tz}) joins both of D's circles (D is in ${D.tz})`, ok1 && ok2);
    const dOpt = await opts(D, dc1);
    if (!dOpt || dOpt.current_section === null || dOpt.current_section === undefined || dOpt.section_available !== true) throw new Error(`the creator D (zone ${D.tz}) has no available section in a fresh circle: the account-deletion fixture cannot be built`);
    // D: one ready post per circle (sections are per circle) plus a PENDING replacement with both objects uploaded
    const d1 = await readyPost(D, dc1, 'd1'), d2 = await readyPost(D, dc2, 'd2');
    const pb = await begin(D, dc2, { replaces: d2.id });
    if (!pb.post) throw new Error(`pending replacement begin failed: ${clean(err(pb.r))}`);
    check('setup: D has 2 ready posts in two circles and a pending replacement with both objects uploaded', (await putBoth(D, pb.post)).ok);
    const dPosts = [d1, d2, pb.post];
    check('D can sign his ready posts before deleting the account', (await signedBytes(D, d1.id)).exact && (await signedBytes(D, d2.id)).exact);
    // another member's contribution in the same circles: X's local date is one day ahead of D's, so X is a joiner whose first day already started
    let xPosts = [];
    if (!PICK.trick) {
      skipped++; console.log("SKIP  no pair of zones with different local dates and an open section exists at this time of day: the \"another member's contribution stays intact\" checks are skipped; every deletion check still runs");
    } else {
      const xo1 = await opts(X, dc1), xo2 = await opts(X, dc2);
      if (xo1?.section_available === true && xo2?.section_available === true) {
        xPosts = [await readyPost(X, dc1, 'x1'), await readyPost(X, dc2, 'x2')];
        check("setup: X (another member) has a ready post in each of D's circles", xPosts.length === 2);
      } else {
        skipped++; console.log(`SKIP  X has no available section in D's circles (circle 1: ${xo1?.section_available} circle 2: ${xo2?.section_available}): the "another member's contribution stays intact" checks are skipped; every deletion check still runs`);
      }
    }
    check('setup: ownership of both circles moves to X so that D owns nothing', (await transfer(D, X, dc1)) && (await transfer(D, X, dc2)));
    const fresh = newClient(ANON);
    const fs = await signIn(D, fresh);
    check('D signs in again: a fresh session', fs.ok, fs.detail);
    const trigger = Date.now();   // the deletion TRIGGER: every deadline below is measured from here
    const gone = await fresh.rpc('request_account_deletion');
    check('D requests account deletion with the fresh session', !gone.error, clean(err(gone)));
    check('immediate denial: D\'s still-valid token lists nothing and gets no signed URL for his own ready post', ((await listOnce(D)).data ?? []).length === 0 && await getsNothing(D, d1.id));
    check('every session was revoked: the refresh token of the old and the fresh client no longer works', !!(await D.client.auth.refreshSession()).error && !!(await fresh.auth.refreshSession()).error);
    check('begin_submission is refused for the deleting account', !!(await begin(D, dc1)).r.error);
    const stillX = xPosts.length ? (await Promise.all(xPosts.map((p) => signedBytes(X, p.id)))).every((s) => s.exact) : true;
    check("another member's (X) contributions in the same circles are signable right now", stillX);
    expectGone('account deletion: ALL of D\'s photo objects (2 ready + 1 pending replacement, 6 objects) are physically removed by the workers', 360000,
      { paths: dPosts.flatMap((p) => [p.display, p.thumb]), users: [D.id] }, trigger);
    waitFor('account deletion: the Auth user eventually disappears', trigger, 360000, async () => {
      const u = await admin.auth.admin.getUserById(D.id);
      const gone_ = !!u.error ? (u.error.status === 404 || /not.?found/i.test(u.error.message ?? '')) : !u.data?.user;
      return { ok: gone_, evidence: { error: gone_ ? undefined : `user still present or lookup failed (${u.error?.status ?? 'ok'})` } };
    }, (ev) => { if (ev?.error) note(ev.error); });
    for (const p of xPosts) endChecks.push({ label: "account deletion: another member's (X) post objects are untouched and still signable", post: p, user: X });
  });

  // =====================================================================================================================
  await section('F. circle deletion by the owner removes every object physically', async () => {
    checkpoint('section F');
    const kf = await mkCircle(A, 'E2E doomed');
    const f1 = await readyPost(A, kf, 'f1');
    const f3b = await begin(A, kf, { replaces: f1.id });
    if (!f3b.post) throw new Error(`pending replacement begin failed: ${clean(err(f3b.r))}`);
    check('setup: one ready post and one pending replacement with objects in the circle', (await putBoth(A, f3b.post)).ok && (await signedBytes(A, f1.id)).exact);
    check('delete_circle with a wrong confirmation name is refused', /confirmation_mismatch/.test(err(await A.client.rpc('delete_circle', { p_circle: kf, p_confirm_name: 'wrong' }))));
    const del = await A.client.rpc('delete_circle', { p_circle: kf, p_confirm_name: 'E2E doomed' });
    check('the owner deletes the circle', !del.error, clean(err(del)));
    check('author access ends with the circle at once: no signed URL and no listing', await getsNothing(A, f1.id) && ((await listOnce(A, { p_limit: 50 })).data ?? []).every((x) => x.circle_id !== kf));
    expectGone('circle deletion: all objects of the circle (1 ready + 1 pending replacement) are physically removed by the workers', 240000, { paths: [f1, f3b.post].flatMap((p) => [p.display, p.thumb]), circles: [kf] });
  });

  // =====================================================================================================================
  await section('E. FORMER and REMOVED members keep (only) their own retained contributions', async () => {
    checkpoint('section E');
    const ce = await mkCircle(E, 'E2E former'), cr = await mkCircle(R, 'E2E removed');
    const PE = await readyPost(E, ce, 'mine e'), PR = await readyPost(R, cr, 'mine r');
    check('setup: B joins both circles and each creator hands ownership to B', await joinCircle(E, B, ce) && await joinCircle(R, B, cr) && await transfer(E, B, ce) && await transfer(R, B, cr));
    const before = ((await listOnce(E)).data ?? []).find((x) => x.post_id === PE.id);
    check('before leaving, E sees the circle name on his contribution and can remove it', typeof before?.circle_name === 'string' && before.can_remove === true, `name=${typeof before?.circle_name} can_remove=${before?.can_remove}`);
    check('E leaves the circle', !(await E.client.rpc('leave_circle', { p_circle: ce })).error);
    check('R is removed from the circle by its owner B', !(await B.client.rpc('remove_member', { p_circle: cr, p_user: R.id })).error);
    for (const [who, u, post, cid] of [['former member E', E, PE, ce], ['removed member R', R, PR, cr]]) {
      const row = ((await listOnce(u)).data ?? []).find((x) => x.post_id === post.id);
      check(`${who} still lists the retained contribution, with no circle name and no remove/replace rights`, !!row && row.circle_name === null && row.can_remove === false && row.can_replace === false, `row=${!!row} name=${row?.circle_name} rm=${row?.can_remove} rp=${row?.can_replace}`);
      check(`${who} can still sign the own retained contribution and download exact bytes`, (await signedBytes(u, post.id)).exact && (await signedBytes(u, post.id, 'thumb')).exact);
      check(`${who} sees nothing of the circle: no members, no circle row`, ((await u.client.rpc('get_circle_members', { p_circle: cid })).data ?? []).length === 0 && ((await u.client.from('circles').select('id').eq('id', cid)).data ?? []).length === 0);
      const others = [S.P1, S.P2, post === PE ? PR : PE].filter(Boolean);
      const dp = await u.client.from('daily_posts').select('id');
      check(`${who} cannot sign anyone else's contributions`, (await Promise.all(others.map((p) => getsNothing(u, p.id)))).every(Boolean));
      check(`${who} cannot read other members' rows through the Data API`, !(dp.data ?? []).some((r) => others.some((p) => p.id === r.id)));
      const dir = await http('GET', `/storage/v1/object/authenticated/photos/${enc(others[0].display)}`, { token: u.token });
      const own = await http('GET', `/storage/v1/object/authenticated/photos/${enc(post.display)}`, { token: u.token });
      check(`${who} gets nothing from direct Storage reads (not the others' object, and no client read path exists even for the own object)`, !(dir.status === 200 && dir.buf.length) && !(own.status === 200 && own.buf.length), `others=${dir.status} own=${own.status}`);
      check(`others cannot sign ${who}'s contribution (B the current owner, A another member, C a stranger)`, (await Promise.all([B, A, C].map((o) => getsNothing(o, post.id)))).every(Boolean));
      const rm = await u.client.rpc('remove_submission', { p_post: post.id });
      check(`${who} cannot use remove_submission any more (needs current membership)`, /not_authorized/.test(err(rm)), clean(err(rm)));
      const del = await u.client.rpc('delete_contribution', { p_post: post.id });
      check(`${who} CAN delete the own retained contribution (delete_contribution)`, !del.error, clean(err(del)));
      check(`${who}: the deleted contribution is no longer signable or listed`, await getsNothing(u, post.id) && ((await listOnce(u)).data ?? []).every((x) => x.post_id !== post.id));
      expectGone(`${who}: the deleted contribution objects are physically removed by the scheduled worker`, 180000, { paths: [post.display, post.thumb] });
    }
  });

  // =====================================================================================================================
  await section('H. membership removal during an in-flight pending submission', async () => {
    checkpoint('section H');
    const ch = await mkCircle(C, 'E2E in flight');
    const b = await begin(C, ch);
    if (!b.post) throw new Error(`begin failed: ${clean(err(b.r))}`);
    const PH = b.post;
    check('setup: C has a pending post with both objects uploaded', (await putBoth(C, PH)).ok);
    check('setup: B joins, C hands ownership to B, B removes C', await joinCircle(C, B, ch) && await transfer(C, B, ch) && !(await B.client.rpc('remove_member', { p_circle: ch, p_user: C.id })).error);
    const cm = await commit(C, PH, 'too late');
    check('the commit is refused after the removal (not_authorized)', /not_authorized/.test(err(cm)), clean(err(cm)));
    check('the refused post never became ready: not signable, state still pending, not listed', await getsNothing(C, PH.id) && (await stateOf(C, b.request))[0]?.status === 'pending' && ((await listOnce(C)).data ?? []).every((x) => x.post_id !== PH.id));
    const nb = await begin(C, ch);
    check('a new begin_submission by the removed member is refused (not_authorized)', !nb.post && /not_authorized/.test(err(nb.r)), clean(err(nb.r)));
    const re = await upload(C.token, PH.display, DISPLAY_BYTES);
    check('a further upload to the pending path is refused (already exists or no longer permitted)', re.status >= 400, errClass(re));
    check('remove_submission is refused for the removed member (needs current membership)', /not_authorized/.test(err(await C.client.rpc('remove_submission', { p_post: PH.id }))));
    const del = await C.client.rpc('delete_contribution', { p_post: PH.id });
    check('the removed member cleans the pending post with delete_contribution', !del.error, clean(err(del)));
    check('the state reflects the deletion and the post is not signable', (await stateOf(C, b.request))[0]?.status === 'deleted' && await getsNothing(C, PH.id));
    expectGone('the pending objects of the removed member are physically removed by the scheduled worker', 180000, { paths: [PH.display, PH.thumb] });
    note('NOTE: nothing in the backend cleans this pending post when the member is removed; without the client call above the objects are only collected after the pending TTL (default 30 minutes, sweep_expired_pending) and, as a last resort, by the orphan sweep after 3 hours. Verified here: the commit is refused and the client-driven cleanup works; the TTL path is not waited for.');
  });

  // =====================================================================================================================
  await runWaiters();
  await section('final: objects that must still exist after the workers ran', async () => {
    for (const e of endChecks) {
      const st = await Promise.all([objState(e.post.display), objState(e.post.thumb)]);
      const sb = await signedBytes(e.user, e.post.id);
      check(e.label, st[0].s === 'present' && st[1].s === 'present' && sb.exact, `display=${st[0].s} thumb=${st[1].s} signable=${sb.has} exact=${sb.exact}`);
    }
  });
} catch (e) {
  fail++;
  if (e instanceof Abort) { aborted = e.message; console.log(`FAIL  ABORT: ${clean(e.message)}`); }
  else console.log(`FAIL  unexpected error: ${clean(e?.message ?? e)}`);
} finally {
  cleaningUp = true;
  // Every step runs in its own try/catch: a verification exception can never skip removal, cleanup.sql, job-row deletion or leftover verification.
  const circleArr = `array[${[...circleSet].filter((i) => UUIDR.test(i)).map((i) => `'${i}'::uuid`).join(',')}]::uuid[]`;
  const subjArr = `array[${[...circleSet, ...accountSubjects].filter((i) => UUIDR.test(i)).map((i) => `'${i}'::uuid`).join(',')}]::uuid[]`;
  const outcomes = await runAllCleanupSteps([
    removeStep, sqlStep, jobsStep,
    { name: 'verify that no object is left (four checks)', fn: async () => {
      console.log('\n--- cleanup verification (origin per path + directory listings + database objects + DEAD queue rows; polls up to 120 s for the scheduled worker) ---');
      const g = await verifyGone();
      report(g.r.v, g.r.db);
      note(`verification rounds=${g.rounds}`);
      if (g.pendingQueue) note(`note: ${g.r.db.queue} queue row(s) for this run still wait for the scheduled worker (their objects are already gone)`);
      return { ok: g.ok };
    } },
    { name: 'verify zero leftover accounts, circles, posts, memberships and deletion jobs', fn: async () => {
      const left = dbRow(`select (select count(*) from auth.users where email like 'zz-int-%@example.invalid') as users,
        (select count(*) from public.circles where id = any(${circleArr})) as circles,
        (select count(*) from public.daily_posts where circle_id = any(${circleArr})) as posts,
        (select count(*) from public.circle_memberships where circle_id = any(${circleArr})) as members,
        (select count(*) from public.deletion_jobs where subject_id = any(${subjArr})) as jobs`, ['users', 'circles', 'posts', 'members', 'jobs']);
      const list = await admin.auth.admin.listUsers({ perPage: 200 });
      const adminLeft = list.error ? -1 : (list.data?.users ?? []).filter((u) => (u.email ?? '').startsWith('zz-int-')).length;
      const z = left.ok ? left.row : null;
      note(z ? `leftovers: users=${z.users} circles=${z.circles} posts=${z.posts} members=${z.members} jobs=${z.jobs}; auth users=${adminLeft}` : `leftover verification query failed (${left.reason}) (unknown = failure)`);
      return { ok: !!z && z.users === 0 && z.circles === 0 && z.posts === 0 && z.members === 0 && z.jobs === 0 && adminLeft === 0 };
    } },
  ]);
  for (const o of outcomes) check(`cleanup step: ${o.name}`, o.ok, o.error ? `step threw: ${clean(o.error)}` : 'see the report above');
  try { printLogEvidence(); } catch { note('log evidence unavailable'); }
  console.log(`\nskipped parts: ${skipped}${aborted ? `; ABORTED: ${clean(aborted)}` : ''}`);
  console.log(`PHOTOS-E2E: ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}
