import { milestoneToCelebrate } from '../social/model.ts';

export const PHOTO_MILESTONES = [100, 500, 1000, 2500, 5000, 10000] as const;

/** The highest photo milestone reached and not yet celebrated, else null. */
export function photoMilestone(total: number, celebrated: number): number | null {
  let hit: number | null = null;
  for (const m of PHOTO_MILESTONES) if (total >= m && m > celebrated) hit = m;
  return hit;
}

/** Whole years if `today` is the circle's anniversary (same month and day, at least a year on), else null. A 29 February circle celebrates on 28 February in other years. */
export function anniversaryYears(createdOn: string, today: string): number | null {
  const [cy, cm, cd] = createdOn.split('-').map(Number);
  const [ty, tm, td] = today.split('-').map(Number);
  if (!cy || !cm || !cd || !ty || !tm || !td) return null;
  const leap = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  const day = cm === 2 && cd === 29 && !leap(ty) ? 28 : cd;
  return tm === cm && td === day && ty > cy ? ty - cy : null;
}

export type Celebration = { kind: 'photos' | 'anniversary' | 'streak'; circleId: string; circleName: string; value: number; title: string; message: string };
export type CelebrationInput = {
  circleId: string; circleName: string; photoTotal: number | null; createdOn: string | null; today: string; streakCurrent: number | null;
  celebrated: { photos: number; anniversary: number; streak: number };
};

/** One celebration at a time: photo totals, then the anniversary, then the streak. Never for something already celebrated on this device. */
export function pickCelebration(i: CelebrationInput): Celebration | null {
  const base = { circleId: i.circleId, circleName: i.circleName };
  const p = i.photoTotal === null ? null : photoMilestone(i.photoTotal, i.celebrated.photos);
  if (p !== null) return { ...base, kind: 'photos', value: p, title: `${p.toLocaleString('en-US')} photos together!`, message: `${i.circleName} has shared ${p.toLocaleString('en-US')} moments. That is a lot of little memories.` };
  const y = i.createdOn ? anniversaryYears(i.createdOn, i.today) : null;
  if (y !== null && y > i.celebrated.anniversary) return { ...base, kind: 'anniversary', value: y, title: y === 1 ? 'One year together!' : `${y} years together!`, message: `${i.circleName} started a ${y === 1 ? 'year' : `${y} years`} ago today. Happy circle birthday!` };
  const s = i.streakCurrent === null ? null : milestoneToCelebrate(i.streakCurrent, i.celebrated.streak);
  if (s !== null) return { ...base, kind: 'streak', value: s, title: `${s} days in a row!`, message: `Everyone in ${i.circleName} showed up, ${s} days running.` };
  return null;
}
