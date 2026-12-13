import { getSupabase } from '@/lib/supabase';

import type { Result } from '../auth/api';
import { mapAuthError, type AuthFailure } from '../auth/errors.ts';
import { parseBlockedRows, type BlockedMember, type ReportReason } from './reasons.ts';

/** Only this file talks to Supabase for reporting and blocking. The database derives the actor from the session. */

function failure(e: unknown): AuthFailure {
  const message = typeof e === 'object' && e !== null && 'message' in e ? String((e as { message: unknown }).message) : '';
  if (message === 'not_available') return { kind: 'unknown', message: "That isn't available any more." };
  if (message === 'limit_reached') return { kind: 'unknown', message: "You've reached the limit for now. Please try again tomorrow." };
  return mapAuthError(e);
}

async function call(q: PromiseLike<{ data: unknown; error: unknown }>): Promise<Result<unknown>> {
  try {
    const { data, error } = await q;
    return error ? { ok: false, failure: failure(error) } : { ok: true, value: data };
  } catch (e) {
    return { ok: false, failure: failure(e) };
  }
}
const done = (r: Result<unknown>): Result => (r.ok ? { ok: true, value: undefined } : r);

export async function reportPhoto(postId: string, reason: ReportReason): Promise<Result> {
  return done(await call(getSupabase().rpc('report_photo', { p_post: postId, p_reason: reason })));
}
export async function blockMember(userId: string): Promise<Result> {
  return done(await call(getSupabase().rpc('block_member', { p_user: userId })));
}
export async function unblockMember(userId: string): Promise<Result> {
  return done(await call(getSupabase().rpc('unblock_member', { p_user: userId })));
}
export async function fetchBlockedMembers(): Promise<Result<BlockedMember[]>> {
  const r = await call(getSupabase().rpc('list_blocked_members'));
  return r.ok ? { ok: true, value: parseBlockedRows(r.value) } : r;
}
