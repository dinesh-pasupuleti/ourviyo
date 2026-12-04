// Hosted log retrieval through the CLI (no key). The CLI returns at most 1000 records per call (the default is only 100),
// and an hour of Storage logs is several MB, so a window is fetched in ranges that are split while they come back full, with
// a large capture buffer. Failed or still-full ranges are reported: counts are then lower bounds, never presented as exact.
// Log ingestion lags, so an immediate report can legitimately show nothing yet.
import { spawnSync } from 'node:child_process';
import { parseLogEntries } from './storage-verify.mjs';

export const LIMIT = 1000;

export function fetchLogs(ref, service, fromMs, toMs, { spawn = spawnSync } = {}) {
  const stats = { calls: 0, failed: 0, truncated: 0 };
  const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
  function range(a, b, depth) {
    stats.calls++;
    const r = spawn('supabase', ['logs', `--remote=${ref}`, '--service', service, '--from', iso(a), '--to', iso(b), '--limit', String(LIMIT), '--output-format', 'json'], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, timeout: 120000 });
    const rows = r.error || r.status !== 0 ? null : parseLogEntries(r.stdout);
    if (rows === null) { stats.failed++; return []; }
    if (rows.length >= LIMIT) {
      if (depth >= 5 || b - a <= 60_000) { stats.truncated++; return rows; }
      const mid = Math.floor((a + b) / 2);
      return [...range(a, mid, depth + 1), ...range(mid, b, depth + 1)];
    }
    return rows;
  }
  const out = [];
  for (let a = fromMs; a < toMs; a += 3_600_000) out.push(...range(a, Math.min(a + 3_600_000, toMs), 0));
  return { entries: out, ...stats };
}
