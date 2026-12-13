#!/usr/bin/env node
// Auth password-path probe (account PRE-HIJACKING test). OWNER-RUN; sends NO email.
//   node --env-file=.env.local scripts/integration/password-probe.mjs
// Question answered: if someone registers a victim's address with a password of their choice (the account stays
// unconfirmed), and the real owner later confirms the account through the email code, does the attacker's password
// still work? The attacker step is simulated with admin generateLink (type signup: same resulting state as a public
// signUp, but no email is sent); the victim's code comes from admin generateLink (type magiclink) and is verified with
// verifyOtp exactly like the app does. Synthetic address only (zz-int-p-*@example.invalid); cleanup always runs.
// The privileged key is entered at a HIDDEN prompt and is never printed, stored or logged.
import { createClient } from '@supabase/supabase-js';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const URL_ = process.env.EXPO_PUBLIC_SUPABASE_URL, ANON = (process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY || process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY);
if (!URL_ || !ANON) { console.error('Set EXPO_PUBLIC_SUPABASE_URL and EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY in .env.local'); process.exit(2); }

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
const newClient = (key) => createClient(URL_, key, { auth: { persistSession: false, autoRefreshToken: false } });
const admin = newClient(await promptHidden('Privileged key (hidden, not stored): '));
const ref = readFileSync(join(root, 'supabase', '.temp', 'project-ref'), 'utf8').trim();
const cleanup = () => spawnSync('supabase', ['db', 'query', `--remote=${ref}`, '--yes', '-f', join(root, 'scripts', 'integration', 'cleanup.sql')], { encoding: 'utf8' }).status === 0;

const email = `zz-int-p-${randomBytes(3).toString('hex')}@example.invalid`;
const attackerPassword = randomBytes(18).toString('base64url');
let verdict = 'INCONCLUSIVE';
try {
  const pre = await admin.auth.admin.generateLink({ type: 'signup', email, password: attackerPassword });
  console.log(`1. attacker pre-registers the victim address with a password: ${pre.error ? 'FAILED ' + pre.error.message : 'ok (account unconfirmed: ' + (pre.data.user?.email_confirmed_at ? 'NO, already confirmed' : 'yes') + ')'}`);
  if (pre.error) throw new Error('setup failed');

  const anon = newClient(ANON);
  const early = await anon.auth.signInWithPassword({ email, password: attackerPassword });
  console.log(`2. password sign-in while still unconfirmed: ${early.error ? 'refused (' + early.error.code + ')' : 'ALLOWED'}`);

  const link = await admin.auth.admin.generateLink({ type: 'magiclink', email });
  const otp = link.data?.properties?.email_otp;
  console.log(`3. the real owner requests a sign-in code (code obtained without sending email): ${otp ? 'ok' : 'FAILED ' + (link.error?.message ?? '')}`);
  if (!otp) throw new Error('no otp');

  let v = await anon.auth.verifyOtp({ email, token: otp, type: 'email' });
  if (v.error) v = await anon.auth.verifyOtp({ email, token: otp, type: 'signup' });
  console.log(`4. the owner confirms the account with the code (as the app does): ${v.error ? 'FAILED ' + v.error.code : 'ok, session issued'}`);
  if (v.error) throw new Error('verify failed');
  await anon.auth.signOut({ scope: 'local' });

  const late = await newClient(ANON).auth.signInWithPassword({ email, password: attackerPassword });
  if (late.error) { verdict = /disabled|email code|hook/i.test(late.error.message ?? '') ? 'SAFE: password sign-in is refused by the OTP-only hook (hardening active)' : 'SAFE: the attacker password does not work after OTP confirmation (no pre-hijack through this path)'; }
  else { verdict = 'VULNERABLE: the attacker password STILL WORKS after the owner confirmed with a code (account pre-hijacking is possible)'; }
  console.log(`5. password sign-in with the attacker's password after the owner confirmed: ${late.error ? 'refused (' + late.error.code + ')' : 'SUCCEEDED'}`);
} catch (e) {
  console.log(`probe stopped: ${String(e?.message ?? e).slice(0, 120)}`);
} finally {
  const ok = cleanup();
  console.log(`\nVERDICT: ${verdict}\ncleanup: ${ok ? 'ok' : 'FAILED (run scripts/integration/cleanup.sql)'}`);
  process.exit(verdict.startsWith('SAFE') ? 0 : verdict.startsWith('VULNERABLE') ? 3 : 1);
}
