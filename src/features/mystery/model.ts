/** "Who captured this?": answers of get_mystery_photos / answer_mystery, validated at the boundary. No React. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);
const nonNegInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < 1_000_000;
const text = (v: unknown, max: number): string | null => (typeof v === 'string' && v.length > 0 ? v.slice(0, max) : null);

export type Choice = { userId: string; name: string };
export type Reveal = { correct: boolean; chosenUserId: string | null; correctUserId: string | null; correctName: string | null; caption: string | null };
export type MysteryGame = { circleId: string; circleName: string; storyId: string; localDate: string; postId: string; state: 'open' | 'answered' | 'skipped'; choices: Choice[]; reveal: Reveal | null };
export type MysteryStats = { guesses: number; correct: number; currentRun: number; bestRun: number };
export type Mystery = { games: MysteryGame[]; stats: MysteryStats };

function parseChoice(raw: unknown): Choice | null {
  if (!isRecord(raw) || !isUuid(raw.user_id)) return null;
  return { userId: raw.user_id, name: text(raw.display_name, 60) ?? 'A friend' };
}

export function parseGame(raw: unknown): MysteryGame | null {
  if (!isRecord(raw)) return null;
  const { circle_id: circleId, circle_name: circleName, story_id: storyId, local_date: localDate, post_id: postId, state, choices } = raw;
  if (!isUuid(circleId) || !isUuid(storyId) || !isUuid(postId) || typeof localDate !== 'string' || !DATE.test(localDate) || typeof circleName !== 'string') return null;
  if ((state !== 'open' && state !== 'answered' && state !== 'skipped') || !Array.isArray(choices)) return null;
  const parsed = choices.map(parseChoice);
  if (parsed.some((c) => c === null)) return null;
  const list = parsed as Choice[];
  if (list.length < 2 || list.length > 4 || new Set(list.map((c) => c.userId)).size !== list.length) return null;
  let reveal: Reveal | null = null;
  if (state === 'answered') {
    if (typeof raw.correct !== 'boolean') return null;
    reveal = {
      correct: raw.correct, chosenUserId: isUuid(raw.chosen_user_id) ? raw.chosen_user_id : null, correctUserId: isUuid(raw.correct_user_id) ? raw.correct_user_id : null,
      correctName: text(raw.correct_name, 60), caption: text(raw.caption, 400),
    };
  }
  return { circleId, circleName: circleName.slice(0, 80), storyId, localDate, postId, state, choices: list, reveal };
}

export function parseStats(raw: unknown): MysteryStats {
  const none = { guesses: 0, correct: 0, currentRun: 0, bestRun: 0 };
  if (!isRecord(raw)) return none;
  const { guesses, correct, current_run: cur, best_run: best } = raw;
  if (!nonNegInt(guesses) || !nonNegInt(correct) || !nonNegInt(cur) || !nonNegInt(best) || correct > guesses || cur > best) return none;
  return { guesses, correct, currentRun: cur, bestRun: best };
}

export function parseMystery(raw: unknown): Mystery | null {
  if (!isRecord(raw) || !Array.isArray(raw.games)) return null;
  const games = raw.games.map(parseGame).filter((g): g is MysteryGame => g !== null);
  return { games, stats: parseStats(raw.stats) };
}

export function parseAnswer(raw: unknown): Reveal | null {
  if (!isRecord(raw) || typeof raw.correct !== 'boolean') return null;
  return { correct: raw.correct, chosenUserId: null, correctUserId: isUuid(raw.correct_user_id) ? raw.correct_user_id : null, correctName: text(raw.correct_name, 60), caption: text(raw.caption, 400) };
}

/** The games still to play, in the order the server sent them. */
export const openGames = (m: Mystery | null): MysteryGame[] => (m ? m.games.filter((g) => g.state === 'open') : []);

export function statsLine(s: MysteryStats): string | null {
  if (s.guesses === 0) return null;
  const run = s.currentRun >= 2 ? ` · ${s.currentRun} in a row` : '';
  return `${s.correct} of ${s.guesses} right${run}`;
}
