#!/usr/bin/env node
// Live test of the owner controls through the real API on DEVELOPMENT: maintenance mode, upload pause, resume and the
// retention notice. OWNER-RUN (asks for the development secret key at a hidden prompt):
//   node --env-file=.env.local scripts/integration/controls-e2e.mjs
// Needs migrations 32 and 33 and the sign-images function on the linked development project. It changes the controls for
// a minute or two and puts them back, also on failure or Ctrl-C. Synthetic users zz-ctl-*@example.invalid only.
import { createClient } from '@supabase/supabase-js';
import { spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const URL_ = process.env.EXPO_PUBLIC_SUPABASE_URL;
const ANON = process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY || process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY;
const ref = readFileSync(join(root, 'supabase', '.temp', 'project-ref'), 'utf8').trim();
if (!URL_ || !ANON) { console.error('Set EXPO_PUBLIC_SUPABASE_URL and EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY in .env.local'); process.exit(2); }
if (new URL(URL_).hostname !== `${ref}.supabase.co`) { console.error('Refusing: .env.local does not point at the linked development project.'); process.exit(2); }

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
const check = (name, ok, detail = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !detail ? '' : `  [${detail}]`}`); };
const err = (r) => (r.error ? `${r.status ?? ''} ${r.error.code ?? ''} ${r.error.message ?? ''}`.trim() : '');
const newClient = (key) => createClient(URL_, key, { auth: { persistSession: false, autoRefreshToken: false } });

/** Development controls, through the CLI's own consented path (no database password). */
function sql(statement) {
  const r = spawnSync('supabase', ['db', 'query', `--remote=${ref}`, '--yes', statement], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error('a settings change failed');
  return r.stdout;
}
const NORMAL = 'update public.app_config set maintenance_mode = false, maintenance_message = null, uploads_paused = false, retention_days = null';

const serviceKey = await promptHidden('Development secret key (hidden, not stored): ');
const admin = newClient(serviceKey);
const users = [];

async function newUser(tag) {
  const email = `zz-ctl-${tag}-${randomBytes(3).toString('hex')}@example.invalid`;
  const client = newClient(ANON);
  const made = await admin.auth.admin.createUser({ email, email_confirm: true, user_metadata: { timezone: 'UTC' } });
  const id = made.data?.user?.id;
  if (!id) throw new Error(`could not create a synthetic user (${made.error?.message ?? 'unknown'})`);
  users.push(id);
  const link = await admin.auth.admin.generateLink({ type: 'magiclink', email });
  const session = await client.auth.verifyOtp({ email, token: link.data?.properties?.email_otp ?? '', type: 'email' });
  if (session.error) throw new Error('could not sign in a synthetic user');
  await client.rpc('complete_onboarding', { p_display_name: `Ctl ${tag}`, p_time_zone: 'UTC', p_age_confirmed: true });
  return { id, client };
}

async function restore() {
  try { sql(NORMAL); } catch { console.log('!! COULD NOT RESTORE THE CONTROLS. Run: python3 -I scripts/ops/admin.py <dev-ref> resume'); }
}
process.on('SIGINT', () => { void restore().then(() => process.exit(130)); });

try {
  sql(NORMAL);
  const a = await newUser('a'), b = await newUser('b');
  const status = async (u) => (await u.client.rpc('app_status')).data;

  const first = await status(a);
  check('a member reads the service status', first?.maintenance === false && first?.uploads_paused === false, JSON.stringify(first));
  check('a signed-out caller cannot', !!(await newClient(ANON).rpc('app_status')).error);
  check('an ordinary request works before maintenance', !(await a.client.rpc('list_blocked_members')).error);
  check('a client cannot change a control', !!(await a.client.from('app_config').update({ maintenance_mode: true }).eq('id', true)).error);

  sql('update public.app_config set uploads_paused = true');
  check('uploads paused is reported', (await status(a))?.uploads_paused === true);
  check('reading still works while uploads are paused', !(await a.client.rpc('list_memory_months', { p_circle: null })).error);
  sql('update public.app_config set uploads_paused = false, retention_days = 90');
  const kept = await status(a);
  check('a retention period is reported', kept?.retention_days === 90, JSON.stringify(kept));
  sql('update public.app_config set retention_days = null');
  check('permanent again', (await status(a))?.retention_days === null);

  sql("update public.app_config set maintenance_mode = true, maintenance_message = 'test'");
  const refused = await a.client.rpc('list_blocked_members');
  check('maintenance refuses a member request with 503', refused.status === 503, err(refused));
  const table = await a.client.from('profiles').select('id');
  check('and a direct table read', table.status === 503, err(table));
  const signed = await a.client.functions.invoke('sign-images', { body: { post_ids: [randomUUID()], variant: 'thumb' } });
  check('and image links', !!signed.error);
  const during = await status(a);
  check('the status call still answers, with the message', during?.maintenance === true && during?.message === 'test', JSON.stringify(during));
  check('unregistering a push token still works', !(await a.client.rpc('unregister_push_token', { p_token: 'ExponentPushToken[zz-none-token]' })).error);
  const deleted = await b.client.rpc('request_account_deletion');
  check('account deletion still works', !deleted.error, err(deleted));

  sql(NORMAL);
  check('after resuming, requests work again', !(await a.client.rpc('list_blocked_members')).error);
} catch (e) {
  check('the run completed', false, e instanceof Error ? e.message : 'unknown error');
} finally {
  await restore();
  for (const id of users) await admin.auth.admin.deleteUser(id).catch(() => undefined);
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}
