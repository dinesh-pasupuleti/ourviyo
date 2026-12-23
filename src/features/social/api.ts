import { getSupabase } from '@/lib/supabase';

import type { Result } from '../auth/api';
import { mapAuthError, type AuthFailure } from '../auth/errors.ts';
import type { ReportReason } from '../safety/reasons.ts';
import { parseLocation, parseComment, parseComments, parseReactors, parseReplies, parseReply, parseThreads, parseRewindRows, parseSocialRows, parseStreak, type Comment, type Location, type PhotoSocial, type Reactor, type ReactionKey, type Reply, type RewindRow, type Streak, type Thread } from './model.ts';

/**
 * Only this file talks to Supabase for reactions, comments, streaks and rewinds. The database derives the actor from the session and enforces
 * reveal, membership and blocking; every answer is validated by model.ts. Nothing here logs.
 */

function failure(e: unknown): AuthFailure {
  const message = typeof e === 'object' && e !== null && 'message' in e ? String((e as { message: unknown }).message) : '';
  if (message === 'not_available') return { kind: 'unknown', message: "That isn't available any more." };
  if (message === 'comment_not_allowed') return { kind: 'unknown', message: "That comment can't be posted. Please keep it kind." };
  if (message === 'limit_reached') return { kind: 'unknown', message: "You're going a little fast. Please try again in a few minutes." };
  if (message === 'invalid_request') return { kind: 'unknown', message: "That doesn't look right. Please check it and try again." };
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

export async function fetchPhotoSocial(postIds: readonly string[]): Promise<Result<Map<string, PhotoSocial>>> {
  if (postIds.length === 0) return { ok: true, value: new Map() };
  const r = await call(getSupabase().rpc('get_photo_social', { p_posts: [...postIds].slice(0, 200) }));
  return r.ok ? { ok: true, value: parseSocialRows(r.value) } : r;
}
export async function setReaction(postId: string, reaction: ReactionKey | null): Promise<Result> {
  return done(await call(getSupabase().rpc('set_photo_reaction', { p_post: postId, p_reaction: reaction ?? undefined })));
}
export async function fetchReactors(postId: string): Promise<Result<Reactor[]>> {
  const r = await call(getSupabase().rpc('list_photo_reactions', { p_post: postId }));
  return r.ok ? { ok: true, value: parseReactors(r.value) } : r;
}
export const COMMENT_PAGE = 30;
export async function fetchComments(postId: string, beforeIso: string | null): Promise<Result<Comment[]>> {
  const r = await call(getSupabase().rpc('list_photo_comments', { p_post: postId, p_before: beforeIso ?? undefined, p_limit: COMMENT_PAGE }));
  return r.ok ? { ok: true, value: parseComments(r.value) } : r;
}
export const REPLY_PAGE = 20;
export async function fetchThreads(postId: string, beforeIso: string | null): Promise<Result<Thread[]>> {
  const r = await call(getSupabase().rpc('list_photo_threads', { p_post: postId, p_before: beforeIso ?? undefined, p_limit: COMMENT_PAGE }));
  return r.ok ? { ok: true, value: parseThreads(r.value) } : r;
}
/** Where one comment or reply sits (access-checked by the server; any reason it cannot be shown is the same failure). */
export async function locateComment(commentId: string): Promise<Result<Location>> {
  const r = await call(getSupabase().rpc('locate_comment', { p_comment: commentId }));
  if (!r.ok) return r;
  const loc = parseLocation(r.value);
  return loc ? { ok: true, value: loc } : { ok: false, failure: { kind: 'unknown', message: "That isn't available any more." } };
}
export async function fetchReplies(rootId: string, afterIso: string | null): Promise<Result<Reply[]>> {
  const r = await call(getSupabase().rpc('list_comment_replies', { p_root: rootId, p_after: afterIso ?? undefined, p_limit: REPLY_PAGE }));
  return r.ok ? { ok: true, value: parseReplies(r.value) } : r;
}
/** `replyToId` is the comment or reply being answered; the server keeps the reply inside that comment's thread. */
export async function postReply(replyToId: string, body: string): Promise<Result<Reply>> {
  const r = await call(getSupabase().rpc('add_photo_reply', { p_reply_to: replyToId, p_body: body }));
  if (!r.ok) return r;
  const c = parseReply(r.value);
  return c ? { ok: true, value: c } : { ok: false, failure: { kind: 'unknown', message: "We couldn't post that just now. Please try again." } };
}
export async function postComment(postId: string, body: string): Promise<Result<Comment>> {
  const r = await call(getSupabase().rpc('add_photo_comment', { p_post: postId, p_body: body }));
  if (!r.ok) return r;
  const c = parseComment(r.value);
  return c ? { ok: true, value: c } : { ok: false, failure: { kind: 'unknown', message: "We couldn't post that just now. Please try again." } };
}
export async function removeComment(commentId: string): Promise<Result> {
  return done(await call(getSupabase().rpc('delete_photo_comment', { p_comment: commentId })));
}
export async function reportComment(commentId: string, reason: ReportReason): Promise<Result> {
  return done(await call(getSupabase().rpc('report_comment', { p_comment: commentId, p_reason: reason })));
}
export async function fetchStreak(circleId: string): Promise<Result<Streak | null>> {
  const r = await call(getSupabase().rpc('get_circle_streak', { p_circle: circleId }));
  return r.ok ? { ok: true, value: parseStreak(r.value) } : r;
}
export async function fetchRewinds(circleId: string | null): Promise<Result<RewindRow[]>> {
  const r = await call(getSupabase().rpc('list_week_rewinds', { p_circle: circleId ?? undefined, p_limit: 12 }));
  return r.ok ? { ok: true, value: parseRewindRows(r.value) } : r;
}
