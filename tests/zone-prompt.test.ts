import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { keepKey, sameClock, zoneToOffer } from '../src/features/profile/zone-prompt.ts';

const NOW = new Date('2026-12-21T12:00:00Z');

test('the same clock under another name is not a new zone', () => {
  assert.equal(sameClock('Asia/Kolkata', 'Asia/Calcutta', NOW), true);
  assert.equal(sameClock('America/New_York', 'America/Toronto', NOW), true);
  assert.equal(sameClock('America/New_York', 'America/Chicago', NOW), false);
  assert.equal(sameClock('Europe/London', 'UTC', NOW), false);   // equal in winter, one hour apart in summer
  assert.equal(sameClock('Not/AZone', 'Asia/Kolkata', NOW), false);
});

test('nothing is offered when the zones match, the device zone is unusable, or there is no saved zone', () => {
  assert.equal(zoneToOffer('Asia/Kolkata', 'Asia/Kolkata', null, NOW), null);
  assert.equal(zoneToOffer('Asia/Calcutta', 'Asia/Kolkata', null, NOW), null);
  for (const bad of [null, undefined, '', 'GMT+1', 'Mars/Olympus']) assert.equal(zoneToOffer(bad, 'Asia/Kolkata', null, NOW), null, String(bad));
  assert.equal(zoneToOffer('Asia/Tokyo', null, null, NOW), null);
  assert.equal(zoneToOffer('Asia/Tokyo', '', null, NOW), null);
});

test('a different device zone is offered, and the offer is the device zone itself', () => {
  assert.equal(zoneToOffer('Asia/Tokyo', 'Asia/Kolkata', null, NOW), 'Asia/Tokyo');
  assert.equal(zoneToOffer('America/New_York', 'Asia/Kolkata', 'something|else', NOW), 'America/New_York');
});

test('keeping is remembered for that exact pair, and a new destination asks again', () => {
  const kept = keepKey('Asia/Kolkata', 'Asia/Tokyo');
  assert.equal(zoneToOffer('Asia/Tokyo', 'Asia/Kolkata', kept, NOW), null);          // not asked again on every launch
  assert.equal(zoneToOffer('Europe/Paris', 'Asia/Kolkata', kept, NOW), 'Europe/Paris');   // a different trip
  assert.equal(zoneToOffer('Asia/Tokyo', 'America/New_York', kept, NOW), 'Asia/Tokyo');   // the saved zone changed: the old choice no longer applies
});

test('the prompt changes nothing by itself: the zone is set only from the Switch button, through the existing rpc', () => {
  const card = readFileSync(new URL('../src/features/profile/zone-prompt-card.tsx', import.meta.url), 'utf8');
  assert.equal(card.match(/setTimeZone\(/g)?.length, 1);
  assert.match(card, /onPress=\{\(\) => void change\(offer\)\}/);
  assert.match(card, /Switch to my current time zone/);
  assert.match(card, /Keep my existing time zone/);
  assert.match(card, /AppState\.addEventListener\('change'/);
  // no table writes, no direct supabase access from this file (only api.ts talks to the backend)
  assert.doesNotMatch(card, /getSupabase|\.from\(/);
});
