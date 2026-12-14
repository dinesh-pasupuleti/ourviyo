// What the server says about the service (public.app_status, migration 33). Pure: validated here, shown elsewhere.
export type ServiceStatus = {
  maintenance: boolean;
  message: string | null;
  uploadsPaused: boolean;
  storage: 'ok' | 'warning' | 'full';
  usedBytes: number;
  userFull: boolean;
  limitBytes: number;
  warnPercent: number;
  retentionDays: number | null;
  nextDeletionAtMs: number | null;
  expiringSoon: number;
};

const count = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;

export function parseServiceStatus(data: unknown): ServiceStatus | null {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return null;
  const get = (k: string): unknown => Reflect.get(data, k);
  const maintenance = get('maintenance');
  const uploadsPaused = get('uploads_paused');
  const storage = get('storage');
  const used = get('used_bytes');
  const userFull = get('user_full');
  const limit = get('limit_bytes');
  const warn = get('warn_percent');
  const soon = get('expiring_soon');
  if (typeof maintenance !== 'boolean' || typeof uploadsPaused !== 'boolean' || typeof userFull !== 'boolean') return null;
  if (storage !== 'ok' && storage !== 'warning' && storage !== 'full') return null;
  if (!count(used) || !count(limit) || !count(warn) || !count(soon)) return null;
  const message = get('message');
  const days = get('retention_days');
  const next = get('next_deletion_at');
  const nextMs = typeof next === 'string' ? Date.parse(next) : NaN;
  return {
    maintenance,
    uploadsPaused,
    storage,
    usedBytes: used,
    userFull,
    limitBytes: limit,
    warnPercent: warn,
    expiringSoon: soon,
    message: typeof message === 'string' && message.trim() ? message.trim() : null,
    retentionDays: count(days) ? days : null,
    nextDeletionAtMs: Number.isNaN(nextMs) ? null : nextMs,
  };
}

export type Notice = { kind: 'info' | 'error'; message: string };

const mb = (bytes: number): string => `${Math.round(bytes / 1048576)} MB`;

export const usageText = (s: ServiceStatus): string => `${mb(s.usedBytes)} of ${mb(s.limitBytes)} used`;

/** Why a new photo cannot be sent, or that room is running out. */
export function uploadNotice(s: ServiceStatus): Notice | null {
  if (s.uploadsPaused) return { kind: 'info', message: 'New photos are paused for now. Your memories are still here.' };
  if (s.storage === 'full') return { kind: 'error', message: 'Ourviyo has no room for new photos right now. Your memories are still here.' };
  if (s.userFull) return { kind: 'error', message: `Your photo storage is full (${usageText(s)}). Delete some older photos in My photos.` };
  if (s.usedBytes * 100 >= s.limitBytes * s.warnPercent) return { kind: 'info', message: `Your photo storage is nearly full (${usageText(s)}).` };
  if (s.storage === 'warning') return { kind: 'info', message: 'Ourviyo is running low on photo space.' };
  return null;
}

/** The warning before photos are removed by a retention period. */
export function retentionNotice(s: ServiceStatus, formatDate: (ms: number) => string): Notice | null {
  if (s.retentionDays === null || s.expiringSoon === 0 || s.nextDeletionAtMs === null) return null;
  const photos = s.expiringSoon === 1 ? '1 of your photos' : `${s.expiringSoon} of your photos`;
  return {
    kind: 'info',
    message: `Photos are now kept for ${s.retentionDays} days. ${photos} can be removed from ${formatDate(s.nextDeletionAtMs)}. Save the ones you want in My photos.`,
  };
}
