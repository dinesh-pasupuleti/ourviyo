import { getSupabase } from '@/lib/supabase';

import { mapAuthError } from '../auth/errors.ts';
import type { Result } from '../auth/api';
import { mapProfileError } from './errors.ts';
import type { Profile } from './types.ts';

const COLUMNS = 'id, display_name, timezone, onboarded_at, age_confirmed_at, timezone_changed_at, avatar_path, created_at, deletion_requested_at';

/**
 * Loads the caller's own profile (RLS allows only their row). If the row is missing (the sign-up trigger skipped
 * it) a blank, not-onboarded placeholder is returned so onboarding can run and recreate it server-side.
 */
export async function fetchMyProfile(userId: string): Promise<Result<Profile>> {
  try {
    const { data, error } = await getSupabase().from('profiles').select(COLUMNS).eq('id', userId).maybeSingle();
    if (error) return { ok: false, failure: mapAuthError(error) };
    if (!data) {
      return { ok: true, value: { id: userId, display_name: '', timezone: 'UTC', onboarded_at: null, age_confirmed_at: null, timezone_changed_at: null, avatar_path: null, created_at: new Date(0).toISOString(), deletion_requested_at: null } };
    }
    return { ok: true, value: data };
  } catch (e) {
    return { ok: false, failure: mapAuthError(e) };
  }
}

export async function completeOnboarding(input: { displayName: string; timeZone: string; ageConfirmed: boolean }): Promise<Result> {
  try {
    const { error } = await getSupabase().rpc('complete_onboarding', { p_display_name: input.displayName, p_time_zone: input.timeZone, p_age_confirmed: input.ageConfirmed });
    return error ? { ok: false, failure: mapProfileError(error) } : { ok: true, value: undefined };
  } catch (e) {
    return { ok: false, failure: mapAuthError(e) };
  }
}

export async function setTimeZone(timeZone: string): Promise<Result<string | null>> {
  try {
    const { data, error } = await getSupabase().rpc('set_timezone', { p_time_zone: timeZone });
    return error ? { ok: false, failure: mapProfileError(error) } : { ok: true, value: data ?? null };
  } catch (e) {
    return { ok: false, failure: mapAuthError(e) };
  }
}
