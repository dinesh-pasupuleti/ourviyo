#!/usr/bin/env node
// Phase 4 Storage REST probe. OWNER-RUN; run it only AFTER migration 16 is deployed (docs/PHASE4_PLAN.md sections 0, 0.1).
//   node --env-file=.env.local scripts/integration/storage-probe.mjs
// Reads EXPO_PUBLIC_SUPABASE_URL and EXPO_PUBLIC_SUPABASE_ANON_KEY from .env.local and asks for the privileged (service-role)
// key at a HIDDEN prompt: held in memory only, never printed, logged or written. The privileged key is used only to create and
// delete confirmed synthetic users (zz-int-*@example.invalid), to read objects as a positive control, and to remove the objects
// this probe uploaded (Storage API, never SQL). Every assertion runs as an ordinary signed-in user (or the anon key) against the
// REAL Storage REST API. Output contains HTTP statuses and sanitized error classes only: no keys, URLs, tokens or ids.
// It answers: does upload work under the INSERT-only policy without upsert, and is every client read, list, sign, delete,
// overwrite and wrong-input path denied for the author, another member and a stranger, before and after commit.
import { createClient } from '@supabase/supabase-js';
import { spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const URL_ = process.env.EXPO_PUBLIC_SUPABASE_URL;
const ANON = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY;
if (!URL_ || !ANON) { console.error('Set EXPO_PUBLIC_SUPABASE_URL and EXPO_PUBLIC_SUPABASE_ANON_KEY in .env.local'); process.exit(2); }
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

let pass = 0, fail = 0;
function check(name, cond, detail = '') { (cond ? pass++ : fail++); console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond || !detail ? '' : `  [${detail}]`}`); }
const note = (s) => console.log(`      ${s}`);
const err = (r) => (r.error ? `${r.error.code ?? ''} ${r.error.message ?? ''}`.trim() : '');
const newClient = (key) => createClient(URL_, key, { auth: { persistSession: false, autoRefreshToken: false } });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- valid tiny WebP bytes, built in code (both verified to decode as 1x1 images) ----------
const LOSSY = Buffer.from('UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA', 'base64');  // 1x1 lossy (VP8), 42 bytes
const LOSSLESS = Buffer.from('UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==', 'base64');         // 1x1 lossless (VP8L), 34 bytes
function isWebp(b) { return b.length > 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP' && b.readUInt32LE(4) + 8 === b.length; }
if (!isWebp(LOSSY) || !isWebp(LOSSLESS)) { console.error('internal: test WebP bytes are not well formed'); process.exit(2); }
const DISPLAY_BYTES = LOSSY, THUMB_BYTES = LOSSLESS; // different bytes, so a wrong-variant URL is detectable

// ---------- sanitizing: nothing secret-shaped ever reaches the output ----------
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const clean = (s) => String(s).replace(/https?:\/\/\S+/g, '<url>').replace(/eyJ[\w.-]+/g, '<jwt>').replace(UUID_RE, '<uuid>').replace(/\s+/g, ' ').slice(0, 90);
function errClass(r) {
  let j = null; try { j = JSON.parse(r.text); } catch { /* not JSON */ }
  if (j && typeof j === 'object' && !Array.isArray(j)) return clean(`${r.status} ${j.statusCode ? `(${j.statusCode}) ` : ''}${j.error ?? ''} ${j.message ?? ''}`.trim());
  return clean(`${r.status} ${r.text.slice(0, 60)}`);
}
const json = (r) => { try { return JSON.parse(r.text); } catch { return null; } };
const enc = (p) => p.split('/').map(encodeURIComponent).join('/');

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

// ---------- state, cleanup ----------
const circleSet = new Set(); // synthetic circle ids seen in setup (the DB cross-check also derives them from touched paths)
const touched = new Set(); // every object path this probe tried to write (removed with the privileged Storage API at the end)
const postDirs = new Set(); // directories circle/date/user/post, re-listed after cleanup to prove nothing is left
const stamp = randomBytes(3).toString('hex');
const serviceKey = await promptHidden('Privileged key (hidden, not stored): ');
const admin = newClient(serviceKey);
const ref = readFileSync(join(root, 'supabase', '.temp', 'project-ref'), 'utf8').trim();
const bucket = () => admin.storage.from('photos');   // used only for the positive-control download (intact)

// Privileged Storage REST call (service credential in BOTH headers). Exact statuses, never throws.
async function adminHttp(method, path, { json: jbody } = {}) {
  const h = { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` };
  let payload;
  if (jbody !== undefined) { payload = JSON.stringify(jbody); h['Content-Type'] = 'application/json'; }
  try {
    const res = await fetch(`${BASE}${path}`, { method, headers: h, body: payload, signal: AbortSignal.timeout(30000), redirect: 'manual' });
    const buf = Buffer.from(await res.arrayBuffer());
    return { status: res.status, buf, text: buf.toString('utf8', 0, Math.min(buf.length, 4000)) };
  } catch (e) {
    return { status: 0, buf: Buffer.alloc(0), text: `network ${e?.name ?? 'error'}` };
  }
}
// Authoritative object state from the privileged Storage API. 'absent' ONLY for an explicit not-found answer (status 400 or 404
// AND a body that says so); 200 is 'present'; anything else (network error, 401, 403, 5xx, gateway 404 without the Storage body)
// is 'unknown', which the verdict treats as a FAILURE, never as absence.
async function objState(path) {
  const r = await adminHttp('GET', `/storage/v1/object/authenticated/photos/${enc(path)}`);
  if (r.status === 200) return { s: 'present', code: 200 };
  const j = json(r);
  const said = !!j && typeof j === 'object' && (String(j.statusCode) === '404' || /not[ _-]?found/i.test(`${j.error ?? ''} ${j.message ?? ''}`));
  if ((r.status === 404 || r.status === 400) && said) return { s: 'absent', code: r.status };
  return { s: 'unknown', code: r.status };
}
// Directory listing through the privileged API: { ok, code, names } where ok means a 200 JSON array was returned.
async function listDir(d) {
  const r = await adminHttp('POST', '/storage/v1/object/list/photos', { json: { prefix: d, limit: 100 } });
  const j = json(r);
  if (r.status !== 200 || !Array.isArray(j)) return { ok: false, code: r.status, names: [] };
  return { ok: true, code: 200, names: j.map((f) => String(f.name)) };
}
// Remove through the Storage API (never SQL); the result is inspected. Includes anything listed under the post directories.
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
async function cleanup() {
  const rm = await removeObjects();                              // Storage API with the service credential
  const r = spawnSync('supabase', ['db', 'query', `--remote=${ref}`, '--yes', '-f', join(root, 'scripts', 'integration', 'cleanup.sql')], { encoding: 'utf8' });
  return { objectsOk: rm.ok, rmCode: rm.code, dbOk: r.status === 0 };
}

// Authoritative database cross-check (read-only SQL through the CLI's management connection; no private schema is exposed to any
// client role). A failure is NEVER treated as clean: it is classified, retried a few times (the CLI creates a short-lived login
// role per call and can be throttled or flake), and reported with a scrubbed reason so the cause is diagnosable.
const scrubDiag = (t) => String(t ?? '').replaceAll(ref, '<ref>').replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, '<uuid>').replace(/eyJ[\w-]+\.[\w-]+\.[\w-]+/g, '<jwt>').replace(/[\w.+-]+@[\w.-]+/g, '<email>').replace(/\s+/g, ' ').trim();
function runDbQuery(sql) {
  const r = spawnSync('supabase', ['db', 'query', `--remote=${ref}`, '--read-only', sql], { encoding: 'utf8', timeout: 60000 });
  if (r.error) return { ok: false, reason: `spawn_error:${r.error.code ?? 'unknown'}` };
  const text = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  if (r.status !== 0) return { ok: false, reason: `${/429|too many|rate.?limit|throttl/i.test(text) ? 'throttled' : 'exit_' + r.status}: ${scrubDiag(r.stderr || r.stdout).slice(0, 160)}` };
  const out = `${r.stdout ?? ''}`; const i = out.indexOf('{');
  if (i < 0) return { ok: false, reason: 'no_json_in_output' };
  try { return { ok: true, row: JSON.parse(out.slice(i)).rows?.[0] ?? null }; }
  catch (e) { return { ok: false, reason: `json_parse_error:${scrubDiag(e.message).slice(0, 80)}` }; }
}
function dbState(circleIds) {
  if (circleIds.length === 0) return { ok: true, objs: 0, queue: 0, dead: 0, objIds: [], queueIds: [] };
  const arr = `array[${circleIds.map((i) => `'${i}'`).join(',')}]::text[]`;
  const sql = `select (select count(*) from storage.objects o where o.bucket_id = 'photos' and split_part(o.name, '/', 1) = any(${arr})) as objs,
    (select count(*) from public.storage_cleanup_queue q where split_part(q.path, '/', 1) = any(${arr})) as queue,
    (select count(*) from public.storage_cleanup_queue q where q.dead_at is not null and split_part(q.path, '/', 1) = any(${arr})) as dead,
    (select coalesce(json_agg(right(split_part(o.name, '/', 4), 8)), '[]'::json) from (select name from storage.objects where bucket_id = 'photos' and split_part(name, '/', 1) = any(${arr}) limit 8) o) as obj_ids,
    (select coalesce(json_agg(right(split_part(q.path, '/', 4), 8)), '[]'::json) from (select path from public.storage_cleanup_queue where split_part(path, '/', 1) = any(${arr}) limit 8) q) as queue_ids`;
  let last = { ok: false, reason: 'not_run' };
  for (let attempt = 1; attempt <= 3; attempt++) {
    const res = runDbQuery(sql);
    if (res.ok) {
      const row = res.row;
      if (row && [row.objs, row.queue, row.dead].every((n) => Number.isInteger(n))) return { ok: true, objs: row.objs, queue: row.queue, dead: row.dead, objIds: Array.isArray(row.obj_ids) ? row.obj_ids : [], queueIds: Array.isArray(row.queue_ids) ? row.queue_ids : [] };
      last = { ok: false, reason: 'unexpected_row_shape' };
    } else last = res;
    if (attempt < 3) spawnSync('sleep', [String(attempt * 3)]);
  }
  return { ok: false, objs: -1, queue: -1, dead: -1, objIds: [], queueIds: [], reason: last.reason };
}
const tail8 = (p) => p.split('/').slice(-2, -1)[0]?.slice(-8) ?? '?';   // last 8 chars of the post id segment

// One verification round: every check is classified present / absent / unknown; counts are of DISTINCT paths per category.
async function verifyRound() {
  const circleIds = [...new Set([...circleSet, ...[...touched].map((p) => p.split('/')[0])])].filter((i) => /^[0-9a-f-]{36}$/.test(i));
  const present = new Map(), unknown = new Map();                  // path -> http code
  for (const p of touched) { const o = await objState(p); if (o.s === 'present') present.set(p, o.code); else if (o.s === 'unknown') unknown.set(p, o.code); }
  const listed = new Set(); let listUnknown = 0, listCode = null;
  for (const d of postDirs) { const l = await listDir(d); if (!l.ok) { listUnknown++; listCode = l.code; } for (const n of l.names) listed.add(`${d}/${n}`); }
  const db = dbState(circleIds);
  const clean_ = present.size === 0 && unknown.size === 0 && listed.size === 0 && listUnknown === 0 && db.ok && db.objs === 0 && db.dead === 0;
  return { clean_, present, unknown, listed, listUnknown, listCode, db, checked: touched.size, dirs: postDirs.size };
}
function report(v) {
  const codes = (m) => [...new Set(m.values())].join('/');
  note(`storage API: checked ${v.checked} paths; present=${v.present.size}${v.present.size ? ` [${[...v.present.keys()].slice(0, 8).map(tail8).join(',')}] status ${codes(v.present)}` : ''}; UNKNOWN=${v.unknown.size}${v.unknown.size ? ` [${[...v.unknown.keys()].slice(0, 8).map(tail8).join(',')}] status ${codes(v.unknown)}` : ''}`);
  note(`directory listings: ${v.dirs} dirs; objects listed=${v.listed.size}${v.listed.size ? ` [${[...v.listed].slice(0, 8).map(tail8).join(',')}]` : ''}; listing calls that failed=${v.listUnknown}${v.listUnknown ? ` (status ${v.listCode})` : ''}`);
  note(v.db.ok ? `database: storage.objects rows=${v.db.objs}${v.db.objIds.length ? ` [${v.db.objIds.join(',')}]` : ''}; queue rows=${v.db.queue}${v.db.queueIds.length ? ` [${v.db.queueIds.join(',')}]` : ''}; DEAD queue rows=${v.db.dead}` : `database: cross-check query FAILED (${v.db.reason ?? 'unknown'}) (unknown = failure)`);
}
// Poll up to 120 s (every 5 s): the scheduled worker drains queue rows; anything still present is removed again through the Storage API.
async function verifyGone() {
  const deadline = Date.now() + 120000;
  let v = await verifyRound(), rounds = 1;
  for (;;) {
    const drained = v.db.ok && v.db.queue === 0;
    if (v.clean_ && drained) break;
    if (Date.now() >= deadline) break;
    if (v.present.size || v.listed.size) await removeObjects([...v.present.keys(), ...v.listed]);   // re-run the privileged remove for what is still there
    await sleep(5000);
    v = await verifyRound(); rounds++;
  }
  const pendingQueue = v.clean_ && v.db.queue > 0;                 // everything is gone; only the worker's own bookkeeping rows remain
  return { ok: v.clean_, v, rounds, pendingQueue };
}
process.on('SIGINT', () => { console.log('\ninterrupted: cleaning up synthetic data...'); cleanup().finally(() => process.exit(130)); });

// Preflight BEFORE anything is created: the authoritative database check must work, otherwise stop now with the reason
// (a verification mechanism that cannot run can never prove a clean state).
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

// ---------- the probe ----------
const uploadStatus = { display: null, thumb: null };
let uploadVerdict = 'UNKNOWN (probe stopped before the upload step)';
const users = ['a', 'b', 'c'].map((n) => ({ n, email: `zz-int-${n}-${stamp}@example.invalid`, client: newClient(ANON), id: '', token: '' }));
const [A, B, C] = users;
const actorsNoOwner = () => [{ name: 'author A', token: A.token }, { name: 'other circle member B', token: B.token }, { name: 'stranger C', token: C.token }, { name: 'anon key only', token: undefined }];

// every direct Storage read path a client could try; `leak` says whether the response disclosed the object or its existence
function readOps(path) {
  const dir = path.split('/').slice(0, -1).join('/'), circle = path.split('/')[0];
  const bytesLeak = (r) => r.status === 200 && r.buf.length > 0;
  const okLeak = (r) => r.status === 200;
  const listLeak = (r) => { const j = json(r); return r.status === 200 && Array.isArray(j) && j.length > 0; };
  const list2Leak = (r) => { const j = json(r); return r.status === 200 && !!j && ((j.objects?.length ?? 0) > 0 || (j.folders?.length ?? 0) > 0); };
  const signLeak = (r) => { const j = json(r); return r.status === 200 && !!j && (typeof j.signedURL === 'string' || typeof j.signedUrl === 'string'); };
  const batchLeak = (r) => { const j = json(r); return r.status === 200 && Array.isArray(j) && j.some((e) => typeof e?.signedURL === 'string' || typeof e?.signedUrl === 'string'); };
  return [
    { name: 'download-authenticated', method: 'GET', url: `/storage/v1/object/authenticated/photos/${enc(path)}`, leak: bytesLeak },
    { name: 'download-direct', method: 'GET', url: `/storage/v1/object/photos/${enc(path)}`, leak: bytesLeak },
    { name: 'download-public', method: 'GET', url: `/storage/v1/object/public/photos/${enc(path)}`, leak: bytesLeak },
    { name: 'info', method: 'GET', url: `/storage/v1/object/info/photos/${enc(path)}`, leak: okLeak },
    { name: 'info-authenticated', method: 'GET', url: `/storage/v1/object/info/authenticated/photos/${enc(path)}`, leak: okLeak },
    { name: 'list-dir', method: 'POST', url: '/storage/v1/object/list/photos', json: { prefix: dir, limit: 100 }, leak: listLeak },
    { name: 'list-circle', method: 'POST', url: '/storage/v1/object/list/photos', json: { prefix: circle, limit: 100 }, leak: listLeak },
    { name: 'list-v2', method: 'POST', url: '/storage/v1/object/list-v2/photos', json: { prefix: dir, limit: 100 }, leak: list2Leak },
    { name: 'createSignedUrl', method: 'POST', url: `/storage/v1/object/sign/photos/${enc(path)}`, json: { expiresIn: 60 }, leak: signLeak },
    { name: 'createSignedUrl-longExpiry', method: 'POST', url: `/storage/v1/object/sign/photos/${enc(path)}`, json: { expiresIn: 31536000 }, leak: signLeak },
    { name: 'createSignedUrls', method: 'POST', url: '/storage/v1/object/sign/photos', json: { expiresIn: 60, paths: [path] }, leak: batchLeak },
    { name: 'createSignedUrls-longExpiry', method: 'POST', url: '/storage/v1/object/sign/photos', json: { expiresIn: 31536000, paths: [path] }, leak: batchLeak },
  ];
}
async function readMatrix(label, paths, actors) {
  for (const a of actors) {
    const statuses = [], leaks = [];
    for (const path of paths) {
      for (const op of readOps(path)) {
        const r = await http(op.method, op.url, { token: a.token, json: op.json });
        statuses.push(`${path.endsWith('display.webp') ? 'd' : 't'}:${op.name}=${r.status}`);
        if (op.leak(r)) leaks.push(`${op.name}(${path.endsWith('display.webp') ? 'display' : 'thumb'})`);
      }
    }
    check(`${label}: ${a.name} gets NOTHING from any direct Storage read/list/sign path`, leaks.length === 0, `LEAK via ${leaks.join(', ')}`);
    note(`statuses: ${statuses.join(' ')}`);
  }
}
async function upload(token, path, bytes, { type = 'image/webp', upsert = false, method = 'POST' } = {}) {
  touched.add(path);
  return http(method, `/storage/v1/object/photos/${enc(path)}`, { token, headers: { 'Content-Type': type, 'x-upsert': String(upsert), 'cache-control': 'max-age=3600' }, body: bytes });
}
async function intact(path, expected) { // privileged read: the object is still present with the exact original bytes
  const d = await bucket().download(path);
  if (d.error || !d.data) return false;
  return Buffer.from(await d.data.arrayBuffer()).equals(expected);
}
async function absent(path) { return (await objState(path)).s === 'absent'; }   // proven not-found only; any other error is NOT absence
const isDuplicate = (r) => r.status === 409 || /duplicate|already exists/i.test(r.text) || (json(r)?.statusCode === '409');
const denied = (r) => r.status >= 400 || r.status === 0;

async function begin(u, circle) {
  const r = await u.client.rpc('begin_submission', { p_circle: circle, p_request: randomUUID() });
  const row = r.data?.[0];
  if (r.error || !row) throw new Error(`begin_submission failed: ${clean(err(r))}`);
  postDirs.add(row.display_path.split('/').slice(0, -1).join('/'));
  return { id: row.post_id, display: row.display_path, thumb: row.thumb_path, circle };
}

try {
  const existing = await admin.auth.admin.listUsers({ perPage: 200 });
  if ((existing.data?.users ?? []).some((u) => (u.email ?? '').startsWith('zz-int-'))) { console.error('Leftover synthetic users exist; run cleanup first (cleanup.sql).'); process.exit(2); }

  // ===== setup: three synthetic users with real sessions; A owns circle 1 (B is a member); B owns circle X; C is a stranger =====
  for (const u of users) {
    const r = await admin.auth.admin.createUser({ email: u.email, email_confirm: true, user_metadata: { timezone: 'UTC' } });
    u.id = r.data?.user?.id ?? '';
    const link = await admin.auth.admin.generateLink({ type: 'magiclink', email: u.email });
    const s = await u.client.auth.verifyOtp({ email: u.email, token: link.data?.properties?.email_otp ?? '', type: 'email' });
    u.token = s.data?.session?.access_token ?? '';
    check(`setup: synthetic user ${u.n} created and signed in with a real session`, !r.error && !s.error && !!u.token, clean(err(r) || err(s)));
    await u.client.rpc('complete_onboarding', { p_display_name: `Probe ${u.n}`, p_time_zone: 'UTC', p_age_confirmed: true });
  }
  const c1 = await A.client.rpc('create_circle', { p_name: 'Probe circle' });
  const inv = await A.client.rpc('create_invite', { p_circle: c1.data, p_ttl_hours: 1, p_max_uses: 2 });
  const red = await B.client.rpc('redeem_invite', { p_code: inv.data });
  const cx = await B.client.rpc('create_circle', { p_name: 'Probe circle X' });
  for (const c of [c1.data, cx.data]) if (typeof c === 'string') circleSet.add(c);
  check('setup: A owns circle 1, B is a member of it and owns circle X', !c1.error && !cx.error && red.data?.[0]?.status === 'ok', clean(err(c1) || err(cx) || err(red)));
  const optA = await A.client.rpc('get_submission_options');
  const optB = await B.client.rpc('get_submission_options');
  const winA = (optA.data ?? []).some((o) => o.circle_id === c1.data && o.has_window);
  const winB = (optB.data ?? []).some((o) => o.circle_id === cx.data && o.has_window);
  check('setup: A has an open submission window in circle 1 and B in circle X right now', winA && winB, `A=${winA} B=${winB}; the probe needs open windows (try again at another time of day)`);
  if (!winA || !winB) throw new Error('no open submission window: cannot create pending posts');

  const P1 = await begin(A, c1.data), P2 = await begin(A, c1.data), P3 = await begin(A, c1.data), PB = await begin(B, cx.data);
  const shape = /^[0-9a-f-]{36}\/\d{4}-\d{2}-\d{2}\/[0-9a-f-]{36}\/[0-9a-f-]{36}\/(display|thumb)\.webp$/;
  check('begin_submission returns display and thumb paths of the expected shape', [P1, P2, P3, PB].every((p) => shape.test(p.display) && shape.test(p.thumb)));

  // ===== (6a) negative uploads against a still-empty pending path (P2): refused for their own reason =====
  console.log('--- upload denials (against pending post P2, then proven writable by the author) ---');
  const wrongUser = await upload(B.token, P2.display, DISPLAY_BYTES);
  check("another user (B, circle member) cannot upload to A's pending path", denied(wrongUser), errClass(wrongUser));
  const strangerUp = await upload(C.token, P2.thumb, THUMB_BYTES);
  check("a stranger (C) cannot upload to A's pending path", denied(strangerUp), errClass(strangerUp));
  const anonUp = await upload(undefined, P2.display, DISPLAY_BYTES);
  check('the anon key alone cannot upload', denied(anonUp), errClass(anonUp));
  const crossPost = await upload(A.token, PB.display, DISPLAY_BYTES);
  check("A cannot upload to B's pending path (another user's path)", denied(crossPost), errClass(crossPost));
  const noPost = `${P2.circle}/${P2.display.split('/')[1]}/${A.id}/${randomUUID()}/display.webp`;
  const unknown = await upload(A.token, noPost, DISPLAY_BYTES);
  check('A cannot upload to a path with no pending post row (own user folder, invented post id)', denied(unknown), errClass(unknown));
  const png = await upload(A.token, P2.display, DISPLAY_BYTES, { type: 'image/png' });
  check('wrong MIME (image/png) is refused', denied(png), errClass(png));
  const html = await upload(A.token, P2.display, DISPLAY_BYTES, { type: 'text/html' });
  check('wrong MIME (text/html) is refused', denied(html), errClass(html));
  const big = await upload(A.token, P2.display, Buffer.alloc(1048577, 1));
  check('oversize upload (1 MiB + 1 byte) is refused', denied(big), errClass(big));
  check('none of the refused uploads left an object behind at P2', (await absent(P2.display)) && (await absent(P2.thumb)) && (await absent(noPost)) && (await absent(PB.display)));

  // ===== (1) upload under INSERT-only, no upsert; (3) commit needs both objects =====
  console.log('--- upload under the INSERT-only policy (no upsert), retry semantics, commit ---');
  const d1 = await upload(A.token, P1.display, DISPLAY_BYTES);
  uploadStatus.display = d1.status;
  check('(1) author uploads the display WebP to the begin_submission path without upsert', d1.status === 200, errClass(d1));
  const early = await A.client.rpc('commit_submission', { p_post: P1.id, p_width: 1, p_height: 1 });
  check('(3) commit is refused while the thumb object is missing (objects_missing)', /objects_missing/.test(early.error?.message ?? ''), clean(err(early)));
  const t1 = await upload(A.token, P1.thumb, THUMB_BYTES);
  uploadStatus.thumb = t1.status;
  check('(1) author uploads the thumb WebP to the begin_submission path without upsert', t1.status === 200, errClass(t1));
  uploadVerdict = d1.status === 200 && t1.status === 200 ? `WORKS (status ${d1.status}/${t1.status})` : `FAILS (status display ${d1.status}: ${errClass(d1)}; thumb ${t1.status}: ${errClass(t1)})`;
  note(`upload statuses: display=${d1.status} thumb=${t1.status}`);
  const dup = await upload(A.token, P1.display, DISPLAY_BYTES);
  check('(2) a second upload to the same path without upsert says "already exists" (409 or equivalent)', isDuplicate(dup), errClass(dup));
  note(`duplicate upload status: ${errClass(dup)}`);
  check('(2) the duplicate did not change the stored bytes', await intact(P1.display, DISPLAY_BYTES));

  // ===== (4) before commit: nothing readable by anyone via the client API =====
  console.log('--- (4) direct client reads, BEFORE commit (post pending) ---');
  check('control: the privileged credential sees the exact bytes (so denials are not "object missing")', (await intact(P1.display, DISPLAY_BYTES)) && (await intact(P1.thumb, THUMB_BYTES)));
  await readMatrix('before commit', [P1.display, P1.thumb], actorsNoOwner());

  const commit = await A.client.rpc('commit_submission', { p_post: P1.id, p_width: 1, p_height: 1 });
  check('(3) commit_submission succeeds once both objects exist', !commit.error && commit.data === 'ready', clean(err(commit)));

  console.log('--- (4) direct client reads, AFTER commit (post ready) ---');
  await readMatrix('after commit', [P1.display, P1.thumb], actorsNoOwner());

  // ===== (6b) delete, overwrite, move, copy by client roles: object must stay intact =====
  console.log('--- (6) client DELETE / overwrite / move / copy (object must stay intact) ---');
  for (const a of actorsNoOwner()) {
    const out = [];
    const del = await http('DELETE', `/storage/v1/object/photos/${enc(P1.display)}`, { token: a.token }); out.push(`DELETE=${del.status}`);
    const bulk = await http('DELETE', '/storage/v1/object/photos', { token: a.token, json: { prefixes: [P1.display, P1.thumb] } }); out.push(`bulkDELETE=${bulk.status}`);
    const up = await upload(a.token, P1.display, THUMB_BYTES, { upsert: true }); out.push(`upsertPOST=${up.status}`);
    const put = await upload(a.token, P1.display, THUMB_BYTES, { upsert: true, method: 'PUT' }); out.push(`PUT=${put.status}`);
    const mv = await http('POST', '/storage/v1/object/move', { token: a.token, json: { bucketId: 'photos', sourceKey: P1.display, destinationKey: `${P1.display}.moved` } }); out.push(`move=${mv.status}`);
    touched.add(`${P1.display}.moved`);
    const cp = await http('POST', '/storage/v1/object/copy', { token: a.token, json: { bucketId: 'photos', sourceKey: P1.display, destinationKey: `${P1.display}.copy` } }); out.push(`copy=${cp.status}`);
    touched.add(`${P1.display}.copy`);
    const still = (await intact(P1.display, DISPLAY_BYTES)) && (await intact(P1.thumb, THUMB_BYTES));
    const noNew = (await absent(`${P1.display}.moved`)) && (await absent(`${P1.display}.copy`));
    check(`${a.name}: delete, bulk delete, upsert overwrite, PUT, move and copy all fail to change anything`, still && noNew, `intact=${still} noNewObjects=${noNew}`);
    note(out.join(' '));
  }
  const dupAfter = await upload(A.token, P1.thumb, THUMB_BYTES);
  check('(6) a plain re-upload of the committed thumb path is refused (no overwrite after commit either)', denied(dupAfter) && (await intact(P1.thumb, THUMB_BYTES)), errClass(dupAfter));

  // P2 is proven writable by its author (the earlier refusals were for their own reasons) and stays pending
  const p2d = await upload(A.token, P2.display, DISPLAY_BYTES), p2t = await upload(A.token, P2.thumb, THUMB_BYTES);
  check('control: the refused uploads were refused for their own reason (A can upload to P2 normally; P2 stays pending)', p2d.status === 200 && p2t.status === 200, `${errClass(p2d)} / ${errClass(p2t)}`);

  // B's own ready post in circle X; P3 is committed and then deleted
  const pbd = await upload(B.token, PB.display, DISPLAY_BYTES), pbt = await upload(B.token, PB.thumb, THUMB_BYTES);
  const pbc = await B.client.rpc('commit_submission', { p_post: PB.id, p_width: 1, p_height: 1 });
  check("setup: B's own post in circle X is uploaded and committed", pbd.status === 200 && pbt.status === 200 && !pbc.error, `${pbd.status}/${pbt.status} ${clean(err(pbc))}`);
  const p3d = await upload(A.token, P3.display, DISPLAY_BYTES), p3t = await upload(A.token, P3.thumb, THUMB_BYTES);
  const p3c = await A.client.rpc('commit_submission', { p_post: P3.id, p_width: 1, p_height: 1 });
  const p3r = await A.client.rpc('remove_submission', { p_post: P3.id });
  check('setup: A posts P3 then deletes it (remove_submission)', p3d.status === 200 && p3t.status === 200 && !p3c.error && !p3r.error, `${clean(err(p3c))} ${clean(err(p3r))}`);
  console.log('--- (4) direct client reads after the post is DELETED (objects may still exist until the cleanup job) ---');
  await readMatrix('after delete', [P3.display], actorsNoOwner());

  // ===== database authorization function, called directly with real JWTs =====
  console.log('--- authorize_image_access RPC (the function sign-images calls) ---');
  const rpc = (u, ids, variant = 'display') => u.client.rpc('authorize_image_access', { p_post_ids: ids, p_variant: variant });
  const rA = await rpc(A, [P1.id, P2.id, P3.id, PB.id]);
  check("the author's RPC returns exactly the own READY post (not pending, not deleted, not another user's)", !rA.error && rA.data?.length === 1 && rA.data[0].post_id === P1.id && rA.data[0].path === P1.display, clean(err(rA)));
  const rAt = await rpc(A, [P1.id], 'thumb');
  check('the thumb variant returns the thumb path', !rAt.error && rAt.data?.[0]?.path === P1.thumb, clean(err(rAt)));
  const rB = await rpc(B, [P1.id]);
  check("another circle member gets no row for A's post", !rB.error && (rB.data ?? []).length === 0, clean(err(rB)));
  const rC = await rpc(C, [P1.id]);
  check("a stranger gets no row for A's post", !rC.error && (rC.data ?? []).length === 0, clean(err(rC)));

  // ===== (5) Edge Function sign-images =====
  console.log('--- (5) Edge Function sign-images ---');
  const fn = (token, body, opts = {}) => http(opts.method ?? 'POST', '/functions/v1/sign-images', { token, json: body, body: opts.raw, noApikey: opts.noApikey, headers: opts.headers });
  const first = await fn(A.token, { post_ids: [P1.id], variant: 'display' });
  const deployed = first.status !== 404;
  if (!deployed) {
    console.log('SKIP  sign-images is not deployed (404): all function checks skipped; deploy it and re-run to cover them');
  } else {
    const j = json(first);
    const u = j?.urls?.[P1.id];
    check('author gets a URL for their own ready post (display)', first.status === 200 && typeof u === 'string' && j.expires_in === 300, errClass(first));
    if (typeof u === 'string') {
      let life = null;
      try { const tok = new URL(u).searchParams.get('token') ?? ''; const p = JSON.parse(Buffer.from(tok.split('.')[1] ?? '', 'base64url').toString('utf8')); life = typeof p.iat === 'number' ? p.exp - p.iat : p.exp - Math.floor(Date.now() / 1000); } catch { /* unparsable */ }
      check('the signed URL query carries a 300 second lifetime (token exp - iat, or exp - now within 5 s of 300)', life === 300 || (life !== null && life >= 295 && life <= 300), `lifetime=${life}`);
      const dl = await fetch(u, { signal: AbortSignal.timeout(30000) }).then(async (r) => ({ status: r.status, buf: Buffer.from(await r.arrayBuffer()) })).catch(() => ({ status: 0, buf: Buffer.alloc(0) }));
      check('the signed URL downloads the exact display bytes', dl.status === 200 && dl.buf.equals(DISPLAY_BYTES), `status=${dl.status}`);
    }
    const tj = json(await fn(A.token, { post_ids: [P1.id], variant: 'thumb' }));
    if (typeof tj?.urls?.[P1.id] === 'string') {
      const dl = await fetch(tj.urls[P1.id], { signal: AbortSignal.timeout(30000) }).then(async (r) => ({ status: r.status, buf: Buffer.from(await r.arrayBuffer()) })).catch(() => ({ status: 0, buf: Buffer.alloc(0) }));
      check('the thumb variant URL downloads the exact thumb bytes (not the display bytes)', dl.status === 200 && dl.buf.equals(THUMB_BYTES), `status=${dl.status}`);
    } else check('the thumb variant returns a URL for the author', false, 'no url');
    const bj = json(await fn(B.token, { post_ids: [PB.id], variant: 'display' }));
    check("B gets a URL for B's own ready post (author-only rule works for every author)", typeof bj?.urls?.[PB.id] === 'string');

    const none = async (label, who, ids) => { const r = await fn(who.token, { post_ids: ids, variant: 'display' }); const jj = json(r); check(label, r.status !== 0 && !Object.keys(jj?.urls ?? {}).some((k) => ids.includes(k)), errClass(r)); };
    await none("another circle member (B) gets no URL for A's ready post", B, [P1.id]);
    await none("a stranger (C) gets no URL for A's ready post", C, [P1.id]);
    await none("A gets no URL for A's PENDING post", A, [P2.id]);
    await none("A gets no URL for A's DELETED post", A, [P3.id]);
    await none("A gets no URL for B's post (another circle)", A, [PB.id]);
    const mixed = json(await fn(A.token, { post_ids: [P1.id, P2.id, P3.id, PB.id, randomUUID()], variant: 'display' }));
    check('a mixed request returns only the one authorized post', Object.keys(mixed?.urls ?? {}).length === 1 && !!mixed?.urls?.[P1.id]);

    const expectStatus = async (label, r, want) => check(label, want.includes(r.status), errClass(r));
    await expectStatus('more than 50 ids is rejected (400)', await fn(A.token, { post_ids: Array.from({ length: 51 }, () => randomUUID()), variant: 'display' }), [400]);
    await expectStatus('exactly 50 ids is accepted (boundary)', await fn(A.token, { post_ids: Array.from({ length: 50 }, () => randomUUID()), variant: 'display' }), [200]);
    await expectStatus('a non-UUID id is rejected (400)', await fn(A.token, { post_ids: ['not-a-uuid'], variant: 'display' }), [400]);
    await expectStatus('an unknown variant is rejected (400)', await fn(A.token, { post_ids: [P1.id], variant: 'original' }), [400]);
    await expectStatus('an empty id list is rejected (400)', await fn(A.token, { post_ids: [], variant: 'display' }), [400]);
    await expectStatus('malformed JSON is rejected (400)', await fn(A.token, undefined, { raw: '{not json', headers: { 'Content-Type': 'application/json' } }), [400]);
    await expectStatus('an oversized body (over 4096 bytes) is rejected (413)', await fn(A.token, { post_ids: [P1.id], variant: 'display', pad: 'x'.repeat(5000) }), [413]);
    await expectStatus('GET is rejected (405)', await fn(A.token, undefined, { method: 'GET' }), [405]);
    await expectStatus('no Authorization header is rejected (401)', await fn(undefined, { post_ids: [P1.id], variant: 'display' }), [401]);
    await expectStatus('no apikey and no Authorization is rejected (401)', await fn(undefined, { post_ids: [P1.id], variant: 'display' }, { noApikey: true }), [401]);
    await expectStatus('a malformed bearer token is rejected (401)', await fn('not.a.jwt', { post_ids: [P1.id], variant: 'display' }), [401]);
    if (ANON.split('.').length === 3) {
      const r = await fn(ANON, { post_ids: [P1.id], variant: 'display' });
      check('the anon key used as the bearer (no user) gets no URL (401 or 403)', [401, 403].includes(r.status) && !json(r)?.urls?.[P1.id], errClass(r));
    }
  }

  // ===== (7) Data API reachability with the anon key (and a user JWT for storage tables) =====
  console.log('--- (7) Data API reachability: must NOT expose data ---');
  const schemas = ['net', 'vault', 'private', 'cron', 'storage'];
  const apiStatuses = [];
  for (const s of schemas) {
    const root_ = await http('GET', '/rest/v1/', { headers: { 'Accept-Profile': s } });
    const table = { net: 'http_request_queue', vault: 'secrets', private: 'image_access_rate', cron: 'job', storage: 'objects' }[s];
    const rows = await http('GET', `/rest/v1/${table}?select=*&limit=5`, { headers: { 'Accept-Profile': s } });
    const post = await http('POST', '/rest/v1/rpc/api_authorize_image_access', { headers: { 'Content-Profile': s }, json: {} });
    const exposedRows = rows.status === 200 && Array.isArray(json(rows)) && json(rows).length > 0;
    apiStatuses.push(`${s}: root=${root_.status} table=${rows.status} rpc=${post.status}`);
    check(`anon, schema "${s}": not exposed (schema root, table read and function call return no data)`, root_.status !== 200 && !exposedRows && post.status !== 200, `root=${root_.status} table=${rows.status} rpc=${post.status}`);
  }
  note(apiStatuses.join(' | '));
  for (const t of ['objects', 'buckets']) {
    const r = await http('GET', `/rest/v1/${t}?select=*&limit=5`, { token: A.token, headers: { 'Accept-Profile': 'storage' } });
    check(`a signed-in user cannot read storage.${t} through the Data API`, !(r.status === 200 && (json(r)?.length ?? 0) > 0), `status=${r.status}`);
  }
  const gq = await http('POST', '/graphql/v1', { json: { query: '{ __typename }' } });
  check('the GraphQL endpoint exposes nothing (pg_graphql not installed)', gq.status >= 400 || !json(gq)?.data, `status=${gq.status}`);
  const gqU = await http('POST', '/graphql/v1', { token: A.token, json: { query: '{ __typename }' } });
  check('the GraphQL endpoint exposes nothing to a signed-in user', gqU.status >= 400 || !json(gqU)?.data, `status=${gqU.status}`);

  // ===== (5, last) rate limit: stranger C hammers the function; 60 calls per minute per user =====
  if (deployed) {
    console.log('--- (5) sign-images rate limit (C; waits for a fresh clock minute so the window cannot roll over) ---');
    let got429 = false, retryAfter = null, firstAt = -1, oks = 0;
    for (let attempt = 0; attempt < 2 && !got429; attempt++) {
      const sec = new Date().getSeconds(); if (sec > 20) await sleep((61 - sec) * 1000);
      oks = 0; firstAt = -1;
      for (let batch = 0; batch < 8 && !got429; batch++) {
        const rs = await Promise.all(Array.from({ length: 10 }, () => fn(C.token, { post_ids: [randomUUID()], variant: 'display' })));
        rs.forEach((r, i) => { if (r.status === 200) oks++; if (r.status === 429 && !got429) { got429 = true; retryAfter = r.headers.get('retry-after'); firstAt = batch * 10 + i; } });
      }
    }
    check('429 after exceeding the per-user rate limit', got429, `no 429 in 80 calls (ok responses: ${oks})`);
    note(`first 429 after about ${firstAt} calls in the window; Retry-After=${retryAfter}`);
    const still = await fn(C.token, { post_ids: [randomUUID()], variant: 'display' });
    check('the limit keeps rejecting further calls in the same window (counter parks at the cap)', still.status === 429 || !got429, errClass(still));
  }
} catch (e) {
  fail++; console.log(`FAIL  unexpected error: ${clean(e?.message ?? e)}`);
} finally {
  const { objectsOk, rmCode, dbOk } = await cleanup();
  const left = ((await admin.auth.admin.listUsers({ perPage: 200 })).data?.users ?? []).filter((u) => (u.email ?? '').startsWith('zz-int-')).length;
  console.log('--- cleanup verification (Storage API + directory listings + database; polls up to 120 s for the scheduled worker) ---');
  const g = await verifyGone();
  report(g.v);
  note(`verification rounds=${g.rounds}; initial removal status=${rmCode}`);
  if (g.pendingQueue) note(`note: ${g.v.db.queue} queue row(s) for this probe still wait for the scheduled worker (their objects are already gone)`);
  check('cleanup removed every uploaded object (Storage API) and verified none is left', objectsOk && g.ok, `removal ok=${objectsOk} (status ${rmCode}); see the categorized report above`);
  check('cleanup removed every synthetic account, circle and post', dbOk && left === 0, `db ok=${dbOk} leftover users=${left}`);
  console.log(`\nUPLOAD-UNDER-INSERT-ONLY: ${uploadVerdict}`);
  console.log(`RESULT: ${fail === 0 ? 'ALL PASS' : `${fail} FAILED`} (${pass} passed)`);
  process.exit(fail === 0 ? 0 : 1);
}
