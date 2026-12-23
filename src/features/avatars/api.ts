import { getSupabase } from '@/lib/supabase';

import type { Result } from '../auth/api';
import { mapAuthError } from '../auth/errors.ts';
import { mapProfileError } from '../profile/errors.ts';
import { parseAvatarRows, parseUrlMap, type AvatarValue } from './model.ts';

/** Only this file talks to Supabase for profile pictures. Answers are validated; nothing here logs paths, URLs or bytes. */

/** Which pictures the caller may see (the database applies the profile visibility rules). Null on any failure. */
export async function fetchAvatarValues(ids: readonly string[]): Promise<Map<string, AvatarValue> | null> {
  try {
    const { data, error } = await getSupabase().rpc('get_avatars', { p_users: [...ids] });
    return error ? null : parseAvatarRows(data);
  } catch {
    return null;
  }
}

/** Short-lived picture URLs, only from the sign-images function (never a direct Storage read). Null on any failure. */
export async function signAvatarUrls(ids: readonly string[]): Promise<Map<string, string> | null> {
  try {
    const { data, error } = await getSupabase().functions.invoke('sign-images', { body: { user_ids: [...ids], variant: 'avatar' } });
    return error ? null : parseUrlMap(data);
  } catch {
    return null;
  }
}

const fail = (e: unknown): Result<never> => ({ ok: false, failure: mapProfileError(e) });

export async function saveBuiltinAvatar(id: number): Promise<Result<string | null>> {
  try {
    const { data, error } = await getSupabase().rpc('set_avatar', { p_kind: 'builtin', p_value: String(id) });
    return error ? fail(error) : { ok: true, value: data ?? null };
  } catch (e) {
    return { ok: false, failure: mapAuthError(e) };
  }
}

export async function removeAvatar(): Promise<Result<string | null>> {
  try {
    const { data, error } = await getSupabase().rpc('set_avatar', { p_kind: 'none' });
    return error ? fail(error) : { ok: true, value: data ?? null };
  } catch (e) {
    return { ok: false, failure: mapAuthError(e) };
  }
}

/** Register a path, upload to exactly that path, then confirm. The server queues the replaced file for removal. */
export async function uploadAvatar(bytes: Uint8Array): Promise<Result<string | null>> {
  const sorry = { ok: false, failure: { kind: 'unknown', message: "We couldn't save your picture. Check your connection and try again." } } as const;
  try {
    const sb = getSupabase();
    const begun = await sb.rpc('begin_avatar_upload');
    if (begun.error || typeof begun.data !== 'string') return sorry;
    const up = await sb.storage.from('avatars').upload(begun.data, bytes, { contentType: 'image/webp', upsert: false });
    if (up.error) return sorry;
    const done = await sb.rpc('set_avatar', { p_kind: 'upload', p_value: begun.data });
    return done.error ? sorry : { ok: true, value: done.data ?? null };
  } catch {
    return sorry;
  }
}

export async function saveDisplayName(name: string): Promise<Result<string>> {
  try {
    const { data, error } = await getSupabase().rpc('set_display_name', { p_name: name });
    return error ? fail(error) : { ok: true, value: typeof data === 'string' ? data : name };
  } catch (e) {
    return { ok: false, failure: mapAuthError(e) };
  }
}
