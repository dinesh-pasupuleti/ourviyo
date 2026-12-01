import type { PendingLimit } from './types.ts';

type LimitRow = { effective_from_date: string; photo_limit: number };

/** A limit row dated after `frozenThrough` has not started yet: it is the pending change (the latest one wins). */
export function pickPendingLimit(frozenThrough: string | null, rows: LimitRow[]): PendingLimit | null {
  let best: PendingLimit | null = null;
  for (const r of rows) {
    if (frozenThrough !== null && r.effective_from_date <= frozenThrough) continue;
    if (!best || r.effective_from_date > best.effective_from_date) best = { photo_limit: r.photo_limit, effective_from_date: r.effective_from_date };
  }
  return best;
}
