/**
 * Playback themes. Which theme a day gets is a pure function of the circle and the date, so every member sees the same one on every replay.
 * Everything else here is pure maths of the ONE story clock (like motion.ts): pause, seek, replay and reduced motion stay exact. No React.
 */
import { clamp01, easeInOutCubic, easeOutCubic, span } from './motion.ts';

export const THEME_KEYS = ['scrapbook', 'cinema', 'dreamscape', 'retro', 'editorial', 'universe'] as const;
export type ThemeKey = (typeof THEME_KEYS)[number];

/** FNV-1a, 32 bit: the same on every device and JS engine. */
export function hash32(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Whole days since 1970-01-01 for a `YYYY-MM-DD` label (a calendar label, not an instant). */
export function dayNumber(localDate: string): number {
  const [y, m, d] = localDate.split('-').map(Number);
  return Math.floor(Date.UTC(y || 1970, (m || 1) - 1, d || 1) / 86_400_000);
}

function blockOrder(circleId: string, salt: string, block: number): number[] {
  const rnd = mulberry32(hash32(`${circleId}|${salt}|${block}`));
  const a = [0, 1, 2, 3, 4, 5];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

/**
 * Six days make a block in which every theme appears exactly once, in an order seeded by the circle and the block. Between blocks, if the first
 * theme of the new block would repeat the last of the previous one, it swaps with the second. So consecutive days never share a theme.
 */
export function themeFor(circleId: string, localDate: string, salt = ''): ThemeKey {
  const n = dayNumber(localDate);
  const block = Math.floor(n / 6);
  const pos = n - block * 6;
  const order = blockOrder(circleId, salt, block);
  if (pos <= 1) {
    const prevLast = blockOrder(circleId, salt, block - 1)[5]!;
    if (order[0] === prevLast) [order[0], order[1]] = [order[1]!, order[0]!];
  }
  return THEME_KEYS[order[pos]!]!;
}

export type FontKey = 'serif' | 'sans' | 'mono' | 'rounded';
export type ThemeSpec = {
  key: ThemeKey;
  name: string;
  canvas: string;
  /** Photo frame: padding as a share of the smaller side (clamped), bottom padding as a multiple of it. */
  frame: { padRatio: number; bottomRatio: number; bg: string; radius: number; borderWidth: number; borderColor: string; glow: string | null };
  title: { font: FontKey; italic: boolean; upper: boolean; spacing: number; weight: '300' | '400' | '600' };
  /** A light wash over each photo (the retro tint); null for none. */
  tint: string | null;
};

export const THEMES: Record<ThemeKey, ThemeSpec> = {
  scrapbook: { key: 'scrapbook', name: 'Living Scrapbook', canvas: '#2C2118', frame: { padRatio: 0.05, bottomRatio: 3.2, bg: '#F6F0E4', radius: 3, borderWidth: 0, borderColor: 'transparent', glow: null },
    title: { font: 'serif', italic: true, upper: false, spacing: 0, weight: '400' }, tint: null },
  cinema: { key: 'cinema', name: 'Cinema', canvas: '#09090B', frame: { padRatio: 0, bottomRatio: 1, bg: '#000000', radius: 2, borderWidth: 1, borderColor: 'rgba(255,255,255,0.18)', glow: null },
    title: { font: 'serif', italic: false, upper: true, spacing: 7, weight: '300' }, tint: null },
  dreamscape: { key: 'dreamscape', name: 'Dreamscape', canvas: '#14122E', frame: { padRatio: 0, bottomRatio: 1, bg: 'transparent', radius: 22, borderWidth: 1, borderColor: 'rgba(255,255,255,0.22)', glow: '#9C8CFF' },
    title: { font: 'rounded', italic: false, upper: false, spacing: 1, weight: '300' }, tint: null },
  retro: { key: 'retro', name: 'Retro', canvas: '#241C14', frame: { padRatio: 0.04, bottomRatio: 1.15, bg: '#E9DDC4', radius: 2, borderWidth: 1, borderColor: '#B9A579', glow: null },
    title: { font: 'mono', italic: false, upper: true, spacing: 2, weight: '400' }, tint: 'rgba(168,118,48,0.16)' },
  editorial: { key: 'editorial', name: 'Editorial', canvas: '#12100D', frame: { padRatio: 0, bottomRatio: 1, bg: 'transparent', radius: 0, borderWidth: 1, borderColor: 'rgba(240,232,216,0.5)', glow: null },
    title: { font: 'serif', italic: false, upper: false, spacing: -0.5, weight: '600' }, tint: null },
  universe: { key: 'universe', name: 'Memory Universe', canvas: '#05060F', frame: { padRatio: 0, bottomRatio: 1, bg: 'transparent', radius: 10, borderWidth: 1, borderColor: 'rgba(160,200,255,0.35)', glow: '#5FA8FF' },
    title: { font: 'sans', italic: false, upper: true, spacing: 5, weight: '300' }, tint: null },
};

export function easeOutBack(t: number): number {
  'worklet';
  const x = clamp01(t) - 1;
  return 1 + 2.2 * x * x * x + 1.2 * x * x;
}

export type Extra = { rot: number; scale: number; tx: number; ty: number; rotY: number; op: number };

/** The resting tilt of a frame (scrapbook paper, retro prints); a still pose, so it also holds under reduced motion. */
export function restTilt(key: ThemeKey, idx: number): number {
  'worklet';
  if (key === 'scrapbook') return (((idx * 53) % 7) - 3) * 0.9;
  if (key === 'retro') return idx % 2 === 0 ? -0.8 : 0.8;
  return 0;
}

/** Extra motion of one photo frame: `tau` ms since the photo's own entry began, `life` its visible length, `idx` its place in the scene. */
export function frameExtra(key: ThemeKey, tau: number, life: number, idx: number, reduced: boolean): Extra {
  'worklet';
  const still: Extra = { rot: restTilt(key, idx), scale: 1, tx: 0, ty: 0, rotY: 0, op: 1 };
  if (reduced) return still;
  const a = easeOutCubic(span(tau, 0, 800));
  const side = idx % 2 === 0 ? 1 : -1;
  switch (key) {
    case 'scrapbook': {
      const b = easeOutBack(span(tau, 0, 850));
      return { rot: restTilt(key, idx) + (1 - b) * 9 * side, scale: 0.95 + 0.05 * b, tx: 0, ty: -(1 - a) * 30, rotY: 0, op: 1 };
    }
    case 'cinema':
      return { rot: 0, scale: 1.16 - 0.16 * a + 0.05 * span(tau, 0, life), tx: 0, ty: 0, rotY: 0, op: 1 };
    case 'dreamscape':
      return { rot: 1.4 * Math.sin(tau / 1500 + idx), scale: 0.93 + 0.07 * a, tx: 0, ty: (1 - a) * 34 + 5 * Math.sin(tau / 950 + idx * 1.7), rotY: 0, op: 1 };
    case 'retro': {
      const flicker = tau < 520 ? 0.82 + 0.18 * ((Math.floor(tau / 60) + idx) % 2) : 1;
      return { rot: restTilt(key, idx), scale: 1.03 - 0.03 * a, tx: 0, ty: 0, rotY: 0, op: flicker };
    }
    case 'editorial':
      return { rot: 0, scale: 1, tx: (1 - a) * 34 * side, ty: 0, rotY: 0, op: 1 };
    default:
      return { rot: 0, scale: 0.76 + 0.24 * a, tx: 0, ty: (1 - a) * 12, rotY: (1 - a) * 40 * side + 5 * Math.sin(tau / 1400 + idx), op: 1 };
  }
}

export type SceneExtra = { rotY: number; tx: number; ty: number; scale: number; originLeft: boolean };

/** Extra motion of a whole scene as it comes in (page turn, push, float, slide, depth) and a touch as it leaves. */
export function sceneExtra(key: ThemeKey, tau: number, ms: number, reduced: boolean): SceneExtra {
  'worklet';
  const id: SceneExtra = { rotY: 0, tx: 0, ty: 0, scale: 1, originLeft: false };
  if (reduced) return id;
  const e = easeInOutCubic(span(tau, 0, 750));
  const out = span(tau, ms - 280, ms);
  switch (key) {
    case 'scrapbook': return { rotY: -78 * (1 - e), tx: 0, ty: 0, scale: 1, originLeft: true };
    case 'cinema': return { ...id, scale: 1.05 - 0.05 * e + 0.03 * out };
    case 'dreamscape': return { ...id, ty: 16 * (1 - e), scale: 0.98 + 0.02 * e };
    case 'retro': return id;
    case 'editorial': return { ...id, tx: 22 * (1 - e) };
    default: return { ...id, rotY: 16 * (1 - e), scale: 0.94 + 0.06 * e + 0.06 * out };
  }
}

/** Photo frame padding for a box of w by h: bigger boxes get a proper margin, thumbnails a thin one. */
export function framePad(theme: ThemeSpec, w: number, h: number): { pad: number; bottom: number } {
  const base = Math.min(w, h) * theme.frame.padRatio;
  const pad = theme.frame.padRatio === 0 ? 0 : Math.max(3, Math.min(14, Math.round(base)));
  const bottom = theme.frame.padRatio === 0 ? 0 : Math.round(pad * (Math.min(w, h) >= 120 ? theme.frame.bottomRatio : Math.min(theme.frame.bottomRatio, 1.6)));
  return { pad, bottom };
}

/** Where each of n thumbnails rests in a w by h area (portrait cells 3:4), keeping the photo order; the last row is centred. */
export function collageGrid(n: number, w: number, h: number, gap: number): { cell: { x: number; y: number; w: number; h: number }[]; cellW: number } {
  const count = Math.max(0, Math.min(n, 30));
  let best = { cols: 1, cellW: 0 };
  for (let cols = 1; cols <= Math.max(1, count); cols++) {
    const rows = Math.ceil(count / cols);
    const byWidth = (w - gap * (cols - 1)) / cols;
    const byHeight = ((h - gap * (rows - 1)) / rows) * 0.75;
    const cwFit = Math.min(byWidth, byHeight);
    if (cwFit > best.cellW) best = { cols, cellW: cwFit };
  }
  best.cellW = Math.max(6, best.cellW);
  const cw = best.cellW;
  const ch = cw / 0.75;
  const rows = Math.max(1, Math.ceil(count / best.cols));
  const totalH = rows * ch + gap * (rows - 1);
  const top = Math.max(0, (h - totalH) / 2);
  const cell: { x: number; y: number; w: number; h: number }[] = [];
  for (let i = 0; i < count; i++) {
    const r = Math.floor(i / best.cols);
    const inRow = r === rows - 1 ? count - r * best.cols : best.cols;
    const rowW = inRow * cw + (inRow - 1) * gap;
    const c = i - r * best.cols;
    cell.push({ x: (w - rowW) / 2 + c * (cw + gap), y: top + r * (ch + gap), w: cw, h: ch });
  }
  return { cell, cellW: cw };
}

/** Where tile i starts when the closing collage assembles (offset from its resting place), per theme; deterministic in the post id. */
export function collageFrom(key: ThemeKey, id: string, w: number, h: number): { tx: number; ty: number; rot: number; rotY: number; scale: number; op: number } {
  const r1 = (hash32(id + 'a') % 2000) / 1000 - 1;
  const r2 = (hash32(id + 'b') % 2000) / 1000 - 1;
  switch (key) {
    case 'scrapbook': return { tx: r1 * w * 0.25, ty: -h * 0.9, rot: r2 * 28, rotY: 0, scale: 1.25, op: 0 };
    case 'cinema': return { tx: r1 > 0 ? w : -w, ty: 0, rot: 0, rotY: 0, scale: 1.3, op: 0 };
    case 'dreamscape': return { tx: r1 * w * 0.1, ty: h * 0.55, rot: r2 * 6, rotY: 0, scale: 0.6, op: 0 };
    case 'retro': return { tx: 0, ty: 0, rot: r2 * 4, rotY: 0, scale: 1.5, op: 0 };
    case 'editorial': return { tx: 0, ty: 46, rot: 0, rotY: 0, scale: 1, op: 0 };
    default: return { tx: r1 * w * 0.9, ty: r2 * h * 0.9, rot: r1 * 40, rotY: 140 * (r2 > 0 ? 1 : -1), scale: 0.15, op: 0 };
  }
}
