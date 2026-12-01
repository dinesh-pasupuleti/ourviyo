import { getSupabase } from '@/lib/supabase';

import type { Result } from '../auth/api';
import { mapAuthError, type AuthFailure } from '../auth/errors.ts';
import { errorCode, mapCircleError } from './errors.ts';
import { pickPendingLimit } from './pending-limit.ts';
import { isAcceptOutcome } from './transfer.ts';
import type { AcceptOutcome, CircleDetail, CircleSummary, IncomingTransfer, Invite, Member, TransferRequest } from './types.ts';

type PgResult<T> = { data: T | null; error: unknown };

type Run<T> = { ok: true; value: T | null } | { ok: false; failure: AuthFailure; code: string };
const fail = (e: unknown): { ok: false; failure: AuthFailure; code: string } => ({ ok: false, failure: mapCircleError(e), code: errorCode(e) });
const unexpected = (): { ok: false; failure: AuthFailure } => ({ ok: false, failure: mapAuthError(null) });

/** Runs one query or RPC and maps any error (thrown or returned) to a calm failure. */
async function run<T>(q: PromiseLike<PgResult<T>>): Promise<Run<T>> {
  try {
    const { data, error } = await q;
    return error ? fail(error) : { ok: true, value: data };
  } catch (e) {
    return fail(e);
  }
}
async function runVoid(q: PromiseLike<PgResult<unknown>>): Promise<Result> {
  const res = await run(q);
  return res.ok ? { ok: true, value: undefined } : res;
}

const CIRCLE_COLUMNS = 'id, name, owner_id, current_photo_limit, frozen_through_date, created_at';
type CircleRow = { id: string; name: string; owner_id: string; current_photo_limit: number; frozen_through_date: string | null; created_at: string };
const summarize = (c: CircleRow, memberCount: number, limits: { effective_from_date: string; photo_limit: number }[]): CircleSummary => ({
  id: c.id,
  name: c.name,
  ownerId: c.owner_id,
  currentPhotoLimit: c.current_photo_limit,
  frozenThroughDate: c.frozen_through_date,
  createdAt: c.created_at,
  memberCount,
  pendingLimit: pickPendingLimit(c.frozen_through_date, limits),
});

/** Circles the caller currently belongs to (RLS decides what is visible; nothing else is trusted). */
export async function fetchMyCircles(userId: string): Promise<Result<CircleSummary[]>> {
  const sb = getSupabase();
  const memberships = await run(sb.from('circle_memberships').select('circle_id, user_id').is('left_at', null));
  if (!memberships.ok) return memberships;
  const rows = memberships.value ?? [];
  const mine = new Set(rows.filter((r) => r.user_id === userId).map((r) => r.circle_id));
  if (mine.size === 0) return { ok: true, value: [] };
  const ids = [...mine];
  const [circles, limits] = await Promise.all([
    run(sb.from('circles').select(CIRCLE_COLUMNS).is('deleted_at', null).in('id', ids).order('created_at', { ascending: true })),
    run(sb.from('circle_photo_limits').select('circle_id, effective_from_date, photo_limit').in('circle_id', ids)),
  ]);
  if (!circles.ok) return circles;
  if (!limits.ok) return limits;
  const counts = new Map<string, number>();
  for (const r of rows) counts.set(r.circle_id, (counts.get(r.circle_id) ?? 0) + 1);
  const limitRows = limits.value ?? [];
  return {
    ok: true,
    value: (circles.value ?? []).map((c) => summarize(c, counts.get(c.id) ?? 1, limitRows.filter((l) => l.circle_id === c.id))),
  };
}

/** One circle with its members and pending ownership request. `null` value = not readable (deleted, or you lost access). */
export async function fetchCircleDetail(userId: string, circleId: string): Promise<Result<CircleDetail | null>> {
  const sb = getSupabase();
  const [circle, members, limits, transfer] = await Promise.all([
    run(sb.from('circles').select(CIRCLE_COLUMNS).eq('id', circleId).is('deleted_at', null).maybeSingle()),
    run(sb.rpc('get_circle_members', { p_circle: circleId })),
    run(sb.from('circle_photo_limits').select('circle_id, effective_from_date, photo_limit').eq('circle_id', circleId)),
    run(sb.rpc('get_circle_transfer_request', { p_circle: circleId })),
  ]);
  const denied = (r: Run<unknown>) => !r.ok && (r.code === 'not_authorized' || r.code === 'not_found');
  if (denied(members) || denied(transfer)) return { ok: true, value: null };
  if (!circle.ok) return circle;
  if (!members.ok) return members;
  if (!limits.ok) return limits;
  if (!transfer.ok) return transfer;
  const list: Member[] = members.value ?? [];
  if (!circle.value || !list.some((m) => m.user_id === userId)) return { ok: true, value: null };
  const request: TransferRequest | null = transfer.value?.[0] ?? null;
  return { ok: true, value: { circle: summarize(circle.value, list.length, limits.value ?? []), members: list, transfer: request } };
}

export async function fetchInvites(circleId: string): Promise<Result<Invite[]>> {
  const res = await run(
    getSupabase().from('circle_invites').select('id, circle_id, created_by, expires_at, max_uses, used_count, revoked_at, created_at').eq('circle_id', circleId).order('created_at', { ascending: false }),
  );
  return res.ok ? { ok: true, value: res.value ?? [] } : res;
}

export async function fetchIncomingTransfers(): Promise<Result<IncomingTransfer[]>> {
  const res = await run(getSupabase().rpc('get_incoming_transfer_requests'));
  return res.ok ? { ok: true, value: res.value ?? [] } : res;
}

export async function createCircle(name: string, photoLimit: number): Promise<Result<string>> {
  const res = await run(getSupabase().rpc('create_circle', { p_name: name.trim(), p_photo_limit: photoLimit }));
  return res.ok && res.value ? { ok: true, value: res.value } : res.ok ? unexpected() : res;
}

export type RedeemResult = { status: string; circleId: string | null };
/** The code is sent to the server and never stored or logged. */
export async function redeemInvite(code: string): Promise<Result<RedeemResult>> {
  const res = await run(getSupabase().rpc('redeem_invite', { p_code: code }));
  if (!res.ok) return res;
  const row = res.value?.[0];
  return { ok: true, value: { status: row?.status ?? 'invalid', circleId: row?.circle_id ?? null } };
}

/** Returns the invitation code: it exists only in this response, so callers must keep it in component state only. */
export async function createInvite(circleId: string, ttlHours: number, maxUses: number): Promise<Result<string>> {
  const res = await run(getSupabase().rpc('create_invite', { p_circle: circleId, p_ttl_hours: ttlHours, p_max_uses: maxUses }));
  return res.ok && res.value ? { ok: true, value: res.value } : res.ok ? unexpected() : res;
}
export const revokeInvite = (inviteId: string): Promise<Result> => runVoid(getSupabase().rpc('revoke_invite', { p_invite: inviteId }));

export const leaveCircle = (circleId: string): Promise<Result> => runVoid(getSupabase().rpc('leave_circle', { p_circle: circleId }));
export const removeMember = (circleId: string, userId: string): Promise<Result> => runVoid(getSupabase().rpc('remove_member', { p_circle: circleId, p_user: userId }));
export const renameCircle = (circleId: string, name: string): Promise<Result> => runVoid(getSupabase().rpc('rename_circle', { p_circle: circleId, p_name: name.trim() }));
/** The app passes the exact circle name after its own confirmation dialog (the server requires it). */
export const deleteCircle = (circleId: string, name: string): Promise<Result> => runVoid(getSupabase().rpc('delete_circle', { p_circle: circleId, p_confirm_name: name }));

/** Returns the date ('YYYY-MM-DD') the change applies from. */
export async function setPhotoLimit(circleId: string, limit: number): Promise<Result<string>> {
  const res = await run(getSupabase().rpc('set_photo_limit', { p_circle: circleId, p_limit: limit }));
  return res.ok && res.value ? { ok: true, value: res.value } : res.ok ? unexpected() : res;
}
export const cancelPendingLimit = (circleId: string): Promise<Result> => runVoid(getSupabase().rpc('cancel_pending_limit', { p_circle: circleId }));

export const requestOwnershipTransfer = (circleId: string, toUserId: string): Promise<Result> => runVoid(getSupabase().rpc('request_ownership_transfer', { p_circle: circleId, p_to: toUserId }));
export const cancelOwnershipTransfer = (circleId: string): Promise<Result> => runVoid(getSupabase().rpc('cancel_ownership_transfer', { p_circle: circleId }));
export const declineOwnershipTransfer = (requestId: string): Promise<Result> => runVoid(getSupabase().rpc('decline_ownership_transfer', { p_request: requestId }));
/** `expired` and `stale` come back as values, not errors. */
export async function acceptOwnershipTransfer(requestId: string): Promise<Result<AcceptOutcome>> {
  const res = await run(getSupabase().rpc('accept_ownership_transfer', { p_request: requestId }));
  return res.ok && isAcceptOutcome(res.value) ? { ok: true, value: res.value } : res.ok ? unexpected() : res;
}
