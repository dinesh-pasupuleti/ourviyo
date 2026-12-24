// The Home environments: one full-screen scene per part of the day and appearance (pure data; the scenery is drawn by home-environment.tsx).
// Every colour that text or controls sit on is checked against WCAG in tests/home-environment.test.ts. Filled primary buttons are NOT part of the
// environment: they keep the terracotta `primary` of the palette in every scene.
import type { ThemePatch } from '../../hooks/theme-patch.ts';
import type { Period } from './period.ts';

/** `y` is a share of the screen height, or, with `header`, ignored: the disc sits in the gap between the greeting and the first card. */
export type Sun = { color: string; glow: string; x: number; y: number; r: number; header?: boolean };
export type Env = {
  /** top to bottom: [hex colour, position in %] */
  sky: readonly (readonly [string, number])[];
  /** text on the sky and on cards (the cards are translucent, so both are checked against the sky behind them) */
  text: string;
  textSecondary: string;
  /** text and spinners in the terracotta hue (ghost buttons, links); filled primary buttons keep `primary` */
  link: string;
  card: string;
  cardSelected: string;
  border: string;
  borderStrong: string;
  shadow: string;
  /** distant mountains or hills, far to near, drawn over the lower part of the sky */
  ridges: readonly string[];
  /** soft rolling hills (morning) instead of peaks */
  hills: boolean;
  sun: Sun | null;
  moon: boolean;
  stars: number;
  clouds: string | null;
  /** true when the scene is dark (the sealed-memory countdown and similar use light ink) */
  onDark: boolean;
};

const LIGHT: Record<Period, Env> = {
  morning: {
    sky: [['#F4AF86', 0], ['#F8C995', 26], ['#FBDDB0', 50], ['#FCEBD2', 75], ['#FBF3E6', 100]],
    text: '#2A211C', textSecondary: '#5A4639', link: '#852D14',
    card: 'rgba(255,251,244,0.78)', cardSelected: 'rgba(140,90,60,0.14)', border: 'rgba(120,72,40,0.20)', borderStrong: 'rgba(90,55,35,0.60)', shadow: 'rgba(130,80,40,0.20)',
    ridges: ['rgba(214,140,98,0.22)', 'rgba(190,110,80,0.18)'], hills: true,
    sun: { color: '#FFD27A', glow: 'rgba(255,196,110,0.55)', x: 0.82, y: 0.2, r: 18, header: true }, moon: false, stars: 0, clouds: null, onDark: false,
  },
  afternoon: {
    sky: [['#86BFEF', 0], ['#A9D2F3', 28], ['#CDE6F7', 55], ['#E6F3FB', 80], ['#F3F9FD', 100]],
    text: '#1F2D3A', textSecondary: '#2E4256', link: '#7A2810',
    card: 'rgba(255,255,255,0.76)', cardSelected: 'rgba(40,90,140,0.14)', border: 'rgba(40,90,140,0.20)', borderStrong: 'rgba(30,70,110,0.60)', shadow: 'rgba(40,90,140,0.20)',
    ridges: [], hills: false, sun: { color: '#FFF1B8', glow: 'rgba(255,240,170,0.6)', x: 0.82, y: 0.2, r: 16, header: true }, moon: false, stars: 0, clouds: 'rgba(255,255,255,0.42)', onDark: false,
  },
  evening: {
    sky: [['#AEA0CF', 0], ['#C3A5CB', 24], ['#E5A98E', 52], ['#F0BF96', 72], ['#F5D6B4', 100]],
    text: '#2B2034', textSecondary: '#3A2A44', link: '#6E2410',
    card: 'rgba(255,246,238,0.76)', cardSelected: 'rgba(90,50,90,0.14)', border: 'rgba(90,50,90,0.22)', borderStrong: 'rgba(70,40,80,0.60)', shadow: 'rgba(90,50,90,0.22)',
    ridges: ['rgba(130,100,160,0.16)', 'rgba(105,75,135,0.20)'], hills: false,
    sun: { color: '#FF9A5C', glow: 'rgba(255,140,80,0.5)', x: 0.72, y: 0.64, r: 24 }, moon: false, stars: 0, clouds: null, onDark: false,
  },
  night: {
    sky: [['#0B1130', 0], ['#121A44', 45], ['#1A2358', 80], ['#222C66', 100]],
    text: '#F2EEFF', textSecondary: '#C8C8E8', link: '#F4A27D',
    card: 'rgba(30,40,88,0.68)', cardSelected: 'rgba(220,225,255,0.12)', border: 'rgba(210,215,255,0.18)', borderStrong: 'rgba(220,225,255,0.60)', shadow: 'rgba(0,0,10,0.45)',
    ridges: ['rgba(8,10,28,0.55)', 'rgba(4,6,18,0.75)'], hills: false, sun: null, moon: true, stars: 26, clouds: null, onDark: true,
  },
};

const DARK: Record<Period, Env> = {
  morning: {
    sky: [['#2C2A44', 0], ['#533A3A', 14], ['#704822', 28], ['#5A3A20', 46], ['#2E2018', 72], ['#1B1411', 100]],
    text: '#F7ECDF', textSecondary: '#EDDFD0', link: '#FFD6BC',
    card: 'rgba(255,236,214,0.10)', cardSelected: 'rgba(255,236,214,0.14)', border: 'rgba(255,220,180,0.16)', borderStrong: 'rgba(255,228,196,0.72)', shadow: 'rgba(0,0,0,0.40)',
    ridges: ['rgba(15,8,5,0.30)', 'rgba(10,5,3,0.35)'], hills: true,
    sun: { color: '#F2C06C', glow: 'rgba(245,184,90,0.40)', x: 0.82, y: 0.2, r: 17, header: true }, moon: false, stars: 0, clouds: null, onDark: true,
  },
  afternoon: {
    sky: [['#1D3F5E', 0], ['#17324B', 32], ['#111F2E', 68], ['#0F151C', 100]],
    text: '#EAF2F9', textSecondary: '#B3C4D3', link: '#FFB08C',
    card: 'rgba(200,225,255,0.10)', cardSelected: 'rgba(200,225,255,0.14)', border: 'rgba(180,215,255,0.16)', borderStrong: 'rgba(196,224,252,0.72)', shadow: 'rgba(0,0,0,0.40)',
    ridges: [], hills: false, sun: { color: '#CFE3F5', glow: 'rgba(160,200,240,0.30)', x: 0.82, y: 0.2, r: 14, header: true }, moon: false, stars: 0, clouds: 'rgba(200,225,250,0.07)', onDark: true,
  },
  evening: {
    sky: [['#46305F', 0], ['#583252', 32], ['#43232C', 68], ['#1A1216', 100]],
    text: '#F6EAEA', textSecondary: '#D9C6CC', link: '#FFB08C',
    card: 'rgba(255,225,230,0.10)', cardSelected: 'rgba(255,225,230,0.14)', border: 'rgba(255,200,210,0.16)', borderStrong: 'rgba(255,214,224,0.72)', shadow: 'rgba(0,0,0,0.42)',
    ridges: ['rgba(20,8,24,0.40)', 'rgba(12,4,16,0.50)'], hills: false,
    sun: { color: '#E8825A', glow: 'rgba(232,110,70,0.40)', x: 0.72, y: 0.64, r: 22 }, moon: false, stars: 0, clouds: null, onDark: true,
  },
  night: {
    sky: [['#060A1E', 0], ['#0C1230', 50], ['#10122A', 100]],
    text: '#EEEBFA', textSecondary: '#BDBDDD', link: '#F4A27D',
    card: 'rgba(120,130,200,0.14)', cardSelected: 'rgba(220,225,255,0.12)', border: 'rgba(200,205,255,0.16)', borderStrong: 'rgba(210,215,255,0.55)', shadow: 'rgba(0,0,0,0.50)',
    ridges: ['rgba(4,6,18,0.55)', 'rgba(2,3,10,0.75)'], hills: false, sun: null, moon: true, stars: 30, clouds: null, onDark: true,
  },
};

export const environmentFor = (period: Period, dark: boolean): Env => (dark ? DARK : LIGHT)[period];
export const ENVIRONMENTS = { light: LIGHT, dark: DARK } as const;

/** The CSS-style gradient both React Native (0.76+) and the web build paint from one view. */
export const gradientFor = (env: Env): string => `linear-gradient(to bottom, ${env.sky.map(([c, p]) => `${c} ${p}%`).join(', ')})`;
/** The colour behind everything (overscroll, safe-area edges): the last sky colour. */
export const baseColorFor = (env: Env): string => env.sky[env.sky.length - 1]![0];

/** The palette colours a scene replaces for everything drawn on Home (see src/hooks/theme-patch.ts). */
const patches = new WeakMap<Env, ThemePatch>();     // one object per scene, so a screen re-rendering does not re-render everything that reads the theme
export function patchFor(env: Env): ThemePatch {
  let p = patches.get(env);
  if (!p) {
    p = { text: env.text, textSecondary: env.textSecondary, link: env.link, backgroundElement: env.card, backgroundSelected: env.cardSelected, border: env.border, borderStrong: env.borderStrong, shadow: env.shadow };
    patches.set(env, p);
  }
  return p;
}

const channel = (h: string, i: number) => parseInt(h.slice(i, i + 2), 16);
/** The sky colour at `pct` % of the height (the scenery uses it for the moon's shadow). */
export function skyColorAt(env: Env, pct: number): string {
  const s = env.sky;
  for (let i = 0; i < s.length - 1; i++) {
    const [c0, p0] = s[i]!; const [c1, p1] = s[i + 1]!;
    if (pct >= p0 && pct <= p1) {
      const t = (pct - p0) / (p1 - p0);
      return `#${[1, 3, 5].map((k) => Math.round(channel(c0, k) + (channel(c1, k) - channel(c0, k)) * t).toString(16).padStart(2, '0')).join('')}`;
    }
  }
  return s[s.length - 1]![0];
}
/** `rgba(r,g,b,a)` split into an opaque colour and its opacity (a ridge is drawn opaque inside one translucent group, so overlaps do not double up). */
export function splitRgba(c: string): { color: string; alpha: number } {
  const m = /^rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)$/.exec(c);
  return m ? { color: `rgb(${m[1]},${m[2]},${m[3]})`, alpha: Number(m[4]) } : { color: c, alpha: 1 };
}
