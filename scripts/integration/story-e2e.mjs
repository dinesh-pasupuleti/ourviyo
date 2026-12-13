#!/usr/bin/env node
// Phase 5 HIGHLIGHT access suite. OWNER-RUN; NOT RUN yet. Needs migrations 22 and 23 (deployed to ourviyo-dev), the `sign-images` Edge Function
// and the per-minute scheduler (regeneration and the storage cleanup worker run from it).
//   node --env-file=.env.local scripts/integration/story-e2e.mjs
// Reads EXPO_PUBLIC_SUPABASE_URL and EXPO_PUBLIC_SUPABASE_ANON_KEY from .env.local and asks for the privileged (service-role) key at a HIDDEN
// prompt: held in memory only, never printed, logged or written. The privileged key creates and deletes confirmed synthetic users
// (zz-int-*@example.invalid), uploads the fixture objects and removes what this run uploaded (Storage API, never SQL). Every behavioural
// assertion runs as an ordinary signed-in user against the REAL PostgREST (RPC), the REAL Storage REST API and the REAL `sign-images`
// Edge Function. Output has HTTP statuses and sanitized classes only: no keys, URLs, tokens or ids.
//
// WHAT THIS PROVES (docs/PHASE5_PLAN.md section 3, owner requirement 14): positive and negative access to OTHER members' photos, captions,
// covers and manifests BEFORE and AFTER a viewer's reveal, for a member, an outsider, a late joiner, a removed member, a viewer after an
// author's contribution deletion and after an author's account deletion request, including direct Storage REST (download, list,
// createSignedUrl) and regeneration of the story after a deletion.
//
// FIXTURE (synthetic data only; the same technique as scripts/concurrency/run.py): the photos are real WebP objects uploaded with the privileged
// key and their post rows are inserted by SQL as READY posts of today's story (the submission path has its own suites, photos-e2e.mjs);
// the story is finalized with the private explicit-instant core (as of 2099) and each viewer's reveal time is moved into the past or the
// future. Nothing else about the backend is bypassed: every read below goes through the real policies and functions.
import { createClient } from '@supabase/supabase-js';
import { spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runDbQuery } from '../lib/db-query.mjs';
import { runAllCleanupSteps } from '../lib/storage-verify.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const URL_ = process.env.EXPO_PUBLIC_SUPABASE_URL;
const ANON = (process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY || process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY);
if (!URL_ || !ANON) { console.error('Set EXPO_PUBLIC_SUPABASE_URL and EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY in .env.local'); process.exit(2); }
const BASE = URL_.replace(/\/+$/, '');
const ref = readFileSync(join(root, 'supabase', '.temp', 'project-ref'), 'utf8').trim();
if (!new URL(BASE).hostname.startsWith(`${ref}.`)) { console.error('The URL in .env.local does not belong to the linked ourviyo-dev project. Nothing was created.'); process.exit(2); }

function promptHidden(label) {
  return new Promise((resolve) => {
    process.stdout.write(label);
    const stdin = process.stdin; let buf = '';
    stdin.setRawMode?.(true); stdin.resume(); stdin.setEncoding('utf8');
    const onData = (ch) => {
      for (const c of ch) {
        if (c === '\r' || c === '\n') { stdin.setRawMode?.(false); stdin.pause(); stdin.off('data', onData); process.stdout.write('\n'); return resolve(buf.trim()); }
        if (c === '\u0003') process.exit(130);
        if (c === '\u007f') buf = buf.slice(0, -1); else buf += c;
      }
    };
    stdin.on('data', onData);
  });
}

let pass = 0, fail = 0;
function check(name, cond, detail = '') {
  if (aborted) return; (cond ? pass++ : fail++); console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond || !detail ? '' : `  [${detail}]`}`); }
const note = (s) => console.log(`      ${s}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const clean = (s) => String(s).replace(/sb_(secret|publishable)_\S+/g, '<key>').replace(/https?:\/\/\S+/g, '<url>').replace(/eyJ[\w.-]+/g, '<jwt>').replace(UUID_RE, '<uuid>').replace(/\s+/g, ' ').slice(0, 110);
const err = (r) => (r.error ? `${r.error.code ?? ''} ${r.error.message ?? ''}`.trim() : '');
const newClient = (key) => createClient(URL_, key, { auth: { persistSession: false, autoRefreshToken: false } });
const enc = (p) => p.split('/').map(encodeURIComponent).join('/');

// valid tiny WebP bytes (1x1), distinct per variant so a wrong-variant URL is detectable
const LOSSY = Buffer.from('UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA', 'base64');
const LOSSLESS = Buffer.from('UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==', 'base64');

const serviceKey = await promptHidden('Privileged key (hidden, not stored): ');
if (!serviceKey) { console.log('preflight: no key was entered. Nothing was created.'); process.exit(2); }
const admin = newClient(serviceKey);

// PREFLIGHT before anything is created: tells a wrong key from missing table privileges, printing only statuses and classes (never a key, URL or id).
//   * key shape and project: a legacy key is a JWT whose role must be service_role and whose project claim must be this project;
//   * Auth admin API (create users, magic links) and Storage API (upload, sign, list, delete) must accept the key;
//   * the service_role DATABASE role is EXPECTED to be refused on public tables (an intentional restriction this suite never relies on).
async function preflight() {
  const say = (s) => console.log(`preflight: ${s}`);
  if (!serviceKey) { say('no key was entered. Nothing was created.'); process.exit(2); }
  let role = null, projectOk = null;
  try { const p = JSON.parse(Buffer.from(serviceKey.split('.')[1], 'base64url').toString('utf8')); role = typeof p.role === 'string' ? p.role : null; projectOk = typeof p.ref === 'string' ? p.ref === ref : null; } catch { /* a non-JWT (new-format) key: judged by the API answers below */ }
  if (role !== null && role !== 'service_role') { say(`INCORRECT CREDENTIALS: the key is for the role "${clean(role)}", not service_role. Nothing was created.`); process.exit(2); }
  if (projectOk === false) { say('INCORRECT CREDENTIALS: the key belongs to a different project than the linked one. Nothing was created.'); process.exit(2); }
  const auth = await http('GET', '/auth/v1/admin/users?page=1&per_page=1', { key: serviceKey, token: serviceKey });
  const stor = await http('GET', '/storage/v1/bucket', { key: serviceKey, token: serviceKey });
  if ([401, 403].includes(auth.status) || stor.status === 401) { say(`INCORRECT CREDENTIALS: the Auth admin API answered ${auth.status} and the Storage API ${stor.status}: the key was rejected (wrong key, expired, or revoked). Nothing was created.`); process.exit(2); }
  if (auth.status !== 200) { say(`the Auth admin API answered ${auth.status} (not a credentials answer): service problem, retry later. Nothing was created.`); process.exit(2); }
  if (stor.status !== 200) { say(`INSUFFICIENT PRIVILEGE: the Auth admin API accepted the key but the Storage API answered ${stor.status}. Nothing was created.`); process.exit(2); }
  const tbl = await http('GET', '/rest/v1/profiles?select=id&limit=1', { key: serviceKey, token: serviceKey });
  const tblClass = tbl.status === 200 ? 'readable (unexpected: the intentional restriction seems changed)' : tbl.status === 401 || tbl.status === 403 ? 'refused, as intended (service_role has no table privileges; this suite does not need any)' : `status ${tbl.status}`;
  say(`credentials OK: Auth admin API ${auth.status}, Storage API ${stor.status}; the key ${role === 'service_role' ? 'is a service_role JWT for this project' : 'is not a JWT (new-format key), accepted by both APIs'}; database tables with that key: ${tblClass}.`);
}
await preflight();
const stamp = randomBytes(3).toString('hex');
const touched = new Set();      // every object path this run uploaded
const circles = new Set();
let accountSubject = null;      // the account whose deletion this run requests (its job row outlives the account)

async function http(method, path, { token, key = ANON, json, headers = {} } = {}) {
  const h = { apikey: key, ...headers };
  if (token) h.Authorization = `Bearer ${token}`;
  let body;
  if (json !== undefined) { body = JSON.stringify(json); h['Content-Type'] = 'application/json'; }
  try {
    const res = await fetch(`${BASE}${path}`, { method, headers: h, body, signal: AbortSignal.timeout(30000), redirect: 'manual' });
    const buf = Buffer.from(await res.arrayBuffer());
    let j = null; try { j = JSON.parse(buf.toString('utf8', 0, 20000)); } catch { /* not JSON */ }
    return { status: res.status, buf, j };
  } catch { return { status: 0, buf: Buffer.alloc(0), j: null }; }
}
// SQL as the database owner through the CLI's consented path (fixture setup only; statements are static or built from validated uuids)
const UUIDR = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const uuidOk = (...v) => v.forEach((x) => { if (!UUIDR.test(x)) throw new Error('invalid uuid in a SQL fixture'); });
let aborted = false;   // set by Ctrl-C: nothing new may be created once cleanup has started
function sql(text, { write = true } = {}) {
  if (aborted) throw new Error('aborted');
  const attempts = write ? 1 : 3;                     // fixture writes are NOT idempotent: never retried
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const r = runDbQuery(ref, text, { readOnly: !write });
    if (r.ok) return r.rows;
    if (attempt === attempts) throw new Error(`SQL failed: ${clean(r.reason)}`);
  }
  return [];
}

const mk = (n) => ({ n, email: `zz-int-${n}-${stamp}@example.invalid`, client: newClient(ANON), id: '', token: '' });
// The service_role database role INTENTIONALLY holds no privilege on public.profiles (docs/ROADMAP.md Phase 1C: it has privileges on only the four
// worker tables), so this suite never touches a table with the privileged key. Exactly like run.mjs: the sign-up trigger creates the profile from
// user_metadata, and each user then onboards HIMSELF through the authenticated complete_onboarding RPC (create_circle refuses a user who has not).
async function createUser(u) {
  const c = await admin.auth.admin.createUser({ email: u.email, email_confirm: true, user_metadata: { timezone: 'UTC' } });
  if (c.error || !c.data?.user) throw new Error(`createUser failed: ${clean(err(c))}`);
  u.id = c.data.user.id;
}
async function onboard(u) {
  const r = await u.client.rpc('complete_onboarding', { p_display_name: `Zz ${u.n}`, p_time_zone: 'UTC', p_age_confirmed: true });
  if (r.error) throw new Error(`onboarding failed: ${clean(err(r))}`);
}
async function signIn(u) {
  const link = await admin.auth.admin.generateLink({ type: 'magiclink', email: u.email });
  const s = await u.client.auth.verifyOtp({ email: u.email, token: link.data?.properties?.email_otp ?? '', type: 'email' });
  u.token = s.data?.session?.access_token ?? '';
  if (s.error || !u.token) throw new Error(`sign-in failed: ${clean(err(link) || err(s))}`);
}
const sign = async (u, ids, variant = 'display') => {
  const r = await http('POST', '/functions/v1/sign-images', { token: u.token, json: { post_ids: ids, variant } });
  return { status: r.status, urls: r.j && typeof r.j.urls === 'object' && r.j.urls ? r.j.urls : {} };
};
const dl = (url) => fetch(url, { signal: AbortSignal.timeout(30000) }).then(async (r) => ({ status: r.status, buf: Buffer.from(await r.arrayBuffer()) })).catch(() => ({ status: 0, buf: Buffer.alloc(0) }));
// "gets nothing" must be a real answer (200 with no URL, or 403), never a vacuous 429 / 5xx / network error
const getsNothing = async (u, id, variant = 'display') => { const s = await sign(u, [id], variant); return [200, 403].includes(s.status) && !s.urls[id]; };
const getsBytes = async (u, id, variant = 'display') => {
  const s = await sign(u, [id], variant);
  if (typeof s.urls[id] !== 'string') return false;
  const d = await dl(s.urls[id]);
  return d.status === 200 && d.buf.equals(variant === 'display' ? LOSSY : LOSSLESS);
};
// direct Storage REST as a signed-in user: every client path must be refused (no client SELECT policy exists, migration 16)
// POSITIVE CONTROL first: the same three requests with the privileged key must succeed for the same path, so a refusal below can only
// mean the policy refused it (not a wrong route, bucket or path). Refusals must be 400/401/403/404 with a Storage error body.
async function storageControl(path) {
  const dir = path.split('/').slice(0, -1).join('/');
  const get = await http('GET', `/storage/v1/object/authenticated/photos/${enc(path)}`, { key: serviceKey, token: serviceKey });
  const signR = await http('POST', `/storage/v1/object/sign/photos/${enc(path)}`, { key: serviceKey, token: serviceKey, json: { expiresIn: 60 } });
  const list = await http('POST', '/storage/v1/object/list/photos', { key: serviceKey, token: serviceKey, json: { prefix: dir, limit: 20 } });
  return get.status === 200 && get.buf.equals(path.endsWith('thumb.webp') ? LOSSLESS : LOSSY) && signR.status === 200 && list.status === 200 && Array.isArray(list.j) && list.j.length >= 1;
}
async function directStorageDenied(u, path) {
  const dir = path.split('/').slice(0, -1).join('/');
  const asUser = (token) => ({ token });
  const get = await http('GET', `/storage/v1/object/authenticated/photos/${enc(path)}`, asUser(u ? u.token : undefined));
  const signR = await http('POST', `/storage/v1/object/sign/photos/${enc(path)}`, { ...asUser(u ? u.token : undefined), json: { expiresIn: 60 } });
  const list = await http('POST', '/storage/v1/object/list/photos', { ...asUser(u ? u.token : undefined), json: { prefix: dir, limit: 20 } });
  const pub = await http('GET', `/storage/v1/object/public/photos/${enc(path)}`, {});
  const refused = (r) => [400, 401, 403, 404].includes(r.status) && !r.buf.equals(LOSSY) && !r.buf.equals(LOSSLESS);
  const emptyList = list.status === 200 && Array.isArray(list.j) && list.j.length === 0;
  return { get: refused(get), sign: refused(signR), list: refused(list) || emptyList, pub: refused(pub), codes: `${get.status}/${signR.status}/${list.status}/${pub.status}` };
}
// explicit columns: the Data API grants are column-level (select * would be refused)
const COLUMNS = { daily_posts: 'id,user_id,caption,status', story_manifests: 'story_id,revision' };
// returns { ok, data }: a permission or network error is NOT an empty answer (an error must never satisfy a "sees nothing" check)
const rows = async (u, table, filter) => { const r = await u.client.from(table).select(COLUMNS[table]).match(filter); return { ok: !r.error && Array.isArray(r.data), data: r.data ?? [] }; };

async function removeObjects() {
  if (touched.size === 0) return { ok: true };
  const r = await http('DELETE', '/storage/v1/object/photos', { key: serviceKey, token: serviceKey, json: { prefixes: [...touched] } });
  return { ok: r.status === 200 };
}
async function runCleanup() {
  const r = spawnSync('supabase', ['db', 'query', `--remote=${ref}`, '--yes', '-f', join(root, 'scripts', 'integration', 'cleanup.sql')], { encoding: 'utf8' });
  return { ok: r.status === 0 };
}
let cleaningUp = false;
process.on('SIGINT', () => {
  if (cleaningUp) return; cleaningUp = true; aborted = true;   // no new fixture rows or checks once cleanup has started
  console.log('\ninterrupted: cleaning up synthetic data...');
  runAllCleanupSteps([{ name: 'remove uploaded objects', fn: removeObjects }, { name: 'guarded cleanup.sql', fn: async () => runCleanup() }]).finally(() => process.exit(130));
});

// =====================================================================================================================================
const [A, B, C, D, E] = ['a', 'b', 'c', 'd', 'e'].map(mk);   // A author and owner, B member, C outsider, D late joiner, E member removed later
let failedSetup = null;
const denied = (r) => !!r.error && /not_available|P0002/.test(`${r.error.code} ${r.error.message}`);   // the uniform refusal, not just any error
const noRows = (r) => r.ok && r.data.length === 0;                                                       // a real empty answer: an error never counts
try {
  console.log('\n=== fixture ===');
  const pre = sql("select count(*) as n from auth.users where email like 'zz-int-%@example.invalid'", { write: false })[0];
  if (!pre || pre.n !== 0) throw new Error(`refusing to start: ${pre ? pre.n : '?'} synthetic users already exist (run the guarded cleanup first)`);
  for (const u of [A, B, C, D, E]) { await createUser(u); await signIn(u); await onboard(u); }
  const created = await A.client.rpc('create_circle', { p_name: `zz story ${stamp}` });
  if (created.error || typeof created.data !== 'string') throw new Error(`create_circle failed: ${clean(err(created))}`);
  const circle = created.data; circles.add(circle); uuidOk(circle);
  for (const u of [B, D, E]) {
    const inv = await A.client.rpc('create_invite', { p_circle: circle, p_ttl_hours: 1, p_max_uses: 5 });
    const red = await u.client.rpc('redeem_invite', { p_code: inv.data });
    if (red.data?.[0]?.status !== 'ok') throw new Error(`redeem failed for ${u.n}`);
  }
  const story = sql(`select s.id::text as id, s.local_date::text as d from public.daily_stories s where s.circle_id = '${circle}' order by s.local_date desc limit 1`, { write: false })[0];
  if (!story) throw new Error('no story for the new circle');
  uuidOk(story.id, A.id, B.id, D.id, E.id);
  // B and E become eligible today; D keeps first_eligible_date TOMORROW (a real late joiner) but is given a window and a past reveal row,
  // so that only the membership-period rule (D17) can be what denies D (no missing-row shortcut)
  sql(`do $f$ begin
    update public.circle_memberships set first_eligible_date = '${story.d}' where circle_id = '${circle}' and user_id in ('${B.id}', '${E.id}');
    insert into public.member_day_windows (story_id, user_id, tz, has_window, opens_at, closes_at, active_opens_at)
      select w.story_id, u.id, w.tz, w.has_window, w.opens_at, w.closes_at, w.active_opens_at
        from public.member_day_windows w cross join (values ('${B.id}'::uuid), ('${E.id}'::uuid), ('${D.id}'::uuid)) u(id)
       where w.story_id = '${story.id}' and w.user_id = '${A.id}';
    insert into public.story_member_reveals (story_id, user_id, reveal_at)
      values ('${story.id}', '${B.id}', now() + interval '3 hours'), ('${story.id}', '${E.id}', now() - interval '1 hour'), ('${story.id}', '${D.id}', now() - interval '1 hour')
      on conflict (story_id, user_id) do update set reveal_at = excluded.reveal_at;
    update public.story_member_reveals set reveal_at = now() - interval '1 hour' where story_id = '${story.id}' and user_id = '${A.id}';
  end $f$`);
  const dFed = sql(`select first_eligible_date::text as f, '${story.d}'::date::text as d from public.circle_memberships where circle_id = '${circle}' and user_id = '${D.id}' and left_at is null`, { write: false })[0];
  check('fixture: D is a real late joiner (first eligible after the story date) with a window and a past reveal row', !!dFed && dFed.f > dFed.d, JSON.stringify(dFed));
  // three ready photos: A (with a caption), B, E; real objects uploaded with the privileged key
  const posts = {};
  for (const [u, caption, slot] of [[A, 'Coffee before the hike', 1], [B, null, 1], [E, null, 1]]) {
    const id = randomUUID(); uuidOk(id);
    const base = `${circle}/${story.d}/${u.id}/${id}`;
    for (const [name, bytes] of [['display.webp', LOSSY], ['thumb.webp', LOSSLESS]]) {
      touched.add(`${base}/${name}`);
      const real = await fetch(`${BASE}/storage/v1/object/photos/${enc(`${base}/${name}`)}`, { method: 'POST', headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, 'Content-Type': 'image/webp', 'x-upsert': 'false' }, body: bytes });
      if (!real.ok && real.status !== 409) throw new Error(`fixture upload failed (${real.status})`);
    }
    sql(`do $f$ begin
      insert into public.daily_posts (id, circle_id, user_id, story_id, local_date, slot, section, status, request_id, caption, captured_at, captured_at_source, width, height, display_path, thumb_path, committed_at)
        values ('${id}', '${circle}', '${u.id}', '${story.id}', '${story.d}', ${slot}, ${slot}, 'ready', gen_random_uuid(), ${caption ? `'${caption}'` : 'null'},
                now() - interval '2 hours', 'camera_client', 1080, 1440, '${base}/display.webp', '${base}/thumb.webp', now() - interval '2 hours');
      insert into public.daily_contributions (circle_id, user_id, local_date) values ('${circle}', '${u.id}', '${story.d}') on conflict do nothing;
    end $f$`);
    posts[u.n] = { id, dir: base, display: `${base}/display.webp`, thumb: `${base}/thumb.webp` };
  }
  // collection is over (the scheduled tick may finalize this story itself: both outcomes are the same finalized story)
  sql(`update public.daily_stories set finalize_after = now() - interval '1 minute' where id = '${story.id}'`);
  const fin = sql(`select private.finalize_story_core('${story.id}'::uuid, '2099-01-01 00:00:00+00'::timestamptz) as r`)[0]?.r;
  const finalState = sql(`select status, current_revision as rev from public.daily_stories where id = '${story.id}'`, { write: false })[0];
  if (!['finalized', 'not_due'].includes(fin) || finalState?.status !== 'finalized') throw new Error(`finalization returned ${clean(fin)} / ${clean(JSON.stringify(finalState))}`);
  sql(`update public.story_member_reveals set reveal_at = now() + interval '3 hours' where story_id = '${story.id}' and user_id = '${B.id}'`);   // B is still before the reveal
  note('fixture ready: a finalized story of three photos; reveal passed for A, D and E (D is a late joiner), still 3 hours ahead for B');

  // positive controls: the privileged key CAN read these paths (so a refusal later can only come from the policies)
  check('control: the privileged key reads, signs and lists the fixture objects (display and thumbnail)', await storageControl(posts.a.display) && await storageControl(posts.a.thumb));
  check('control: the author signs and downloads their own photo (display and thumbnail)', await getsBytes(A, posts.a.id) && await getsBytes(A, posts.a.id, 'thumb'));

  // ============================= BEFORE the viewer's reveal (B) =============================
  console.log('\n=== before the viewer\'s reveal (member B) ===');
  check('get_story is refused before the reveal (uniform not_available)', denied(await B.client.rpc('get_story', { p_story: story.id })));
  check('another member\'s photo is not signed before the reveal (display)', await getsNothing(B, posts.a.id));
  check('nor the thumbnail', await getsNothing(B, posts.a.id, 'thumb'));
  const direct = await directStorageDenied(B, posts.a.display);
  check('direct Storage: download, createSignedUrl, list and the public route are refused to B', direct.get && direct.sign && direct.list && direct.pub, direct.codes);
  const bPosts = await rows(B, 'daily_posts', { story_id: story.id });
  check('PostgREST: B reads their OWN post and no other (an error would not count)', bPosts.ok && bPosts.data.length === 1 && bPosts.data[0].user_id === B.id, `ok=${bPosts.ok} n=${bPosts.data.length}`);
  check('PostgREST: the manifest is invisible before the reveal', noRows(await rows(B, 'story_manifests', { story_id: story.id })));
  const ml0 = await B.client.rpc('list_memories');
  check('list_memories is an empty answer (not an error) before the reveal', !ml0.error && (ml0.data ?? []).length === 0, clean(err(ml0)));
  const hsR = await B.client.rpc('get_highlight_status');
  const hs = hsR.data ?? [];
  check('the highlight card says "arriving" with no story id or cover (D6), and names who shared (A and E)', !hsR.error && hs.length === 1 && hs[0].state === 'arriving' && hs[0].story_id === null && hs[0].cover_post_id === null
        && Array.isArray(hs[0].contributor_ids) && hs[0].contributor_ids.includes(A.id) && hs[0].contributor_ids.includes(E.id), `${clean(err(hsR))} ${JSON.stringify(hs.map((x) => x.state))}`);
  check('B still gets their own photo before the reveal', await getsBytes(B, posts.b.id));
  // authorization shapes of sign-images
  const mixed = await sign(B, [posts.b.id, posts.a.id, randomUUID()]);
  check('a mixed batch (own, another member\'s before reveal, unknown id) returns only the own photo', mixed.status === 200 && Object.keys(mixed.urls).length === 1 && !!mixed.urls[posts.b.id], `status ${mixed.status} n=${Object.keys(mixed.urls).length}`);
  const badVariant = await http('POST', '/functions/v1/sign-images', { token: B.token, json: { post_ids: [posts.b.id], variant: 'original' } });
  check('an unknown variant is refused (4xx, not 429)', badVariant.status >= 400 && badVariant.status < 500 && badVariant.status !== 429, `status ${badVariant.status}`);
  const tooMany = await http('POST', '/functions/v1/sign-images', { token: B.token, json: { post_ids: Array.from({ length: 51 }, () => randomUUID()), variant: 'display' } });
  check('more than 50 ids are refused', tooMany.status >= 400 && tooMany.status < 500 && tooMany.status !== 429, `status ${tooMany.status}`);
  const anonSign = await http('POST', '/functions/v1/sign-images', { json: { post_ids: [posts.a.id], variant: 'display' } });
  check('no sign-in: sign-images refuses (401)', anonSign.status === 401, `status ${anonSign.status}`);
  const anonDirect = await directStorageDenied(null, posts.a.display);
  check('no sign-in: direct Storage (download, sign, list, public) is refused', anonDirect.get && anonDirect.sign && anonDirect.list && anonDirect.pub, anonDirect.codes);
  const anonRpc = await http('POST', '/rest/v1/rpc/get_story', { json: { p_story: story.id } });
  check('no sign-in: the story RPC is refused', anonRpc.status >= 400 && anonRpc.status < 500, `status ${anonRpc.status}`);

  // ============================= AFTER the reveal (B) =============================
  sql(`update public.story_member_reveals set reveal_at = now() - interval '1 minute' where story_id = '${story.id}' and user_id = '${B.id}'`);
  console.log('\n=== after the viewer\'s reveal (member B) ===');
  const after = await B.client.rpc('get_story', { p_story: story.id });
  const sv = after.data;
  check('get_story succeeds after the reveal', !after.error && sv && sv.story_id === story.id, clean(err(after)));
  check('it returns the three photos, the caption and a current manifest', !!sv && sv.posts.length === 3 && !!sv.manifest && sv.manifest.photo_count === 3 && sv.updating === false
        && sv.posts.some((p) => p.caption === 'Coffee before the hike'));
  check('the manifest holds ids only (no caption, path, name or URL)', !!sv && !!sv.manifest && !/Coffee|\.webp|display_name|https?:/.test(JSON.stringify(sv.manifest)));
  check('B can now sign and download another member\'s display image', await getsBytes(B, posts.a.id));
  check('and its thumbnail', await getsBytes(B, posts.a.id, 'thumb'));
  const sUrl = (await sign(B, [posts.a.id])).urls[posts.a.id];
  const life = (() => { try { const t = JSON.parse(Buffer.from(new URL(sUrl).searchParams.get('token').split('.')[1], 'base64url').toString('utf8')); return typeof t.iat === 'number' ? t.exp - t.iat : null; } catch { return null; } })();
  check('the signed URL lifetime is the server-fixed 300 seconds (read from the token itself)', life !== null && life >= 290 && life <= 310, `lifetime ${life}`);
  const direct2 = await directStorageDenied(B, posts.a.display);
  check('direct Storage is STILL refused to B after the reveal (signing only through sign-images)', direct2.get && direct2.sign && direct2.list && direct2.pub, direct2.codes);
  const mlR = await B.client.rpc('list_memories');
  const ml = mlR.data ?? [];
  check('list_memories now lists the story with its cover and counts', !mlR.error && ml.length === 1 && ml[0].story_id === story.id && ml[0].photo_count === 3 && ml[0].cover_post_id === posts.a.id, `${clean(err(mlR))} ${JSON.stringify(ml.map((x) => x.photo_count))}`);
  check('list_memory_months has the month', ((await B.client.rpc('list_memory_months')).data ?? []).length === 1);
  check('the highlight card is ready with the story', ((await B.client.rpc('get_highlight_status')).data ?? []).some((x) => x.state === 'ready' && x.story_id === story.id));
  const bAll = await rows(B, 'daily_posts', { story_id: story.id });
  const bMan = await rows(B, 'story_manifests', { story_id: story.id });
  check('PostgREST (RLS second line): other members\' posts and the manifest are now readable', bAll.ok && bAll.data.length === 3 && bMan.ok && bMan.data.length === 1, `posts ${bAll.data.length} manifests ${bMan.data.length}`);

  // ============================= who never sees it =============================
  console.log('\n=== outsider and late joiner ===');
  check('an outsider gets the same uniform answer', denied(await C.client.rpc('get_story', { p_story: story.id })));
  check('an outsider cannot sign anything (display and thumbnail)', await getsNothing(C, posts.a.id) && await getsNothing(C, posts.a.id, 'thumb'));
  const dC = await directStorageDenied(C, posts.a.display);
  check('an outsider is refused on direct Storage', dC.get && dC.sign && dC.list && dC.pub, dC.codes);
  const cMl = await C.client.rpc('list_memories');
  const cHs = await C.client.rpc('get_highlight_status');
  check('an outsider sees no memories and no cards (real empty answers)', !cMl.error && (cMl.data ?? []).length === 0 && !cHs.error && (cHs.data ?? []).length === 0);
  check('an outsider reads no manifest and no post through PostgREST', noRows(await rows(C, 'story_manifests', { story_id: story.id })) && noRows(await rows(C, 'daily_posts', { story_id: story.id })));
  check('a late joiner (D17: first eligible tomorrow; window and reveal rows exist) cannot open it', denied(await D.client.rpc('get_story', { p_story: story.id })));
  check('nor sign its photos (display and thumbnail)', await getsNothing(D, posts.a.id) && await getsNothing(D, posts.a.id, 'thumb'));
  const dD = await directStorageDenied(D, posts.a.display);
  check('nor read them through direct Storage', dD.get && dD.sign && dD.list && dD.pub, dD.codes);
  const dMl = await D.client.rpc('list_memories');
  const dHs = await D.client.rpc('get_highlight_status');
  check('nor list it, nor get a card for it', !dMl.error && (dMl.data ?? []).length === 0 && !dHs.error && (dHs.data ?? []).filter((x) => x.story_id === story.id).length === 0);
  check('nor read posts or the manifest through PostgREST', noRows(await rows(D, 'story_manifests', { story_id: story.id })) && noRows(await rows(D, 'daily_posts', { story_id: story.id })));

  // ============================= removal (D15) =============================
  console.log('\n=== removed member (E) ===');
  check('control: E opens the story and signs another member\'s photo before removal', !(await E.client.rpc('get_story', { p_story: story.id })).error && await getsBytes(E, posts.a.id));
  const rm = await A.client.rpc('remove_member', { p_circle: circle, p_user: E.id });
  check('the owner removes E', !rm.error, clean(err(rm)));
  check('E can no longer open the story', denied(await E.client.rpc('get_story', { p_story: story.id })));
  check('E cannot sign the others\' photos (display and thumbnail)', await getsNothing(E, posts.a.id) && await getsNothing(E, posts.a.id, 'thumb'));
  const dE = await directStorageDenied(E, posts.a.display);
  check('E cannot read them through direct Storage', dE.get && dE.sign && dE.list && dE.pub, dE.codes);
  check('E still gets their own retained photo', await getsBytes(E, posts.e.id));
  const eMl = await E.client.rpc('list_memories');
  const eHs = await E.client.rpc('get_highlight_status');
  check('E has no memories and no cards (real empty answers)', !eMl.error && (eMl.data ?? []).length === 0 && !eHs.error && (eHs.data ?? []).length === 0);
  const ePosts = await rows(E, 'daily_posts', { story_id: story.id });
  check('E reads only their own post through PostgREST, and no manifest', ePosts.ok && ePosts.data.every((r) => r.user_id === E.id) && ePosts.data.length === 1 && noRows(await rows(E, 'story_manifests', { story_id: story.id })));
  check('E\'s photo stays in the story for the others (D15)', ((await B.client.rpc('get_story', { p_story: story.id })).data?.posts ?? []).some((p) => p.id === posts.e.id));

  // ============================= contribution deletion =============================
  console.log('\n=== the author deletes their photo (A) ===');
  const del = await A.client.rpc('delete_contribution', { p_post: posts.a.id });
  check('A deletes the photo (a privacy deletion works at any time)', !del.error, clean(err(del)));
  check('the deleted photo can no longer be signed by anyone, A included', (await getsNothing(A, posts.a.id)) && (await getsNothing(B, posts.a.id)));
  let g = (await B.client.rpc('get_story', { p_story: story.id })).data;
  check('the story is "updating": no manifest is served while stale, and the photo is gone from the list', !!g && g.updating === true && !g.manifest && !g.posts.some((p) => p.id === posts.a.id), `updating=${g?.updating}`);
  check('the stale manifest is invisible to PostgREST too', noRows(await rows(B, 'story_manifests', { story_id: story.id })));
  const t0 = Date.now(); let regenerated = false;
  while (Date.now() - t0 < 180000) {
    g = (await B.client.rpc('get_story', { p_story: story.id })).data;
    if (g && g.updating === false && g.manifest) { regenerated = true; break; }
    await sleep(5000);
  }
  check(`the scheduled worker regenerates the story (${Math.round((Date.now() - t0) / 1000)} s)`, regenerated);
  check('the new revision lists only the remaining photos', regenerated && g.manifest.photo_count === 2 && !JSON.stringify(g.manifest).includes(posts.a.id) && g.revision >= 2, `count=${g?.manifest?.photo_count} revision=${g?.revision}`);
  check('the new cover is the first remaining photo', regenerated && g.manifest.cover_post_id === g.manifest.collage.order[0] && g.manifest.cover_post_id !== posts.a.id);

  // ============================= account deletion request (B) =============================
  console.log('\n=== an author requests account deletion (B) ===');
  check('control: A can sign B\'s photo before B asks for deletion', await getsBytes(A, posts.b.id));
  await signIn(B);   // a fresh session satisfies the re-authentication rule
  const rq = await B.client.rpc('request_account_deletion');
  check('B requests account deletion', !rq.error, clean(err(rq)));
  accountSubject = B.id;
  const gsA = await A.client.rpc('get_story', { p_story: story.id });
  check('A still opens the story (E\'s retained photo remains) and B\'s photo is gone from it at once, before the worker runs', !gsA.error && (gsA.data?.posts ?? []).some((p) => p.id === posts.e.id) && !(gsA.data?.posts ?? []).some((p) => p.id === posts.b.id), clean(err(gsA)));
  check('B\'s photo can no longer be signed by A (display and thumbnail)', await getsNothing(A, posts.b.id) && await getsNothing(A, posts.b.id, 'thumb'));
  const own = await sign(B, [posts.b.id]);
  check('B\'s own session no longer signs anything (sessions revoked: 401 or 403)', own.status === 401 || own.status === 403, `status ${own.status}`);
} catch (e) {
  failedSetup = e;
  check('suite ran to completion', false, clean(e?.message ?? e));
} finally {
  cleaningUp = true;
  console.log('\n=== cleanup ===');
  const steps = await runAllCleanupSteps([
    { name: 'remove every uploaded object through the Storage API', fn: removeObjects },
    { name: 'run the guarded cleanup.sql', fn: async () => runCleanup() },
  ]);
  check('cleanup steps all ran', steps.every((s) => s.ok), steps.filter((s) => !s.ok).map((s) => s.name).join(', '));
  // finished deletion-job rows of the removed account and circles (their subject no longer exists, so cleanup.sql cannot match them)
  const ids = [...circles, ...(accountSubject ? [accountSubject] : [])].filter((x) => UUIDR.test(x));
  const arr = (kind) => (ids.length ? `array[${ids.map((x) => `'${x}'`).join(',')}]::${kind}[]` : `array[]::${kind}[]`);
  const verify = () => { try { return sql(`select (select count(*) from auth.users where email like 'zz-int-%@example.invalid') as users,
      (select count(*) from public.circles where id = any(${arr('uuid')})) as circles,
      (select count(*) from public.daily_posts where circle_id = any(${arr('uuid')})) as posts,
      (select count(*) from storage.objects o where o.bucket_id = 'photos' and split_part(o.name, '/', 1) = any(${arr('text')})) as objs,
      (select count(*) from public.storage_cleanup_queue q where split_part(q.path, '/', 1) = any(${arr('text')})) as queue,
      (select count(*) from public.deletion_jobs j where j.subject_id = any(${arr('uuid')})) as jobs`, { write: false })[0]; } catch { return null; } };
  const clearJobs = () => { try { sql(`delete from public.deletion_jobs where subject_id = any(${arr('uuid')})`); } catch { /* verified below */ } };
  clearJobs();
  // the scheduled workers finish removal asynchronously: poll up to 2 minutes, removing stray objects again each round
  let left = null; const t1 = Date.now();
  for (;;) {
    left = verify();
    if (left && Object.values(left).every((n) => n === 0)) break;
    if (Date.now() - t1 > 120000) break;
    if (left && left.objs > 0) await removeObjects();
    await sleep(6000);
    clearJobs();
  }
  check('nothing is left: no synthetic user, circle, post, Storage object, cleanup-queue row or deletion-job row', left !== null && Object.values(left).every((n) => n === 0), left ? JSON.stringify(left) : 'verification query failed');
  console.log(`\nSTORY-E2E: ${pass} passed, ${fail} failed${failedSetup ? ' (suite aborted early)' : ''}`);
  process.exit(fail === 0 ? 0 : 1);
}
