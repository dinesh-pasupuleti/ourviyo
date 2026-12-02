// Standalone DIAGNOSTIC for the database verification command used by storage-probe.mjs and photos-e2e.mjs.
// Needs NO service-role key and creates NO data: it runs the same read-only preflight query and prints sanitized facts
// (CLI path and version, exact arguments, environment variable NAMES, exit status, output format, scrubbed previews).
//   node scripts/integration/db-preflight.mjs
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildArgs, classifyOutput, parseDbQueryOutput, runDbQuery, scrub } from '../lib/db-query.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
let ref = '';
try { ref = readFileSync(join(root, 'supabase', '.temp', 'project-ref'), 'utf8').trim(); } catch { /* reported below */ }
const SQL = "select (select count(*) from storage.objects where bucket_id = 'photos') as objs, (select count(*) from public.storage_cleanup_queue) as queue";
const line = (k, v) => console.log(`${k.padEnd(34)} ${v}`);

console.log('Database verification diagnostic (no key needed, nothing is created)\n');
line('node', `${process.version} on ${process.platform}; stdout is a TTY: ${Boolean(process.stdout.isTTY)}`);
const which = spawnSync('sh', ['-c', 'command -v supabase'], { encoding: 'utf8' });
line('supabase executable', scrub(ref, which.stdout) || 'NOT FOUND ON PATH');
const ver = spawnSync('supabase', ['--version'], { encoding: 'utf8' });
line('supabase --version', scrub(ref, `${ver.stdout}${ver.stderr}`).slice(0, 80) || 'unknown');
line('project ref file', ref ? 'present (value hidden)' : 'MISSING: run from the repository root; supabase/.temp/project-ref must exist');
line('environment variable names', Object.keys(process.env).filter((k) => /^(SUPABASE|CI$|CLAUDE|CURSOR|CODEX|AGENT|TERM$|NO_COLOR|FORCE_COLOR)/i.test(k)).sort().join(', ') || '(none of interest)');
if (!ref) { console.log('\nRESULT: FAIL (no project reference)'); process.exit(2); }

const args = buildArgs(ref, '<sql>');
line('arguments used by the scripts', scrub(ref, args.join(' ')));

// 1) the command exactly as the scripts now run it
const t0 = Date.now();
const r = runDbQuery(ref, SQL);
line('\nscripts command: exit status', `${r.diag.status} (${Date.now() - t0} ms)`);
line('scripts command: output format', r.diag.kind);
line('scripts command: stderr (scrubbed)', r.diag.stderr || '(empty)');
const row = r.ok ? r.rows[0] : null;
const shapeOk = Boolean(row) && Number.isInteger(row.objs) && Number.isInteger(row.queue);
line('scripts command: parsed row', r.ok ? JSON.stringify(row) : `FAILED: ${r.reason}`);

// 2) for comparison, the CLI with its DEFAULT output in this terminal (what the older probe relied on)
const legacy = spawnSync('supabase', ['db', 'query', `--remote=${ref}`, '--read-only', SQL], { encoding: 'utf8', timeout: 60000 });
const lk = classifyOutput(legacy.stdout);
line('\ndefault output in this terminal', `${lk}${lk === 'table' ? ' (this is why the earlier probe found no JSON; the scripts now request JSON explicitly)' : ''}`);
line('default stdout preview (scrubbed)', scrub(ref, legacy.stdout).slice(0, 160) || '(empty)');
line('default stderr preview (scrubbed)', scrub(ref, legacy.stderr).slice(0, 160) || '(empty)');
const p = parseDbQueryOutput(legacy.stdout);
line('default output parses as JSON', p.ok ? 'yes' : `no (${p.reason})`);

console.log(`\nRESULT: ${r.ok && shapeOk ? 'PASS: the database verification query works; run the probe next.' : 'FAIL: the database verification query does NOT work in this terminal (reason above). The probe would stop at its preflight.'}`);
process.exit(r.ok && shapeOk ? 0 : 2);
