import assert from 'node:assert/strict';
import { test } from 'node:test';

import { validateCircleName } from '../src/features/circles/circle-name.ts';
import { captionError } from '../src/features/photos/lean-profile.ts';
import { validateOnboarding } from '../src/features/profile/validation.ts';
import { hasOffensiveWords, OFFENSIVE_MESSAGE } from '../src/features/safety/filter.ts';

test('offensive words are caught, including simple disguises', () => {
  for (const s of ['fuck', 'What the FUCK', 'sh1t happens', 'b!tch', 'p0rn', 'shïts']) assert.equal(hasOffensiveWords(s), true, s);
});

test('ordinary words that contain them are not caught', () => {
  for (const s of ['Scunthorpe', 'grape harvest', 'Dickens', 'classic assessment', 'Shitake? no: shiitake', 'torpedo', 'spice market', '', 'café at 8']) {
    assert.equal(hasOffensiveWords(s), false, s);
  }
});

test('names, circle names and captions use the filter', () => {
  assert.equal(validateCircleName('porn club'), OFFENSIVE_MESSAGE);
  assert.equal(captionError('total shit'), OFFENSIVE_MESSAGE);
  assert.equal(validateOnboarding({ displayName: 'asshole', timeZone: 'UTC', ageConfirmed: true }, () => true).displayName, OFFENSIVE_MESSAGE);
});
