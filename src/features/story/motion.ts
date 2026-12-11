/**
 * Story motion (docs/STORY_DESIGN.md section 3). Every animated value is a pure function of the ONE story clock, so pause,
 * seek, replay and reduced motion are exact. The `'worklet'` directives let Reanimated run these on the UI thread; under Node
 * they are ordinary functions (unit-tested). Transform and opacity only. Pure: no React Native imports.
 */

export const DISSOLVE_MS = 700;
export const DIP_MS = 280;
export const ENTER_MS = 700;
export const REDUCED_FADE_MS = 120;
export const PUSH_MAX = 0.05;
export const HERO_PUSH = 0.03;
export const DRIFT = 0.015;

export type SingleMove = 0 | 1 | 2 | 3;   // S0 push in, S1 pull back, S2 drift, S3 rise
export type MultiEntry = 0 | 1 | 2 | 3;   // E0 rise, E1 settle, E2 converge, E3 cascade

/** Non-repetition rule (3.4): m_i = (v_i + 2i) mod 4, bumped by one when it equals the previous scene's move. */
export function sceneMoves(variants: readonly number[]): number[] {
  const out: number[] = [];
  variants.forEach((v, i) => {
    let m = (((v + 2 * i) % 4) + 4) % 4;
    if (i > 0 && m === out[i - 1]) m = (m + 1) % 4;
    out.push(m);
  });
  return out;
}

export function clamp01(x: number): number {
  'worklet';
  return x < 0 ? 0 : x > 1 ? 1 : x;
}
/** Easings, matching Easing.out(Easing.cubic) and Easing.inOut(Easing.cubic). */
export function easeOutCubic(t: number): number {
  'worklet';
  const u = 1 - clamp01(t);
  return 1 - u * u * u;
}
export function easeInOutCubic(t: number): number {
  'worklet';
  const x = clamp01(t);
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}
/** Linear progress of `t` through [a, b]. */
export function span(t: number, a: number, b: number): number {
  'worklet';
  return b <= a ? (t >= b ? 1 : 0) : clamp01((t - a) / (b - a));
}

export type Transition = 'dissolve' | 'dip' | 'cut';
/** How scene i enters (3.1): dissolve only between two singles of the same chapter; dip otherwise; cut under reduced motion. */
export function entryTransition(prev: { k: number; chapter: number } | null, cur: { k: number; chapter: number }, reduced: boolean): Transition {
  if (reduced) return 'cut';
  if (prev && prev.chapter === cur.chapter && prev.k === 1 && cur.k === 1) return 'dissolve';
  return 'dip';
}

/** Opacity of a whole scene at local time tau (ms since its start), given its duration and how it enters and leaves. */
export function sceneOpacity(tau: number, ms: number, enter: Transition, leaveByDip: boolean, reduced: boolean): number {
  'worklet';
  if (reduced) return Math.min(span(tau, 0, REDUCED_FADE_MS), 1);
  const lead = enter === 'dissolve' ? DISSOLVE_MS : 0;
  const inOp = enter === 'cut' ? 1 : enter === 'dissolve' ? easeInOutCubic(span(tau, -lead, 0)) : easeOutCubic(span(tau, 0, ENTER_MS));
  const outOp = leaveByDip ? 1 - easeInOutCubic(span(tau, ms - DIP_MS, ms)) : 1;
  return Math.min(inOp, outOp);
}

/** A single photo's camera move over its visible life (3.2): scale and translate as a fraction of the frame. */
export function singleTransform(tau: number, life: number, move: number, reduced: boolean): { scale: number; tx: number; ty: number } {
  'worklet';
  if (reduced) return { scale: 1, tx: 0, ty: 0 };
  const p = span(tau, 0, life);
  switch (move) {
    case 0: return { scale: 1 + PUSH_MAX * p, tx: 0, ty: 0 };
    case 1: return { scale: 1 + PUSH_MAX * (1 - p), tx: 0, ty: 0 };
    case 2: return { scale: 1.04, tx: DRIFT - 2 * DRIFT * p, ty: 0 };
    default: return { scale: 1.04, tx: 0, ty: DRIFT - 2 * DRIFT * p };
  }
}

/** Tile j's entry delay (3.3): 180 ms for 2-3 photos, 90 ms for 4-6, doubled for the cascade. */
export function tileDelay(j: number, k: number, entry: number): number {
  const base = k <= 3 ? 180 : 90;
  return j * base * (entry === 3 ? 2 : 1);
}

/** A tile's entry (3.3): opacity, offset in dp, and the inner image scale; the hero keeps pushing (or settling under E1). */
export function tileStyle(
  tau: number, ms: number, delay: number, entry: number, leftHalf: boolean, isHero: boolean, reduced: boolean, enterOffset: number,
): { opacity: number; tx: number; ty: number; imageScale: number } {
  'worklet';
  if (reduced) return { opacity: span(tau, 0, REDUCED_FADE_MS), tx: 0, ty: 0, imageScale: 1 };
  const e = easeOutCubic(span(tau, delay, delay + ENTER_MS));
  const opacity = e;
  let tx = 0;
  let ty = 0;
  let imageScale = 1;
  if (entry === 0) ty = enterOffset * (1 - e);
  else if (entry === 2) tx = (leftHalf ? -enterOffset : enterOffset) * (1 - e);
  if (entry === 1) imageScale = isHero ? 1.04 - 0.04 * span(tau, delay, ms) : 1.04 - 0.04 * e;
  else if (isHero) imageScale = 1 + HERO_PUSH * span(tau, delay + ENTER_MS, ms);
  return { opacity, tx, ty, imageScale };
}

/** Name chips and captions fade in once their tile has settled (single: tau 280 to 980). */
export function chipOpacity(tau: number, after: number, reduced: boolean): number {
  'worklet';
  return reduced ? 1 : span(tau, after, after + DISSOLVE_MS);
}
