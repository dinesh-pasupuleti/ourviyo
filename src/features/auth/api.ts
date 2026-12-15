import { clearLocalSession, getSupabase } from '@/lib/supabase';

import { normalizeEmail } from './email.ts';
import { mapAuthError, type AuthFailure } from './errors.ts';
import { parseRegistrationStatus, type RegistrationStatus } from './request-code.ts';

export type Result<T = void> = { ok: true; value: T } | { ok: false; failure: AuthFailure };

/**
 * Sends a sign-in code. `createUser` is true only while registrations are open, so a full or paused service never creates an
 * account. Callers go through `requestCode` (request-code.ts), which keeps the answer the same for every address.
 */
export async function requestOtp(email: string, options: { captchaToken: string | undefined; createUser: boolean }): Promise<Result> {
  try {
    const { error } = await getSupabase().auth.signInWithOtp({
      email: normalizeEmail(email),
      options: { shouldCreateUser: options.createUser, ...(options.captchaToken ? { captchaToken: options.captchaToken } : {}) },
    });
    return error ? { ok: false, failure: mapAuthError(error) } : { ok: true, value: undefined };
  } catch (e) {
    return { ok: false, failure: mapAuthError(e) };
  }
}

/** Whether new accounts can be made. Global: it says nothing about any address. If it cannot be read, assume open: the server decides. */
export async function fetchRegistrationStatus(): Promise<RegistrationStatus> {
  try {
    const { data, error } = await getSupabase().rpc('registration_status');
    return error ? 'open' : parseRegistrationStatus(data);
  } catch {
    return 'open';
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
export async function signInWithPassword(email: string, password: string, captchaToken: string | undefined): Promise<Result> {
  try {
    const { error } = await getSupabase().auth.signInWithPassword({ email: normalizeEmail(email), password, ...(captchaToken ? { options: { captchaToken } } : {}) });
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
