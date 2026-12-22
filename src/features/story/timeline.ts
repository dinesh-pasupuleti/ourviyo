/**
 * The story timeline: a flat list of steps (chapter introductions and scenes) with start times, built from a validated manifest.
 * The player keeps ONE elapsed-time clock (a Reanimated shared value) and asks this module which step is current, where to go
 * on previous / next, and how far each chapter's progress segment is. Pure: unit-tested with node:test.
 */
import type { ChapterKey, Manifest, Scene } from './manifest.ts';

export type Step =
  | { kind: 'title'; chapter: ChapterKey; chapterIndex: number; startMs: number; ms: number }
  | { kind: 'scene'; chapter: ChapterKey; chapterIndex: number; sceneIndex: number; startMs: number; ms: number; scene: Scene; overlayTitle: boolean };

export type Timeline = { steps: Step[]; totalMs: number; chapters: { key: ChapterKey; startMs: number; endMs: number }[] };

/**
 * Time to read a caption: a short lead-in plus about 18 characters a second, never more than 8 s. The caption appears with the photo (after
 * its entrance), so the scene must last at least that long.
 */
export function captionReadMs(caption: string | null): number {
  if (!caption) return 0;
  return Math.min(8000, 1600 + 55 * caption.length);
}

/**
 * `dwell(scene)` (optional, client side only) is the least time a scene needs on this device, for example to read its captions. A scene is
 * lengthened to it and never shortened, so the server's duration stays the minimum. Without it the timeline totals the manifest duration.
 */
export function buildTimeline(m: Manifest, dwell?: (scene: Scene) => number): Timeline {
  const steps: Step[] = [];
  const chapters: Timeline['chapters'] = [];
  let t = 0;
  m.chapters.forEach((c, ci) => {
    const start = t;
    if (c.titleMs > 0) {
      steps.push({ kind: 'title', chapter: c.key, chapterIndex: ci, startMs: t, ms: c.titleMs });
      t += c.titleMs;
    }
    c.scenes.forEach((planned, si) => {
      const ms = Math.max(planned.ms, dwell ? dwell(planned) : 0);
      const scene = ms === planned.ms ? planned : { ...planned, ms };
      // stories of 1-4 photos have no introduction card: the chapter name rides over the chapter's first scene
      steps.push({ kind: 'scene', chapter: c.key, chapterIndex: ci, sceneIndex: si, startMs: t, ms, scene, overlayTitle: c.titleMs === 0 && si === 0 });
      t += ms;
    });
    chapters.push({ key: c.key, startMs: start, endMs: t });
  });
  return { steps, totalMs: t, chapters };
}

/** The least a scene needs so the longest caption among its photos can be read once the photos have come in; 0 when none has a caption. */
export function sceneDwellMs(captions: readonly (string | null)[]): number {
  const read = Math.max(0, ...captions.map(captionReadMs));
  if (read === 0) return 0;
  return read + (captions.length > 1 ? 900 : 300);
}

/** Index of the step playing at elapsed time `ms` (clamped to the story). */
export function stepIndexAt(tl: Timeline, ms: number): number {
  if (tl.steps.length === 0) return -1;
  if (ms <= 0) return 0;
  if (ms >= tl.totalMs) return tl.steps.length - 1;
  let lo = 0;
  let hi = tl.steps.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (tl.steps[mid].startMs <= ms) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** Where "next" goes: the start of the following step, or the end of the story (the end card). */
export function nextStart(tl: Timeline, ms: number): number {
  const i = stepIndexAt(tl, ms);
  return i < 0 || i + 1 >= tl.steps.length ? tl.totalMs : tl.steps[i + 1].startMs;
}

/**
 * Where "previous" goes: back to the start of the current step when more than a moment has played (like a music player),
 * otherwise to the start of the previous step. At the end card it returns to the last step.
 */
export function previousStart(tl: Timeline, ms: number, graceMs = 800): number {
  if (tl.steps.length === 0) return 0;
  if (ms >= tl.totalMs) return tl.steps[tl.steps.length - 1].startMs;
  const i = stepIndexAt(tl, ms);
  const cur = tl.steps[i];
  if (ms - cur.startMs > graceMs || i === 0) return cur.startMs;
  return tl.steps[i - 1].startMs;
}

/** Fill (0..1) of each chapter's progress segment at elapsed time `ms`. */
export function chapterProgress(tl: Timeline, ms: number): number[] {
  return tl.chapters.map((c) => (ms <= c.startMs ? 0 : ms >= c.endMs ? 1 : (ms - c.startMs) / Math.max(1, c.endMs - c.startMs)));
}

/** Offset into a step at which it is fully visible and at rest (manual stepping, paused, first frame in manual mode). */
export function restOffset(step: Step): number {
  return Math.min(900, step.ms - 1);
}

/**
 * Where "previous" goes. When the clock is parked at rest on a step (manual stepping or paused) the elapsed time is always past the
 * grace period, so the previous step is chosen from the step INDEX; while playing it is chosen from the clock (restart the current
 * step when more than a moment has played, else go back one).
 */
export function previousTarget(tl: Timeline, index: number, resting: boolean, elapsedMs: number, ended: boolean): number {
  if (tl.steps.length === 0) return 0;
  if (ended) return tl.steps[tl.steps.length - 1].startMs;
  if (resting) return tl.steps[Math.max(0, index - 1)].startMs;
  return previousStart(tl, elapsedMs);
}

/** Screen-reader summary of a step ("Morning: photos by Asha and Ben"). */
export function stepSummary(step: Step, nameOf: (postId: string) => string, chapterLabel: (c: ChapterKey) => string): string {
  if (step.kind === 'title') return chapterLabel(step.chapter);
  const names = [...new Set(step.scene.posts.map(nameOf))];
  const who = names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  const noun = step.scene.posts.length === 1 ? 'Photo' : `${step.scene.posts.length} photos`;
  return `${chapterLabel(step.chapter)}: ${noun} by ${who}`;
}

/** Same step index after a manifest revision, when possible: the first step containing the photo that was on screen. */
export function resumeIndex(tl: Timeline, postIdOnScreen: string | null): number {
  if (!postIdOnScreen) return 0;
  const i = tl.steps.findIndex((s) => s.kind === 'scene' && s.scene.posts.includes(postIdOnScreen));
  return i < 0 ? 0 : i;
}
