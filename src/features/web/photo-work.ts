/** Whether anything photo-related is unfinished in this page. The updater asks before it reloads (update-rule.ts). */
const checks = new Set<() => boolean>();

export function trackPhotoWork(isBusy: () => boolean): void {
  checks.add(isBusy);
}

export function photoWorkPending(): boolean {
  return [...checks].some((isBusy) => isBusy());
}
