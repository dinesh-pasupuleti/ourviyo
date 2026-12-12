/**
 * Bounded preloading (requirement 9, P5-D14). Thumbnails for the whole story are signed at open (at most ceil(120 / 50) = 3
 * signing calls); display images are signed in batches of up to 50 just ahead of playback and DOWNLOADED only for the current
 * step and the next two scene steps, so leaving early costs little egress and decoded memory stays bounded. Signing goes
 * through the existing signed-URL cache (de-duplicated in-flight requests, 300 s URLs refreshed 30 s early, always through the
 * server's current authorization). Pure: unit-tested.
 */
import type { Timeline } from './timeline.ts';

export const SIGN_BATCH = 50;
export const LOAD_AHEAD_SCENES = 2;
/** Images kept decoded behind the current step (release older ones). */
export const KEEP_BEHIND_SCENES = 1;

export type PreloadPlan = {
  /** display ids to make sure are signed now (current and upcoming, at most one batch). */
  sign: string[];
  /** display ids to download and decode now (current step plus the next LOAD_AHEAD_SCENES scene steps). */
  load: string[];
  /** display ids more than KEEP_BEHIND_SCENES scene steps behind. ADVISORY: expo-image can only clear its whole memory cache, so decoded images are released by the platform's own LRU; this list is for tests and future use. */
  release: string[];
};

export function planPreload(tl: Timeline, stepIndex: number): PreloadPlan {
  const scenes = tl.steps.map((s, i) => ({ s, i })).filter((x) => x.s.kind === 'scene');
  const posOf = (i: number) => {
    const j = scenes.findIndex((x) => x.i >= i);
    return j < 0 ? scenes.length : j;
  };
  const pos = posOf(Math.max(0, stepIndex));
  const idsOf = (from: number, to: number) => scenes.slice(Math.max(0, from), Math.max(0, to)).flatMap((x) => (x.s.kind === 'scene' ? x.s.scene.posts : []));
  const load = idsOf(pos, pos + 1 + LOAD_AHEAD_SCENES);
  const sign: string[] = [];
  for (const id of idsOf(pos, scenes.length)) {
    if (sign.length >= SIGN_BATCH) break;
    sign.push(id);
  }
  const release = idsOf(0, pos - KEEP_BEHIND_SCENES);
  return { sign, load, release };
}

export const SIGN_AHEAD_LOW_WATER = 25;

/**
 * Which display ids to sign NOW. Signing one call per scene step wastes the 60-calls-per-minute allowance, so the next batch of up
 * to 50 is requested only when something about to load has no fresh URL, or fewer than SIGN_AHEAD_LOW_WATER of the upcoming ids
 * are fresh. Otherwise nothing (the 15 s refresh timer renews expiring URLs).
 */
export function signingNeeded(plan: PreloadPlan, isFresh: (id: string) => boolean): string[] {
  if (plan.load.some((id) => !isFresh(id))) return plan.sign;
  const fresh = plan.sign.filter(isFresh).length;
  return plan.sign.length - fresh > 0 && fresh < SIGN_AHEAD_LOW_WATER ? plan.sign : [];
}

/** Splits ids into signing batches of at most SIGN_BATCH (the backend refuses more than 50 per call). */
export function batches<T>(ids: readonly T[], size = SIGN_BATCH): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < ids.length; i += size) out.push(ids.slice(i, i + size));
  return out;
}

/**
 * Upper bound of signing calls for one viewing: thumbnails once plus display images once per 50, plus one refresh round per
 * started 270 s of playback or pause. Used by the test that proves a 120-photo story, collage and replay stay well inside the
 * 60-calls-per-minute limit.
 */
export function signingCallsBound(photoCount: number, viewingMs: number): number {
  const per = Math.ceil(photoCount / SIGN_BATCH);
  const refreshRounds = Math.floor(viewingMs / 270_000);
  return per * 2 * (1 + refreshRounds);
}
