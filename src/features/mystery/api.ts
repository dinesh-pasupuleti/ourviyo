import { getSupabase } from '@/lib/supabase';

import type { Result } from '../auth/api';
import { mapAuthError, type AuthFailure } from '../auth/errors.ts';
import { parseAnswer, parseMystery, type Mystery, type Reveal } from './model.ts';

/** Only this file talks to Supabase for the mystery photo game. The database picks the photo and the choices and checks the answer. Nothing here logs. */
function failure(e: unknown): AuthFailure {
  const message = typeof e === 'object' && e !== null && 'message' in e ? String((e as { message: unknown }).message) : '';
  if (message === 'already_answered') return { kind: 'unknown', message: "You've already answered this one." };
  if (message === 'not_available') return { kind: 'unknown', message: "This mystery photo isn't available any more." };
  return mapAuthError(e);
}

export async function fetchMystery(circleId?: string): Promise<Result<Mystery>> {
  try {
    const { data, error } = await getSupabase().rpc('get_mystery_photos', circleId ? { p_circle: circleId } : {});
    if (error) return { ok: false, failure: failure(error) };
    const parsed = parseMystery(data);
    return parsed ? { ok: true, value: parsed } : { ok: false, failure: { kind: 'unknown', message: 'Something went wrong. Please try again.' } };
  } catch (e) {
    return { ok: false, failure: failure(e) };
  }
}

export async function submitGuess(circleId: string, storyId: string, choiceUserId: string): Promise<Result<Reveal>> {
  try {
    const { data, error } = await getSupabase().rpc('answer_mystery', { p_circle: circleId, p_story: storyId, p_choice: choiceUserId });
    if (error) return { ok: false, failure: failure(error) };
    const parsed = parseAnswer(data);
    return parsed ? { ok: true, value: { ...parsed, chosenUserId: choiceUserId } } : { ok: false, failure: { kind: 'unknown', message: 'Something went wrong. Please try again.' } };
  } catch (e) {
    return { ok: false, failure: failure(e) };
  }
}

/** Records that the question was shown and skipped, so it is not offered again on any device that day. Best effort: the caller does not wait for it. */
export async function skipMystery(circleId: string, storyId: string): Promise<void> {
  try {
    await getSupabase().rpc('skip_mystery', { p_circle: circleId, p_story: storyId });
  } catch {
    // the question may be offered once more; nothing else depends on it
  }
}
