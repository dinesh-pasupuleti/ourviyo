// Capacity model for the Free-plan storage quota (quotas verified from the vendor's published pricing page, 2026-12-02).
export const QUOTA = { storageBytes: 1_000_000_000, databaseBytes: 500_000_000, egressBytes: 5_000_000_000, functionInvocations: 500_000, warnFraction: 0.7 };
export const MEASURED_COPY_BYTES = 51_700; // owner-verified iPhone sample: display 46.5 KB + thumbnail 5.2 KB (one destination copy)
export const PLAN_COPY_BYTES = 140_000;    // Lean planning objective (conservative)

/** Days until `limitBytes` is reached starting from `usedBytes`, growing `bytesPerDay`. Infinity when nothing grows. */
export function daysToLimit(usedBytes, bytesPerDay, limitBytes) {
  if (usedBytes >= limitBytes) return 0;
  if (!(bytesPerDay > 0)) return Infinity;
  return Math.floor((limitBytes - usedBytes) / bytesPerDay);
}

/** bytes added per day = users x photosPerUser x utilization x circlesPerPhoto x bytes per stored copy. */
export function dailyGrowth({ users, photosPerUserPerDay, utilization, circlesPerPhoto, copyBytes }) {
  return users * photosPerUserPerDay * utilization * circlesPerPhoto * copyBytes;
}

export function scenarios(copyBytes, usedBytes = 0, photosPerUserPerDay = 4) {
  const rows = [];
  for (const users of [12, 15]) for (const utilization of [0.5, 1]) for (const circlesPerPhoto of [1, 2, 3]) {
    const perDay = dailyGrowth({ users, photosPerUserPerDay, utilization, circlesPerPhoto, copyBytes });
    rows.push({ users, utilization, circlesPerPhoto, bytesPerDay: perDay,
      daysTo70: daysToLimit(usedBytes, perDay, QUOTA.storageBytes * QUOTA.warnFraction),
      daysTo100: daysToLimit(usedBytes, perDay, QUOTA.storageBytes) });
  }
  return rows;
}

export function status(usedBytes) {
  const f = usedBytes / QUOTA.storageBytes;
  return f >= 1 ? 'OVER QUOTA: stop expansion and present options' : f >= QUOTA.warnFraction ? 'WARNING: at or above 70% of storage; stop adding testers and present options' : 'ok';
}
export const mb = (b) => `${(b / 1e6).toFixed(1)} MB`;
export const fmtDays = (d) => (d === Infinity ? 'no growth' : `${d} d`);
