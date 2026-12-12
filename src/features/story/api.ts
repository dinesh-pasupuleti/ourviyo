import { getSupabase } from '@/lib/supabase';

import type { Result } from '../auth/api';
import { mapAuthError, type AuthFailure } from '../auth/errors.ts';
import { classifyRpcError } from '../photos/rpc-errors.ts';
import { parseHighlightRows, parseMemoryRows, parseMonthRows, parseStory, type HighlightStatus, type MemoryRow, type MonthRow, type StoryView } from './manifest.ts';

/**
 * Only this file talks to Supabase for highlights and memories. Every response is validated by `manifest.ts` before use. Nothing
 * here logs: no id, caption, name or URL leaves the device except to the backend. Images are signed through the shared
 * signed-URL cache of the photos feature (the sign-images Edge Function), never here.
 */

export type StoryFailure = { kind: 'not_available' } | { kind: 'other'; failure: AuthFailure };

function failure(e: unknown, status?: number): AuthFailure {
  const f = classifyRpcError(e, status);
  if (f.kind === 'ambiguous') return mapAuthError(new TypeError('Network request failed'));
  return { kind: 'unknown', message: "We couldn't load this just now. Please try again." };
}
const notAvailable = (e: unknown): boolean => {
  const m = typeof e === 'object' && e !== null && 'message' in e ? String((e as { message: unknown }).message) : '';
  const c = typeof e === 'object' && e !== null && 'code' in e ? String((e as { code: unknown }).code) : '';
  return c === 'P0002' || /not_available/.test(m);
};

export async function getStory(storyId: string): Promise<{ ok: true; value: StoryView } | { ok: false; failure: StoryFailure }> {
  try {
    const { data, error, status } = await getSupabase().rpc('get_story', { p_story: storyId });
    if (error) return { ok: false, failure: notAvailable(error) ? { kind: 'not_available' } : { kind: 'other', failure: failure(error, status) } };
    const story = parseStory(data);
    return story && story.storyId === storyId ? { ok: true, value: story } : { ok: false, failure: { kind: 'not_available' } };
  } catch (e) {
    return { ok: false, failure: { kind: 'other', failure: failure(e) } };
  }
}

export type MemoriesCursor = { beforeDate: string; beforeStory: string };
export const MEMORIES_PAGE = 30;

export async function listMemories(circleId: string | null, cursor: MemoriesCursor | null): Promise<Result<{ rows: MemoryRow[]; next: MemoriesCursor | null }>> {
  try {
    const { data, error, status } = await getSupabase().rpc('list_memories', {
      p_circle: circleId ?? undefined,
      p_before_date: cursor?.beforeDate,
      p_before_story: cursor?.beforeStory,
      p_limit: MEMORIES_PAGE,
    });
    if (error) return { ok: false, failure: failure(error, status) };
    const rows = parseMemoryRows(data);
    const last = rows[rows.length - 1];
    const raw = Array.isArray(data) ? data.length : 0;
    return { ok: true, value: { rows, next: raw === MEMORIES_PAGE && last ? { beforeDate: last.localDate, beforeStory: last.storyId } : null } };
  } catch (e) {
    return { ok: false, failure: failure(e) };
  }
}

export async function listMemoryMonths(circleId: string | null): Promise<Result<MonthRow[]>> {
  try {
    const { data, error, status } = await getSupabase().rpc('list_memory_months', { p_circle: circleId ?? undefined });
    if (error) return { ok: false, failure: failure(error, status) };
    return { ok: true, value: parseMonthRows(data) };
  } catch (e) {
    return { ok: false, failure: failure(e) };
  }
}

export async function getHighlightStatus(): Promise<Result<HighlightStatus[]>> {
  try {
    const { data, error, status } = await getSupabase().rpc('get_highlight_status');
    if (error) return { ok: false, failure: failure(error, status) };
    return { ok: true, value: parseHighlightRows(data) };
  } catch (e) {
    return { ok: false, failure: failure(e) };
  }
}
