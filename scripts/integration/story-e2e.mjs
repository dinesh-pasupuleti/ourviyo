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
const ANON = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY;
if (!URL_ || !ANON) { console.error('Set EXPO_PUBLIC_SUPABASE_URL and EXPO_PUBLIC_SUPABASE_ANON_KEY in .env.local'); process.exit(2); }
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
function check(name, cond, detail = '') { (cond ? pass++ : fail++); console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond || !detail ? '' : `  [${detail}]`}`); }
const note = (s) => console.log(`      ${s}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const clean = (s) => String(s).replace(/https?:\/\/\S+/g, '<url>').replace(/eyJ[\w.-]+/g, '<jwt>').replace(UUID_RE, '<uuid>').replace(/\s+/g, ' ').slice(0, 110);
const err = (r) => (r.error ? `${r.error.code ?? ''} ${r.error.message ?? ''}`.trim() : '');
const newClient = (key) => createClient(URL_, key, { auth: { persistSession: false, autoRefreshToken: false } });
const enc = (p) => p.split('/').map(encodeURIComponent).join('/');

// valid tiny WebP bytes (1x1), distinct per variant so a wrong-variant URL is detectable
const LOSSY = Buffer.from('UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA', 'base64');
const LOSSLESS = Buffer.from('UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==', 'base64');

const serviceKey = await promptHidden('Privileged key (hidden, not stored): ');
const admin = newClient(serviceKey);
const stamp = randomBytes(3).toString('hex');
const touched = new Set();      // every object path this run uploaded
const circles = new Set();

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
function sql(text, { write = true } = {}) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    const r = runDbQuery(ref, text, { readOnly: !write });
    if (r.ok) return r.rows;
    if (attempt === 3) throw new Error(`SQL failed: ${clean(r.reason)}`);
  }
  return [];
}

const mk = (n) => ({ n, email: `zz-int-${n}-${stamp}@example.invalid`, client: newClient(ANON), id: '', token: '' });
async function createUser(u) {
  const c = await admin.auth.admin.createUser({ email: u.email, email_confirm: true });
  if (c.error || !c.data?.user) throw new Error(`createUser failed: ${clean(err(c))}`);
  u.id = c.data.user.id;
  const app = await admin.from('profiles').update({ display_name: `Zz ${u.n}`, onboarded_at: new Date().toISOString(), age_confirmed_at: new Date().toISOString() }).eq('id', u.id);
  if (app.error) throw new Error(`profile setup failed: ${clean(err(app))}`);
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
async function directStorageDenied(u, path) {
  const dir = path.split('/').slice(0, -1).join('/');
  const get = await http('GET', `/storage/v1/object/authenticated/photos/${enc(path)}`, { token: u.token });
  const signR = await http('POST', `/storage/v1/object/sign/photos/${enc(path)}`, { token: u.token, json: { expiresIn: 60 } });
  const list = await http('POST', '/storage/v1/object/list/photos', { token: u.token, json: { prefix: dir, limit: 20 } });
  const refused = (r) => r.status >= 400 && r.status < 500 && r.status !== 429;
  const emptyList = list.status === 200 && Array.isArray(list.j) && list.j.length === 0;
  return { get: refused(get), sign: refused(signR), list: refused(list) || emptyList, codes: `${get.status}/${signR.status}/${list.status}` };
}
// explicit columns: the Data API grants are column-level (select * would be refused)
const COLUMNS = { daily_posts: 'id,user_id,caption,status', story_manifests: 'story_id,revision' };
const rows = async (u, table, filter) => (await u.client.from(table).select(COLUMNS[table]).match(filter)).data ?? [];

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
  if (cleaningUp) return; cleaningUp = true;
  console.log('\ninterrupted: cleaning up synthetic data...');
  runAllCleanupSteps([{ name: 'remove uploaded objects', fn: removeObjects }, { name: 'guarded cleanup.sql', fn: async () => runCleanup() }]).finally(() => process.exit(130));
});

// =====================================================================================================================================
const [A, B, C, D, E] = ['a', 'b', 'c', 'd', 'e'].map(mk);   // A author and owner, B member, C outsider, D late joiner, E member removed later
let failedSetup = null;
try {
  console.log('\n=== fixture ===');
  for (const u of [A, B, C, D, E]) { await createUser(u); await signIn(u); }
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
  uuidOk(story.id, A.id, B.id, E.id);
  // B and E become eligible today (a real joiner starts the next date; D stays a late joiner on purpose)
  sql(`do $f$ begin
    update public.circle_memberships set first_eligible_date = '${story.d}' where circle_id = '${circle}' and user_id in ('${B.id}', '${E.id}');
    insert into public.member_day_windows (story_id, user_id, tz, has_window, opens_at, closes_at, active_opens_at)
      select w.story_id, u.id, w.tz, w.has_window, w.opens_at, w.closes_at, w.active_opens_at
        from public.member_day_windows w cross join (values ('${B.id}'::uuid), ('${E.id}'::uuid)) u(id)
       where w.story_id = '${story.id}' and w.user_id = '${A.id}';
    insert into public.story_member_reveals (story_id, user_id, reveal_at)
      values ('${story.id}', '${B.id}', now() + interval '3 hours'), ('${story.id}', '${E.id}', now() - interval '1 hour')
      on conflict (story_id, user_id) do update set reveal_at = excluded.reveal_at;
    update public.story_member_reveals set reveal_at = now() - interval '1 hour' where story_id = '${story.id}' and user_id = '${A.id}';
  end $f$`);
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
  const fin = sql(`select private.finalize_story_core('${story.id}'::uuid, '2099-01-01 00:00:00+00'::timestamptz) as r`)[0]?.r;
  if (fin !== 'finalized') throw new Error(`finalization returned ${clean(fin)}`);
  sql(`update public.story_member_reveals set reveal_at = now() + interval '3 hours' where story_id = '${story.id}' and user_id = '${B.id}'`);   // B is still before the reveal
  note('fixture ready: a finalized story of three photos; reveal passed for A and E, still 3 hours ahead for B');

  // ============================= BEFORE the viewer's reveal (B) =============================
  console.log('\n=== before the viewer\'s reveal (member B) ===');
  const gs = await B.client.rpc('get_story', { p_story: story.id });
  check('get_story is refused before the reveal (uniform not_available)', !!gs.error && /not_available|P0002/.test(`${gs.error.code} ${gs.error.message}`), clean(err(gs)));
  check('another member\'s photo is not signed before the reveal (display)', await getsNothing(B, posts.a.id));
  check('nor the thumbnail', await getsNothing(B, posts.a.id, 'thumb'));
  const direct = await directStorageDenied(B, posts.a.display);
  check('direct Storage: download, createSignedUrl and list are refused to B', direct.get && direct.sign && direct.list, direct.codes);
  check('PostgREST: the other posts and the manifest are invisible before the reveal', (await rows(B, 'daily_posts', { story_id: story.id })).every((r) => r.user_id === B.id) && (await rows(B, 'story_manifests', { story_id: story.id })).length === 0);
  check('list_memories is empty before the reveal', ((await B.client.rpc('list_memories')).data ?? []).length === 0);
  const hs = (await B.client.rpc('get_highlight_status')).data ?? [];
  check('the highlight card says "arriving" with no story id or cover (D6)', hs.length === 1 && hs[0].state === 'arriving' && hs[0].story_id === null && hs[0].cover_post_id === null, JSON.stringify(hs.map((x) => x.state)));
  check('the author still gets their own photo', await getsBytes(A, posts.a.id));
  check('B still gets their own photo before the reveal', await getsBytes(B, posts.b.id));

  // ============================= AFTER the reveal (B) =============================
  sql(`update public.story_member_reveals set reveal_at = now() - interval '1 minute' where story_id = '${story.id}' and user_id = '${B.id}'`);
  console.log('\n=== after the viewer\'s reveal (member B) ===');
  const after = await B.client.rpc('get_story', { p_story: story.id });
  const sv = after.data;
  check('get_story succeeds after the reveal', !after.error && sv && sv.story_id === story.id, clean(err(after)));
  check('it returns the three photos, the caption and a current manifest', sv && sv.posts.length === 3 && sv.manifest && sv.manifest.photo_count === 3 && sv.updating === false
        && sv.posts.some((p) => p.caption === 'Coffee before the hike'));
  check('the manifest holds ids only (no caption, path, name or URL)', sv && !/Coffee|\.webp|display_name|https?:/.test(JSON.stringify(sv.manifest)));
  check('B can now sign and download another member\'s display image', await getsBytes(B, posts.a.id));
  check('and its thumbnail', await getsBytes(B, posts.a.id, 'thumb'));
  const sUrl = (await sign(B, [posts.a.id])).urls[posts.a.id];
  const life = (() => { try { const t = JSON.parse(Buffer.from(new URL(sUrl).searchParams.get('token').split('.')[1], 'base64url').toString('utf8')); return t.exp - (t.iat ?? Math.floor(Date.now() / 1000)); } catch { return null; } })();
  check('the signed URL lifetime is the server-fixed 300 seconds', life !== null && life >= 290 && life <= 310, `lifetime ${life}`);
  const direct2 = await directStorageDenied(B, posts.a.display);
  check('direct Storage is STILL refused to B after the reveal (signing only through sign-images)', direct2.get && direct2.sign && direct2.list, direct2.codes);
  const ml = (await B.client.rpc('list_memories')).data ?? [];
  check('list_memories now lists the story with its cover and counts', ml.length === 1 && ml[0].story_id === story.id && ml[0].photo_count === 3 && ml[0].cover_post_id === posts.a.id, JSON.stringify(ml.map((x) => x.photo_count)));
  check('list_memory_months has the month', ((await B.client.rpc('list_memory_months')).data ?? []).length === 1);
  check('the highlight card is ready with the story', ((await B.client.rpc('get_highlight_status')).data ?? []).some((x) => x.state === 'ready' && x.story_id === story.id));
  check('PostgREST: other members\' posts and the manifest are now readable (RLS second line)', (await rows(B, 'daily_posts', { story_id: story.id })).length === 3 && (await rows(B, 'story_manifests', { story_id: story.id })).length === 1);

  // ============================= who never sees it =============================
  console.log('\n=== outsider and late joiner ===');
  const gsC = await C.client.rpc('get_story', { p_story: story.id });
  check('an outsider gets the same uniform answer', !!gsC.error && /not_available|P0002/.test(`${gsC.error.code} ${gsC.error.message}`), clean(err(gsC)));
  check('an outsider cannot sign anything', await getsNothing(C, posts.a.id));
  const dC = await directStorageDenied(C, posts.a.display);
  check('an outsider is refused on direct Storage', dC.get && dC.sign && dC.list, dC.codes);
  check('an outsider sees no memories', ((await C.client.rpc('list_memories')).data ?? []).length === 0 && (await rows(C, 'story_manifests', { story_id: story.id })).length === 0);
  const gsD = await D.client.rpc('get_story', { p_story: story.id });
  check('a late joiner (first eligible tomorrow, D17) cannot open it', !!gsD.error && /not_available|P0002/.test(`${gsD.error.code} ${gsD.error.message}`), clean(err(gsD)));
  check('nor sign its photos', await getsNothing(D, posts.a.id));
  check('nor list it', ((await D.client.rpc('list_memories')).data ?? []).length === 0);

  // ============================= removal (D15) =============================
  console.log('\n=== removed member (E) ===');
  check('E can see it before removal', !(await E.client.rpc('get_story', { p_story: story.id })).error);
  const rm = await A.client.rpc('remove_member', { p_circle: circle, p_user: E.id });
  check('the owner removes E', !rm.error, clean(err(rm)));
  const gsE = await E.client.rpc('get_story', { p_story: story.id });
  check('E can no longer open the story', !!gsE.error && /not_available|P0002/.test(`${gsE.error.code} ${gsE.error.message}`), clean(err(gsE)));
  check('E cannot sign the others\' photos', await getsNothing(E, posts.a.id));
  check('E still gets their own retained photo', await getsBytes(E, posts.e.id));
  check('E has no memories or cards', ((await E.client.rpc('list_memories')).data ?? []).length === 0 && ((await E.client.rpc('get_highlight_status')).data ?? []).length === 0);
  check('E\'s photo stays in the story for the others (D15)', ((await B.client.rpc('get_story', { p_story: story.id })).data?.posts ?? []).some((p) => p.id === posts.e.id));

  // ============================= contribution deletion =============================
  console.log('\n=== the author deletes their photo (A) ===');
  const del = await A.client.rpc('delete_contribution', { p_post: posts.a.id });
  check('A deletes the photo', !del.error, clean(err(del)));
  check('the deleted photo can no longer be signed by anyone, A included', (await getsNothing(A, posts.a.id)) && (await getsNothing(B, posts.a.id)));
  let g = (await B.client.rpc('get_story', { p_story: story.id })).data;
  check('the story is "updating": no manifest is served while stale, and the photo is gone from the list', g && g.updating === true && !g.manifest && !g.posts.some((p) => p.id === posts.a.id), `updating=${g?.updating}`);
  check('the stale manifest is invisible to PostgREST too', (await rows(B, 'story_manifests', { story_id: story.id })).length === 0);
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
  await signIn(B);   // a fresh session satisfies the re-authentication rule
  const rq = await B.client.rpc('request_account_deletion');
  check('B requests account deletion', !rq.error, clean(err(rq)));
  const gsA = await A.client.rpc('get_story', { p_story: story.id });
  const aSees = gsA.data?.posts ?? [];
  check('B\'s photo disappears for the others at once (before the worker runs)', gsA.error ? /not_available|P0002/.test(`${gsA.error.code} ${gsA.error.message}`) : !aSees.some((p) => p.id === posts.b.id), clean(err(gsA)));
  check('and cannot be signed', await getsNothing(A, posts.b.id));
  { const own = await sign(B, [posts.b.id]); check('B themselves can no longer sign their own photo (account being deleted)', !own.urls[posts.b.id], `status ${own.status}`); }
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
  await sleep(1500);
  const left = (() => {
    try { return sql(`select (select count(*) from auth.users where email like 'zz-int-%@example.invalid') as users, (select count(*) from storage.objects o where o.bucket_id = 'photos' and split_part(o.name, '/', 1) = any (array[${[...circles].map((c) => `'${c}'`).join(',') || "'none'"}])) as objs`, { write: false })[0]; } catch { return null; }
  })();
  check('no synthetic user and no photo object is left', left !== null && left.users === 0 && left.objs === 0, left ? `users=${left.users} objects=${left.objs}` : 'verification query failed');
  console.log(`\nSTORY-E2E: ${pass} passed, ${fail} failed${failedSetup ? ' (suite aborted early)' : ''}`);
  process.exit(fail === 0 ? 0 : 1);
}
