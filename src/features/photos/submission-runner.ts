import type { ProcessedPhoto } from './processing.ts';
import {
  canReleaseFiles, createSubmission, reduce,
  type BeginResult, type CommitResult, type Destination, type Effect, type Event, type StateResult, type SubmissionState, type UploadResult, type VariantName,
} from './submission-machine.ts';

/**
 * Executes the submission state machine's effects: independent per circle, at most `concurrency` calls at once. It never
 * invents a result: every outcome goes back through the reducer, so success is reported only after the server confirms the
 * commit, and an ambiguous begin or commit is reconciled with get_submission_state before anything is retried.
 *
 * Backgrounding: no timers are relied on. `pause()` stops STARTING new calls (calls already in flight finish or fail, and a
 * failure is just another event); `resume()` continues the queue when the app is active again.
 */
export type CaptureParams = { source: 'camera' | 'library'; local?: string; offsetMinutes?: number };

export type RunnerApi = {
  begin(args: { circleId: string; requestId: string; replacePostId: string | null; capture: CaptureParams }): Promise<BeginResult>;
  upload(path: string, bytes: Uint8Array): Promise<UploadResult>;
  commit(args: { postId: string; width: number; height: number; caption: string | null }): Promise<CommitResult>;
  getState(requestId: string): Promise<StateResult>;
};
export type RunnerDeps = {
  api: RunnerApi;
  newId(): string;
  now(): number;
  /** Called after every state change. */
  onChange(state: SubmissionState): void;
  concurrency?: number;
  /** Schedules a one-off callback; returns its canceller. Defaults to setTimeout. Only bounds the background drain after leaving. */
  setTimer?: (fn: () => void, ms: number) => () => void;
  /** How long a circle whose commit or reconcile call is in flight may keep finishing in the background after cancel. */
  drainMs?: number;
};
export const DEFAULT_DRAIN_MS = 20_000;

export type Runner = {
  start(circleIds?: readonly string[]): void;
  retry(circleId: string): void;
  chooseReplace(circleId: string, replacePostId: string): void;
  /** Stops one circle (no further calls for it; results already in flight are ignored). */
  abandon(circleId: string): void;
  /**
   * Leaving the send. Circles with no call in flight are abandoned. A circle whose commit or reconcile call IS in flight is
   * never discarded: with 'drain' (default) it keeps finishing in the background, bounded by `drainMs`, and then says it
   * may still have been sent; with 'now' (sign-out) it is marked unconfirmed at once. Files are released when nothing is left.
   */
  cancel(mode?: 'drain' | 'now'): void;
  pause(): void;
  resume(): void;
  state(): SubmissionState;
  inFlight(): number;
};

export function createRunner(photo: ProcessedPhoto, capture: CaptureParams, destinations: readonly Destination[], caption: string | null, deps: RunnerDeps): Runner {
  const limit = Math.max(1, deps.concurrency ?? 2);
  let state = createSubmission(destinations, caption);
  let held: ProcessedPhoto | null = photo;
  let paused = false;
  let cancelled = false;
  let active = 0;
  const queue: Effect[] = [];
  const running = new Map<string, Effect['type']>(); // circle -> the call currently in flight
  const draining = new Set<string>();
  let stopTimer: (() => void) | null = null;
  const schedule = deps.setTimer ?? ((fn: () => void, ms: number) => { const t = setTimeout(fn, ms); return () => clearTimeout(t); });

  const release = () => {
    if (held && canReleaseFiles(state)) {
      held.dispose(); // deletes the temp files and drops our reference to the processed bytes
      held = null;
    }
  };

  function finishDrain(): void {
    for (const id of [...draining]) {
      draining.delete(id);
      const s = reduce(state, { type: 'give_up', circleId: id });
      state = s.state;
    }
    stopTimer?.();
    stopTimer = null;
    queue.length = 0;
    if (held) {
      held.dispose();
      held = null;
    }
    deps.onChange(state);
  }

  function apply(event: Event): void {
    if (cancelled) {
      // After leaving, only the outcome of a call that was already in flight is still accepted.
      if (!draining.has(event.circleId) || (event.type !== 'commit_result' && event.type !== 'state_result')) return;
    }
    const step = reduce(state, event);
    if (step.state !== state) {
      state = step.state;
      if (cancelled) {
        const c = state.circles[event.circleId];
        if (c.phase === 'done' || c.phase === 'failed') draining.delete(event.circleId);
      }
      deps.onChange(state);
    }
    if (cancelled) {
      // While draining, finish confirming (reconcile, or resume a pending commit) but never start new work.
      for (const e of step.effects) {
        if (draining.has(e.circleId) && (e.type === 'reconcile' || e.type === 'commit')) queue.push(e);
        else if (draining.has(e.circleId)) {
          draining.delete(e.circleId);
          state = reduce(state, { type: 'abandon', circleId: e.circleId }).state;
          deps.onChange(state);
        }
      }
      if (draining.size === 0) finishDrain();
    } else {
      queue.push(...step.effects);
      release();
    }
    pump();
  }

  function pump(): void {
    while (!paused && (!cancelled || draining.size > 0) && active < limit && queue.length > 0) {
      const effect = queue.shift();
      if (!effect) break;
      const c = state.circles[effect.circleId];
      if (!c || c.requestId !== effect.requestId) continue; // superseded or abandoned before it started
      active++;
      running.set(effect.circleId, effect.type);
      void execute(effect).then(
        (event) => {
          active--;
          running.delete(effect.circleId);
          apply(event);
        },
        () => {
          active--;
          running.delete(effect.circleId);
          // execute() never rejects by design; if it does, treat the outcome as unknown rather than guess
          apply(unknownEvent(effect));
        },
      );
    }
  }

  function unknownEvent(e: Effect): Event {
    const ambiguous = { ok: false as const, kind: 'ambiguous' as const };
    switch (e.type) {
      case 'begin': return { type: 'begin_result', circleId: e.circleId, requestId: e.requestId, result: ambiguous };
      case 'commit': return { type: 'commit_result', circleId: e.circleId, requestId: e.requestId, result: ambiguous };
      case 'reconcile': return { type: 'state_result', circleId: e.circleId, requestId: e.requestId, result: ambiguous, nowMs: deps.now(), freshRequestId: deps.newId() };
      case 'upload': return { type: 'upload_result', circleId: e.circleId, requestId: e.requestId, variant: e.variant, result: { kind: 'network' } };
    }
  }

  async function execute(e: Effect): Promise<Event> {
    switch (e.type) {
      case 'begin': {
        // A NEW request (restart or replacement) after the chosen section ended would silently move the photo into a later
        // moment, so it is refused here. Repeating the ORIGINAL request is always allowed (the server answers idempotently).
        const chosen = destinations.find((d) => d.circleId === e.circleId);
        if (chosen?.sectionEndsAtMs != null && e.requestId !== chosen.requestId && deps.now() >= chosen.sectionEndsAtMs) {
          return { type: 'begin_result', circleId: e.circleId, requestId: e.requestId, result: { ok: false, kind: 'server', code: 'section_closed' } };
        }
        return { type: 'begin_result', circleId: e.circleId, requestId: e.requestId, result: await deps.api.begin({ circleId: e.circleId, requestId: e.requestId, replacePostId: e.replacePostId, capture }) };
      }
      case 'upload': {
        const bytes = held ? variantBytes(held, e.variant) : null;
        if (!bytes) return { type: 'files_released', circleId: e.circleId }; // released: final 'start over', never a retryable network error
        return { type: 'upload_result', circleId: e.circleId, requestId: e.requestId, variant: e.variant, result: await deps.api.upload(e.path, bytes) };
      }
      case 'commit': {
        const dims = held?.display;
        if (!dims) return { type: 'files_released', circleId: e.circleId };
        return { type: 'commit_result', circleId: e.circleId, requestId: e.requestId, result: await deps.api.commit({ postId: e.postId, width: dims.width, height: dims.height, caption: e.caption }) };
      }
      case 'reconcile':
        return { type: 'state_result', circleId: e.circleId, requestId: e.requestId, nowMs: deps.now(), freshRequestId: deps.newId(), result: await deps.api.getState(e.requestId) };
    }
  }

  return {
    start(ids) {
      for (const id of ids ?? state.order) apply({ type: 'send', circleId: id });
    },
    retry: (circleId) => apply(held ? { type: 'retry', circleId, freshRequestId: deps.newId() } : { type: 'files_released', circleId }),
    chooseReplace: (circleId, replacePostId) => apply(held ? { type: 'choose_replace', circleId, replacePostId, freshRequestId: deps.newId() } : { type: 'files_released', circleId }),
    abandon: (circleId) => apply({ type: 'abandon', circleId }),
    cancel(mode = 'drain') {
      if (cancelled) return;
      cancelled = true;
      const requeue: Effect[] = [];
      for (const id of state.order) {
        const phase = state.circles[id].phase;
        if (phase === 'done') continue;
        // A commit that was sent, or any reconciliation, has an outcome we do not know yet: never discard it.
        const outcomeUnknown = phase === 'reconciling' || (phase === 'committing' && running.get(id) === 'commit');
        if (outcomeUnknown) {
          if (mode === 'drain') {
            draining.add(id);
            if (!running.has(id)) requeue.push({ type: 'reconcile', circleId: id, requestId: state.circles[id].requestId });
          } else state = reduce(state, { type: 'give_up', circleId: id }).state;
        } else {
          state = reduce(state, { type: 'abandon', circleId: id }).state;
        }
      }
      queue.length = 0;
      queue.push(...requeue);
      deps.onChange(state);
      if (draining.size === 0) {
        finishDrain();
        return;
      }
      stopTimer = schedule(finishDrain, deps.drainMs ?? DEFAULT_DRAIN_MS);
      pump();
    },
    pause() {
      paused = true;
    },
    resume() {
      paused = false;
      pump();
    },
    state: () => state,
    inFlight: () => active,
  };
}

const variantBytes = (p: ProcessedPhoto, v: VariantName): Uint8Array => (v === 'display' ? p.display.bytes : p.thumb.bytes);
