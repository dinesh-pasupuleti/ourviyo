// Web: the same runner, reported to the updater for as long as it has anything unfinished, including a send that was left and
// is still confirming in the background, and the gaps between its calls.
import { trackPhotoWork } from '../web/photo-work.ts';
import { isInFlight } from './submission-machine.ts';
import { createRunner as createBase } from '../photos/submission-runner.ts';

export { DEFAULT_DRAIN_MS } from '../photos/submission-runner.ts';
export type { CaptureParams, Runner, RunnerApi, RunnerDeps } from '../photos/submission-runner.ts';

export const createRunner: typeof createBase = (...args) => {
  const runner = createBase(...args);
  trackPhotoWork(() => runner.inFlight() > 0 || isInFlight(runner.state()));
  return runner;
};
