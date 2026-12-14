import { clearLocalSession, getSupabase } from '@/lib/supabase';

import { normalizeEmail } from './email.ts';
import { mapAuthError, type AuthFailure } from './errors.ts';

export type Result<T = void> = { ok: true; value: T } | { ok: false; failure: AuthFailure };

/** One flow for sign-up and sign-in. The response never reveals whether the address already has an account. */
export async function requestOtp(email: string): Promise<Result> {
  try {
    const { error } = await getSupabase().auth.signInWithOtp({ email: normalizeEmail(email), options: { shouldCreateUser: true } });
    return error ? { ok: false, failure: mapAuthError(error) } : { ok: true, value: undefined };
  } catch (e) {
    return { ok: false, failure: mapAuthError(e) };
  }
}

export async function verifyOtp(email: string, token: string): Promise<Result> {
  try {
    const { error } = await getSupabase().auth.verifyOtp({ email: normalizeEmail(email), token, type: 'email' });
    return error ? { ok: false, failure: mapAuthError(error) } : { ok: true, value: undefined };
  } catch (e) {
    return { ok: false, failure: mapAuthError(e) };
  }
}

/**
 * Password sign-in exists only for the prepared sample account used in app-store review: the database refuses a password
 * session for everyone else (supabase/migrations/20261215090000_release_controls.sql).
 */
export async function signInWithPassword(email: string, password: string): Promise<Result> {
  try {
    const { error } = await getSupabase().auth.signInWithPassword({ email: normalizeEmail(email), password });
    return error ? { ok: false, failure: mapAuthError(error) } : { ok: true, value: undefined };
  } catch (e) {
    return { ok: false, failure: mapAuthError(e) };
  }
}

/** Sign out this device. Local storage is always cleaned, even if the server call fails (offline); rejects if it cannot be. */
export async function signOutLocal(): Promise<void> {
  try {
    await getSupabase().auth.signOut({ scope: 'local' });
  } catch {
    // offline or already revoked: fall through to local cleanup
  }
  await clearLocalSession(); // throws if the stored session could not be deleted
}
