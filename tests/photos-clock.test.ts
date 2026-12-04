import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createRecheckBudget, RECHECK_DELAYS_MS, startBoundaryTimers, TICK_MS, type BoundaryPlan, type Timers } from '../src/features/photos/boundary-refresh.ts';
import { buildDestinationRows, nextOptionBoundary, pruneSelection, captureSelection } from '../src/features/photos/destinations.ts';
import { boundaryAnnouncement, buildCircleDay, deleteNote, DELETE_FREES_NOTE, DELETE_NOTE, momentActions, momentEndedText, type SectionRow } from '../src/features/photos/sections.ts';
import { deviceInstant, serverNow } from '../src/features/photos/server-clock.ts';
import type { Contribution, SubmissionOption } from '../src/features/photos/types.ts';

const at = (iso: string) => Date.parse(iso);
const MIN = 60_000;
const SS = at('2026-12-01T10:30:00Z');
const SE = at('2026-12-01T15:00:00Z');
const SERVER = at('2026-12-01T14:50:00Z'); // 10 minutes before the section ends

test('server time is server_now plus elapsed device time; the device clock is only a fallback', () => {
  const anchor = { serverNowMs: SERVER, fetchedAtMs: 5_000 };
  assert.equal(serverNow(anchor, 5_000), SERVER);
  assert.equal(serverNow(anchor, 65_000), SERVER + 60_000);
  assert.equal(deviceInstant(anchor, SE), 5_000 + 10 * MIN);
  assert.equal(serverNow(undefined, 42), 42);
  assert.equal(serverNow({ serverNowMs: null, fetchedAtMs: 1 }, 42), 42);
});

for (const [name, skew] of [['20 minutes fast', 20 * MIN], ['20 minutes slow', -20 * MIN]] as const) {
  test(`a device clock ${name} still shows what the server says: open, Add, correct countdown and timers`, () => {
    const device = SERVER + skew;
    const row: SectionRow = { circleId: 'a', localDate: '2026-12-01', section: 2, sectionCount: 4, startsAtMs: SS, endsAtMs: SE, state: 'open', postId: null, postStatus: null, serverNowMs: SERVER, fetchedAtMs: device };
    const day = buildCircleDay([row], device, 'UTC');
    assert.ok(day);
    assert.equal(day.rows[0].state, 'active');
    assert.equal(day.rows[0].canAdd, true);
    assert.equal(day.activeRemaining, '10 min left');
    assert.equal(day.refreshAtMs, device + 10 * MIN);
    assert.equal(buildCircleDay([row], device + 10 * MIN, 'UTC')?.rows[0].state, 'missed');
    const o: SubmissionOption = { circleId: 'a', localDate: '2026-12-01', hasWindow: true, opensAtMs: 0, closesAtMs: SE + 600 * MIN, photoLimit: 4, used: 0, remaining: 3, sectionCount: 4, currentSection: 2, sectionStartsAtMs: SS, sectionEndsAtMs: SE, sectionAvailable: true, nextSectionStartsAtMs: SE, serverNowMs: SERVER, fetchedAtMs: device };
    const [dest] = buildDestinationRows([{ id: 'a', name: 'A' }], [o], [], { source: 'library', capture: { kind: 'instant', iso: '2026-12-01T14:45:00.000Z', local: '2026-12-01T14:45:00', offsetMinutes: 0 } }, device, 'UTC');
    assert.equal(dest.disabledReason, null);
    assert.match(dest.deadline, /10 min left/);
    assert.equal(nextOptionBoundary([o], device), device + 10 * MIN);
    assert.equal(pruneSelection(new Map([['a', captureSelection(o)]]), [o], device).dropped.length, 0);
    const mine = { circleId: 'a', localDate: '2026-12-01', section: 2, canReplace: true, canRemove: true } as Contribution;
    assert.equal(momentActions(mine, [row], device).canReplace, true);
  });
}

function fakeTimers() {
  let now = 0;
  const pending: { id: number; at: number; fn: () => void; every?: number }[] = [];
  let n = 0;
  const add = (fn: () => void, ms: number, every?: number) => {
    const id = ++n;
    pending.push({ id, at: now + ms, fn, every });
    return () => {
      const i = pending.findIndex((p) => p.id === id);
      if (i >= 0) pending.splice(i, 1);
    };
  };
  const timers: Timers = { now: () => now, setTimeout: (fn, ms) => add(fn, ms), setInterval: (fn, ms) => add(fn, ms, ms) };
  return {
    timers,
    pending,
    advance(ms: number) {
      const end = now + ms;
      for (;;) {
        const next = pending.filter((p) => p.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        now = next.at;
        if (next.every) next.at += next.every;
        else pending.splice(pending.indexOf(next), 1);
        next.fn();
      }
      now = end;
    },
  };
}

/** A screen whose server answer never moves past the boundary: every refresh produces a new answer and restarts the timers. */
function stuckScreen(plan: BoundaryPlan) {
  const f = fakeTimers();
  const budget = createRecheckBudget();
  const refreshes: number[] = [];
  let stop: () => void = () => undefined;
  const focus = (p: BoundaryPlan) => {
    stop = startBoundaryTimers(p, budget, f.timers, () => undefined, () => {
      refreshes.push(f.timers.now());
      stop();
      focus(p);
    });
  };
  focus(plan);
  return { f, budget, refreshes, blur: () => stop(), focus };
}

test('the re-check is bounded: two extra requests (30 s, then 2 min) and then silence', () => {
  const s = stuckScreen({ refreshAtMs: null, overdueBoundary: SE });
  s.f.advance(60 * MIN);
  assert.deepEqual(s.refreshes, [RECHECK_DELAYS_MS[0], RECHECK_DELAYS_MS[0] + RECHECK_DELAYS_MS[1]]);
});

test('a new boundary or a return to the foreground gets a fresh budget', () => {
  const s = stuckScreen({ refreshAtMs: null, overdueBoundary: SE });
  s.f.advance(60 * MIN);
  s.blur();
  s.focus({ refreshAtMs: null, overdueBoundary: SE + 1 });
  s.f.advance(60 * MIN);
  assert.equal(s.refreshes.length, 4);
  s.blur();
  s.budget.reset(); // foreground
  s.focus({ refreshAtMs: null, overdueBoundary: SE + 1 });
  s.f.advance(60 * MIN);
  assert.equal(s.refreshes.length, 6);
});

test('a screen that is not focused (timers stopped) never polls', () => {
  const s = stuckScreen({ refreshAtMs: 10_000, overdueBoundary: SE });
  s.blur();
  assert.equal(s.f.pending.length, 0);
  s.f.advance(60 * MIN);
  assert.equal(s.refreshes.length, 0);
});

test('the boundary timer asks once at the boundary; minute ticks never ask', () => {
  const f = fakeTimers();
  let ticks = 0;
  let asks = 0;
  startBoundaryTimers({ refreshAtMs: 5 * TICK_MS, overdueBoundary: null }, createRecheckBudget(), f.timers, () => ticks++, () => asks++);
  f.advance(20 * TICK_MS);
  assert.equal(asks, 1);
  assert.equal(ticks, 21);
});

test('announcements: only a changed state line, never the first look or a countdown', () => {
  const day = (headline: string) => ({ circleId: 'a', headline }) as unknown as NonNullable<ReturnType<typeof buildCircleDay>>;
  const names = new Map([['a', 'Family']]);
  assert.equal(boundaryAnnouncement(new Map(), [day('Moment 2 is open')], names), null);
  assert.equal(boundaryAnnouncement(new Map([['a', 'Moment 2 is open']]), [day('Moment 2 is open')], names), null);
  assert.equal(boundaryAnnouncement(new Map([['a', 'Moment 2 is open']]), [day('Moment 3 is open')], names), 'Family: Moment 3 is open');
  const row: SectionRow = { circleId: 'a', localDate: 'd', section: 1, sectionCount: 1, startsAtMs: 0, endsAtMs: 100 * MIN, state: 'open', postId: null, postStatus: null };
  assert.equal(buildCircleDay([row], MIN, 'UTC')?.headline, buildCircleDay([row], 2 * MIN, 'UTC')?.headline); // no countdown in the live line
});

test('delete wording matches the moment state', () => {
  const row: SectionRow = { circleId: 'a', localDate: 'd', section: 2, sectionCount: 4, startsAtMs: SS, endsAtMs: SE, state: 'used', postId: 'p', postStatus: 'ready' };
  const item = { circleId: 'a', localDate: 'd', section: 2, canReplace: true, canRemove: true };
  assert.equal(deleteNote(item, [row], SE - 1), DELETE_FREES_NOTE);
  assert.equal(deleteNote(item, [row], SE), DELETE_NOTE);
  assert.equal(deleteNote({ ...item, canRemove: false }, [], 0), DELETE_NOTE); // an older day
  assert.equal(deleteNote(item, [], 0), DELETE_FREES_NOTE); // server says it is still open
  assert.equal(deleteNote({ ...item, canRemove: false }, [row], SE - 1), ''); // e.g. no longer a member: claim neither
  assert.equal(deleteNote({ ...item, section: null }, [row], 0), '');
});

test('closed-moment sentence', () => {
  assert.equal(momentEndedText(SE, SS, 'UTC'), 'That moment has ended. The next opens at 3:00 PM.');
  assert.equal(momentEndedText(null, SS, 'UTC'), 'That moment has ended.');
});
