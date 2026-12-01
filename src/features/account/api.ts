import { getSupabase } from '@/lib/supabase';

import type { Result } from '../auth/api';
import { mapAuthError, type AuthFailure } from '../auth/errors.ts';
import { errorCode, mapCircleError } from '../circles/errors.ts';
import type { DeletionStatus } from '../circles/types.ts';

export type DeletionRequest = { ok: true } | { ok: false; reason: 'reauth_required' | 'owns_circles' | 'other'; failure: AuthFailure };

/** Asks the server to close the account. The server enforces recent sign-in (15 minutes) and the owner prerequisite. */
export async function requestAccountDeletion(): Promise<DeletionRequest> {
  try {
    const { error } = await getSupabase().rpc('request_account_deletion');
    if (!error) return { ok: true };
    const code = errorCode(error);
    return { ok: false, reason: code === 'reauth_required' || code === 'owns_circles' ? code : 'other', failure: mapCircleError(error) };
  } catch (e) {
    return { ok: false, reason: 'other', failure: mapAuthError(e) };
  }
}

/** Read while the token is still valid, right after a successful request. `null` means no job row was returned. */
export async function fetchDeletionStatus(): Promise<Result<DeletionStatus | null>> {
  try {
    const { data, error } = await getSupabase().rpc('get_deletion_status');
    return error ? { ok: false, failure: mapCircleError(error) } : { ok: true, value: data?.[0] ?? null };
  } catch (e) {
    return { ok: false, failure: mapAuthError(e) };
  }
}
