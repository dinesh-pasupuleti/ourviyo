import { OFFENSIVE_MESSAGE, hasOffensiveWords } from '../safety/filter.ts';

export const NAME_MAX = 50;
/** Control and bidirectional-override characters allow impersonation; the server rejects them too. */
export const NAME_FORBIDDEN = /[\u0000-\u001F\u007F-\u009F\u061C\u200B-\u200F\u2028\u2029\u202A-\u202E\u2066-\u2069\uFEFF]/;

export type OnboardingInput = { displayName: string; timeZone: string | null; ageConfirmed: boolean };
export type OnboardingErrors = { displayName?: string; timeZone?: string; ageConfirmed?: string };

/** Mirrors the server rules (1 to 50 characters after trimming, a supported zone, the 18+ declaration). */
export function validateOnboarding(input: OnboardingInput, isZone: (tz: string) => boolean): OnboardingErrors {
  const errors: OnboardingErrors = {};
  const name = input.displayName.trim();
  if (name.length < 1) errors.displayName = 'Enter the name your friends know you by.';
  else if (name.length > NAME_MAX) errors.displayName = `Keep it to ${NAME_MAX} characters or fewer.`;
  else if (NAME_FORBIDDEN.test(input.displayName)) errors.displayName = 'Use letters, numbers and normal punctuation only.';
  else if (hasOffensiveWords(name)) errors.displayName = OFFENSIVE_MESSAGE;
  if (!input.timeZone || !isZone(input.timeZone)) errors.timeZone = 'Choose your time zone.';
  if (!input.ageConfirmed) errors.ageConfirmed = 'Please confirm your age and agreement to continue.';
  return errors;
}
