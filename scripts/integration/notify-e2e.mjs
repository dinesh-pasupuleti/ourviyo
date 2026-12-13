#!/usr/bin/env node
// Phase 6 NOTIFICATION suite. OWNER-RUN (hidden-prompt key). Needs migrations 26 and 27 deployed to ourviyo-dev.
//   node --env-file=.env.local scripts/integration/notify-e2e.mjs            (API and authorization checks only; sends nothing)
//   node --env-file=.env.local scripts/integration/notify-e2e.mjs --chain    (also the full dispatch chain; needs the deployed send-notifications function,
//                                                                              the Vault secret notify_function_url and the EXPO_ACCESS_TOKEN secret)
// Like story-e2e: EXPO_PUBLIC_* come from .env.local; the privileged key is asked at a HIDDEN prompt, kept in memory only, and used to create and
// delete confirmed synthetic users (zz-int-*@example.invalid). Every behavioural assertion runs as an ordinary signed-in user against the REAL
// PostgREST. FAKE Expo tokens only: the real Expo service answers DeviceNotRegistered for them, which proves the whole chain (claim, recheck, send,
// ticket parsing, token invalidation, bookkeeping, heartbeat) without any device. The kill switch is turned on ONLY for the --chain part and is
// restored to OFF in every exit path (also on Ctrl-C). Output: HTTP statuses and sanitized classes only, no keys, URLs, tokens or ids.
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

const CHAIN = process.argv.includes('--chain');
const tokenFor = (n, k) => `ExponentPushToken[zzint${stamp}${String(n).padStart(2, '0')}${String(k).padStart(3, '0')}abc]`;
const removeObjects = async () => ({ ok: true });
async function runCleanup() {
  const r = spawnSync('supabase', ['db', 'query', `--remote=${ref}`, '--yes', '-f', join(root, 'scripts', 'integration', 'cleanup.sql')], { encoding: 'utf8' });
  return { ok: r.status === 0 };
}
const killSwitch = (on) => sql(`update public.app_config set notifications_enabled = ${on ? 'true' : 'false'}`);
let cleaningUp = false;
process.on('SIGINT', () => {
  if (cleaningUp) return; cleaningUp = true; aborted = true;
  console.log('\ninterrupted: restoring the kill switch and cleaning up...');
  try { runDbQuery(ref, 'update public.app_config set notifications_enabled = false', { readOnly: false }); } catch { /* verified below on a normal exit */ }
  runAllCleanupSteps([{ name: 'guarded cleanup.sql', fn: async () => runCleanup() }]).finally(() => process.exit(130));
});
const rpc = (u, fn, args) => u.client.rpc(fn, args);
const deniedCode = (r) => !!r.error && /42501|permission denied|PGRST30|401|403/i.test(`${r.error.code} ${r.error.message}`);
const owner = (text) => sql(text, { write: false });

const [A, B, C] = ['a', 'b', 'c'].map(mk);
let failedSetup = null;
try {
  console.log('\n=== fixture ===');
  const pre = sql("select count(*) as n from auth.users where email like 'zz-int-%@example.invalid'", { write: false })[0];
  if (!pre || pre.n !== 0) throw new Error(`refusing to start: ${pre ? pre.n : '?'} synthetic users already exist (run the guarded cleanup first)`);
  const sw = sql('select notifications_enabled as on from public.app_config', { write: false })[0];
  if (!sw || sw.on !== false) throw new Error('refusing to start: the kill switch is not OFF (this suite turns it on only itself, for --chain)');
  for (const u of [A, B, C]) { await createUser(u); await signIn(u); await onboard(u); }

  console.log('\n=== authorization: nobody but the owner and the dispatcher reaches the notification machinery ===');
  const anonCalls = [['register_push_token', { p_token: tokenFor(1, 1), p_platform: 'ios' }], ['unregister_push_token', { p_token: tokenFor(1, 1) }], ['get_notification_tag', {}], ['set_quiet_hours', { p_start: '22:00', p_end: '07:00' }]];
  for (const [fn, args] of anonCalls) {
    const r = await http('POST', `/rest/v1/rpc/${fn}`, { json: args });
    check(`no sign-in: ${fn} is refused`, r.status === 401 || r.status === 403 || (r.status >= 400 && r.status < 500), `status ${r.status}`);
  }
  for (const fn of ['notify_claim', 'notify_recheck', 'notify_complete', 'notify_release', 'notify_receipts_due', 'notify_settle_receipts', 'notify_status']) {
    const args = { notify_claim: { p_nonce: 'a'.repeat(64) }, notify_recheck: { p_claims: [] }, notify_complete: { p_claim: randomUUID(), p_results: [] }, notify_release: { p_claim: randomUUID() }, notify_receipts_due: {}, notify_settle_receipts: { p_results: [] }, notify_status: {} }[fn];
    const r = await rpc(A, fn, args);
    check(`a signed-in user cannot call the dispatcher entry point ${fn}`, deniedCode(r), clean(err(r)));
  }
  for (const t of ['push_tokens', 'push_deliveries', 'notification_daily_counts', 'notification_secrets', 'notification_claims', 'notify_nonces', 'push_token_rate']) {
    const r = await A.client.from(t).select('*').limit(1);
    check(`a signed-in user cannot read ${t} (no client grant)`, !!r.error && !(r.data && r.data.length), clean(err(r)));
  }

  console.log('\n=== tokens ===');
  const t1 = tokenFor(1, 1);
  const reg = await rpc(A, 'register_push_token', { p_token: t1, p_platform: 'android' });
  check('A registers a device token', !reg.error, clean(err(reg)));
  check('a malformed token is refused', !!(await rpc(A, 'register_push_token', { p_token: 'nonsense', p_platform: 'ios' })).error);
  check('an unknown platform is refused', !!(await rpc(A, 'register_push_token', { p_token: tokenFor(1, 2), p_platform: 'web' })).error);
  const owner1 = () => owner(`select user_id::text as u from public.push_tokens where token = '${t1}'`)[0]?.u ?? null;
  check('the token belongs to A', owner1() === A.id);
  const tagA = await rpc(A, 'get_notification_tag', {});
  const tagA2 = await rpc(A, 'get_notification_tag', {});
  const tagB = await rpc(B, 'get_notification_tag', {});
  check('the account tag is 16 hex characters, stable, and different for another account', /^[0-9a-f]{16}$/.test(tagA.data ?? '') && tagA.data === tagA2.data && tagA.data !== tagB.data);
  const moved = await rpc(B, 'register_push_token', { p_token: t1, p_platform: 'android' });
  check('B registers the SAME device token (the device changed hands): it moves', !moved.error && owner1() === B.id, clean(err(moved)));
  check('A no longer has any token for that device', owner(`select count(*) as n from public.push_tokens where user_id = '${A.id}'`)[0].n === 0);
  const unregOther = await rpc(A, 'unregister_push_token', { p_token: t1 });
  check('A cannot remove B\'s token (a silent no-op)', !unregOther.error && owner1() === B.id);
  const unreg = await rpc(B, 'unregister_push_token', { p_token: t1 });
  check('B removes their own token', !unreg.error && owner1() === null);
  // rate limit and the 5 token cap
  let limited = false, lastOk = 0;
  for (let k = 1; k <= 22; k++) { const r = await rpc(C, 'register_push_token', { p_token: tokenFor(3, k), p_platform: 'ios' }); if (r.error) { limited = /rate_limited/.test(r.error.message ?? ''); break; } lastOk = k; }
  check('the 21st new registration within an hour is refused (rate limit 20)', limited && lastOk === 20, `lastOk=${lastOk}`);
  check('a person keeps at most 5 devices (the newest)', owner(`select count(*) as n from public.push_tokens where user_id = '${C.id}'`)[0].n === 5);
  // a signed-out session cannot take a token back
  const aToken = A.token;
  await A.client.auth.signOut({ scope: 'local' });
  const stale = await http('POST', '/rest/v1/rpc/register_push_token', { token: aToken, json: { p_token: tokenFor(1, 9), p_platform: 'ios' } });
  check('a signed-out session (its token still valid) can no longer register a device token', stale.status >= 400 && stale.status < 500, `status ${stale.status}`);
  await signIn(A);

  console.log('\n=== the in-app opt-in (nothing is delivered without it) ===');
  const optIn = (u) => u.client.rpc('set_push_opt_in', { p_on: true });
  const ownOpt = await optIn(A);
  check('A records their own opt-in through the RPC', !ownOpt.error, clean(err(ownOpt)));
  const stored = owner(`select push_opt_in_at > now() - interval '5 minutes' as fresh from public.notification_prefs where user_id = '${A.id}'`)[0];
  check('the stored opt-in time is the server clock', stored?.fresh === true);
  const staleOpt = await http('POST', '/rest/v1/rpc/set_push_opt_in', { token: aToken, json: { p_on: false } });
  const stalePrefs = await http('POST', '/rest/v1/rpc/set_notification_toggles', { token: aToken, json: { p_capture: false, p_highlight: false } });
  check('a signed-out session (its access token still valid) can change neither the opt-in nor the toggles', staleOpt.status >= 400 && staleOpt.status < 500 && stalePrefs.status >= 400 && stalePrefs.status < 500
        && owner(`select (push_opt_in_at is not null) and capture_reminders_enabled and highlight_ready_enabled as same from public.notification_prefs where user_id = '${A.id}'`)[0].same === true, `status ${staleOpt.status}/${stalePrefs.status}`);
  const direct0 = await B.client.from('notification_prefs').update({ push_opt_in_at: new Date().toISOString() }).eq('user_id', A.id).select('user_id');
  check('a direct table update of the opt-in is refused (no client holds UPDATE; nobody can write another member\'s row)', !!direct0.error, clean(err(direct0)));
  const direct1 = await A.client.from('notification_prefs').update({ capture_reminders_enabled: false }).eq('user_id', A.id).select('user_id');
  check('nor can the toggles be updated directly', !!direct1.error, clean(err(direct1)));
  const anonOpt = await http('POST', '/rest/v1/rpc/set_push_opt_in', { json: { p_on: true } });
  check('no sign-in: the opt-in RPC is refused', anonOpt.status >= 400 && anonOpt.status < 500, `status ${anonOpt.status}`);
  check('B (a live token, no opt-in) is not deliverable', owner(`select count(*) as n from public.notification_prefs where user_id = '${B.id}' and push_opt_in_at is not null`)[0].n === 0);
  const tog = await A.client.rpc('set_notification_toggles', { p_capture: false, p_highlight: null });
  check('the toggles change through their RPC (null leaves one unchanged)', !tog.error && owner(`select capture_reminders_enabled::text || '/' || highlight_ready_enabled::text as v from public.notification_prefs where user_id = '${A.id}'`)[0].v === 'false/true', clean(err(tog)));
  await A.client.rpc('set_notification_toggles', { p_capture: true, p_highlight: null });

  console.log('\n=== quiet hours and preferences ===');

  check('A sets quiet hours 22:00 to 07:00', !(await rpc(A, 'set_quiet_hours', { p_start: '22:00', p_end: '07:00' })).error);
  check('quiet hours need 15-minute steps', !!(await rpc(A, 'set_quiet_hours', { p_start: '22:10', p_end: '07:00' })).error);
  check('quiet hours need both times or neither', !!(await rpc(A, 'set_quiet_hours', { p_start: '22:00', p_end: null })).error);
  check('24:00 is not accepted', !!(await rpc(A, 'set_quiet_hours', { p_start: '00:00', p_end: '24:00' })).error);
  const direct = await A.client.from('notification_prefs').update({ quiet_hours_start: '01:00', quiet_hours_end: '02:00' }).eq('user_id', A.id);
  check('quiet-hours columns cannot be written directly (only through the RPC)', !!direct.error, clean(err(direct)));
  check('A turns quiet hours off', !(await rpc(A, 'set_quiet_hours', { p_start: null, p_end: null })).error);

  if (!CHAIN) note('API part done; pass --chain to run the full dispatch chain (needs the deployed function, Vault URL and Expo access token)');
  else {
    console.log('\n=== full chain with fake Expo tokens (kill switch ON only for this part) ===');
    const circleR = await A.client.rpc('create_circle', { p_name: `zz notify ${stamp}` });
    if (circleR.error || typeof circleR.data !== 'string') throw new Error(`create_circle failed: ${clean(err(circleR))}`);
    const circle = circleR.data; circles.add(circle); uuidOk(circle);
    const inv = await A.client.rpc('create_invite', { p_circle: circle, p_ttl_hours: 1, p_max_uses: 5 });
    const red = await B.client.rpc('redeem_invite', { p_code: inv.data });
    if (red.data?.[0]?.status !== 'ok') throw new Error('redeem failed');
    const story = sql(`select s.id::text as id, s.local_date::text as d from public.daily_stories s where s.circle_id = '${circle}' order by s.local_date desc limit 1`, { write: false })[0];
    uuidOk(story.id, A.id, B.id);
    sql(`do $f$ begin
      update public.circle_memberships set first_eligible_date = '${story.d}' where circle_id = '${circle}' and user_id = '${B.id}';
      insert into public.member_day_windows (story_id, user_id, tz, has_window, opens_at, closes_at, active_opens_at)
        select w.story_id, '${B.id}'::uuid, w.tz, w.has_window, w.opens_at, w.closes_at, w.active_opens_at from public.member_day_windows w where w.story_id = '${story.id}' and w.user_id = '${A.id}';
      -- reveal rows are created at freeze time only and B joined after it: copy A's, or only A would ever be notified
      insert into public.story_member_reveals (story_id, user_id, reveal_at)
        select r.story_id, '${B.id}'::uuid, r.reveal_at from public.story_member_reveals r where r.story_id = '${story.id}' and r.user_id = '${A.id}' on conflict do nothing;
    end $f$`);
    for (const [u, slot] of [[A, 1], [B, 1]]) {
      const id = randomUUID(); uuidOk(id);
      const base = `${circle}/${story.d}/${u.id}/${id}`;
      sql(`do $f$ begin
        insert into public.daily_posts (id, circle_id, user_id, story_id, local_date, slot, section, status, request_id, captured_at, captured_at_source, width, height, display_path, thumb_path, committed_at)
          values ('${id}', '${circle}', '${u.id}', '${story.id}', '${story.d}', ${slot}, ${slot}, 'ready', gen_random_uuid(), now() - interval '2 hours', 'camera_client', 1080, 1440, '${base}/display.webp', '${base}/thumb.webp', now() - interval '2 hours');
        insert into public.daily_contributions (circle_id, user_id, local_date) values ('${circle}', '${u.id}', '${story.d}') on conflict do nothing;
      end $f$`);
    }
    sql(`update public.daily_stories set finalize_after = now() - interval '1 minute' where id = '${story.id}'`);
    const fin = sql(`select private.finalize_story_core('${story.id}'::uuid, '2099-01-01 00:00:00+00'::timestamptz) as r`)[0]?.r;
    if (!['finalized', 'not_due'].includes(fin)) throw new Error(`finalization returned ${clean(fin)}`);
    for (const u of [A, B]) { const o = await optIn(u); if (o.error) throw new Error('opt-in failed'); }   // both opt in inside the app first
    for (const [u, k] of [[A, 11], [B, 12]]) {
      const r = await rpc(u, 'register_push_token', { p_token: tokenFor(u === A ? 1 : 2, k), p_platform: 'android' });
      if (r.error) throw new Error(`register failed: ${clean(err(r))}`);
    }
    // the reveal moment arrives for both (they are in UTC, 8 AM passed): the next tick sees work and calls the dispatcher
    sql(`update public.story_member_reveals set reveal_at = now() - interval '1 minute', notify_status = 'pending', notify_skip_reason = null, notify_claim_id = null where story_id = '${story.id}'`);
    killSwitch(true);
    note('kill switch ON; waiting for the scheduled tick to claim, recheck and send (up to 4 minutes)');
    let st = null; const t0 = Date.now();
    for (;;) {
      st = sql(`select string_agg(notify_status || ':' || coalesce(notify_skip_reason, '-'), ',' order by user_id) as s, count(*) as n, count(*) filter (where notify_status in ('pending', 'claimed')) as open from public.story_member_reveals where story_id = '${story.id}'`, { write: false })[0];
      if (st && st.open === 0) break;
      if (Date.now() - t0 > 240000) break;
      await sleep(10000);
    }
    killSwitch(false);
    check('both highlight notifications were dispatched to a final state (two rows, none left pending or claimed)', !!st && st.n === 2 && st.open === 0, JSON.stringify(st));
    check('Expo answered for the fake tokens: sent, or skipped as no_registered_device (never an unexplained skip)', !!st && /^(sent:-|skipped:no_registered_device),(sent:-|skipped:no_registered_device)$/.test(st.s ?? ''), st?.s);
    const left = sql(`select (select count(*) from public.push_tokens where user_id in ('${A.id}', '${B.id}')) as tokens, (select count(*) from public.notification_claims where user_id in ('${A.id}', '${B.id}') and state in ('claimed', 'dispatching')) as stuck`, { write: false })[0];
    check('no claim is stuck, and the not-registered tokens were removed', left.stuck === 0 && (!/no_registered_device/.test(st?.s ?? '') || left.tokens === 0), JSON.stringify(left));
    const tick = sql("select ok, note from public.job_runs where job = 'tick' order by started_at desc limit 1", { write: false })[0];
    check('the scheduler heartbeat is healthy (or only reports a note class)', !!tick && (tick.ok === true || /^[a-z_:]{1,60}$/.test(tick.note ?? '')), clean(JSON.stringify(tick)));
    const sw2 = sql('select notifications_enabled as on from public.app_config', { write: false })[0];
    check('the kill switch is back OFF', sw2.on === false);
  }
} catch (e) {
  failedSetup = e;
  check('suite ran to completion', false, clean(e?.message ?? e));
} finally {
  cleaningUp = true;
  try { runDbQuery(ref, 'update public.app_config set notifications_enabled = false', { readOnly: false }); } catch { /* checked below */ }
  console.log('\n=== cleanup ===');
  const steps = await runAllCleanupSteps([{ name: 'run the guarded cleanup.sql', fn: async () => runCleanup() }]);
  check('cleanup steps all ran', steps.every((s) => s.ok), steps.filter((s) => !s.ok).map((s) => s.name).join(', '));
  let left = null;
  try {
    left = sql(`select (select count(*) from auth.users where email like 'zz-int-%@example.invalid') as users,
      (select count(*) from public.circles where id = any(array[${[...circles].filter((x) => UUIDR.test(x)).map((x) => `'${x}'`).join(',') || ''}]::uuid[])) as circles,
      (select count(*) from public.push_tokens t where t.token like 'ExponentPushToken[zzint%') as tokens,
      (select count(*) from public.app_config where notifications_enabled) as switch_on`, { write: false })[0];
  } catch { left = null; }
  check('nothing is left: no synthetic user, circle or token, and the kill switch is OFF', left !== null && Object.values(left).every((n) => n === 0), left ? JSON.stringify(left) : 'verification query failed');
  console.log(`\nNOTIFY-E2E: ${pass} passed, ${fail} failed${failedSetup ? ' (suite aborted early)' : ''}`);
  process.exit(fail === 0 ? 0 : 1);
}
