import { getEnv } from '@/lib/env';
import { getSupabase } from '@/lib/supabase';

import type { Result } from '../auth/api';
import { mapAuthError, type AuthFailure } from '../auth/errors.ts';
import { classifyRpcError, classifyUploadError } from './rpc-errors.ts';
import { httpsHostOf, parseSigned, type SignedBatch, type Variant } from './signed-url-cache.ts';
import { infoForCode, removalMessage } from './submission-errors.ts';
import type { ApiFailure, BeginResult, CommitResult, Expectation, StateResult, UploadResult } from './submission-machine.ts';
import type { CaptureParams } from './submission-runner.ts';
import { parseSectionRows, type SectionRow } from './sections.ts';
import { parseScheduleRows, parseWaitingRows, type ScheduleNotice, type WaitingCircle } from './waiting.ts';
import type { Contribution, ContributionCursor, ContributionPage, SubmissionOption } from './types.ts';

/** Only this file talks to Supabase for photos. Nothing here logs; no path, URL, caption or id leaves the device except to the backend. */

const PAGE_SIZE = 30;
const ms = (iso: string | null | undefined): number | null => {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : null;
};

function failureFor(f: ApiFailure): AuthFailure {
  if (f.kind === 'ambiguous') return mapAuthError(new TypeError('Network request failed'));
  return { kind: 'unknown', message: infoForCode(f.code).message };
}
type PgLike = { data: unknown; error: unknown; status?: number };
const bad = (e: unknown, status?: number): { ok: false; failure: AuthFailure } => ({ ok: false, failure: failureFor(classifyRpcError(e, status)) });

export async function getSubmissionOptions(): Promise<Result<SubmissionOption[]>> {
  try {
    const sentAt = Date.now();
    const { data, error, status } = await getSupabase().rpc('get_submission_options');
    if (error) return bad(error, status);
    const rtt = Date.now() - sentAt;
    const fetchedAtMs = sentAt + Math.round(rtt / 2);   // the server read its clock about halfway through the request
    const anchored = rtt <= 3000;                         // a slow answer is no anchor for a capture time (review L7)
    const out: SubmissionOption[] = [];
    for (const r of data ?? []) {
      const opens = ms(r.opens_at);
      const closes = ms(r.closes_at);
      const strictCount = typeof r.section_count === 'number' && r.section_count > 0 ? r.section_count : null;
      const section = {
        sectionCount: strictCount,
        currentSection: strictCount !== null && typeof r.current_section === 'number' ? r.current_section : null,
        sectionStartsAtMs: ms(r.section_starts_at),
        sectionEndsAtMs: ms(r.section_ends_at),
        sectionAvailable: r.section_available === true,
        nextSectionStartsAtMs: ms(r.next_section_starts_at),
      };
      const base = { serverNowMs: ms(r.server_now), fetchedAtMs, precise: anchored, circleId: r.circle_id, localDate: r.local_date, photoLimit: r.photo_limit, used: r.used, remaining: r.remaining, ...section };
      if (!r.has_window) out.push({ ...base, hasWindow: false, opensAtMs: 0, closesAtMs: 0 });
      else if (opens !== null && closes !== null) out.push({ ...base, hasWindow: true, opensAtMs: opens, closesAtMs: closes });
    }
    return { ok: true, value: out };
  } catch (e) {
    return bad(e);
  }
}

/** One row per section of today for each of the caller's circles on strict windows (own rows only). Rows that fail validation are dropped. */
export async function getTodaySections(): Promise<Result<SectionRow[]>> {
  try {
    const sentAt = Date.now();
    const { data, error, status } = await getSupabase().rpc('get_today_sections');
    if (error) return bad(error, status);
    const rtt = Date.now() - sentAt;
    const rows = parseSectionRows(data ?? [], sentAt + Math.round(rtt / 2));
    return { ok: true, value: rtt <= 3000 ? rows : rows.map((r) => ({ ...r, precise: false })) };
  } catch (e) {
    return bad(e);
  }
}

/** The caller's own circles that have not opened for them yet (nothing of today was left when they joined), with when they open. */
export async function getWaitingCircles(): Promise<Result<WaitingCircle[]>> {
  try {
    const { data, error, status } = await getSupabase().rpc('get_waiting_circles');
    if (error) return bad(error, status);
    return { ok: true, value: parseWaitingRows(data ?? []) };
  } catch (e) {
    return bad(e);
  }
}

/** The caller's own open days that still follow another time zone (set before they changed zone), with when the new schedule begins. */
export async function getScheduleNotices(): Promise<Result<ScheduleNotice[]>> {
  try {
    const { data, error, status } = await getSupabase().rpc('get_schedule_notice');
    if (error) return bad(error, status);
    return { ok: true, value: parseScheduleRows(data ?? []) };
  } catch (e) {
    return bad(e);
  }
}

export async function beginSubmission(a: { circleId: string; requestId: string; replacePostId: string | null; expected: Expectation | null; capture: CaptureParams }): Promise<BeginResult> {
  try {
    const { data, error, status } = await getSupabase().rpc('begin_submission', {
      p_circle: a.circleId,
      p_request: a.requestId,
      ...(a.replacePostId ? { p_replaces: a.replacePostId } : {}),
      p_capture_source: a.capture.source,
      // reject-only: the server refuses (section_changed) when its own section or date differs from what the user chose
      ...(a.expected ? { p_expected_section: a.expected.section, p_expected_date: a.expected.date } : {}),
      // camera and library alike: the time fixed when the photo was picked, identical for every circle and retry
      ...(a.capture.local ? { p_captured_local: a.capture.local } : {}),
      ...(a.capture.offsetMinutes !== undefined ? { p_captured_offset_minutes: a.capture.offsetMinutes } : {}),
    });
    if (error) return classifyRpcError(error, status);
    const row = data?.[0];
    if (!row) return { ok: false, kind: 'ambiguous' };
    return { ok: true, post: { postId: row.post_id, status: row.status, displayPath: row.display_path, thumbPath: row.thumb_path, expiresAtMs: ms(row.expires_at) } };
  } catch (e) {
    return classifyRpcError(e);
  }
}

/** Upload without upsert to the exact path begin_submission returned. 'exists' (409) is success for that variant on a retry. */
export async function uploadVariant(path: string, bytes: Uint8Array): Promise<UploadResult> {
  try {
    const { error } = await getSupabase().storage.from('photos').upload(path, bytes, { contentType: 'image/webp', upsert: false });
    return error ? classifyUploadError(error) : { kind: 'uploaded' };
  } catch (e) {
    return classifyUploadError(e);
  }
}

export async function commitSubmission(a: { postId: string; width: number; height: number; caption: string | null }): Promise<CommitResult> {
  try {
    const { data, error, status } = await getSupabase().rpc('commit_submission', { p_post: a.postId, p_width: a.width, p_height: a.height, ...(a.caption ? { p_caption: a.caption } : {}) });
    if (error) return classifyRpcError(error, status);
    return typeof data === 'string' ? { ok: true, status: data } : { ok: false, kind: 'ambiguous' };
  } catch (e) {
    return classifyRpcError(e);
  }
}

export async function getSubmissionState(requestId: string): Promise<StateResult> {
  try {
    const { data, error, status } = await getSupabase().rpc('get_submission_state', { p_request: requestId });
    if (error) return classifyRpcError(error, status);
    const row = data?.[0];
    return { ok: true, row: row ? { postId: row.post_id, status: row.status, expiresAtMs: ms(row.expires_at), sectionEndsAtMs: ms(row.section_ends_at) } : null };
  } catch (e) {
    return classifyRpcError(e);
  }
}

async function voidRpc(call: () => PromiseLike<PgLike>): Promise<Result> {
  try {
    const { error, status } = await call();
    return error ? bad(error, status) : { ok: true, value: undefined };
  } catch (e) {
    return bad(e);
  }
}
/** Takes the photo back before the deadline (frees the slot). */
export async function removeSubmission(postId: string): Promise<Result> {
  let code = '';
  const res = await voidRpc(async () => {
    const answer = await getSupabase().rpc('remove_submission', { p_post: postId });
    code = answer.error?.message ?? '';
    return answer;
  });
  const message = removalMessage(code);
  return !res.ok && message ? { ok: false, failure: { kind: 'unknown', message } } : res;
}
/** Permanently deletes one of my photos in one circle (any time, including after leaving the circle). */
export const deleteContribution = (postId: string): Promise<Result> => voidRpc(() => getSupabase().rpc('delete_contribution', { p_post: postId }));

export async function listMyContributions(cursor: ContributionCursor | null): Promise<Result<ContributionPage>> {
  try {
    const { data, error, status } = await getSupabase().rpc('list_my_contributions', {
      p_limit: PAGE_SIZE,
      ...(cursor ? { p_before_date: cursor.beforeDate, p_before_committed: cursor.beforeCommitted, p_before_id: cursor.beforeId } : {}),
    });
    if (error) return bad(error, status);
    const rows = data ?? [];
    const items: Contribution[] = [];
    for (const r of rows) {
      const committed = ms(r.committed_at);
      if (committed === null) continue;
      items.push({
        postId: r.post_id, circleId: r.circle_id, circleName: r.circle_name, localDate: r.local_date, slot: r.slot ?? null, section: typeof r.section === 'number' ? r.section : null, caption: r.caption || null,
        capturedAtMs: ms(r.captured_at), committedAtMs: committed, width: r.width, height: r.height, canRemove: r.can_remove, canReplace: r.can_replace,
      });
    }
    const last = rows[rows.length - 1];
    const next = rows.length >= PAGE_SIZE && last ? { beforeDate: last.local_date, beforeCommitted: last.committed_at, beforeId: last.post_id } : null;
    return { ok: true, value: { items, next } };
  } catch (e) {
    return bad(e);
  }
}

type SignedOk = SignedBatch;
export type SignFailure = { retryAfterMs: number; failure: AuthFailure };

/** Signed URLs come ONLY from the sign-images Edge Function (no client Storage read). The response is validated here; URLs are never stored or logged. */
export async function signImages(postIds: string[], variant: Variant): Promise<{ ok: true; value: SignedOk } | ({ ok: false } & SignFailure)> {
  const calm = (message: string, retryAfterMs: number): { ok: false } & SignFailure => ({ ok: false, retryAfterMs, failure: { kind: 'unknown', message } });
  try {
    const { data, error } = await getSupabase().functions.invoke('sign-images', { body: { post_ids: postIds, variant } });
    if (error) {
      const ctx: unknown = typeof error === 'object' && error !== null ? Reflect.get(error, 'context') : undefined;
      const status: unknown = typeof ctx === 'object' && ctx !== null ? Reflect.get(ctx, 'status') : undefined;
      if (status === 429) return calm('Photos are loading slowly right now. Please try again in a minute.', 60_000);
      if (status === 401) return { ok: false, retryAfterMs: 60_000, failure: mapAuthError({ code: 'session_expired' }) };
      if (status === 403) return calm("You can't view that photo.", 5 * 60_000);
      if (status === 413 || status === 400) return calm("We couldn't load those photos.", 60_000);
      return calm("We couldn't load your photos. Please try again.", 30_000);
    }
    const env = getEnv();
    const parsed = parseSigned(data, env.ok ? httpsHostOf(env.url) : null);
    return parsed ? { ok: true, value: parsed } : calm("We couldn't load your photos. Please try again.", 30_000);
  } catch {
    return calm("You're offline, or Ourviyo can't be reached. Check your connection and try again.", 15_000);
  }
}
