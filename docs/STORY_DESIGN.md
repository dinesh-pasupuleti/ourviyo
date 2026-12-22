# Ourviyo: Story design (Phase 5 visual and motion specification)

Status: **[Delegated]** design specification for Phase 5 stage 5.3, written 2026-12-11. It implements PRD D7 and the Phase 5 decisions P5-D1 to P5-D13 (`docs/PRD.md`, `docs/PHASE5_PLAN.md` sections 0, 0.1, 2.2, 2.3 and 4) inside First Light (`docs/DESIGN_SYSTEM.md`). It changes no product decision. Wherever it conflicts with an approved decision, the decision wins. Layout ids follow section 0.1 of the plan (`g<k>l<L>`), not the older `g3.lpp` sketch in section 2.3.

## 1. Principles and story canvas tokens

**Principles.** A highlight should feel like a short film edited by a friend: one idea per scene, a calm rhythm, and photos shown large and mostly uncropped. Motion is slow and sparse. Each scene uses one move (a push, a drift, a settle or a rise), and no two consecutive scenes use the same move. Chapters read like the light of the day: dawn for morning, full sun for afternoon, afterglow for evening, the ring alone for night. Every element is a photo, a name, a caption or the canvas. Nothing is decorative filler, and no tile is ever empty. Every animated value is a pure function of the shared story clock, which makes pause, seek, replay and reduced motion exact.

**Story canvas tokens.** Add a theme-independent `StoryPalette` to `src/constants/palette.ts` (pure data, so `tests/contrast.test.ts` can check it) and export it through `theme.ts`. The player uses these colours in both system themes (P5-D5). Contrast was computed with WCAG 2.x relative luminance.

| Token | Value | Derivation | Use |
|---|---|---|---|
| `storyCanvas` | `#120E0C` | one step deeper than dark `background` `#17120F`, so photos read as lit | player background, title and end cards, player privacy cover |
| `storyText` | `#F4EBE1` | dark `text` | names, chapter titles, captions, icons |
| `storyTextSecondary` | `#B9A99A` | dark `textSecondary` | date and circle line, "Loading", contributor lines. **Canvas only, never over a photo** |
| `storyScrim` | `rgba(18, 14, 12, 0.72)` | `storyCanvas` at 72% | flat pill behind names on photos (no gradient, no blur) |
| `storyProgressTrack` | `rgba(244, 235, 225, 0.28)` | `storyText` at 28% | unfilled progress |
| `storyProgressFill` | `#F4EBE1` | `storyText` | filled progress |

| Pair | Ratio | Requirement |
|---|---|---|
| `storyText` on `storyCanvas` | 16.3:1 | AA text 4.5 |
| `storyTextSecondary` on `storyCanvas` | 8.4:1 | AA text 4.5 |
| `storyText` on `storyScrim` over a pure white photo (worst case, composite about `#54514F`) | 6.7:1 | AA text 4.5 |
| `storyText` on `storyScrim` over a black photo | 16.3:1 | AA text 4.5 |
| `storyTextSecondary` on `storyScrim` over white | 3.4:1 | **fails**, so it is never used on photos (the test should assert this, like the accent rule) |
| `storyText` and `storyTextSecondary` on dark `dawnStart` `#3A2218` (title-card wash) | 12.5:1 and 6.5:1 | AA text 4.5 |
| `storyProgressFill` vs `storyProgressTrack` (composited on canvas) | 7.2:1 | non-text 3:1 |

Buttons inside the player (end card, stalled state) use `Colors.dark` (`primary` `#F08A61` with `onPrimary`, `borderStrong`), which are already contrast-tested. The decorative sun uses `Colors.dark.accent` and the horizon uses `Colors.dark.primary`.

**Story motion tokens** (add to `theme.ts` next to `Motion`; values reuse the existing motion scale):

```ts
export const StoryMotion = {
  dissolve: Motion.reveal,      // 700 single-to-single crossfade, entries from canvas
  dip: Motion.base,             // 280 fade to canvas at the end of a scene
  stagger: Motion.quick,        // 180 between tiles, k = 2 to 3
  staggerDense: Motion.instant, // 90 between tiles, k = 4 to 6
  chipFade: Motion.base,        // 280 name chips and captions
  pushMax: 0.05,                // single-photo scale range (never above 0.06)
  heroPush: 0.03,               // hero tile in multi-photo scenes
  drift: 0.015,                 // translate as a fraction of the frame, at scale 1.04
  enterOffset: Spacing.three,   // 16 dp rise or slide distance
  holdToPause: Motion.base,     // 280 ms long-press threshold
  chromeHideAfter: 3000,
  loadingLabelAfter: Motion.reveal, // show "Loading" only after a 700 ms wait (no flicker)
  stalledAfter: 10000,
} as const;
```

## 2. Layout template registry

### 2.1 Geometry

| Item | Rule |
|---|---|
| Player regions | Top **chrome band** 64 dp (`Spacing.six`) inside the top safe area. Below it is the **stage**: the rest of the safe area minus 16 dp (`Spacing.three`) at the bottom and 8 dp (`Spacing.two`) at each side. |
| Layout box | Fixed aspect **1:2 (W:H)**, fitted into the stage with `contain` and centred. Reference 360 x 720 dp. A 9:19.5 phone (for example 393 x 852 dp; 393 x 759 after safe areas) gives a stage of about 377 x 679 dp (W/H 0.53), so the box is about 340 x 679 dp. Any leftover stage area is plain canvas. Because the box keeps its aspect, slot aspect ratios are exact on every phone. |
| Coordinates | `[x, y, w, h]`, normalized to the box (x and w as fractions of the box width, y and h as fractions of its height), rounded to 4 decimals. |
| Gutter | 8 dp at reference size: **gx = 0.0222** (horizontal), **gy = 0.0111** (vertical). Every pair of neighbouring slots is separated by at least one gutter. |
| Slot shapes | `p` slots are 3:4 and `l` slots are 4:3 in dp. The pixel aspect is `w / (2h)` in normalized units (tolerance ±0.5%, from rounding). |
| Tile style | Radius `Radius.sm` (8), no border, no background of its own. |
| Order | **Array order is reading order** and is authoritative. Place the scene's posts chronologically, putting each landscape photo into the next unused `l` slot and each portrait (or square) photo into the next unused `p` slot. |
| Cropping (multi-photo) | `contentFit: 'cover'`, centred. For 3:4 and 4:3 sources the crop is under 1%. The **maximum accepted crop is 25% on one axis**, which covers square photos in `p` slots and 16:9 or 9:16 photos. If cover would crop more (panoramas, screenshots), use `contain` inside the slot: the photo shows whole and simply looks narrower. That is never a blank tile, because the slot has no background. |
| Single photos (`g1*`) | The rect is a **maximum box**. The photo is fitted with `contain` using its real `width`/`height`, so it is never cropped. The frame is **top-anchored** so the caption sits directly beneath it. Horizontal anchor: v0 and v1 centred, v2 left, v3 right. |
| Chapter overlay band | All `g1*` rects start at y ≥ 0.1, which leaves room for the chapter overlay (section 4.3). |
| Template choice | `t = variant mod variants.length`. If the previous scene has the same layout id and the same `t`, use `t = (t + 1) mod length`. This is deterministic and client-only. |
| Fallback | Unknown layout id, or an image dropped on this device: recompute `g<k>l<L>` from the photos that remain and use variant 0. Every k from 1 to 6 with every L is registered, so this always resolves. If no photo is usable, skip the scene. |
| Hero slot | The slot with the largest area (first in array order on a tie). If all slots have equal area there is no hero (uniform grid). Used in section 3. |

### 2.2 Registry (copy into `src/features/story/layouts.ts`)

Values were computed by hand from the 360 x 720 reference. Add a `node:test` that asserts, for every id and variant: exactly k slots, exactly L `l` slots, all rects inside [0, 1] (±0.001), no overlap, a gutter of at least 0.010, and slot pixel aspect `w/(2h)` within ±1% of 0.75 (`p`) or 1.3333 (`l`).

```json
{
  "g1l0": [
    [{"s":"p","r":[0,0.1,1,0.6667]}],
    [{"s":"p","r":[0.1,0.1333,0.8,0.5333]}],
    [{"s":"p","r":[0,0.1333,0.8667,0.5778]}],
    [{"s":"p","r":[0.1333,0.1333,0.8667,0.5778]}]
  ],
  "g1l1": [
    [{"s":"l","r":[0,0.1667,1,0.375]}],
    [{"s":"l","r":[0.1,0.2,0.8,0.3]}],
    [{"s":"l","r":[0,0.2,0.8667,0.325]}],
    [{"s":"l","r":[0.1333,0.2,0.8667,0.325]}]
  ],
  "g2l0": [
    [{"s":"p","r":[0,0.0556,0.7,0.4667]},{"s":"p","r":[0.3,0.5333,0.7,0.4667]}],
    [{"s":"p","r":[0,0.1,0.75,0.5]},{"s":"p","r":[0.55,0.6111,0.45,0.3]}],
    [{"s":"p","r":[0,0.2778,0.4889,0.3264]},{"s":"p","r":[0.5111,0.3611,0.4889,0.3264]}],
    [{"s":"p","r":[0.3,0.0556,0.7,0.4667]},{"s":"p","r":[0,0.5333,0.7,0.4667]}]
  ],
  "g2l1": [
    [{"s":"l","r":[0,0.0889,1,0.375]},{"s":"p","r":[0.3,0.475,0.7,0.4667]}],
    [{"s":"p","r":[0,0.0556,0.7333,0.4889]},{"s":"l","r":[0,0.5556,1,0.375]}],
    [{"s":"l","r":[0.1111,0.1333,0.8889,0.3333]},{"s":"p","r":[0,0.4778,0.6333,0.4222]}]
  ],
  "g2l2": [
    [{"s":"l","r":[0,0.1194,1,0.375]},{"s":"l","r":[0,0.5056,1,0.375]}],
    [{"s":"l","r":[0,0.1667,0.8333,0.3125]},{"s":"l","r":[0.1667,0.4903,0.8333,0.3125]}],
    [{"s":"l","r":[0,0.1333,1,0.375]},{"s":"l","r":[0.3333,0.5194,0.6667,0.25]}]
  ],
  "g3l0": [
    [{"s":"p","r":[0.1333,0.0444,0.8667,0.5778]},{"s":"p","r":[0,0.6333,0.4889,0.3264]},{"s":"p","r":[0.5111,0.6333,0.4889,0.3264]}],
    [{"s":"p","r":[0,0.0028,0.4861,0.3241]},{"s":"p","r":[0.2569,0.338,0.4861,0.3241]},{"s":"p","r":[0.5139,0.6731,0.4861,0.3241]}],
    [{"s":"p","r":[0,0.0403,0.4889,0.3264]},{"s":"p","r":[0.5111,0.0403,0.4889,0.3264]},{"s":"p","r":[0,0.3778,0.8667,0.5778]}],
    [{"s":"p","r":[0.5139,0.0028,0.4861,0.3241]},{"s":"p","r":[0.2569,0.338,0.4861,0.3241]},{"s":"p","r":[0,0.6731,0.4861,0.3241]}]
  ],
  "g3l1": [
    [{"s":"l","r":[0,0.1444,1,0.375]},{"s":"p","r":[0,0.5306,0.4889,0.3264]},{"s":"p","r":[0.5111,0.5306,0.4889,0.3264]}],
    [{"s":"p","r":[0,0.1444,0.4889,0.3264]},{"s":"p","r":[0.5111,0.1444,0.4889,0.3264]},{"s":"l","r":[0,0.4819,1,0.375]}],
    [{"s":"l","r":[0.1333,0.1444,0.8667,0.325]},{"s":"p","r":[0,0.4806,0.5556,0.3708]},{"s":"p","r":[0.5778,0.5361,0.4222,0.2819]}]
  ],
  "g3l2": [
    [{"s":"l","r":[0,0.1903,1,0.375]},{"s":"p","r":[0,0.5764,0.3528,0.2347]},{"s":"l","r":[0.375,0.5764,0.625,0.2347]}],
    [{"s":"l","r":[0,0.1903,0.625,0.2347]},{"s":"p","r":[0.6472,0.1903,0.3528,0.2347]},{"s":"l","r":[0,0.4361,1,0.375]}],
    [{"s":"l","r":[0,0.0556,0.8222,0.3083]},{"s":"l","r":[0.1778,0.375,0.8222,0.3083]},{"s":"p","r":[0,0.6944,0.4167,0.2778]}]
  ],
  "g3l3": [
    [{"s":"l","r":[0,0.0208,0.8333,0.3125]},{"s":"l","r":[0.0833,0.3444,0.8333,0.3125]},{"s":"l","r":[0.1667,0.6681,0.8333,0.3125]}],
    [{"s":"l","r":[0,0.2153,1,0.375]},{"s":"l","r":[0,0.6014,0.4889,0.1833]},{"s":"l","r":[0.5111,0.6014,0.4889,0.1833]}],
    [{"s":"l","r":[0,0.2153,0.4889,0.1833]},{"s":"l","r":[0.5111,0.2153,0.4889,0.1833]},{"s":"l","r":[0,0.4097,1,0.375]}],
    [{"s":"l","r":[0.1667,0.0208,0.8333,0.3125]},{"s":"l","r":[0.0833,0.3444,0.8333,0.3125]},{"s":"l","r":[0,0.6681,0.8333,0.3125]}]
  ],
  "g4l0": [
    [{"s":"p","r":[0,0.1681,0.4889,0.3264]},{"s":"p","r":[0.5111,0.1681,0.4889,0.3264]},{"s":"p","r":[0,0.5056,0.4889,0.3264]},{"s":"p","r":[0.5111,0.5056,0.4889,0.3264]}],
    [{"s":"p","r":[0,0.0556,1,0.6667]},{"s":"p","r":[0,0.7333,0.3185,0.2123]},{"s":"p","r":[0.3407,0.7333,0.3185,0.2123]},{"s":"p","r":[0.6815,0.7333,0.3185,0.2123]}],
    [{"s":"p","r":[0,0.0556,0.3185,0.2123]},{"s":"p","r":[0.3407,0.0556,0.3185,0.2123]},{"s":"p","r":[0.6815,0.0556,0.3185,0.2123]},{"s":"p","r":[0,0.279,1,0.6667]}],
    [{"s":"p","r":[0,0.0833,0.4889,0.3264]},{"s":"p","r":[0.5111,0.25,0.4889,0.3264]},{"s":"p","r":[0,0.4208,0.4889,0.3264]},{"s":"p","r":[0.5111,0.5875,0.4889,0.3264]}]
  ],
  "g4l1": [
    [{"s":"l","r":[0,0.2014,1,0.375]},{"s":"p","r":[0,0.5875,0.3185,0.2123]},{"s":"p","r":[0.3407,0.5875,0.3185,0.2123]},{"s":"p","r":[0.6815,0.5875,0.3185,0.2123]}],
    [{"s":"p","r":[0,0.2014,0.3185,0.2123]},{"s":"p","r":[0.3407,0.2014,0.3185,0.2123]},{"s":"p","r":[0.6815,0.2014,0.3185,0.2123]},{"s":"l","r":[0,0.4248,1,0.375]}],
    [{"s":"p","r":[0,0.0878,0.6574,0.4383]},{"s":"p","r":[0.6796,0.0878,0.3204,0.2136]},{"s":"p","r":[0.6796,0.3125,0.3204,0.2136]},{"s":"l","r":[0,0.5372,1,0.375]}]
  ],
  "g4l2": [
    [{"s":"p","r":[0,0.2597,0.3528,0.2347]},{"s":"l","r":[0.375,0.2597,0.625,0.2347]},{"s":"l","r":[0,0.5056,0.625,0.2347]},{"s":"p","r":[0.6472,0.5056,0.3528,0.2347]}],
    [{"s":"l","r":[0,0.0111,0.8333,0.3125]},{"s":"p","r":[0,0.3347,0.4889,0.3264]},{"s":"p","r":[0.5111,0.3347,0.4889,0.3264]},{"s":"l","r":[0.1667,0.6722,0.8333,0.3125]}],
    [{"s":"l","r":[0.1667,0.0111,0.8333,0.3125]},{"s":"p","r":[0,0.3347,0.4889,0.3264]},{"s":"p","r":[0.5111,0.3347,0.4889,0.3264]},{"s":"l","r":[0,0.6722,0.8333,0.3125]}]
  ],
  "g4l3": [
    [{"s":"l","r":[0,0.0278,1,0.375]},{"s":"l","r":[0,0.4139,0.625,0.2347]},{"s":"p","r":[0.6472,0.4139,0.3528,0.2347]},{"s":"l","r":[0.1667,0.6597,0.8333,0.3125]}],
    [{"s":"p","r":[0,0.0278,0.3528,0.2347]},{"s":"l","r":[0.375,0.0278,0.625,0.2347]},{"s":"l","r":[0,0.2736,1,0.375]},{"s":"l","r":[0,0.6597,0.8333,0.3125]}]
  ],
  "g4l4": [
    [{"s":"l","r":[0,0.0278,1,0.375]},{"s":"l","r":[0,0.4139,0.4889,0.1833]},{"s":"l","r":[0.5111,0.4139,0.4889,0.1833]},{"s":"l","r":[0,0.6083,1,0.375]}],
    [{"s":"l","r":[0,0.0042,0.6389,0.2396]},{"s":"l","r":[0.3611,0.2549,0.6389,0.2396]},{"s":"l","r":[0,0.5056,0.6389,0.2396]},{"s":"l","r":[0.3611,0.7563,0.6389,0.2396]}]
  ],
  "g5l0": [
    [{"s":"p","r":[0,0.225,0.4889,0.3264]},{"s":"p","r":[0.5111,0.225,0.4889,0.3264]},{"s":"p","r":[0,0.5625,0.3185,0.2123]},{"s":"p","r":[0.3407,0.5625,0.3185,0.2123]},{"s":"p","r":[0.6815,0.5625,0.3185,0.2123]}],
    [{"s":"p","r":[0,0.1011,0.3878,0.2585]},{"s":"p","r":[0.41,0.1011,0.59,0.3933]},{"s":"p","r":[0,0.3707,0.3878,0.2585]},{"s":"p","r":[0.41,0.5056,0.59,0.3933]},{"s":"p","r":[0,0.6404,0.3878,0.2585]}],
    [{"s":"p","r":[0,0.1011,0.59,0.3933]},{"s":"p","r":[0.6122,0.1011,0.3878,0.2585]},{"s":"p","r":[0.6122,0.3707,0.3878,0.2585]},{"s":"p","r":[0,0.5056,0.59,0.3933]},{"s":"p","r":[0.6122,0.6404,0.3878,0.2585]}],
    [{"s":"p","r":[0,0.225,0.3185,0.2123]},{"s":"p","r":[0.3407,0.225,0.3185,0.2123]},{"s":"p","r":[0.6815,0.225,0.3185,0.2123]},{"s":"p","r":[0,0.4485,0.4889,0.3264]},{"s":"p","r":[0.5111,0.4485,0.4889,0.3264]}]
  ],
  "g5l1": [
    [{"s":"l","r":[0,0.0069,0.8333,0.3125]},{"s":"p","r":[0,0.3306,0.4889,0.3264]},{"s":"p","r":[0.5111,0.3306,0.4889,0.3264]},{"s":"p","r":[0,0.6681,0.4889,0.3264]},{"s":"p","r":[0.5111,0.6681,0.4889,0.3264]}],
    [{"s":"p","r":[0,0.1579,0.6574,0.4383]},{"s":"p","r":[0.6796,0.1579,0.3204,0.2136]},{"s":"p","r":[0.6796,0.3826,0.3204,0.2136]},{"s":"l","r":[0,0.6073,0.625,0.2347]},{"s":"p","r":[0.6472,0.6073,0.3528,0.2347]}]
  ],
  "g5l2": [
    [{"s":"l","r":[0,0.0076,1,0.375]},{"s":"p","r":[0,0.3938,0.3185,0.2123]},{"s":"p","r":[0.3407,0.3938,0.3185,0.2123]},{"s":"p","r":[0.6815,0.3938,0.3185,0.2123]},{"s":"l","r":[0,0.6172,1,0.375]}],
    [{"s":"p","r":[0,0.1836,0.6574,0.4383]},{"s":"p","r":[0.6796,0.1836,0.3204,0.2136]},{"s":"p","r":[0.6796,0.4083,0.3204,0.2136]},{"s":"l","r":[0,0.633,0.4889,0.1833]},{"s":"l","r":[0.5111,0.633,0.4889,0.1833]}]
  ],
  "g5l3": [
    [{"s":"l","r":[0,0.0465,1,0.375]},{"s":"p","r":[0,0.4326,0.4889,0.3264]},{"s":"p","r":[0.5111,0.4326,0.4889,0.3264]},{"s":"l","r":[0,0.7701,0.4889,0.1833]},{"s":"l","r":[0.5111,0.7701,0.4889,0.1833]}],
    [{"s":"l","r":[0,0.0667,1,0.375]},{"s":"l","r":[0,0.4528,0.625,0.2347]},{"s":"p","r":[0.6472,0.4528,0.3528,0.2347]},{"s":"p","r":[0,0.6986,0.3528,0.2347]},{"s":"l","r":[0.375,0.6986,0.625,0.2347]}]
  ],
  "g5l4": [
    [{"s":"l","r":[0,0.0924,0.4889,0.1833]},{"s":"l","r":[0.5111,0.0924,0.4889,0.1833]},{"s":"l","r":[0,0.2868,1,0.375]},{"s":"l","r":[0,0.6729,0.625,0.2347]},{"s":"p","r":[0.6472,0.6729,0.3528,0.2347]}],
    [{"s":"l","r":[0,0.0924,1,0.375]},{"s":"p","r":[0,0.4785,0.3528,0.2347]},{"s":"l","r":[0.375,0.4785,0.625,0.2347]},{"s":"l","r":[0,0.7243,0.4889,0.1833]},{"s":"l","r":[0.5111,0.7243,0.4889,0.1833]}]
  ],
  "g5l5": [
    [{"s":"l","r":[0,0.1181,1,0.375]},{"s":"l","r":[0,0.5042,0.4889,0.1833]},{"s":"l","r":[0.5111,0.5042,0.4889,0.1833]},{"s":"l","r":[0,0.6986,0.4889,0.1833]},{"s":"l","r":[0.5111,0.6986,0.4889,0.1833]}],
    [{"s":"l","r":[0,0.1181,0.4889,0.1833]},{"s":"l","r":[0.5111,0.1181,0.4889,0.1833]},{"s":"l","r":[0,0.3125,1,0.375]},{"s":"l","r":[0,0.6986,0.4889,0.1833]},{"s":"l","r":[0.5111,0.6986,0.4889,0.1833]}]
  ],
  "g6l0": [
    [{"s":"p","r":[0.0028,0.0028,0.4861,0.3241]},{"s":"p","r":[0.5111,0.0028,0.4861,0.3241]},{"s":"p","r":[0.0028,0.338,0.4861,0.3241]},{"s":"p","r":[0.5111,0.338,0.4861,0.3241]},{"s":"p","r":[0.0028,0.6731,0.4861,0.3241]},{"s":"p","r":[0.5111,0.6731,0.4861,0.3241]}],
    [{"s":"p","r":[0,0.1692,0.6574,0.4383]},{"s":"p","r":[0.6796,0.1692,0.3204,0.2136]},{"s":"p","r":[0.6796,0.3939,0.3204,0.2136]},{"s":"p","r":[0,0.6186,0.3185,0.2123]},{"s":"p","r":[0.3407,0.6186,0.3185,0.2123]},{"s":"p","r":[0.6815,0.6186,0.3185,0.2123]}],
    [{"s":"p","r":[0,0.1692,0.3185,0.2123]},{"s":"p","r":[0.3407,0.1692,0.3185,0.2123]},{"s":"p","r":[0.6815,0.1692,0.3185,0.2123]},{"s":"p","r":[0,0.3926,0.3204,0.2136]},{"s":"p","r":[0.3426,0.3926,0.6574,0.4383]},{"s":"p","r":[0,0.6173,0.3204,0.2136]}],
    [{"s":"p","r":[0.0444,0.0056,0.4444,0.2963]},{"s":"p","r":[0.5111,0.0833,0.4444,0.2963]},{"s":"p","r":[0.0444,0.313,0.4444,0.2963]},{"s":"p","r":[0.5111,0.3907,0.4444,0.2963]},{"s":"p","r":[0.0444,0.6204,0.4444,0.2963]},{"s":"p","r":[0.5111,0.6981,0.4444,0.2963]}]
  ],
  "g6l1": [
    [{"s":"l","r":[0,0.0319,1,0.375]},{"s":"p","r":[0,0.4181,0.3185,0.2123]},{"s":"p","r":[0.3407,0.4181,0.3185,0.2123]},{"s":"p","r":[0.6815,0.4181,0.3185,0.2123]},{"s":"p","r":[0,0.6415,0.4889,0.3264]},{"s":"p","r":[0.5111,0.6415,0.4889,0.3264]}],
    [{"s":"p","r":[0,0.0319,0.3185,0.2123]},{"s":"p","r":[0.3407,0.0319,0.3185,0.2123]},{"s":"p","r":[0.6815,0.0319,0.3185,0.2123]},{"s":"l","r":[0,0.2554,1,0.375]},{"s":"p","r":[0,0.6415,0.4889,0.3264]},{"s":"p","r":[0.5111,0.6415,0.4889,0.3264]}]
  ],
  "g6l2": [
    [{"s":"l","r":[0,0.0708,0.4889,0.1833]},{"s":"l","r":[0.5111,0.0708,0.4889,0.1833]},{"s":"p","r":[0,0.2653,0.4889,0.3264]},{"s":"p","r":[0.5111,0.2653,0.4889,0.3264]},{"s":"p","r":[0,0.6028,0.4889,0.3264]},{"s":"p","r":[0.5111,0.6028,0.4889,0.3264]}],
    [{"s":"l","r":[0,0.091,0.625,0.2347]},{"s":"p","r":[0.6472,0.091,0.3528,0.2347]},{"s":"p","r":[0,0.3368,0.3528,0.2347]},{"s":"l","r":[0.375,0.3368,0.625,0.2347]},{"s":"p","r":[0,0.5826,0.4889,0.3264]},{"s":"p","r":[0.5111,0.5826,0.4889,0.3264]}],
    [{"s":"p","r":[0,0.0778,0.3185,0.2123]},{"s":"p","r":[0.3407,0.0778,0.3185,0.2123]},{"s":"p","r":[0.6815,0.0778,0.3185,0.2123]},{"s":"l","r":[0,0.3012,1,0.375]},{"s":"l","r":[0,0.6873,0.625,0.2347]},{"s":"p","r":[0.6472,0.6873,0.3528,0.2347]}]
  ],
  "g6l3": [
    [{"s":"l","r":[0,0.1035,1,0.375]},{"s":"p","r":[0,0.4896,0.3185,0.2123]},{"s":"p","r":[0.3407,0.4896,0.3185,0.2123]},{"s":"p","r":[0.6815,0.4896,0.3185,0.2123]},{"s":"l","r":[0,0.713,0.4889,0.1833]},{"s":"l","r":[0.5111,0.713,0.4889,0.1833]}],
    [{"s":"l","r":[0,0.1035,0.4889,0.1833]},{"s":"l","r":[0.5111,0.1035,0.4889,0.1833]},{"s":"p","r":[0,0.2979,0.3185,0.2123]},{"s":"p","r":[0.3407,0.2979,0.3185,0.2123]},{"s":"p","r":[0.6815,0.2979,0.3185,0.2123]},{"s":"l","r":[0,0.5214,1,0.375]}],
    [{"s":"l","r":[0,0.1368,0.625,0.2347]},{"s":"p","r":[0.6472,0.1368,0.3528,0.2347]},{"s":"p","r":[0,0.3826,0.3528,0.2347]},{"s":"l","r":[0.375,0.3826,0.625,0.2347]},{"s":"l","r":[0,0.6285,0.625,0.2347]},{"s":"p","r":[0.6472,0.6285,0.3528,0.2347]}]
  ],
  "g6l4": [
    [{"s":"l","r":[0,0.1424,0.4889,0.1833]},{"s":"l","r":[0.5111,0.1424,0.4889,0.1833]},{"s":"p","r":[0,0.3368,0.4889,0.3264]},{"s":"p","r":[0.5111,0.3368,0.4889,0.3264]},{"s":"l","r":[0,0.6743,0.4889,0.1833]},{"s":"l","r":[0.5111,0.6743,0.4889,0.1833]}],
    [{"s":"l","r":[0,0.1625,0.625,0.2347]},{"s":"p","r":[0.6472,0.1625,0.3528,0.2347]},{"s":"l","r":[0,0.4083,0.4889,0.1833]},{"s":"l","r":[0.5111,0.4083,0.4889,0.1833]},{"s":"p","r":[0,0.6028,0.3528,0.2347]},{"s":"l","r":[0.375,0.6028,0.625,0.2347]}]
  ],
  "g6l5": [
    [{"s":"l","r":[0,0.1882,0.4889,0.1833]},{"s":"l","r":[0.5111,0.1882,0.4889,0.1833]},{"s":"l","r":[0,0.3826,0.625,0.2347]},{"s":"p","r":[0.6472,0.3826,0.3528,0.2347]},{"s":"l","r":[0,0.6285,0.4889,0.1833]},{"s":"l","r":[0.5111,0.6285,0.4889,0.1833]}],
    [{"s":"p","r":[0,0.1882,0.3528,0.2347]},{"s":"l","r":[0.375,0.1882,0.625,0.2347]},{"s":"l","r":[0,0.434,0.4889,0.1833]},{"s":"l","r":[0.5111,0.434,0.4889,0.1833]},{"s":"l","r":[0,0.6285,0.4889,0.1833]},{"s":"l","r":[0.5111,0.6285,0.4889,0.1833]}]
  ],
  "g6l6": [
    [{"s":"l","r":[0,0.2139,0.4889,0.1833]},{"s":"l","r":[0.5111,0.2139,0.4889,0.1833]},{"s":"l","r":[0,0.4083,0.4889,0.1833]},{"s":"l","r":[0.5111,0.4083,0.4889,0.1833]},{"s":"l","r":[0,0.6028,0.4889,0.1833]},{"s":"l","r":[0.5111,0.6028,0.4889,0.1833]}],
    [{"s":"l","r":[0,0.1681,0.4889,0.1833]},{"s":"l","r":[0.5111,0.2597,0.4889,0.1833]},{"s":"l","r":[0,0.3625,0.4889,0.1833]},{"s":"l","r":[0.5111,0.4542,0.4889,0.1833]},{"s":"l","r":[0,0.5569,0.4889,0.1833]},{"s":"l","r":[0.5111,0.6486,0.4889,0.1833]}]
  ]
}
```

What the compositions are (for review, not for code):

| Family | Compositions used |
|---|---|
| g1 | full-width hero; inset print; bleed left; bleed right |
| g2 | diagonal stagger (both directions); hero plus small inset; offset contact pair; stacked landscapes; landscape staircase; landscape hero plus print |
| g3 | hero over a pair; pair over a hero; three-step cascade (both directions); landscape band plus pair; mixed rows; landscape staircase |
| g4 | 2x2 grid; hero plus filmstrip (above or below); brick offset; hero with side stack; landscape sandwich; landscape zigzag; mixed checker |
| g5 | asymmetric columns 3+2 (both directions); 2-over-3 and 3-over-2 rows; hero with side stack plus band; landscape sandwich with filmstrip |
| g6 | 3x2 grid; hero with side stack plus filmstrip (both orientations); brick offset; checker; banded rows; landscape brick |

## 3. Motion language

**Clock rule.** One shared value `elapsed` (ms) drives everything. Each animated style is computed as `interpolate(clamp((elapsed - t0) / d), ...)` with an easing worklet. Do not use per-scene `withTiming`, springs or JS timers, so pause, seek and replay are exact. Use transform (`scale`, `translateX`, `translateY`) and `opacity` only. Images scale **inside** a frame with `overflow: 'hidden'`, so a push never reveals an edge.

Easings (Reanimated `Easing`): **enter** `Easing.out(Easing.cubic)`, **exit and dissolve** `Easing.inOut(Easing.cubic)`, **push and drift** `Easing.linear` (constant speed reads as camera movement; easing a long push looks like a zoom).

### 3.1 Scene timeline

Each scene `i` has a start `S` and a duration `M` (`ms` from the manifest). The local time is `τ = elapsed - S + lead`.

| Boundary (outgoing to incoming) | Transition | lead of incoming |
|---|---|---|
| single to single, same chapter | **Dissolve**: incoming opacity 0 to 1 over 700 ms on top of the outgoing scene, which holds its last frame. Ends exactly at the boundary. | 700 |
| any boundary involving a multi-photo scene, same chapter | **Dip**: outgoing opacity 1 to 0 over its last 280 ms. Incoming enters from canvas. | 0 |
| chapter boundary | Dip, then the title card (`title_ms` > 0) or the overlay on the first scene (`title_ms` = 0). Never a dissolve across chapters ("dissolve within, dip between"). | 0 |
| first scene, and after a title card | Enters from canvas | 0 |

With the 2.8 s floor, a scene is fully visible for at least 2.8 − 0.7 − 0.28 = 1.82 s, so nothing flashes by. At most two scenes are visible at once (during a dissolve), which fits "mount current and next".

### 3.2 Single-photo scenes (`g1*`)

Entry from canvas: frame opacity 0 to 1 over 700 ms. The move runs over the whole visible life `[0, M + lead]`:

| Move | Scale | Translate (fraction of frame) |
|---|---|---|
| S0 push in | 1.00 to 1.05 | 0 |
| S1 pull back | 1.05 to 1.00 | 0 |
| S2 drift | 1.04 constant | x +0.015 to −0.015 |
| S3 rise | 1.04 constant | y +0.015 to −0.015 |

Invariant: `|translate| ≤ (scale − 1) / 2`, so 0.015 ≤ 0.02 always holds. Scale never exceeds 1.05, inside the 6% limit. Origin is the centre. The name and caption (section 6) fade in at τ 280 to 980 ms, without movement.

### 3.3 Multi-photo scenes (`g2*` to `g6*`)

Tile `j` (reading order) starts entering at `j × stagger` (180 ms for k = 2 to 3, 90 ms for k = 4 to 6; doubled for E3). Each entry: opacity 0 to 1 over 700 ms plus one transform:

| Entry | Transform per tile, over the same 700 ms |
|---|---|
| E0 rise | translateY +16 dp to 0 |
| E1 settle | inner image scale 1.04 to 1.00 (frame fixed) |
| E2 converge | translateX −16 dp to 0 for tiles whose centre is left of 0.5, +16 dp to 0 otherwise |
| E3 cascade | opacity only, stagger doubled (last tile of 6 starts at 900 ms) |

Hold: the **hero** tile's inner image pushes linearly from 1.00 to 1.03 from the end of its entry to the end of the scene. Under E1 the hero instead settles 1.04 to 1.00 across the whole scene, so its direction never reverses. Uniform grids (no hero) hold still. Name chips fade in over 280 ms once their tile's entry ends. Exit: the whole scene dips over the last 280 ms (no per-tile exit).

### 3.4 Non-repetition rule (computed once in `timeline.ts`)

For global scene index `i` (0-based, title cards excluded) with manifest `variant v_i`:

`m_i = (v_i + 2·i) mod 4`. If `m_i == m_(i−1)`, then `m_i = (m_i + 1) mod 4`. Singles use `S[m_i]` and multi-photo scenes use `E[m_i]`.

Within a chapter, `v` rises by 1 per scene, so `m` steps by 3 and cycles through all four moves (0, 3, 2, 1). Across chapters the second clause prevents a repeat. The template de-duplication in 2.1 means two consecutive scenes never share both template and move.

### 3.5 Budget per frame

At most 6 tiles, or 2 singles during a dissolve, plus chrome. Mount only the current and next scene. No shadows on tiles. No layout animation: rects are computed once per scene from the box size.

## 4. Chapter introductions

### 4.1 Title card (`title_ms` 1200 or 1500)

Full stage on `storyCanvas`. The content block is centred horizontally, with its centre at 42% of the stage height:

| Element | Spec |
|---|---|
| Chapter mark | 56 dp wide, built from Views like `LogoMark` (sun = `Colors.dark.accent` disc, horizon = 2 dp `Colors.dark.primary` line, clipped by an `overflow: hidden` container whose bottom edge is the horizon) |
| Name | "Morning", "Afternoon", "Evening", "Night": `Type.display` (serif 40/46), `storyText`, maxScale 1.3 |
| Secondary line | first card: "Thursday 10 December · Family"; later cards: "Asha, Ben and 2 others" (the chapter's contributors). `Type.caption`, `storyTextSecondary`, one line, ellipsis |
| Gaps | mark to name 16 dp, name to line 8 dp |

Timing (ms from card start; D = `title_ms`): mark and wash 0 to 700; name opacity 0 to 1 plus translateY 8 to 0 over 90 to 790; secondary line opacity over 180 to 880; hold; whole card opacity 1 to 0 over D − 280 to D. This fits D = 1200.

| Chapter | Gesture (transform and opacity only) | Wash |
|---|---|---|
| Morning: the **dawn** | half sun rises from fully below the horizon (translateY +100% of its size to 0) over 700 ms, enter easing; horizon scaleX 0.6 to 1 | DawnBackdrop band technique (24 bands, dark `dawnStart` `#3A2218` to `storyCanvas`), top 45% of the stage, opacity 0 to 1 over 700 ms |
| Afternoon | whole sun disc above the horizon, scale 0.92 to 1.00 and opacity 0 to 1; horizon static | none |
| Evening: afterglow | half sun **sinks** from translateY 0 to +35% over the full card (linear) | same bands at opacity 0.6, fading to 0 by the exit |
| Night | no sun. Only the ring (2 dp outline in `storyTextSecondary`, 56 dp) fades in. The circle of friends at night. | none |

Component note: `DawnBackdrop` and `LogoMark` read `useTheme()`. In the player they need an explicit colour override (prop) so they render in dark colours under a light system theme. That is a small change to `src/components/ui/`.

### 4.2 Chapter overlay (`title_ms` = 0, 1 to 4 photo stories; also every chapter under reduced motion)

In the box's top band (y 0 to 0.0889, above every `g1*` rect), left-aligned with the photo frame's left edge: a 16 dp static chapter mark, an 8 dp gap, then the chapter name in `Type.title` (serif 30/38, maxScale 1.3) in `storyText`, on canvas and never over the photo. Opacity 0 to 1 plus translateY 8 to 0 over τ 180 to 880. It stays for the chapter's first scene and leaves with that scene.

## 5. The morning reveal moment

### 5.1 Home highlight card (system theme, `Card` on `backgroundElement`, `Radius.md`, `Elevation.card`, one per circle)

| State (`get_highlight_status`) | Content | Action |
|---|---|---|
| **arriving** | A DawnBackdrop band strip (48 dp) at the top of the card, with a 32 dp chapter-style mark whose half sun sits **below** the horizon (not yet risen). Title `Type.heading`: "Family". Line `Type.body` `textSecondary`: "Arrives at 8:00 AM" (from the viewer's own `reveal_at` in their zone; "Arrives tomorrow at 8:00 AM" when the date differs from today). Avatar stack (28 dp, up to 5, then "+N") with "Asha, Ben and 2 others shared". No photo, thumbnail or photo count (D6). | none (not pressable) |
| **ready** | Left: the cover thumbnail, 1:1 at 96 dp (`Radius.md`, centred cover, crop at most 25%). Right: "Yesterday in Family" (`Type.heading`; a weekday instead of "Yesterday" when older), "12 photos · 5 friends" (`Type.caption`, `textSecondary`), avatar stack 24 dp. Primary Button sm "Play". | card press or Play opens the player |
| **ready + New** (`is_new`, 24 h) | adds a "New" pill at the top right: `Type.micro`, `onPrimary` on `primary`, `Radius.pill`, padding 2/8 | same |
| no story (empty day) | **nothing rendered** for that circle (P5-D11) | none |

**Arriving to ready while Home is open** (at `reveal_at`, after refetch): the arriving content fades out over 280 ms, the sun rises (translateY to 0, 700 ms, enter easing; this is the dawn gesture), then the ready content fades in over 280 ms. Reduced motion: a 120 ms fade, with the sun already risen.

### 5.2 Transition into the player

1. On press, measure the cover thumbnail's window rect and hand it to the player through an in-memory store (not route params).
2. The player opens as a modal with no default animation. The canvas fades in over 280 ms. A copy of the cover thumbnail, placed at the measured rect, animates translate and scale over 700 ms (enter easing):
   - If the story starts with a scene (`title_ms` 0): it lands exactly on the first photo's slot. The cover is the first photo in story order (P5-D4), so it hands over seamlessly, the display image crossfades over it during the 700 ms, and the story clock starts.
   - Otherwise: it expands to the contain-fitted centre of the stage and dissolves into the first title card over 700 ms, which then starts.
3. If no rect is available (memories, deep link): skip the flight. The canvas fades in and the story starts.
4. Reduced motion: no flight. A 120 ms fade, then manual mode (section 7).

## 6. Attribution and captions

| Context | Placement | Style | Truncation |
|---|---|---|---|
| Single-photo scene | Below the photo on canvas, 16 dp under the frame, left edge aligned with the frame: Avatar 24 dp, 8 dp gap, name | name `Type.caption` weight 600, `storyText` | 1 line, ellipsis |
| Caption (single-photo scenes only, P5-D3) | 8 dp below the name row, same left edge, width = frame width | `Type.body` (16/24) `storyText`, plain text, maxScale 1.5 | 3 lines, ellipsis (100 characters normally fit in 2 to 3 lines; the full caption is always in the viewer and collage) |
| Multi-photo tiles | Chip inside the tile, bottom-left, inset 8 dp: `storyScrim` pill (`Radius.pill`), padding 2 dp vertical and 8 dp horizontal | `Type.micro` (12/16, 500), `storyText`, maxScale 1.3 | max width = tile width − 16 dp. Tiles narrower than 128 dp show the first word of the display name, with ellipsis. |

**Captions on collage tiles (2026-12-22).** A tile that has a caption and is at least 96 x 110 dp shows a `storyScrim` band across its foot (flat translucent scrim, no gradient dependency): the contributor's name (bold micro) over the caption (`Type.micro`, or `Type.caption` on tiles at least 200 x 280 dp), 1 line on small tiles, 2 from 140 dp high and 3 from 200 dp high, truncated with an ellipsis, band at most 42% of the tile. The band fades in and rises 10 dp with its tile (same delay as the tile, none with reduced motion). Tiles without a caption, or too small, keep the name chip below. Single-photo scenes keep the name and caption under the photo, which now fade and rise too. Reading time: a scene lasts at least `1.6 s + 55 ms x characters` (at most 8 s) of its longest caption, plus 0.3 s (one photo) or 0.9 s (several), and never less than the server's planned time, so the server duration stays the minimum.

Clutter control for 4 to 6 photo scenes: chips carry no avatar and are text only. They appear only after their tile has settled (staggered with the tiles, never all at once) and never sit on a tile's top edge. Names appear on every photo even when one person contributed several tiles. Captions never appear in multi-photo scenes. `storyTextSecondary` never appears on a photo.

## 7. Progress and controls

### 7.1 Chrome band (64 dp, on canvas, never over photos)

| Element | Spec |
|---|---|
| Progress | top 8 dp, height 3 dp, `Radius.pill`. **One segment per chapter**, with width proportional to the chapter's duration (`title_ms` + scene ms), min 24 dp, 4 dp gaps (`Spacing.one`). The fill is a `storyProgressFill` bar with `scaleX` driven by the clock (left transform origin) over a `storyProgressTrack`. No per-scene ticks. **Always visible.** |
| Row (y 16, height 48) | left: circle name and date (`Type.caption`, `storyTextSecondary`, maxScale 1.3, 1 line). Right: Pause/Play and Close icon buttons, each 48 x 48 dp, icon 24 dp `storyText`, 8 dp apart |
| Auto-hide | The row (not the progress) fades to opacity 0 over 280 ms after 3 s of playback with no interaction and then ignores touches (`pointerEvents: 'none'`). While hidden, a tap in the chrome band reveals it without navigating. Never hidden while paused, on the end card, while loading, under reduced motion manual mode, or with a screen reader on. |

### 7.2 Gestures (on the stage; verify react-native-gesture-handler 3 names at implementation)

| Gesture | Action |
|---|---|
| Tap, left third (by position on screen) | previous frame, always: one step back however long the current frame has played (title cards are skipped going backward; on the first frame it starts over). Playback keeps running, or stays paused if it was paused; the frame's timer restarts |
| Tap, right two thirds | next frame (on a title card, skip to the chapter's first scene; after the last scene, the end card) |
| Horizontal swipe (about 64 dp) | left: next scene, right: previous, with the same rules as the taps and a selection haptic. The content follows a quarter of the finger's movement and settles back |
| Press and hold ≥ 280 ms | pause while held, chrome row hidden for a clean view; release resumes |
| Vertical pan down | close: the content follows the finger (translateY, plus scale 1.00 to 0.94), close past 96 dp or a fling; otherwise it springs back over 280 ms (timing, not spring) |
| Pause/Play button | toggles; label changes; keep-awake follows playback (P5-D8) |
| Close | exits; restores the Home card |

### 7.3 End card

After the last scene dips: `storyCanvas`; the dark-palette `LogoMark` 48 dp; "Thursday in Family" (`Type.title`, `storyText`); "12 photos by Asha, Ben and 3 others" (`Type.caption`, `storyTextSecondary`); Avatar row (32 dp, up to 6, then "+N"); then the buttons, full width, max 320 dp, 8 dp apart: **Replay** (primary), **Browse photos** (secondary, opens the collage), **Close** (ghost). All buttons use the `Colors.dark` variants, at least 48 dp. Entry: elements fade in with a 90 ms stagger, 700 ms each. Progress shows full. A tap on the left third returns to the last scene. Keep-awake is released.

### 7.4 Buffering (never blank)

| Situation | Behaviour |
|---|---|
| Next scene's display images not decoded at its boundary | The clock holds at the boundary. The current scene holds its last frame (no dip). After 700 ms, "Loading" (`Type.micro`, `storyTextSecondary`) fades in under the progress bar. When ready, play continues with the normal transition. |
| Display image is late but the thumbnail is decoded | The scene may start with the 360 px thumbnail in the slot (soft, never empty). The display image crossfades in over 280 ms when decoded, without restarting the scene's motion. |
| Opening, nothing decoded yet | The cover thumbnail (from the Home card cache) is centred on canvas, or for deep links the dark `LogoMark` with "Loading highlight". No tile frames are drawn until a photo can fill them. |
| Stalled 10 s | Paused state. "Still loading. Check your connection." with **Retry** (primary) and **Browse photos** (secondary). |
| Image fails to fetch or decode | Dropped on this device. The scene is re-laid out using the fallback in 2.1. A scene with no usable image is skipped. |

## 8. Interactive daily collage (system theme)

| Part | Spec |
|---|---|
| Header | date (`Type.title` serif), circle name (`Type.body`, `textSecondary`), contributor Avatar stack 28 dp, **Play story** primary button md (hidden while updating or when the manifest is unsupported) |
| Updating banner | `Banner` info variant above the grid: "This highlight is updating after a change. The story will be back shortly." No slide (opacity 280 ms; reduced motion: instant). Refetch on focus, on pull-to-refresh, and every 30 s while visible |
| Unsupported manifest | `Banner` info: "Update Ourviyo to play this story. You can still browse every photo." No Play button. |
| Sections | one per non-empty chapter: a 16 dp chapter mark plus the name (`Type.heading`), then "8 photos" (`Type.micro`, `textSecondary`). Section gap 24 dp (`Spacing.four`) |
| Grid | screen padding 16 dp, 3 columns, gutter 4 dp (`Spacing.one`). All tiles are **1:1 thumbnails** (centred cover, crop at most 25%). Tile size = (width − 32 − 8) / 3, about 117 dp on a 393 dp phone |
| Rhythm | Each section opens with a **feature row** when it has 3 or more photos: one 2x2 tile on the left and two stacked 1x1 tiles on the right. The feature tile alternates sides by chapter index, starting left. The rest are rows of three. The last row may have 1 or 2 tiles, left-aligned, with nothing drawn in the gaps. A 1-photo chapter shows one 2x2 tile. A 2-photo chapter shows two tiles of half the row width each. Each row is one virtualized list item. |
| Tile | radius `Radius.sm`, contributor Avatar 20 dp at bottom-left inset 4 dp (no names on tiles, to reduce clutter). A 12 dp caption glyph at bottom-right when a caption exists. Pressed: opacity 0.85 over 90 ms. Tap opens the viewer. |
| Loading | tiles appear as their thumbnails decode (opacity 0 to 1 over 180 ms; reduced motion: instant). Rows are measured ahead of time so nothing jumps. No grey or placeholder boxes: a row waits until its first thumbnail is ready, and the list shows a single `ActivityIndicator` footer meanwhile. |

## 9. Fullscreen viewer (system theme)

| Part | Spec |
|---|---|
| Paging | horizontal paging list of display images in collage order, `contain`, preloading the neighbours. A thumbnail sits underneath until the display image decodes. |
| Top bar | Close 48 dp (left), "3 of 24" (`Type.caption`, `textSecondary`, centre), chapter name with a 16 dp mark (right) |
| Bottom panel | on `background`, below the photo (not over it), padding 16 dp: Avatar 32 dp plus name (`Type.bodyStrong`) and capture time (`Type.micro`, `textSecondary`); the caption, full text (`Type.body`, scales freely, scrolls if needed) |
| Tap | toggles the top bar and panel (opacity 180 ms) |
| Dismiss | vertical pan down: the photo follows (translateY, scale to 0.94), the background opacity falls; closes past 96 dp or a fling, otherwise returns over 280 ms |
| Deferred | pinch zoom and double-tap zoom (P5-D13). No save or share. |

## 10. Monthly memories archive (system theme)

| Part | Spec |
|---|---|
| Header | "Memories" (`Type.title` serif) and a **Jump to month** ghost button (48 dp) |
| Circle filter | horizontal chips: "All circles", then each circle. Chip 36 dp visual inside a 48 dp hit area, `Radius.pill`. Selected: `backgroundSelected` with a `borderStrong` border and a check glyph. Unselected: `border`. Never colour alone. |
| Month headers | sticky, "December 2026" (`Type.heading`) with "12 highlights" (`Type.micro`, `textSecondary`), on `background` |
| Row | min height 88 dp, padding 12/16. Left: cover 1:1 at 72 dp, `Radius.md`. Right: "Thursday 10 December" (`Type.bodyStrong`), circle name (`Type.caption`, `textSecondary`; hidden when filtered to one circle), Avatar stack 20 dp (up to 4, then "+N") with "12 photos" (`Type.micro`). "New" pill (as on Home) when `is_new`. Pressed: `backgroundSelected`. Tap opens the player; accessibility action "Browse photos" opens the collage. |
| Jump list | bottom sheet of the months from `list_memory_months`: "December 2026 · 12", rows of 48 dp. Selecting one reloads with `p_before` = the first day of the following month. |
| Paging | keyset. Footer "Loading earlier memories" with an indicator. |
| Empty, no memories | `EmptyState` with `LogoMark`: "Your memories will gather here", "Yesterday's moments from your circles arrive as one highlight, opening for the whole circle at the same time." |
| Empty, filtered | "No highlights in Family yet." with a "Show all circles" ghost button |
| Empty days | never listed: no row, no placeholder, no "nothing shared" entry (P5-D11, D7) |

## 11. Accessibility

### 11.1 Screen reader

| Element | Label / behaviour |
|---|---|
| Player stage (one element per step, role `adjustable`; increment = next, decrement = previous) | single: "Morning. Photo by Asha. Caption: Coffee before the hike." Multi: "Morning: photos by Asha, Ben and Chen." Title card: "Morning, chapter 1 of 3." End card: its buttons |
| Announcements | each step change (manual), "Afternoon, chapter 2 of 3" at chapter changes, "End of highlight", "Loading" once after 2 s, "Highlight is updating" in the collage |
| Controls | "Pause highlight" or "Play highlight", "Close highlight", "Replay highlight", "Browse photos". The progress element (role `progressbar`): "Morning, scene 2 of 5" |
| Screen reader on at open | starts paused in manual mode (like reduced motion); the chrome never hides |
| Home card | arriving: "Family highlight arrives at 7:30 PM (the circle's shared reveal, in your time zone). Shared by Asha, Ben and 2 others." Ready: "Yesterday in Family, 12 photos, new. Play." |
| Collage tile | "Photo by Asha, morning. Caption: ...". Hint: "Opens full screen" |
| Viewer | "Photo 3 of 24 by Asha, morning", then the caption |
| Memory row | "Thursday 10 December, Family, 12 photos by Asha, Ben and 3 others, new" |

Dynamic Type in the player is capped so compositions do not break: title and chapter names 1.3x (as in `Type`), chips and chrome text 1.3x, captions 1.5x (3 lines still fit under every `g1*` rect: at least 136 dp is available beneath v0). Outside the player the `Type` defaults apply.

### 11.2 Reduced motion (`useReducedMotion`, live)

| Item | Default | Reduced motion |
|---|---|---|
| Playback | autoplay | **manual stepping**; Play available (P5-D6) |
| Title cards | animated card | replaced by the chapter overlay (4.2), static |
| Single push or drift | S0 to S3 | none (scale 1, no translate) |
| Multi entries and hero push | E0 to E3 with stagger | all tiles together, 120 ms fade |
| Dissolve and dip | 700 / 280 ms | 120 ms fade or a cut |
| Progress | continuous fill | discrete: the segment shows the scene position, no animation |
| Chrome | auto-hides | always visible |
| Home arriving to ready, cover flight | sun rise, flight | 120 ms fade, no flight |
| Viewer and player dismiss | follows the finger | the swipe still closes; a cut or 120 ms fade, no follow |
| Collage, archive, banners | 180 to 280 ms fades | instant or 120 ms |

When Play is pressed under reduced motion, playback advances on the clock with cuts or 120 ms fades only.

### 11.3 App-switcher privacy cover (P5-D12)

On the player, collage and viewer: when `AppState` becomes `inactive` or `background`, render a full-screen **opaque** overlay immediately, with no animation. In the player it is `storyCanvas` with the dark `LogoMark` 64 dp centred; elsewhere it is `Colors[scheme].background` with the themed `LogoMark`. Remove it with a 120 ms fade on `active`. It has no text and is hidden from accessibility. The player also pauses. Device verification is deferred (P5-D12).

## 12. What not to do

- No blank, black, grey, shimmer or placeholder tiles, and no "missing" slots for people who did not share. If a slot cannot be filled, re-lay out the scene.
- No randomness on the client. No layout or move chosen by `Math.random`.
- No blur, glass, gradient libraries or shadows inside the player. No `storyTextSecondary` on photos.
- No scale above 1.05, no Ken Burns pans past the overscan, no spins, flips, 3D, bounces or springs on story content.
- No two consecutive scenes with the same move, and no transition shorter than 280 ms except under reduced motion.
- No captions or avatars on multi-photo tiles, no counts or photos before reveal, no text over the top 64 dp chrome band.
- No per-scene `withTiming` or JS `setTimeout` animation. Everything derives from the one clock.
- No layout, width or height animation. Rects are computed once per scene.
- No autoplay under reduced motion or with a screen reader on at open.
- No light canvas in the player, whatever the system theme.
