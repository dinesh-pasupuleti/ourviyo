/**
 * One-time, in-memory hand-off of a replacement target from My photos to the Add photo screen. It replaces route
 * parameters on purpose: an external deep link can carry any query string, but it can never reach this store, so a link can
 * not open Add photo locked to replacing someone's photo. The intent is consumed once and expires after a minute.
 */
export type ReplaceIntent = { circleId: string; postId: string };
export type ReplaceIntentStore = { set(intent: ReplaceIntent): void; take(): ReplaceIntent | null; clear(): void };

export function createReplaceIntentStore(now: () => number = Date.now, ttlMs = 60_000): ReplaceIntentStore {
  let held: { intent: ReplaceIntent; expires: number } | null = null;
  return {
    set(intent) {
      held = { intent, expires: now() + ttlMs };
    },
    take() {
      const h = held;
      held = null;
      return h && now() <= h.expires ? h.intent : null;
    },
    clear() {
      held = null;
    },
  };
}
