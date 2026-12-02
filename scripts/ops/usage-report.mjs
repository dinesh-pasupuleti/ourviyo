// Weekly usage report (read-only; no privileged key: uses the signed-in Supabase CLI's read-only SQL). Prints storage bytes,
// object counts, pending and orphaned objects, cleanup queue health, database size, growth and capacity scenarios.
// Egress and function invocations are NOT available through SQL: read them on the dashboard Usage page (quotas printed below).
// No photo content, path, user id or email is printed.
//   node scripts/ops/usage-report.mjs
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { QUOTA, MEASURED_COPY_BYTES, PLAN_COPY_BYTES, scenarios, status, mb, fmtDays, daysToLimit } from './capacity-model.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ref = readFileSync(join(root, 'supabase', '.temp', 'project-ref'), 'utf8').trim();
const SQL = `select
 (select coalesce(sum((metadata->>'size')::bigint),0) from storage.objects where bucket_id='photos') as total_bytes,
 (select count(*) from storage.objects where bucket_id='photos' and name like '%/display.%') as display_objs,
 (select count(*) from storage.objects where bucket_id='photos' and name like '%/thumb.%') as thumb_objs,
 (select coalesce(sum((metadata->>'size')::bigint),0) from storage.objects where bucket_id='photos' and created_at > now() - interval '7 days') as bytes_7d,
 (select count(*) from public.daily_posts where status='ready') as ready_posts,
 (select count(*) from public.daily_posts where status='pending' and expires_at > now()) as pending_live,
 (select count(*) from public.daily_posts where status='pending' and expires_at <= now()) as pending_expired,
 (select count(*) from storage.objects o where o.bucket_id='photos' and o.created_at < now() - interval '3 hours'
    and not exists (select 1 from public.daily_posts d where d.status in ('pending','ready') and (d.display_path=o.name or d.thumb_path=o.name))) as orphan_candidates,
 (select count(*) from public.storage_cleanup_queue) as queue_rows,
 (select count(*) from public.storage_cleanup_queue where next_attempt_at <= now() and dead_at is null) as queue_due,
 (select count(*) from public.storage_cleanup_queue where dead_at is not null) as queue_dead,
 (select coalesce(extract(epoch from now() - min(next_attempt_at)),0)::bigint from public.storage_cleanup_queue where next_attempt_at <= now() and dead_at is null) as queue_oldest_due_s,
 (select pg_database_size(current_database())) as db_bytes,
 (select count(*) from auth.users) as users, (select count(*) from public.circles where deleted_at is null) as circles,
 (select count(*) filter (where not ok) from public.job_runs where job='tick' and started_at > now() - interval '24 hours') as bad_ticks_24h`;
const r = spawnSync('supabase', ['db', 'query', `--remote=${ref}`, '--read-only', SQL], { encoding: 'utf8', timeout: 90000 });
const out = `${r.stdout ?? ''}`; const i = out.indexOf('{');
let row;
try { row = JSON.parse(out.slice(i)).rows?.[0]; } catch { /* handled below */ }
if (r.status !== 0 || !row) { console.error('Report failed: the read-only query could not run. Check the CLI login (supabase projects list).'); process.exit(2); }
const n = (k) => Number(row[k]);
const copies = n('display_objs'), avgCopy = copies > 0 ? n('total_bytes') / copies : 0;
const copyBytes = avgCopy > 0 ? avgCopy : MEASURED_COPY_BYTES;
const perDay7 = n('bytes_7d') / 7;

console.log(`Ourviyo usage report ${new Date().toISOString().slice(0, 10)} (development project)\n`);
console.log('STORAGE (quota verified: 1 GB Free plan)');
console.log(`  photo bytes now:        ${mb(n('total_bytes'))} of ${mb(QUOTA.storageBytes)} (${((n('total_bytes') / QUOTA.storageBytes) * 100).toFixed(2)}%)  -> ${status(n('total_bytes'))}`);
console.log(`  objects:                ${n('display_objs')} display + ${n('thumb_objs')} thumbnail; ready posts ${n('ready_posts')}`);
console.log(`  average per copy:       ${avgCopy > 0 ? `${(avgCopy / 1000).toFixed(1)} KB measured` : `no photos yet; using the owner-verified iPhone sample ${(MEASURED_COPY_BYTES / 1000).toFixed(1)} KB`}`);
console.log(`  growth, last 7 days:    ${mb(n('bytes_7d'))} (${mb(perDay7)}/day); days to 70% / 100% at that rate: ${fmtDays(daysToLimit(n('total_bytes'), perDay7, QUOTA.storageBytes * QUOTA.warnFraction))} / ${fmtDays(daysToLimit(n('total_bytes'), perDay7, QUOTA.storageBytes))}`);
console.log(`  pending uploads:        ${n('pending_live')} live, ${n('pending_expired')} expired (the sweep removes expired ones)`);
console.log(`  orphan candidates:      ${n('orphan_candidates')} objects older than 3 h with no pending or ready post (the hourly sweep queues them)`);
console.log('\nCLEANUP QUEUE');
console.log(`  rows ${n('queue_rows')}, due ${n('queue_due')}, dead-letter ${n('queue_dead')}, oldest due ${n('queue_oldest_due_s')} s; scheduler ticks not ok in 24 h: ${n('bad_ticks_24h')}`);
if (n('queue_dead') > 0 || n('queue_oldest_due_s') > 1800 || n('bad_ticks_24h') > 0) console.log('  ATTENTION: see docs/OPERATIONS.md (requeue dead rows; dead rows are an erasure obligation)');
console.log('\nDATABASE (quota 500 MB)');
console.log(`  size ${mb(n('db_bytes'))} (${((n('db_bytes') / QUOTA.databaseBytes) * 100).toFixed(2)}%); users ${n('users')}, circles ${n('circles')}`);
console.log('\nNOT AVAILABLE FROM SQL: read these on the dashboard Usage page');
console.log(`  egress (5 GB included), cached egress (5 GB), Edge Function invocations (${QUOTA.functionInvocations.toLocaleString('en-US')} per month). Each photo view is one sign-images call; cleanup is about one call per minute only while work is due.`);
console.log(`\nCAPACITY SCENARIOS from now (copy size ${(copyBytes / 1000).toFixed(1)} KB, 4 photos per user per day at 100% utilization)`);
console.log('  users  use   circles/photo   MB/day   days to 70%   days to 100%');
for (const s of scenarios(copyBytes, n('total_bytes'))) console.log(`  ${String(s.users).padEnd(6)} ${`${s.utilization * 100}%`.padEnd(5)} ${String(s.circlesPerPhoto).padEnd(15)} ${(s.bytesPerDay / 1e6).toFixed(1).padStart(6)}   ${fmtDays(s.daysTo70).padStart(11)}   ${fmtDays(s.daysTo100).padStart(12)}`);
const plan = scenarios(PLAN_COPY_BYTES, n('total_bytes')).find((s) => s.users === 12 && s.utilization === 0.5 && s.circlesPerPhoto === 2);
console.log(`\nPlanning check at the conservative 140 KB objective (12 users, 50%, 2 circles): ${fmtDays(plan.daysTo100)} to 100%.`);
console.log('Nothing is deleted or purchased automatically. At 70%: stop adding testers and present options to the owner.');
