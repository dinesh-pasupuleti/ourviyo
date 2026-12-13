#!/usr/bin/env node
// Real API integration test: actual Auth sessions and PostgREST calls for synthetic users. OWNER-RUN.
//   node --env-file=.env.local scripts/integration/run.mjs
// Needs migrations through 8 deployed (and, unless --before-hardening is given, the OTP-only hook enabled). Reads EXPO_PUBLIC_SUPABASE_URL and EXPO_PUBLIC_SUPABASE_ANON_KEY from .env.local and asks for
// the privileged (service-role) key at a HIDDEN prompt: it is held in memory only, never printed, logged or written.
// The privileged key is used only to create/delete confirmed synthetic users (zz-int-*@example.invalid); every
// assertion runs as an ordinary signed-in user with the anon key. Cleanup runs even on failure.
import { createClient } from '@supabase/supabase-js';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const URL_ = process.env.EXPO_PUBLIC_SUPABASE_URL;
const ANON = (process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY || process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY);
if (!URL_ || !ANON) { console.error('Set EXPO_PUBLIC_SUPABASE_URL and EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY in .env.local'); process.exit(2); }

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
const err = (r) => (r.error ? `${r.error.code ?? ''} ${r.error.message ?? ''}`.trim() : '');
const newClient = (key) => createClient(URL_, key, { auth: { persistSession: false, autoRefreshToken: false } });

const serviceKey = await promptHidden('Privileged key (hidden, not stored): ');
const admin = newClient(serviceKey);
const ref = readFileSync(join(root, 'supabase', '.temp', 'project-ref'), 'utf8').trim();
function cleanup() {
  const r = spawnSync('supabase', ['db', 'query', `--remote=${ref}`, '--yes', '-f', join(root, 'scripts', 'integration', 'cleanup.sql')], { encoding: 'utf8' });
  let ok = r.status === 0;
  // finished deletion jobs of the synthetic accounts the worker already removed (matched by exact id; ids are validated)
  for (const id of deletionSubjects.filter((x) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(x))) {
    const j = spawnSync('supabase', ['db', 'query', `--remote=${ref}`, '--yes', `delete from public.deletion_jobs where kind = 'account' and subject_id = '${id}'`], { encoding: 'utf8' });
    ok = ok && j.status === 0;
  }
  return ok;
}
// a Ctrl-C must not leave synthetic accounts behind (the finally block does not run on SIGINT)
process.on('SIGINT', () => { console.log('\ninterrupted: cleaning up synthetic data...'); cleanup(); process.exit(130); });

const stamp = randomBytes(3).toString('hex');
const deletionSubjects = []; // ids of synthetic accounts removed by the deletion worker (their job rows survive the account)
const HARDENED = !process.argv.includes('--before-hardening'); // password sign-in must be refused once the OTP-only hook is enabled
const users = ['a', 'b', 'c'].map((n) => ({ n, email: `zz-int-${n}-${stamp}@example.invalid`, client: newClient(ANON), id: '' }));
try {
  const existing = await admin.auth.admin.listUsers({ perPage: 200 });
  const leftovers = (existing.data?.users ?? []).filter((u) => (u.email ?? '').startsWith('zz-int-'));
  if (leftovers.length) { console.error('Leftover synthetic users exist; run cleanup first (cleanup.sql).'); process.exit(2); }

  for (const u of users) {
    // password-free synthetic workflow: the account has no password; the session comes from an email code obtained via
    // admin generateLink (no email is sent) and verified with verifyOtp exactly like the app does
    const r = await admin.auth.admin.createUser({ email: u.email, email_confirm: true, user_metadata: { timezone: 'UTC' } });
    check(`create synthetic user ${u.n} (no password)`, !r.error, err(r)); u.id = r.data?.user?.id ?? '';
    const link = await admin.auth.admin.generateLink({ type: 'magiclink', email: u.email });
    const s = await u.client.auth.verifyOtp({ email: u.email, token: link.data?.properties?.email_otp ?? '', type: 'email' });
    check(`user ${u.n} signs in with a real session via email code`, !s.error && !!s.data.session, err(s));
  }

  // password-path regression (OTP-only model): a password account must NOT be able to obtain a session
  const pwEmail = `zz-int-pw-${stamp}@example.invalid`; const pwSecret = randomBytes(18).toString('base64url');
  const pwUser = await admin.auth.admin.createUser({ email: pwEmail, password: pwSecret, email_confirm: true });
  if (HARDENED) {
    const pwTry = await newClient(ANON).auth.signInWithPassword({ email: pwEmail, password: pwSecret });
    check('password sign-in is refused (OTP-only hardening active)', !!pwTry.error && !pwTry.data?.session, pwTry.data?.session ? 'A SESSION WAS ISSUED' : err(pwTry));
    check('the refusal is the hardening message, not a generic failure', /disabled|email code|hook/i.test(pwTry.error?.message ?? ''), err(pwTry));
    const link2 = await admin.auth.admin.generateLink({ type: 'magiclink', email: pwEmail });
    const otpLogin = await newClient(ANON).auth.verifyOtp({ email: pwEmail, token: link2.data?.properties?.email_otp ?? '', type: 'email' });
    check('the same account still signs in normally with an email code', !otpLogin.error && !!otpLogin.data?.session, err(otpLogin));
  } else {
    console.log('SKIP  password regression (run with the hardening enabled, i.e. without --before-hardening)');
  }
  void pwUser;
  const [A, B, C] = users;
  const anon = newClient(ANON);

  // identity and isolation
  const own = await A.client.from('profiles').select('id, display_name, onboarded_at').eq('id', A.id);
  check('A reads their own profile (created by the sign-up trigger, not onboarded)', own.data?.length === 1 && own.data[0].onboarded_at === null, err(own));
  const other = await A.client.from('profiles').select('id').eq('id', B.id);
  check("A cannot read B's profile row", !other.error && other.data.length === 0, err(other));
  check("A cannot read B's notification prefs", (await A.client.from('notification_prefs').select('user_id').eq('user_id', B.id)).data?.length === 0);
  check('push_tokens and timezone_changes are not readable by users', !!(await A.client.from('push_tokens').select('token')).error && !!(await A.client.from('timezone_changes').select('id')).error);
  const noSession = await anon.rpc('complete_onboarding', { p_display_name: 'x', p_time_zone: 'UTC', p_age_confirmed: true });
  check('an unauthenticated client cannot call complete_onboarding', !!noSession.error);
  check('an unauthenticated client reads no profiles', !(await anon.from('profiles').select('id')).data?.length);

  // onboarding
  check('onboarding requires the 18+ declaration', /age_confirmation_required/.test((await A.client.rpc('complete_onboarding', { p_display_name: 'Ann', p_time_zone: 'UTC', p_age_confirmed: false })).error?.message ?? ''));
  check('onboarding rejects a non-IANA zone (GMT+1)', /invalid_timezone/.test((await A.client.rpc('complete_onboarding', { p_display_name: 'Ann', p_time_zone: 'GMT+1', p_age_confirmed: true })).error?.message ?? ''));
  check('onboarding rejects a blank name', /invalid_name/.test((await A.client.rpc('complete_onboarding', { p_display_name: '   ', p_time_zone: 'UTC', p_age_confirmed: true })).error?.message ?? ''));
  const ok1 = await A.client.rpc('complete_onboarding', { p_display_name: 'Ann Tester', p_time_zone: 'Asia/Kolkata', p_age_confirmed: true });
  check('A completes onboarding', !ok1.error, err(ok1));
  check('onboarding is idempotent', !(await A.client.rpc('complete_onboarding', { p_display_name: 'Other', p_time_zone: 'UTC', p_age_confirmed: true })).error);
  const prof = await A.client.from('profiles').select('display_name, timezone, onboarded_at, age_confirmed_at, timezone_changed_at').eq('id', A.id).single();
  check('profile reflects onboarding; cooldown clock not started', prof.data?.display_name === 'Ann Tester' && prof.data?.timezone === 'Asia/Kolkata' && !!prof.data?.onboarded_at && !!prof.data?.age_confirmed_at && prof.data?.timezone_changed_at === null, err(prof));

  // time-zone cooldown
  const tz1 = await A.client.rpc('set_timezone', { p_time_zone: 'Europe/London' });
  check('first zone change right after onboarding is allowed', !tz1.error, err(tz1));
  const tz2 = await A.client.rpc('set_timezone', { p_time_zone: 'Asia/Tokyo' });
  check('a second change within 24 hours is refused with the seconds remaining', /timezone_cooldown/.test(tz2.error?.message ?? '') && Number(tz2.error?.details) > 0, err(tz2));

  // direct writes are blocked; allowed column works
  check('users cannot write timezone, onboarding flag or age declaration directly',
    !!(await A.client.from('profiles').update({ timezone: 'UTC' }).eq('id', A.id)).error && !!(await A.client.from('profiles').update({ onboarded_at: null }).eq('id', A.id)).error && !!(await A.client.from('profiles').update({ age_confirmed_at: null }).eq('id', A.id)).error);
  check('users can rename themselves', !(await A.client.from('profiles').update({ display_name: 'Ann T' }).eq('id', A.id)).error);
  check('contributor profiles show only the caller before any shared story', (await A.client.rpc('get_contributor_profiles')).data?.length === 1);

  // circles through the real API
  await B.client.rpc('complete_onboarding', { p_display_name: 'Ben Tester', p_time_zone: 'UTC', p_age_confirmed: true });
  await C.client.rpc('complete_onboarding', { p_display_name: 'Cy Tester', p_time_zone: 'UTC', p_age_confirmed: true });
  const circle = await A.client.rpc('create_circle', { p_name: 'Integration circle' });
  check('A creates a circle', !circle.error && typeof circle.data === 'string', err(circle));
  const code = await A.client.rpc('create_invite', { p_circle: circle.data, p_ttl_hours: 1, p_max_uses: 2 });
  check('A creates an invite (plaintext returned once)', !code.error && /^[0-9A-F]{20}$/.test(code.data ?? ''), err(code));
  check('B cannot create invites for A\'s circle', !!(await B.client.rpc('create_invite', { p_circle: circle.data })).error);
  const red = await B.client.rpc('redeem_invite', { p_code: code.data });
  check('B redeems the invite', !red.error && red.data?.[0]?.status === 'ok', err(red));
  check('B and A see the circle; C (a stranger) does not', (await B.client.from('circles').select('id')).data?.length === 1 && (await A.client.from('circles').select('id')).data?.length === 1 && (await C.client.from('circles').select('id')).data?.length === 0);
  check('invite hash is not readable', !!(await A.client.from('circle_invites').select('secret_hash')).error);
  check('C cannot begin a submission in a circle they are not in (not_authorized)', /not_authorized/.test((await C.client.rpc('begin_submission', { p_circle: circle.data, p_request: randomBytes(16).toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12}).*$/, '$1-$2-$3-$4-$5') })).error?.message ?? ''));
  check('the owner cannot request account deletion while owning a circle', /owns_circles/.test((await A.client.rpc('request_account_deletion')).error?.message ?? ''));
  check('B can leave the circle', !(await B.client.rpc('leave_circle', { p_circle: circle.data })).error);
  check('after leaving, B no longer sees the circle', (await B.client.from('circles').select('id')).data?.length === 0);

  // ===== Phase 3: members, rename, ownership transfer with consent, account deletion ======================================
  const c2 = await A.client.rpc('create_circle', { p_name: 'Phase 3 circle' });
  const code2 = (await A.client.rpc('create_invite', { p_circle: c2.data, p_ttl_hours: 24, p_max_uses: 5 })).data;
  await B.client.rpc('redeem_invite', { p_code: code2 });
  const members = await B.client.rpc('get_circle_members', { p_circle: c2.data });
  check('a member lists members with names and roles only', members.data?.length === 2 && members.data.every((m) => Object.keys(m).sort().join() === 'avatar_path,display_name,joined_at,role,user_id') && members.data[0].role === 'owner', err(members));
  check('a stranger gets an empty member list (no enumeration)', (await C.client.rpc('get_circle_members', { p_circle: c2.data })).data?.length === 0);
  check('a member cannot rename; the owner can', !!(await B.client.rpc('rename_circle', { p_circle: c2.data, p_name: 'Hijack' })).error && !(await A.client.rpc('rename_circle', { p_circle: c2.data, p_name: 'Renamed circle' })).error);
  check('names with bidirectional-override characters are refused', !!(await A.client.rpc('rename_circle', { p_circle: c2.data, p_name: 'a\u202Eb' })).error);
  check('the immediate transfer RPC no longer exists', !!(await A.client.rpc('transfer_ownership', { p_circle: c2.data, p_new_owner: B.id })).error);
  const req1 = await A.client.rpc('request_ownership_transfer', { p_circle: c2.data, p_to: B.id });
  check('the owner requests a transfer; ownership does not change yet', !req1.error && (await A.client.from('circles').select('owner_id').eq('id', c2.data).single()).data?.owner_id === A.id, err(req1));
  check('the recipient sees the incoming request; a stranger sees nothing', (await B.client.rpc('get_incoming_transfer_requests')).data?.length === 1 && (await C.client.rpc('get_incoming_transfer_requests')).data?.length === 0);
  check('someone else cannot accept it', !!(await C.client.rpc('accept_ownership_transfer', { p_request: req1.data })).error && !!(await A.client.rpc('accept_ownership_transfer', { p_request: req1.data })).error);
  check('the recipient declines; ownership unchanged', !(await B.client.rpc('decline_ownership_transfer', { p_request: req1.data })).error && (await A.client.from('circles').select('owner_id').eq('id', c2.data).single()).data?.owner_id === A.id);
  const req2 = await A.client.rpc('request_ownership_transfer', { p_circle: c2.data, p_to: B.id });
  check('the owner cancels a new request', !req2.error && !(await A.client.rpc('cancel_ownership_transfer', { p_circle: c2.data })).error);
  const req3 = await A.client.rpc('request_ownership_transfer', { p_circle: c2.data, p_to: B.id });
  const acc = await B.client.rpc('accept_ownership_transfer', { p_request: req3.data });
  check('the recipient accepts; ownership moves', !acc.error && acc.data === 'accepted' && (await B.client.from('circles').select('owner_id').eq('id', c2.data).single()).data?.owner_id === B.id, err(acc));
  check('the former owner lost owner powers', !!(await A.client.rpc('rename_circle', { p_circle: c2.data, p_name: 'Nope' })).error);

  // account deletion, genuinely end to end. The account deleted is a dedicated NON-OWNER member (D): A still owns the
  // first circle and B owns the transferred one, and the backend correctly refuses both owners until they transfer or delete.
  check('account deletion refuses an owner who received ownership (B)', /owns_circles/.test((await B.client.rpc('request_account_deletion')).error?.message ?? ''));
  check('account deletion refuses an owner who still owns a circle (A)', /owns_circles/.test((await A.client.rpc('request_account_deletion')).error?.message ?? ''));
  const dEmail = `zz-int-d-${stamp}@example.invalid`;
  const D = { client: newClient(ANON), id: '' };
  const dCreate = await admin.auth.admin.createUser({ email: dEmail, email_confirm: true, user_metadata: { timezone: 'UTC' } });
  D.id = dCreate.data?.user?.id ?? ''; deletionSubjects.push(D.id);
  const dLink = await admin.auth.admin.generateLink({ type: 'magiclink', email: dEmail });
  const dSess = await D.client.auth.verifyOtp({ email: dEmail, token: dLink.data?.properties?.email_otp ?? '', type: 'email' });
  await D.client.rpc('complete_onboarding', { p_display_name: 'Dee Tester', p_time_zone: 'UTC', p_age_confirmed: true });
  const dJoin = await D.client.rpc('redeem_invite', { p_code: code2 });
  check('setup: D (a plain member, owns nothing) signs in and joins the circle', !dCreate.error && !dSess.error && dJoin.data?.[0]?.status === 'ok', err(dCreate) || err(dSess) || err(dJoin));
  check('D is visible to the owner in the member list before deleting', (await B.client.rpc('get_circle_members', { p_circle: c2.data })).data?.some((m) => m.display_name === 'Dee Tester') === true);
  const gone = await D.client.rpc('request_account_deletion');
  check('a non-owner member requests deletion with a fresh session', !gone.error, err(gone));
  check('immediate access denial: the still-valid token reads no circles, members or limits', (await D.client.from('circles').select('id')).data?.length === 0 && (await D.client.rpc('get_circle_members', { p_circle: c2.data })).data?.length === 0);
  check('write access is closed at once (rename and a new circle are refused)', !!(await D.client.rpc('rename_circle', { p_circle: c2.data, p_name: 'x' })).error && !!(await D.client.rpc('create_circle', { p_name: 'After' })).error);
  check('every session was revoked: the refresh token no longer works', !!(await D.client.auth.refreshSession()).error);
  check('D disappears from the member list for the others at once', (await B.client.rpc('get_circle_members', { p_circle: c2.data })).data?.every((m) => m.display_name !== 'Dee Tester') === true);
  let removed = false;
  for (let i = 0; i < 20 && !removed; i++) { // the per-minute tick processes the job
    const u = await admin.auth.admin.getUserById(D.id);
    removed = !!u.error || !u.data?.user;
    if (!removed) await new Promise((r) => setTimeout(r, 15000));
  }
  check('the scheduled worker removed the Auth user (waited up to 5 minutes)', removed);
  check('the circle and the other members are unaffected by the deletion', (await B.client.rpc('get_circle_members', { p_circle: c2.data })).data?.length === 2 && (await B.client.from('circles').select('owner_id').eq('id', c2.data).single()).data?.owner_id === B.id);

  // session lifecycle
  await C.client.auth.signOut({ scope: 'local' });
  check('after sign-out the client is unauthenticated and cannot read profiles', !(await C.client.from('profiles').select('id')).data?.length);
} catch (e) {
  fail++; console.log(`FAIL  unexpected error: ${String(e?.message ?? e).slice(0, 200)}`);
} finally {
  const cleaned = cleanup();
  const left = ((await admin.auth.admin.listUsers({ perPage: 200 })).data?.users ?? []).filter((u) => (u.email ?? '').startsWith('zz-int-')).length;
  check('cleanup removed every synthetic account and circle', cleaned && left === 0, `leftover users=${left}`);
  console.log(`\nRESULT: ${fail === 0 ? 'ALL PASS' : `${fail} FAILED`} (${pass} passed)`);
  process.exit(fail === 0 ? 0 : 1);
}
