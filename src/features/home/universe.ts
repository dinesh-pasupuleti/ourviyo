/** Where each friend sits around the circle's centre (Friend Universe). Pure geometry: no overlaps for up to 20 people at any width from 240 to 360. */
export type Spot = { x: number; y: number };
export type UniverseLayout = { size: number; d: number; centre: number; spots: Spot[] };

const GAP = 1.14;                                    // spacing between neighbours, as a multiple of the avatar size
const capacity = (r: number, d: number): number => Math.max(1, Math.floor(Math.PI / Math.asin(Math.min(1, (d * GAP) / (2 * r)))));

export function layoutUniverse(n: number, width: number): UniverseLayout {
  const size = Math.max(240, Math.min(340, Math.floor(width)));
  const half = size / 2;
  const count = Math.max(0, Math.min(25, n));
  for (let d = 52; d >= 28; d -= 2) {
    const r2 = half - d / 2 - 2;
    const r1 = Math.max(r2 * 0.6, r2 - d * 1.2);
    const single = Math.min(r2, half * 0.62);
    const spots: Spot[] = [];
    const put = (k: number, r: number, offset: number) => {
      for (let i = 0; i < k; i++) {
        const a = -Math.PI / 2 + offset + (i / k) * Math.PI * 2;
        spots.push({ x: half + r * Math.cos(a) - d / 2, y: half + r * Math.sin(a) - d / 2 });
      }
    };
    const centre = (r: number): number => Math.max(0, 2 * (r - d / 2 - 6));
    if (count <= capacity(single, d)) {
      put(count, single, 0);
      return { size, d, centre: Math.min(centre(single), size * 0.5), spots };
    }
    const k1 = Math.min(capacity(r1, d), Math.ceil(count * 0.4));
    const k2 = count - k1;
    if (r2 - r1 >= d * 1.05 && k2 <= capacity(r2, d) && centre(r1) >= 70) {
      put(k1, r1, 0);
      put(k2, r2, Math.PI / k2);
      return { size, d, centre: Math.min(centre(r1), size * 0.5), spots };
    }
  }
  return { size, d: 28, centre: 70, spots: [] };
}
