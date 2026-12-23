import { getSupabase } from '@/lib/supabase';

import type { Result } from '../auth/api';
import { mapAuthError } from '../auth/errors.ts';
import { parseMilestoneRows, parseParticipation, type CircleStat, type Participation } from './model.ts';

/** Only this file talks to Supabase for the Home extras. The database decides who may be listed (membership, blocks, eligibility); answers are validated here. Nothing logs. */
const bad = { ok: false, failure: { kind: 'unknown', message: 'Something went wrong. Please try again.' } } as const;

export async function fetchParticipation(circleId: string, localDate: string): Promise<Result<Participation>> {
  try {
    const { data, error } = await getSupabase().rpc('get_circle_participation', { p_circle: circleId, p_date: localDate });
    if (error) return { ok: false, failure: mapAuthError(error) };
    const parsed = parseParticipation(data);
    return parsed ? { ok: true, value: parsed } : bad;
  } catch (e) {
    return { ok: false, failure: mapAuthError(e) };
  }
}

export async function fetchCircleStats(): Promise<Result<CircleStat[]>> {
  try {
    const { data, error } = await getSupabase().rpc('get_circle_milestones');
    if (error) return { ok: false, failure: mapAuthError(error) };
    return { ok: true, value: parseMilestoneRows(data) };
  } catch (e) {
    return { ok: false, failure: mapAuthError(e) };
  }
}
