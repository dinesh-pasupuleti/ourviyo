import { infoForCode, type FailureKind, type Resume, type Stage } from './submission-errors.ts';

/**
 * Pure per-circle state machine for sending ONE processed photo to N selected circles independently. States, events and
 * effects are plain data: the api layer (round 2) executes effects and feeds results back as events. Nothing here talks to
 * the network, the clock or an id generator (fresh ids and the advisory clock arrive inside events).
 *
 * Phases: idle -> begun (begin_submission in flight) -> uploading_display -> uploading_thumb -> committing -> done, or
 * failed(reason, retryable) and reconciling (an ambiguous begin or commit is being checked with get_submission_state).
 *
 * Rules:
 *  - one NEW request_id per destination circle; a retry reuses it; a fresh id is used only when the server says the old
 *    request is dead (expired, deleted, none, conflict) and, for an ambiguous response, only after reconciliation;
 *  - duplicate taps and stale or duplicate responses are ignored (every response carries its request id and phase);
 *  - uploads never use upsert: 'exists' (409) counts as success; a partial upload resumes only the missing variant;
 *  - `done` is reached only from a server confirmation (commit ready, begin/state reporting ready);
 *  - only the selected circles exist in the state, so nothing is ever shared to an unselected circle;
 *  - the device clock is advisory only (used to avoid a futile resume); the server decides at commit time.
 */
export type Phase = 'idle' | 'begun' | 'uploading_display' | 'uploading_thumb' | 'committing' | 'reconciling' | 'done' | 'failed';
export type VariantName = 'display' | 'thumb';

export type Destination = {
  circleId: string;
  circleName: string;
  requestId: string;
  replacePostId: string | null;
  canReplace: boolean;
  /**
   * Strict sections: the section and story date the user chose, captured at selection time and sent unchanged on EVERY begin
   * (original, retry, restart, replacement). The server rejects (section_changed) if they no longer match, so a send can
   * never move into another moment without a new choice. Null for legacy whole-day circles.
   */
  expected?: Expectation | null;
};
export type Expectation = { section: number; date: string };
export type PostRef = { postId: string; status: string; displayPath: string; thumbPath: string; expiresAtMs: number | null };

export type Failure = {
  code: string;
  kind: FailureKind;
  message: string;
  retryable: boolean;
  restart: boolean;
  offerCamera: boolean;
  /** Capacity is full and the server allows replacing one of the user's photos in this circle. */
  offerReplace: boolean;
  resume: Resume;
  resetUploads: boolean;
};

export type CircleSubmission = {
  /** A begin whose outcome was unknown has been repeated once with the SAME request id (see state_result). */
  rebegun?: boolean;
  /** Automatic resumes after a checked-and-still-pending request; bounded so an endless 5xx can never loop (review M1). Reset by a user retry. */
  resumes?: number;
  /** Automatic restarts under a NEW request id after a dead (expired) one; bounded (review A5). Reset by a user retry. */
  fresh?: number;
  circleId: string;
  circleName: string;
  canReplace: boolean;
  replacePostId: string | null;
  expected: Expectation | null;
  phase: Phase;
  requestId: string;
  post: PostRef | null;
  uploaded: { display: boolean; thumb: boolean };
  failure: Failure | null;
  reconcile: { from: 'begin' | 'commit'; attempts: number } | null;
};

export type SubmissionState = {
  caption: string | null;
  order: readonly string[];
  circles: Readonly<Record<string, CircleSubmission>>;
};

/** Results the api layer reports. `ambiguous` = timeout, network error or unknown response: the outcome is not known. */
export type ApiFailure = { ok: false; kind: 'server'; code: string } | { ok: false; kind: 'ambiguous' };
export type BeginResult = { ok: true; post: PostRef } | ApiFailure;
export type UploadResult = { kind: 'uploaded' } | { kind: 'exists' } | { kind: 'denied' } | { kind: 'network' } | { kind: 'rejected' };
export type CommitResult = { ok: true; status: string } | ApiFailure;
export type StateRow = { postId: string; status: string; expiresAtMs: number | null; /** When the post's section ends (strict windows), null otherwise. */ sectionEndsAtMs?: number | null };
export type StateResult = { ok: true; row: StateRow | null } | ApiFailure;

export type Event =
  | { type: 'send'; circleId: string }
  | { type: 'begin_result'; circleId: string; requestId: string; result: BeginResult }
  | { type: 'upload_result'; circleId: string; requestId: string; variant: VariantName; result: UploadResult }
  | { type: 'commit_result'; circleId: string; requestId: string; result: CommitResult }
  | { type: 'state_result'; circleId: string; requestId: string; result: StateResult; nowMs: number; freshRequestId: string }
  | { type: 'retry'; circleId: string; freshRequestId: string }
  | { type: 'choose_replace'; circleId: string; replacePostId: string; freshRequestId: string }
  | { type: 'abandon'; circleId: string }
  /** Leaving while a call's outcome is unknown: final, and never claims the photo was not sent. */
  | { type: 'give_up'; circleId: string }
  /** The processed photo was already released from memory, so nothing can be uploaded for this circle any more. */
  | { type: 'files_released'; circleId: string };

export type Effect =
  | { type: 'begin'; circleId: string; requestId: string; replacePostId: string | null; expected: Expectation | null }
  | { type: 'upload'; circleId: string; requestId: string; variant: VariantName; path: string }
  | { type: 'commit'; circleId: string; requestId: string; postId: string; caption: string | null }
  | { type: 'reconcile'; circleId: string; requestId: string };

export type Step = { state: SubmissionState; effects: Effect[] };

export const MAX_RECONCILE_ATTEMPTS = 3;
export const MAX_RESUMES = 3;
export const MAX_FRESH = 2;

export function createSubmission(destinations: readonly Destination[], caption: string | null): SubmissionState {
  const circles: Record<string, CircleSubmission> = {};
  const ids = new Set<string>();
  for (const d of destinations) {
    if (circles[d.circleId]) continue; // a circle is selected at most once
    if (ids.has(d.requestId)) throw new Error('each destination circle needs its own request id');
    ids.add(d.requestId);
    circles[d.circleId] = {
      circleId: d.circleId,
      circleName: d.circleName,
      canReplace: d.canReplace,
      replacePostId: d.replacePostId,
      expected: d.expected ?? null,
      phase: 'idle',
      requestId: d.requestId,
      post: null,
      uploaded: { display: false, thumb: false },
      failure: null,
      reconcile: null,
    };
  }
  return { caption, order: Object.keys(circles), circles };
}

function makeFailure(code: string, stage: Stage, c: CircleSubmission): Failure {
  const info = infoForCode(code);
  return {
    code,
    kind: info.kind,
    message: info.message,
    retryable: info.retryable,
    restart: info.restart ?? false,
    offerCamera: info.offerCamera ?? false,
    // strict sections: the section is already used; legacy windows: the daily limit. Replace only when the server allows it.
    offerReplace: (code === 'section_already_used' || code === 'daily_limit_reached') && c.canReplace && c.replacePostId === null,
    resume: info.resume ?? stage,
    resetUploads: info.resetUploads ?? false,
  };
}
const local = (kind: FailureKind, message: string, resume: Resume, retryable = true, code: string = kind): Failure => ({
  code, kind, message, retryable, restart: false, offerCamera: false, offerReplace: false, resume, resetUploads: false,
});

const FAILURE_TEXT = {
  network: 'Connection problem. Check your connection and tap retry; your photo is kept while this screen is open.',
  upload_denied: "We couldn't upload this photo. The deadline may have passed or you may have left the circle. Tap retry to find out.",
  upload_rejected: "This photo couldn't be uploaded. Try another one.",
  unknown_outcome: "We couldn't confirm whether this photo was sent. Tap retry to check; it will not be sent twice.",
  abandoned: 'You chose not to send this photo to this circle.',
  may_have_sent: "We couldn't confirm this one before you left. It may still have been sent: check My photos.",
  start_over: 'This photo is no longer kept on your phone, so it cannot be sent from here. Please start again from the beginning.',
  removed: "This photo was removed or deleted, so it wasn't sent again. Add the photo again from the start if you want to send it.",
  bad_response: 'Ourviyo sent back something unexpected. Please try again.',
} as const;

function withCircle(s: SubmissionState, c: CircleSubmission, effects: Effect[]): Step {
  return { state: { ...s, circles: { ...s.circles, [c.circleId]: c } }, effects };
}
const unchanged = (s: SubmissionState): Step => ({ state: s, effects: [] });

const beginEffect = (c: CircleSubmission): Effect => ({ type: 'begin', circleId: c.circleId, requestId: c.requestId, replacePostId: c.replacePostId, expected: c.expected });

/** The next thing to do for a circle whose post is known and pending: upload the first missing variant, else commit. */
function proceed(s: SubmissionState, c: CircleSubmission): Step {
  const post = c.post;
  if (!post) return withCircle(s, { ...c, phase: 'begun', failure: null, reconcile: null }, [beginEffect(c)]);
  if (!c.uploaded.display) {
    return withCircle(s, { ...c, phase: 'uploading_display', failure: null, reconcile: null }, [{ type: 'upload', circleId: c.circleId, requestId: c.requestId, variant: 'display', path: post.displayPath }]);
  }
  if (!c.uploaded.thumb) {
    return withCircle(s, { ...c, phase: 'uploading_thumb', failure: null, reconcile: null }, [{ type: 'upload', circleId: c.circleId, requestId: c.requestId, variant: 'thumb', path: post.thumbPath }]);
  }
  return withCircle(s, { ...c, phase: 'committing', failure: null, reconcile: null }, [{ type: 'commit', circleId: c.circleId, requestId: c.requestId, postId: post.postId, caption: s.caption }]);
}

const done = (s: SubmissionState, c: CircleSubmission): Step =>
  withCircle(s, { ...c, phase: 'done', failure: null, reconcile: null, uploaded: { display: true, thumb: true } }, []);
const failed = (s: SubmissionState, c: CircleSubmission, f: Failure): Step => withCircle(s, { ...c, phase: 'failed', failure: f, reconcile: null }, []);
const startFresh = (s: SubmissionState, c: CircleSubmission, requestId: string, replacePostId: string | null = c.replacePostId): Step => {
  const next: CircleSubmission = { ...c, rebegun: false, requestId, replacePostId, phase: 'begun', post: null, uploaded: { display: false, thumb: false }, failure: null, reconcile: null };
  return withCircle(s, next, [beginEffect(next)]);
};
function reconcileStep(s: SubmissionState, c: CircleSubmission, from: 'begin' | 'commit', attempts: number): Step {
  return withCircle(s, { ...c, phase: 'reconciling', reconcile: { from, attempts }, failure: null }, [{ type: 'reconcile', circleId: c.circleId, requestId: c.requestId }]);
}

export function reduce(s: SubmissionState, e: Event): Step {
  const c = s.circles[e.circleId];
  if (!c) return unchanged(s); // never act for a circle that was not selected

  switch (e.type) {
    case 'send':
      if (c.phase !== 'idle') return unchanged(s); // duplicate tap
      return withCircle(s, { ...c, phase: 'begun' }, [beginEffect(c)]);

    case 'abandon':
      // The user left this circle's send. Final (not retryable); responses still in flight are ignored afterwards.
      if (c.phase === 'done') return unchanged(s);
      return withCircle(s, { ...c, phase: 'failed', reconcile: null, failure: local('abandoned', FAILURE_TEXT.abandoned, 'begin', false) }, []);

    case 'give_up':
      if (c.phase === 'done') return unchanged(s);
      return withCircle(s, { ...c, phase: 'failed', reconcile: null, failure: local('unknown_outcome', FAILURE_TEXT.may_have_sent, 'reconcile', false, 'may_have_sent') }, []);

    case 'files_released':
      if (c.phase === 'done') return unchanged(s);
      return withCircle(s, { ...c, phase: 'failed', reconcile: null, failure: local('start_over', FAILURE_TEXT.start_over, 'begin', false) }, []);

    case 'begin_result': {
      if (e.requestId !== c.requestId || c.phase !== 'begun') return unchanged(s);
      const r = e.result;
      if (!r.ok) {
        if (r.kind === 'ambiguous') return reconcileStep(s, c, 'begin', 0);
        return failed(s, c, makeFailure(r.code, 'begin', c));
      }
      if (r.post.status === 'ready') return done(s, c); // the server already committed this exact request
      if (r.post.status === 'deleted' || r.post.status === 'removed') return failed(s, c, local('removed', FAILURE_TEXT.removed, 'begin', false));
      if (r.post.status !== 'pending') return failed(s, c, makeFailure('pending_expired', 'begin', c));
      return proceed(s, { ...c, post: r.post });
    }

    case 'upload_result': {
      const expected: Phase = e.variant === 'display' ? 'uploading_display' : 'uploading_thumb';
      if (e.requestId !== c.requestId || c.phase !== expected) return unchanged(s);
      switch (e.result.kind) {
        case 'uploaded':
        case 'exists': // 409 on a retry: the object is already there
          return proceed(s, { ...c, uploaded: { ...c.uploaded, [e.variant]: true } });
        case 'denied':
          return failed(s, c, local('upload_denied', FAILURE_TEXT.upload_denied, 'begin'));
        case 'rejected':
          return failed(s, c, local('upload_rejected', FAILURE_TEXT.upload_rejected, 'upload', false));
        case 'network':
          return failed(s, c, local('network', FAILURE_TEXT.network, 'upload'));
      }
      return unchanged(s);
    }

    case 'commit_result': {
      if (e.requestId !== c.requestId || c.phase !== 'committing') return unchanged(s);
      const r = e.result;
      if (!r.ok) {
        if (r.kind === 'ambiguous') return reconcileStep(s, c, 'commit', 0);
        // a resumed commit can find the first one already landed: check before saying anything (review A5)
        if (r.kind === 'server' && r.code === 'not_pending' && (c.resumes ?? 0) > 0) return reconcileStep(s, c, 'commit', 0);
        return failed(s, c, makeFailure(r.code, 'commit', c));
      }
      if (r.status !== 'ready') return failed(s, c, local('server', FAILURE_TEXT.bad_response, 'reconcile'));
      return done(s, c); // the only path to success after uploading: the server confirmed the commit
    }

    case 'state_result': {
      if (e.requestId !== c.requestId || c.phase !== 'reconciling' || !c.reconcile) return unchanged(s);
      const { from, attempts } = c.reconcile;
      const r = e.result;
      if (!r.ok) {
        // after an ambiguous COMMIT a refused status check says nothing about the commit: never "nothing was shared" (review C5)
        if (r.kind === 'server') return failed(s, c, from === 'commit' ? local('unknown_outcome', FAILURE_TEXT.unknown_outcome, 'reconcile') : makeFailure(r.code, 'reconcile', c));
        if (attempts + 1 >= MAX_RECONCILE_ATTEMPTS) return failed(s, c, local('unknown_outcome', FAILURE_TEXT.unknown_outcome, 'reconcile'));
        return reconcileStep(s, c, from, attempts + 1);
      }
      const row = r.row;
      if (row && row.status === 'ready') return done(s, c); // the commit (or begin) did succeed: no duplicate
      // A pending post in a strict section is always resumed: only the server may say that its section has closed. A fresh
      // attempt below carries the same expected section, so the server refuses it if the moment has changed.
      const strictPending = row !== null && row.status === 'pending' && row.sectionEndsAtMs != null;
      const live = strictPending || (row !== null && row.status === 'pending' && (row.expiresAtMs === null || row.expiresAtMs > e.nowMs));
      if (live) {
        // Resume the same request (bounded: a server that keeps answering "unknown" while the row stays pending must not loop).
        if ((c.resumes ?? 0) >= MAX_RESUMES) return failed(s, c, local('unknown_outcome', FAILURE_TEXT.unknown_outcome, 'reconcile'));
        const again: CircleSubmission = { ...c, resumes: (c.resumes ?? 0) + 1 };
        // After an ambiguous begin the paths are unknown, so begin again (idempotent).
        return from === 'begin' ? withCircle(s, { ...again, phase: 'begun', reconcile: null }, [beginEffect(again)]) : proceed(s, again);
      }
      // a post the user removed or deleted is FINAL: never resubmit it under a new request id
      if (row && (row.status === 'deleted' || row.status === 'removed')) return failed(s, c, local('removed', FAILURE_TEXT.removed, 'begin', false));
      // No row after an unknown BEGIN: the request may still be on its way. Repeating it with the SAME id can only create or
      // return that one row, so a late arrival can never leave a second row behind (which would use up one of the section's
      // limited tries and hold the section). Once automatically; after that only when the user taps retry (same id again).
      if (row === null && from === 'begin') {
        if (!c.rebegun) return withCircle(s, { ...c, rebegun: true, phase: 'begun', reconcile: null }, [beginEffect(c)]);
        return failed(s, c, local('network', FAILURE_TEXT.network, 'begin'));
      }
      // expired (or the committed post no longer exists): the old request is dead, only now a fresh attempt with a NEW id
      if ((c.fresh ?? 0) >= MAX_FRESH) return failed(s, c, local('unknown_outcome', FAILURE_TEXT.unknown_outcome, 'reconcile'));
      return startFresh(s, { ...c, fresh: (c.fresh ?? 0) + 1 }, e.freshRequestId);
    }

    case 'retry': {
      const f = c.failure;
      if (c.phase !== 'failed' || !f || !f.retryable) return unchanged(s);
      if (f.restart) return startFresh(s, { ...c, fresh: 0 }, e.freshRequestId);
      const r0: CircleSubmission = { ...c, resumes: 0, rebegun: false };   // a user retry starts a fresh, bounded series (reviews M1, L8)
      if (f.resume === 'begin') return withCircle(s, { ...r0, phase: 'begun', failure: null }, [beginEffect(r0)]);
      if (f.resume === 'reconcile') return reconcileStep(s, r0, r0.post ? 'commit' : 'begin', 0);
      const base = f.resetUploads ? { ...r0, uploaded: { display: false, thumb: false } } : r0;
      return proceed(s, base); // 'upload' and 'commit' both continue from what is still missing
    }

    case 'choose_replace': {
      const f = c.failure;
      if (c.phase !== 'failed' || !f || !f.offerReplace) return unchanged(s);
      return startFresh(s, c, e.freshRequestId, e.replacePostId);
    }
  }
}

export const isSettled = (s: SubmissionState): boolean => s.order.every((id) => s.circles[id].phase === 'done' || s.circles[id].phase === 'failed');
export const isInFlight = (s: SubmissionState): boolean => s.order.some((id) => !['idle', 'done', 'failed'].includes(s.circles[id].phase));
/** Temp files may be deleted once nothing can still be retried or replaced: all done, or the remaining failures are final and offer no replacement. */
export const canReleaseFiles = (s: SubmissionState): boolean =>
  s.order.every((id) => {
    const c = s.circles[id];
    return c.phase === 'done' || (c.phase === 'failed' && !(c.failure?.retryable ?? false) && !(c.failure?.offerReplace ?? false));
  });

export type Summary = {
  outcome: 'in_progress' | 'all_sent' | 'partial' | 'none';
  sent: string[];
  failed: string[];
  /** Circles whose outcome could not be confirmed before the user left (the photo may still have been sent). */
  unconfirmed: string[];
  text: string;
};

function names(list: readonly string[]): string {
  if (list.length <= 1) return list[0] ?? '';
  return `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
}

/** Plain-language result across circles. Never reports success for a circle that is not `done`. */
export function summarize(s: SubmissionState): Summary {
  const phase = (id: string) => s.circles[id];
  const sent = s.order.filter((id) => phase(id).phase === 'done').map((id) => phase(id).circleName);
  // an outcome that could not be confirmed (the user left, or every check was ambiguous) is never reported as "nothing was shared" (review M2)
  const isUnconfirmed = (id: string) => phase(id).phase === 'failed' && (phase(id).failure?.code === 'may_have_sent' || phase(id).failure?.kind === 'unknown_outcome');
  const unconfirmed = s.order.filter(isUnconfirmed).map((id) => phase(id).circleName);
  const bad = s.order.filter((id) => phase(id).phase === 'failed' && !isUnconfirmed(id)).map((id) => phase(id).circleName);
  const extra = unconfirmed.length ? ` We couldn't confirm ${names(unconfirmed)}: it may still have been sent, check My photos.` : '';
  if (!isSettled(s)) return { outcome: 'in_progress', sent, failed: bad, unconfirmed, text: 'Sending your photo...' };
  if (bad.length === 0 && unconfirmed.length === 0) return { outcome: 'all_sent', sent, failed: bad, unconfirmed, text: `Sent to ${names(sent)}.` };
  if (sent.length === 0 && unconfirmed.length === 0) return { outcome: 'none', sent, failed: bad, unconfirmed, text: `Couldn't send to ${names(bad)}. Nothing was shared.` };
  if (sent.length === 0 && bad.length === 0) return { outcome: 'partial', sent, failed: bad, unconfirmed, text: extra.trim() };
  const head = sent.length ? `Sent to ${names(sent)}.` : '';
  const fail = bad.length ? ` Couldn't send to ${names(bad)}.` : '';
  return { outcome: 'partial', sent, failed: bad, unconfirmed, text: `${head}${fail}${extra}`.trim() };
}

/** Short per-circle status line for a progress row. */
export function circleStatusText(c: CircleSubmission): string {
  switch (c.phase) {
    case 'idle': return 'Ready to send';
    case 'begun': return 'Preparing';
    case 'uploading_display':
    case 'uploading_thumb': return 'Uploading';
    case 'committing': return 'Finishing';
    case 'reconciling': return 'Checking';
    case 'done': return 'Sent';
    case 'failed': return c.failure?.message ?? "Couldn't send";
  }
}
