/** Seconds left until `availableAtMs`, rounded up, never negative. Based on wall-clock time, so it stays correct after the app was in the background. */
export function remainingSeconds(availableAtMs: number, nowMs: number): number {
  return Math.max(0, Math.ceil((availableAtMs - nowMs) / 1000));
}

/** Show the "taking a while" guidance once the code has been on its way for this long. */
export const SLOW_EMAIL_HINT_AFTER_MS = 20_000;
export function shouldShowSlowHint(sentAtMs: number, nowMs: number, verifying: boolean): boolean {
  return !verifying && nowMs - sentAtMs >= SLOW_EMAIL_HINT_AFTER_MS;
}

export function formatCountdown(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}
