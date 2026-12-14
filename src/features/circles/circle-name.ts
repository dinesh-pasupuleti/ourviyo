import { NAME_FORBIDDEN } from '../profile/validation.ts';
import { OFFENSIVE_MESSAGE, hasOffensiveWords } from '../safety/filter.ts';

export const CIRCLE_NAME_MAX = 60;

/** Mirrors the server rule (1 to 60 characters after trimming, no control or bidirectional-override characters). */
export function validateCircleName(raw: string): string | null {
  const name = raw.trim();
  if (name.length < 1) return 'Give your circle a name.';
  if (name.length > CIRCLE_NAME_MAX) return `Keep it to ${CIRCLE_NAME_MAX} characters or fewer.`;
  if (NAME_FORBIDDEN.test(raw)) return 'Use letters, numbers and normal punctuation only.';
  if (hasOffensiveWords(name)) return OFFENSIVE_MESSAGE;
  return null;
}
