#!/usr/bin/env node
// Per-minute timeline of the Storage cleanup pipeline for the last N hours (default 3, at most 24: the platform keeps logs for 24 h).
//   node scripts/ops/cleanup-timeline.mjs [hours]
// Needs no key: it uses the Supabase CLI session (`supabase logs`, `supabase db query --read-only`) and the linked project reference from
// supabase/.temp/project-ref (never printed). Output is COUNTS ONLY per minute (cleanup-storage runs with claimed/deleted/acknowledged/failed,
// Storage DELETE requests, ObjectRemoved events, cache-purge webhook completions) plus the scheduler heartbeat notes. No paths, ids, URLs.
// A source that cannot be read is reported as "unavailable", never as zero.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runDbQuery, scrub } from '../lib/db-query.mjs';
import { fetchLogs } from '../lib/logs.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const hours = process.argv[2] === undefined || process.argv[2] === '--all' ? 3 : Number(process.argv[2]);
const showAll = process.argv.includes('--all');   // by default only minutes with activity are printed
if (!Number.isInteger(hours) || hours < 1 || hours > 24) { console.error('usage: cleanup-timeline.mjs [hours 1..24] [--all]'); process.exit(2); }
const ref = readFileSync(join(root, 'supabase', '.temp', 'project-ref'), 'utf8').trim();

const stats = { calls: 0, failed: 0, truncated: 0 };
function logs(service) {
  const end = Date.now();
  const r = fetchLogs(ref, service, end - hours * 3600000, end);
  stats.calls += r.calls; stats.failed += r.failed; stats.truncated += r.truncated;
  return r.entries;
}
const minute = (ts) => new Date(Math.floor(ts / 60000) * 60000).toISOString().slice(0, 16).replace('T', ' ');
const rows = new Map();   // minute -> counters
const bump = (ts, key, n = 1) => {
  if (ts === null) return;
  const m = minute(ts);
  const r = rows.get(m) ?? { runs: 0, claimed: 0, deleted: 0, acked: 0, failed: 0, del: 0, removed: 0, purge: 0, ticks: 0, notes: new Set() };
  r[key] += n; rows.set(m, r);
};
const num = (re, t) => { const m = re.exec(t); return m ? Number(m[1]) || 0 : 0; };

const fn = logs('functions'), st = logs('storage');
console.log(`window: last ${hours} h (UTC minutes); log calls ${stats.calls}, failed ${stats.failed}, truncated ranges ${stats.truncated}`);
if (stats.failed > 0) console.log('WARNING: some log ranges could not be fetched; those minutes are missing, not zero.');
if (stats.truncated > 0) console.log('WARNING: some ranges hit the platform record limit even at the smallest size; their counts are LOWER BOUNDS.');
for (const e of fn ?? []) {
  if (!/cleanup-storage/.test(e.text)) continue;
  bump(e.ts, 'runs'); bump(e.ts, 'claimed', num(/claimed=(\d+)/, e.text)); bump(e.ts, 'deleted', num(/deleted=(\d+)/, e.text));
  bump(e.ts, 'acked', num(/acknowledged=(\d+)/, e.text)); bump(e.ts, 'failed', num(/failed=(\d+)/, e.text));
}
for (const e of st ?? []) {
  // order matters: a cache-purge webhook line also contains "ObjectRemoved"
  if (/Webhook\]: ObjectRemoved/.test(e.text) && /COMPLETED/.test(e.text)) bump(e.ts, 'purge');
  else if (/Lifecycle\]: ObjectRemoved/.test(e.text)) bump(e.ts, 'removed');
  else if (/\|\s*DELETE\s*\|/.test(e.text)) bump(e.ts, 'del');
}
const hb = runDbQuery(ref, `select to_char(date_trunc('minute', started_at), 'YYYY-MM-DD HH24:MI') as m, count(*)::int as ticks, string_agg(distinct note, ',') as notes from public.job_runs where job = 'tick' and started_at > now() - interval '${hours} hours' group by 1 order by 1`);
if (hb.ok) for (const r of hb.rows) {
  const m = String(r.m);
  const x = rows.get(m) ?? { runs: 0, claimed: 0, deleted: 0, acked: 0, failed: 0, del: 0, removed: 0, purge: 0, ticks: 0, notes: new Set() };
  x.ticks += Number(r.ticks) || 0; if (r.notes) for (const n of String(r.notes).split(',')) x.notes.add(scrub(ref, n).slice(0, 40)); rows.set(m, x);
}
console.log(`scheduler heartbeat: ${hb.ok ? 'ok' : `UNAVAILABLE (${scrub(ref, hb.reason).slice(0, 100)})`}`);
console.log('minute (UTC)      | cleanup runs claimed deleted acked failed | storage DELETE ObjectRemoved purge-done | ticks notes');
for (const m of [...rows.keys()].sort()) {
  const r = rows.get(m);
  if (!showAll && r.runs + r.del + r.removed + r.purge === 0 && r.notes.size === 0) continue;   // quiet minute
  console.log(`${m} | ${String(r.runs).padStart(12)} ${String(r.claimed).padStart(7)} ${String(r.deleted).padStart(7)} ${String(r.acked).padStart(5)} ${String(r.failed).padStart(6)} | ${String(r.del).padStart(14)} ${String(r.removed).padStart(13)} ${String(r.purge).padStart(10)} | ${String(r.ticks).padStart(5)} ${[...r.notes].join(',')}`);
}
if (rows.size === 0) console.log('(no events in the window, or every source was unavailable)');
