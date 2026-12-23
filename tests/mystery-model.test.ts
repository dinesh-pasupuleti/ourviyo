import assert from 'node:assert/strict';
import { test } from 'node:test';

import { openGames, parseAnswer, parseGame, parseMystery, parseStats, statsLine } from '../src/features/mystery/model.ts';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const game = (over: Record<string, unknown> = {}) => ({
  circle_id: id(1), circle_name: 'Crew', story_id: id(2), local_date: '2026-12-23', post_id: id(3), state: 'open',
  choices: [{ user_id: id(4), display_name: 'Sam' }, { user_id: id(5), display_name: 'Priya' }], ...over,
});

test('an open game carries the choices and nothing about the answer', () => {
  const g = parseGame(game());
  assert.ok(g);
  assert.equal(g.state, 'open');
  assert.equal(g.reveal, null);
  assert.equal(g.choices.length, 2);
});

test('a game needs two to four distinct valid choices', () => {
  assert.equal(parseGame(game({ choices: [{ user_id: id(4), display_name: 'Sam' }] })), null);
  assert.equal(parseGame(game({ choices: [{ user_id: id(4), display_name: 'A' }, { user_id: id(4), display_name: 'B' }] })), null);
  assert.equal(parseGame(game({ choices: Array.from({ length: 5 }, (_, i) => ({ user_id: id(10 + i), display_name: 'x' })) })), null);
  assert.equal(parseGame(game({ choices: [{ user_id: 'nope', display_name: 'A' }, { user_id: id(5), display_name: 'B' }] })), null);
  assert.equal(parseGame(game({ post_id: 'x' })), null);
  assert.equal(parseGame(game({ state: 'weird' })), null);
});

test('an answered game needs the verdict; the name and caption are optional (a deleted photo shows only right or wrong)', () => {
  assert.equal(parseGame(game({ state: 'answered' })), null);
  const g = parseGame(game({ state: 'answered', correct: false, chosen_user_id: id(5) }));
  assert.ok(g?.reveal);
  assert.equal(g.reveal.correct, false);
  assert.equal(g.reveal.correctName, null);
  const h = parseGame(game({ state: 'answered', correct: true, chosen_user_id: id(4), correct_user_id: id(4), correct_name: 'Sam', caption: 'Hi' }));
  assert.equal(h?.reveal?.caption, 'Hi');
});

test('a skipped game parses and is not offered', () => {
  const m = parseMystery({ games: [game({ state: 'skipped' })], stats: {} });
  assert.equal(m?.games[0]?.state, 'skipped');
  assert.equal(openGames(m).length, 0);
});

test('stats are sanity-checked and fall back to zero', () => {
  assert.deepEqual(parseStats({ guesses: 5, correct: 3, current_run: 2, best_run: 3 }), { guesses: 5, correct: 3, currentRun: 2, bestRun: 3 });
  assert.deepEqual(parseStats({ guesses: 2, correct: 3, current_run: 0, best_run: 0 }), { guesses: 0, correct: 0, currentRun: 0, bestRun: 0 });
  assert.deepEqual(parseStats(null), { guesses: 0, correct: 0, currentRun: 0, bestRun: 0 });
  assert.equal(statsLine({ guesses: 0, correct: 0, currentRun: 0, bestRun: 0 }), null);
  assert.equal(statsLine({ guesses: 5, correct: 3, currentRun: 1, bestRun: 3 }), '3 of 5 right');
  assert.equal(statsLine({ guesses: 5, correct: 4, currentRun: 4, bestRun: 4 }), '4 of 5 right · 4 in a row');
});

test('the whole answer keeps only valid games, and only open ones are offered', () => {
  const m = parseMystery({ games: [game(), game({ circle_id: 'bad' }), game({ circle_id: id(9), state: 'answered', correct: true })], stats: {} });
  assert.ok(m);
  assert.equal(m.games.length, 2);
  assert.equal(openGames(m).length, 1);
  assert.equal(parseMystery({ games: 'x' }), null);
  assert.deepEqual(openGames(null), []);
  assert.equal(parseAnswer({ correct: 'yes' }), null);
  assert.equal(parseAnswer({ correct: true, correct_user_id: id(4), correct_name: 'Sam', caption: null })?.correctName, 'Sam');
});
