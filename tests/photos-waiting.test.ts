import assert from 'node:assert/strict';
import test from 'node:test';

import { parseWaitingRows, waitingText } from '../src/features/photos/waiting.ts';

const ID = '00000000-0000-4000-8000-000000000421';
const row = { circle_id: ID, first_eligible_date: '2026-12-22', opens_at: '2026-12-22T00:30:00+00:00', server_now: '2026-12-21T14:34:34+00:00' };

test('waiting rows are validated at the boundary and bad rows are dropped', () => {
  assert.deepEqual(parseWaitingRows([row]), [{ circleId: ID, firstEligibleDate: '2026-12-22', opensAtMs: Date.parse(row.opens_at), serverNowMs: Date.parse(row.server_now) }]);
  for (const bad of [null, 'x', [null], [{ ...row, circle_id: 'nope' }], [{ ...row, first_eligible_date: '22/12/2026' }], [{ ...row, opens_at: 'soon' }], [{ ...row, server_now: 5 }], [{}]]) {
    assert.deepEqual(parseWaitingRows(bad), [], JSON.stringify(bad));
  }
  assert.equal(parseWaitingRows([row, { ...row, circle_id: 'bad' }]).length, 1);
});

test('the message names the first eligible date and time in the member time zone', () => {
  const [w] = parseWaitingRows([row]);
  assert.equal(waitingText(w, 'Asia/Kolkata').headline, 'You can start adding photos on Tuesday 22 December at 6:00 AM.');
  // the same instant read in another zone is the member's own wall clock there
  assert.equal(waitingText(w, 'America/New_York').headline, 'You can start adding photos on Monday 21 December at 7:30 PM.');
});

test('daylight saving: 06:00 local on the day clocks change', () => {
  const [w] = parseWaitingRows([{ ...row, first_eligible_date: '2027-03-14', opens_at: '2027-03-14T10:00:00+00:00' }]);
  assert.equal(waitingText(w, 'America/New_York').headline, 'You can start adding photos on Sunday 14 March at 6:00 AM.');
});

test('an unknown zone still gives the date, never a wrong time', () => {
  const [w] = parseWaitingRows([row]);
  assert.equal(waitingText(w, 'Not/AZone').headline, 'You can start adding photos on Tuesday 22 December.');
});

test('the explanation is plain and carries no personal data', () => {
  const [w] = parseWaitingRows([row]);
  const { headline, detail } = waitingText(w, 'Asia/Kolkata');
  assert.match(detail, /already ended.*next full day/);
  assert.doesNotMatch(headline + detail, /[0-9a-f]{8}-[0-9a-f]{4}|@/);
});
