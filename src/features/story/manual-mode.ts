/**
 * Whether the player starts in manual mode (no autoplay; owner decision P5-D6). Decided once, before the first frame, from the
 * platform's answers. Pure and unit-tested: `null` means "wait". If an answer never arrives, the SAFE choice is manual mode.
 */
export type ManualInputs = { screenReader: boolean | null; reduceMotion: boolean | null; reducedSync: boolean; timedOut: boolean };

export function decideManual(i: ManualInputs): boolean | null {
  if (i.reducedSync || i.screenReader === true || i.reduceMotion === true) return true;   // any positive answer decides at once
  if (i.screenReader === false && i.reduceMotion === false) return false;                   // both answered "no"
  return i.timedOut ? true : null;                                                          // still waiting; after the timeout, manual
}
export const MANUAL_WAIT_MS = 1500;
