/** Optional daily photo prompts: a curated local list, one per day, the same for everyone on the same calendar day. They never affect eligibility, limits or streaks. */
export const PROMPTS: readonly string[] = [
  'Something that made you smile today.',
  'A little moment worth remembering.',
  'Your favorite part of today.',
  'Something delicious.',
  'Your view right now.',
  'Someone or something that made today easier.',
  'A small detail most people would walk past.',
  'Something you are looking forward to.',
  'The light where you are.',
  'Something that makes today feel like today.',
  'A place you always come back to.',
  'What is on your desk, table or nightstand.',
  'A color you keep noticing.',
  'Something that made you laugh.',
  'Your hands doing something you enjoy.',
  'A tiny win.',
  'Something cozy.',
  'The sky right now.',
];

const dayNumber = (localDate: string): number => {
  const [y, m, d] = localDate.split('-').map(Number);
  return Math.floor(Date.UTC(y || 1970, (m || 1) - 1, d || 1) / 86_400_000);
};

/** Deterministic rotation: consecutive days never repeat, and the list cycles through every prompt before any repeats. */
export const promptFor = (localDate: string): string => PROMPTS[((dayNumber(localDate) % PROMPTS.length) + PROMPTS.length) % PROMPTS.length]!;
