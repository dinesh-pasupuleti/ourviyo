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
};

export type Runner = {
  start(circleIds?: readonly string[]): void;
  retry(circleId: string): void;
  chooseReplace(circleId: string, replacePostId: string): void;
  /** Stops one circle (no further calls for it; results already in flight are ignored). */
  abandon(circleId: string): void;
  /** Abandons everything unfinished, drops queued work and releases the photo and its temp files. */
  cancel(): void;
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

  const release = () => {
    if (held && canReleaseFiles(state)) {
      held.dispose(); // deletes the temp files and drops our reference to the processed bytes
      held = null;
    }
  };

  function apply(event: Event): void {
    if (cancelled && event.type !== 'abandon') return;
    const step = reduce(state, event);
    if (step.state !== state) {
      state = step.state;
      deps.onChange(state);
    }
    queue.push(...step.effects);
    release();
    pump();
  }

  function pump(): void {
    while (!paused && !cancelled && active < limit && queue.length > 0) {
      const effect = queue.shift();
      if (!effect) break;
      const c = state.circles[effect.circleId];
      if (!c || c.requestId !== effect.requestId) continue; // superseded or abandoned before it started
      active++;
      void execute(effect).then(
        (event) => {
          active--;
          apply(event);
        },
        () => {
          active--;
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
      case 'begin':
        return { type: 'begin_result', circleId: e.circleId, requestId: e.requestId, result: await deps.api.begin({ circleId: e.circleId, requestId: e.requestId, replacePostId: e.replacePostId, capture }) };
      case 'upload': {
        const bytes = held ? variantBytes(held, e.variant) : null;
        if (!bytes) return unknownEvent(e); // files were released: cannot happen while a retry is possible
        return { type: 'upload_result', circleId: e.circleId, requestId: e.requestId, variant: e.variant, result: await deps.api.upload(e.path, bytes) };
      }
      case 'commit': {
        const dims = held?.display;
        if (!dims) return unknownEvent(e);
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
    retry: (circleId) => apply({ type: 'retry', circleId, freshRequestId: deps.newId() }),
    chooseReplace: (circleId, replacePostId) => apply({ type: 'choose_replace', circleId, replacePostId, freshRequestId: deps.newId() }),
    abandon: (circleId) => apply({ type: 'abandon', circleId }),
    cancel() {
      if (cancelled) return;
      for (const id of state.order) {
        if (state.circles[id].phase !== 'done') {
          const s = reduce(state, { type: 'abandon', circleId: id });
          state = s.state;
        }
      }
      cancelled = true;
      queue.length = 0;
      if (held) {
        held.dispose();
        held = null;
      }
      deps.onChange(state);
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
