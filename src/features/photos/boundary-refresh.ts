/**
 * Timers behind the section screens, as a pure function so the limits are testable. A screen asks the server again once at a
 * boundary. If the answer STILL shows the ended section as current, at most two extra requests follow (30 s, then 2 min) and
 * then nothing until the next boundary or a return to the foreground. Timers exist only while the caller keeps them (a
 * focused screen); the returned function cancels everything.
 */
export const RECHECK_DELAYS_MS = [30_000, 120_000] as const;
export const TICK_MS = 60_000;
const MAX_TIMEOUT = 2_147_000_000;

export type RecheckBudget = {
  /** Delay before the next extra request for this overdue boundary, or null when the budget for it is used up. */
  peek(boundary: number): number | null;
  spend(boundary: number): void;
  reset(): void;
};

export function createRecheckBudget(): RecheckBudget {
  let key: number | null = null;
  let used = 0;
  return {
    peek: (boundary) => RECHECK_DELAYS_MS[boundary === key ? used : 0] ?? null,
    spend(boundary) {
      used = boundary === key ? used + 1 : 1;
      key = boundary;
    },
    reset() {
      key = null;
      used = 0;
    },
  };
}

export type Timers = {
  now(): number;
  setTimeout(fn: () => void, ms: number): () => void;
  setInterval(fn: () => void, ms: number): () => void;
};

export type BoundaryPlan = {
  /** Device time of the next boundary, or null. */
  refreshAtMs: number | null;
  /** Identifies a boundary the server has not moved past yet (its server instant), or null. */
  overdueBoundary: number | null;
};

export function startBoundaryTimers(plan: BoundaryPlan, budget: RecheckBudget, timers: Timers, onTick: () => void, onRefresh: () => void): () => void {
  const stops: (() => void)[] = [timers.setInterval(onTick, TICK_MS)];
  if (plan.refreshAtMs !== null) {
    stops.push(
      timers.setTimeout(() => {
        onTick();
        onRefresh();
      }, Math.min(MAX_TIMEOUT, Math.max(0, plan.refreshAtMs - timers.now()) + 250)),
    );
  }
  const overdue = plan.overdueBoundary;
  if (overdue !== null) {
    const delay = budget.peek(overdue);
    if (delay !== null) {
      stops.push(
        timers.setTimeout(() => {
          budget.spend(overdue);
          onTick();
          onRefresh();
        }, delay),
      );
    }
  }
  return () => stops.forEach((stop) => stop());
}
