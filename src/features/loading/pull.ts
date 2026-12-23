/** Pull-to-refresh geometry: how far down the list must be dragged, and how far along the gesture is. */
export const PULL_THRESHOLD = 72;

/** 0 at rest, 1 once the pull is long enough to refresh. `offsetY` is the scroll offset (negative while pulling past the top). */
export function pullProgress(offsetY: number): number {
  if (!Number.isFinite(offsetY) || offsetY >= 0) return 0;
  return Math.min(1, -offsetY / PULL_THRESHOLD);
}

export function shouldRefresh(offsetY: number): boolean {
  return Number.isFinite(offsetY) && offsetY <= -PULL_THRESHOLD;
}
