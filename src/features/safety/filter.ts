// A small on-device filter for offensive words in text other members see (names, circle names, captions). It is a first
// line only: it can be bypassed by a modified client and does not look at photos. Reporting and blocking are the backstop.
// Whole words only, so ordinary words that merely contain one of these are not caught.
const WORDS = [
  'fuck', 'fucker', 'fucking', 'motherfucker', 'shit', 'bitch', 'cunt', 'asshole', 'dickhead', 'slut', 'whore',
  'nigger', 'nigga', 'faggot', 'retard', 'kike', 'spic', 'chink', 'tranny',
  'porn', 'rape', 'rapist', 'pedo', 'paedo',
];
const PATTERN = new RegExp(`(?<![\\p{L}\\p{N}])(?:${WORDS.join('|')})(?:s|es)?(?![\\p{L}\\p{N}])`, 'u');

export const OFFENSIVE_MESSAGE = 'Please remove offensive language.';

export function hasOffensiveWords(raw: string): boolean {
  // fold accents and the usual digit or symbol swaps before matching
  const text = raw.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/0/g, 'o').replace(/[1!|]/g, 'i').replace(/3/g, 'e').replace(/[4@]/g, 'a').replace(/[5$]/g, 's');
  return PATTERN.test(text);
}
