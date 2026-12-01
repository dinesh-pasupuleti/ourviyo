import type { ApiFailure, UploadResult } from './submission-machine.ts';

/**
 * Pure classification of backend errors. The key distinction for begin and commit is DEFINITE (the server answered with a
 * known error: nothing happened) versus AMBIGUOUS (timeout, network drop, gateway error: the server may or may not have
 * applied the call), because only ambiguous results need reconciliation through get_submission_state.
 */
type ErrorLike = { message?: unknown; code?: unknown; status?: unknown; statusCode?: unknown; name?: unknown };
const asLike = (e: unknown): ErrorLike => (typeof e === 'object' && e !== null ? e : {});
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const NETWORK = /network request failed|failed to fetch|fetch failed|networkerror|timed out|timeout|aborted|econn|socket|offline|load failed/i;
const CODE_SHAPE = /^[a-z][a-z_]{2,40}$/;

/** Postgres RPC error. `status` is the HTTP status of the response when known (0 or undefined: no response). */
export function classifyRpcError(err: unknown, status?: number): ApiFailure {
  const e = asLike(err);
  const message = str(e.message).trim();
  if (CODE_SHAPE.test(message)) return { ok: false, kind: 'server', code: message }; // a raised exception: definite answer
  if (NETWORK.test(message) || NETWORK.test(str(e.name)) || !status || status >= 500) return { ok: false, kind: 'ambiguous' };
  return { ok: false, kind: 'server', code: 'unknown' };
}

/** Storage upload error. 409 means the object already exists, which on a retry counts as success for that variant. */
export function classifyUploadError(err: unknown): Exclude<UploadResult, { kind: 'uploaded' }> {
  const e = asLike(err);
  const code = str(e.statusCode) || (typeof e.status === 'number' ? String(e.status) : '');
  const message = str(e.message);
  if (code === '409' || /already exists|duplicate/i.test(message)) return { kind: 'exists' };
  if (code === '401' || code === '403' || /row-level security|unauthorized|not authorized|forbidden/i.test(message)) return { kind: 'denied' };
  if (code === '413' || code === '415' || /payload too large|exceeded the maximum|mime type|not supported/i.test(message)) return { kind: 'rejected' };
  return { kind: 'network' }; // network drop, timeout, 5xx: the caller may retry (a repeat gives 409 = exists if it did land)
}
