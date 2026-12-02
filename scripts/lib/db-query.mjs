// Shared, fail-closed wrapper around `supabase db query` for the owner-run scripts and the usage report.
// ROOT CAUSE it fixes (found 2026-12-02): the CLI chooses its output format by whether it detects an agent environment.
// In agent mode it prints a JSON envelope {"rows":[...]}; in an ordinary interactive terminal it prints a box-drawing TABLE
// with no JSON at all, so a parser that looked for "{" reported `no_json_in_output`. We now request the format explicitly
// (`--agent no --output-format json`, which prints a bare JSON array of rows in both environments) and still accept the
// agent envelope. Any unexpected output is a failure with a classified, scrubbed reason; it is NEVER treated as success.
import { spawnSync } from 'node:child_process';

export const FORMAT_ARGS = ['--agent', 'no', '--output-format', 'json'];

/** Remove project references, UUIDs, tokens, emails and the home directory from text before it is shown. */
export function scrub(ref, text) {
  let t = String(text ?? '');
  if (ref) t = t.replaceAll(ref, '<ref>');
  if (process.env.HOME) t = t.replaceAll(process.env.HOME, '~');
  return t.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, '<uuid>').replace(/eyJ[\w-]+\.[\w-]+\.[\w-]+/g, '<jwt>').replace(/[\w.+-]+@[\w.-]+/g, '<email>').replace(/\s+/g, ' ').trim();
}

/** Classify what the CLI printed. */
export function classifyOutput(stdout) {
  const t = String(stdout ?? '').trim();
  if (t === '') return 'empty';
  if (t.startsWith('[')) return 'json_array';
  if (t.startsWith('{')) return 'json_object';
  if (/[┌│└├─]/.test(t)) return 'table';
  return t.includes('{') ? 'text_with_json' : 'text';
}

/** Parse stdout into rows. Accepts the bare array and the agent envelope; everything else fails closed with a reason. */
export function parseDbQueryOutput(stdout) {
  const kind = classifyOutput(stdout);
  if (kind === 'empty') return { ok: false, reason: 'empty_output', kind };
  if (kind === 'table') return { ok: false, reason: 'table_output_not_json', kind };
  const t = String(stdout).trim();
  const start = kind === 'json_array' ? 0 : t.indexOf('{');
  if (start < 0) return { ok: false, reason: 'no_json_in_output', kind };
  let value;
  try { value = JSON.parse(t.slice(start)); } catch (e) { return { ok: false, reason: `json_parse_error:${String(e.message).slice(0, 60)}`, kind }; }
  const rows = Array.isArray(value) ? value : Array.isArray(value?.rows) ? value.rows : null;
  if (!rows) return { ok: false, reason: 'unexpected_json_shape', kind };
  return { ok: true, rows, kind };
}

export function buildArgs(ref, sql, { readOnly = true } = {}) {
  return ['db', 'query', `--remote=${ref}`, ...FORMAT_ARGS, readOnly ? '--read-only' : '--yes', sql];
}

/** One call. `spawn` is injectable for tests. Returns { ok, rows } or { ok:false, reason, diag }. */
export function runDbQuery(ref, sql, { readOnly = true, timeoutMs = 60000, spawn = spawnSync } = {}) {
  const r = spawn('supabase', buildArgs(ref, sql, { readOnly }), { encoding: 'utf8', timeout: timeoutMs });
  const diag = { status: r.status ?? null, signal: r.signal ?? null, kind: classifyOutput(r.stdout), stderr: scrub(ref, r.stderr).slice(0, 200) };
  if (r.error) return { ok: false, reason: `spawn_error:${r.error.code ?? 'unknown'}`, diag };
  const text = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  if (r.status !== 0) return { ok: false, reason: `${/429|too many|rate.?limit|throttl/i.test(text) ? 'throttled' : 'exit_' + r.status}: ${scrub(ref, errorText(r.stdout, r.stderr)).slice(0, 220)}`, diag };
  const p = parseDbQueryOutput(r.stdout);
  return p.ok ? { ok: true, rows: p.rows, diag } : { ok: false, reason: p.reason, diag };
}

/** The most informative error text: the CLI puts a SQL error in a JSON body on stdout while stderr holds only the "Target:" line. */
export function errorText(stdout, stderr) {
  const out = String(stdout ?? '');
  const i = out.indexOf('{');
  if (i >= 0) {
    try { const m = JSON.parse(out.slice(i))?.error?.message; if (typeof m === 'string' && m) return m; } catch { /* fall through */ }
  }
  const err = String(stderr ?? '').split('\n').filter((l) => !/^Target:|new version of Supabase CLI|recommend updating/i.test(l)).join(' ').trim();
  return err || out || String(stderr ?? '');
}

export const SYNC_SLEEP = (seconds) => spawnSync('sleep', [String(seconds)]);
