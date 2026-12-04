import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildDestinationRows, captureSelection, nextOptionBoundary, overdueBoundary, pruneSelection, summarizeToday } from '../src/features/photos/destinations.ts';
import { explainForSection } from '../src/features/photos/eligibility.ts';
import { activeSection, buildCircleDay, buildDays, displayState, momentActions, momentLabel, MOMENT_ENDED_TEXT, nextRefreshAt, parseSectionRows, remainingText, sectionClosedText, type SectionRow, type ServerSectionState } from '../src/features/photos/sections.ts';
import type { Contribution, SubmissionOption } from '../src/features/photos/types.ts';

const H = 3_600_000;
const at = (iso: string) => Date.parse(iso);

/** Mirrors the server arithmetic: b(j) = open + floor(len * j / n), half-open sections. */
function rowsFor(open: number, close: number, n: number, over: Record<number, Partial<SectionRow>> = {}, circleId = 'a'): SectionRow[] {
  const b = (j: number) => open + Math.floor(((close - open) * j) / n);
  return Array.from({ length: n }, (_, i) => ({
    circleId, localDate: '2026-12-01', section: i + 1, sectionCount: n, startsAtMs: b(i), endsAtMs: b(i + 1),
    state: 'upcoming' as ServerSectionState, postId: null, postStatus: null, ...over[i + 1],
  }));
}
// Viewer in UTC for readable times: active day 06:00 to midnight
const OPEN = at('2026-12-01T06:00:00Z');
const CLOSE = at('2026-12-02T00:00:00Z');
const day = (rows: SectionRow[], now: number, tz = 'UTC') => {
  const d = buildCircleDay(rows, now, tz);
  assert.ok(d);
  return d;
};

test('N = 4 normal day: the four windows and the active section', () => {
  const d = day(rowsFor(OPEN, CLOSE, 4), at('2026-12-01T09:18:00Z'));
  assert.deepEqual(d.rows.map((r) => r.window), ['6:00 AM to 10:30 AM', '10:30 AM to 3:00 PM', '3:00 PM to 7:30 PM', '7:30 PM to 12:00 AM']);
  assert.deepEqual(d.rows.map((r) => r.state), ['active', 'upcoming', 'upcoming', 'upcoming']);
  assert.deepEqual(d.rows.map((r) => r.canAdd), [true, false, false, false]);
  assert.equal(d.activeRemaining, '1 h 12 min left');
  assert.equal(d.nextOpens, 'Next moment opens at 10:30 AM');
  assert.equal(d.progress, '0 of 4 moments shared');
  assert.equal(d.past.length, 0);
});

test('N = 1: one all-day section; N = 6: ended sections collapse into the compact strip', () => {
  const one = day(rowsFor(OPEN, CLOSE, 1), OPEN);
  assert.equal(one.rows.length, 1);
  assert.equal(one.rows[0].window, '6:00 AM to 12:00 AM');
  assert.equal(one.progress, '0 of 1 moment shared');
  assert.equal(one.nextOpens, null);
  const rows = rowsFor(OPEN, CLOSE, 6, { 1: { state: 'used', postId: 'p1', postStatus: 'ready' }, 2: { state: 'missed' } });
  const six = day(rows, at('2026-12-01T13:00:00Z')); // section 3 is 12:00 to 15:00
  assert.deepEqual(six.past.map((v) => [v.section, v.state]), [[1, 'shared'], [2, 'missed']]);
  assert.deepEqual(six.rows.map((v) => v.section), [3, 4, 5, 6]);
  assert.equal(six.active?.section, 3);
  assert.equal(six.progress, '1 of 6 moments shared');
});

test('boundaries: start inclusive, end exclusive', () => {
  const rows = rowsFor(OPEN, CLOSE, 4);
  const b = rows[1].startsAtMs;
  assert.equal(displayState(rows[0], b - 1), 'active');
  assert.equal(displayState(rows[0], b), 'missed');
  assert.equal(displayState(rows[1], b - 1), 'upcoming');
  assert.equal(displayState(rows[1], b), 'active');
  assert.equal(day(rows, b).active?.section, 2);
  assert.equal(day(rows, b).refreshAtMs, rows[2].startsAtMs);
  assert.equal(day(rows, b - 1).refreshAtMs, b);
  assert.equal(day(rows, CLOSE).refreshAtMs, null);
  assert.equal(day(rows, CLOSE).headline, "Today's moments have ended");
});

test('a stale "open" answer is never shown as active after its section ended', () => {
  const rows = rowsFor(OPEN, CLOSE, 4, { 1: { state: 'open' } });
  const d = day(rows, rows[0].endsAtMs + 1);
  assert.equal(d.rows[0].state, 'missed');
  assert.equal(d.rows[0].canAdd, false);
});

test('quiet period 00:00 to 06:00', () => {
  const d = day(rowsFor(OPEN, CLOSE, 4), at('2026-12-01T00:30:00Z'));
  assert.equal(d.quiet, 'Moments open at 6:00 AM');
  assert.equal(d.headline, 'Moments open at 6:00 AM');
  assert.equal(d.active, null);
  assert.equal(d.nextOpens, null);
  assert.ok(d.rows.every((r) => !r.canAdd));
  assert.equal(d.refreshAtMs, OPEN);
});

test('between sections after a used one: next opening; used/pending/missed states', () => {
  const rows = rowsFor(OPEN, CLOSE, 4, { 1: { state: 'used', postId: 'p', postStatus: 'ready' }, 2: { state: 'open', postId: 'q', postStatus: 'pending' } });
  const d = day(rows, at('2026-12-01T11:00:00Z'));
  assert.deepEqual(d.rows.map((r) => r.state), ['shared', 'uploading', 'upcoming', 'upcoming']);
  assert.equal(d.headline, 'A photo is waiting to finish');
  assert.equal(d.rows[1].label, 'Waiting to finish');
  assert.match(d.rows[1].detail ?? '', /A photo is waiting to finish\. .*expires after about 30 minutes, and by 3:00 PM at the latest/);
  assert.ok(!/being sent/.test(`${d.headline} ${d.rows[1].label} ${d.rows[1].detail}`));
  assert.equal(d.rows[1].canAdd, false);
  assert.equal(d.progress, '1 of 4 moments shared');
  // a pending post that outlived its section is never shown as shared
  assert.equal(displayState(rows[1], rows[1].endsAtMs), 'missed');
});

test('window opened mid-day: earlier sections are unavailable, not missed, and not counted', () => {
  const rows = rowsFor(OPEN, CLOSE, 4, { 1: { state: 'unavailable' }, 2: { state: 'unavailable' } });
  const d = day(rows, at('2026-12-01T16:00:00Z'));
  assert.deepEqual(d.rows.map((r) => r.state), ['unavailable', 'unavailable', 'active', 'upcoming']);
  assert.equal(d.progress, '0 of 2 moments shared');
  assert.equal(d.rows[0].label, 'Not available today');
});

test('DST-length days (17 h and 19 h) divide into equal elapsed sections', () => {
  for (const hours of [17, 19]) {
    const rows = rowsFor(OPEN, OPEN + hours * H, 4);
    const lengths = rows.map((r) => r.endsAtMs - r.startsAtMs);
    assert.ok(Math.max(...lengths) - Math.min(...lengths) <= 1);
    assert.equal(lengths.reduce((a, b) => a + b, 0), hours * H);
    assert.equal(day(rows, OPEN).rows.length, 4);
  }
  assert.equal(day(rowsFor(OPEN, OPEN + 17 * H, 4), OPEN).rows[0].window, '6:00 AM to 10:15 AM');
  assert.equal(day(rowsFor(OPEN, OPEN + 19 * H, 4), OPEN).rows[0].window, '6:00 AM to 10:45 AM');
});

test('times use the viewer zone, including across a DST change and half-hour zones', () => {
  const kolkata = day(rowsFor(at('2026-12-01T00:30:00Z'), at('2026-12-01T18:30:00Z'), 4), at('2026-12-01T00:30:00Z'), 'Asia/Kolkata');
  assert.equal(kolkata.rows[0].window, '6:00 AM to 10:30 AM');
  const summer = day(rowsFor(at('2026-07-01T10:00:00Z'), at('2026-07-02T04:00:00Z'), 4), at('2026-07-01T10:00:00Z'), 'America/New_York');
  assert.equal(summer.rows[0].window, '6:00 AM to 10:30 AM');
  const winter = day(rowsFor(at('2026-12-01T11:00:00Z'), at('2026-12-02T05:00:00Z'), 4), at('2026-12-01T11:00:00Z'), 'America/New_York');
  assert.equal(winter.rows[0].window, '6:00 AM to 10:30 AM');
  assert.equal(day(rowsFor(OPEN, CLOSE, 4), OPEN, 'Not/AZone').rows[0].window, '');
});

test('remaining time wording', () => {
  assert.equal(remainingText(72 * 60_000), '1 h 12 min left');
  assert.equal(remainingText(120 * 60_000), '2 h left');
  assert.equal(remainingText(45 * 60_000), '45 min left');
  assert.equal(remainingText(60_001), '2 min left');
  assert.equal(remainingText(59_999), 'Less than a minute left');
  assert.equal(remainingText(0), 'Ended');
});

test('grouping, next refresh instant and active section helper', () => {
  const rows = [...rowsFor(OPEN, CLOSE, 4, {}, 'a'), ...rowsFor(OPEN, CLOSE, 6, {}, 'b')];
  const days = buildDays(rows, ['b', 'a', 'none'], OPEN + 1, 'UTC');
  assert.deepEqual(days.map((d) => d.circleId), ['b', 'a']);
  assert.equal(nextRefreshAt(days), OPEN + 3 * H);
  assert.equal(nextRefreshAt([]), null);
  assert.equal(activeSection(rowsFor(OPEN, CLOSE, 4), OPEN)?.section, 1);
  assert.equal(activeSection(rowsFor(OPEN, CLOSE, 4), OPEN - 1), null);
  assert.equal(buildCircleDay([], 0, 'UTC'), null);
});

const SS = at('2026-12-01T10:30:00Z');
const SE = at('2026-12-01T15:00:00Z');
const opt = (extra: Partial<SubmissionOption> = {}): SubmissionOption => ({
  circleId: 'a', localDate: '2026-12-01', hasWindow: true, opensAtMs: OPEN - 6 * H, closesAtMs: CLOSE, photoLimit: 4, used: 0, remaining: 3,
  sectionCount: 4, currentSection: 2, sectionStartsAtMs: SS, sectionEndsAtMs: SE, sectionAvailable: true, nextSectionStartsAtMs: SE, ...extra,
});
const mine = (extra: Partial<Contribution> = {}): Contribution => ({
  postId: 'old', circleId: 'a', circleName: 'Family', localDate: '2026-12-01', slot: 2, section: 2, caption: null, capturedAtMs: null, committedAtMs: 1, width: 1, height: 1, canRemove: true, canReplace: true, ...extra,
});
// a camera shot taken at 11:00, inside moment 2
const camera = { source: 'camera' as const, capture: { kind: 'instant' as const, iso: '2026-12-01T11:00:00.000Z', local: '2026-12-01T11:00:00', offsetMinutes: 0 } };
const lib = (iso: string) => ({ source: 'library' as const, capture: { kind: 'instant' as const, iso, local: iso.slice(0, 19), offsetMinutes: 0 } });
const row = (o: SubmissionOption, photo: Parameters<typeof buildDestinationRows>[3] = camera, now = at('2026-12-01T12:00:00Z'), list: Contribution[] = [], ctx?: Parameters<typeof buildDestinationRows>[6]) =>
  buildDestinationRows([{ id: 'a', name: 'Family' }], [o], list, photo, now, 'UTC', ctx)[0];

test('picker: active section window and remaining time', () => {
  const r = row(opt());
  assert.equal(r.disabledReason, null);
  assert.equal(r.quota, 'Moment 2 of 4');
  assert.equal(r.deadline, '10:30 AM to 3:00 PM, 3 h left');
});

test('picker: used section offers replace only when the server allows it; pending is not replaceable', () => {
  const used = opt({ sectionAvailable: false });
  assert.equal(row(used, camera, undefined, [mine()]).replacePostId, 'old');
  for (const list of [[], [mine({ canReplace: false })], [mine({ section: 1 })], [mine({ circleId: 'b' })]]) {
    const r = row(used, camera, undefined, list);
    assert.equal(r.replacePostId, null);
    assert.match(r.disabledReason ?? '', /already shared your photo for this moment/);
  }
  const pending = row(used, camera, undefined, [], { sections: [{ circleId: 'a', localDate: '2026-12-01', section: 2, sectionCount: 4, startsAtMs: SS, endsAtMs: SE, state: 'open', postId: 'p', postStatus: 'pending' }], quietCircles: new Set() });
  assert.match(pending.disabledReason ?? '', /waiting to finish.*by 3:00 PM at the latest/);
});

test('picker: no active section, quiet period, last section over, and a boundary crossed while on screen', () => {
  const none = opt({ currentSection: null, sectionStartsAtMs: null, sectionEndsAtMs: null, sectionAvailable: false, nextSectionStartsAtMs: OPEN });
  assert.equal(row(none, camera, at('2026-12-01T03:00:00Z'), [], { sections: [], quietCircles: new Set(['a']) }).disabledReason, 'Moments open at 6:00 AM.');
  assert.match(row({ ...none, nextSectionStartsAtMs: SE }).disabledReason ?? '', /Next moment opens at 3:00 PM/);
  assert.match(row({ ...none, nextSectionStartsAtMs: null }).disabledReason ?? '', /no more moments today/);
  const inTime = lib('2026-12-01T11:00:00Z');
  assert.equal(row(opt({ nextSectionStartsAtMs: null }), inTime, SE).disabledReason, 'This moment closed at 3:00 PM. There are no more moments today.');
  assert.equal(row(opt({ nextSectionStartsAtMs: SE + H }), inTime, SE).disabledReason, 'This moment closed at 3:00 PM. The next one opens at 4:00 PM.');
  assert.match(row(opt(), camera, SE).disabledReason ?? '', /belongs to a section that has ended/);
  assert.equal(row(opt(), camera, SE - 1).disabledReason, null);
});

test('gallery eligibility is judged against each circle ACTIVE section, with the camera as the alternative', () => {
  const early = row(opt(), lib('2026-12-01T09:00:00Z'));
  assert.equal(early.disabledReason, 'This photo was taken before the current moment began (10:30 AM). Take a new photo with the camera instead.');
  assert.ok(early.offerCamera);
  assert.equal(row(opt(), lib('2026-12-01T10:30:00Z')).disabledReason, null); // start is inclusive
  assert.match(row(opt(), lib('2026-12-01T12:30:00Z')).disabledReason ?? '', /future/);
  assert.equal(explainForSection(lib('2026-12-01T15:00:00Z').capture, { opensAtMs: SS, closesAtMs: SE }, SE + H, 'UTC').level, 'blocked'); // end exclusive
  const local = row(opt(), { source: 'library', capture: { kind: 'local', local: '2026-12-01T09:00:00' } });
  assert.equal(local.disabledReason, null);
  assert.match(local.note ?? '', /check when this photo was taken/);
  for (const capture of [{ kind: 'missing' as const }, { kind: 'invalid' as const, reason: 'x' }]) {
    const r = row(opt(), { source: 'library', capture });
    assert.ok(r.offerCamera && r.disabledReason);
  }
  // independent per circle: the same photo is fine in a circle whose section started earlier
  const two = buildDestinationRows([{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }], [opt(), opt({ circleId: 'b', sectionStartsAtMs: OPEN, sectionCount: 1, currentSection: 1, sectionEndsAtMs: CLOSE })], [], lib('2026-12-01T09:00:00Z'), at('2026-12-01T12:00:00Z'), 'UTC');
  assert.ok(two[0].disabledReason);
  assert.equal(two[1].disabledReason, null);
});

test('a gallery photo must also fit the active section when replacing', () => {
  const r = row(opt({ sectionAvailable: false }), lib('2026-12-01T09:00:00Z'), undefined, [mine()]);
  assert.equal(r.replacePostId, null);
  assert.match(r.disabledReason ?? '', /before the current moment began/);
});

test('the selection captures section and date, and is pruned when its moment changes or ends', () => {
  const o = opt();
  const sel = captureSelection(o);
  assert.deepEqual(sel.expected, { section: 2, date: '2026-12-01' });
  assert.equal(sel.endsAtMs, SE);
  assert.equal(captureSelection(opt({ sectionCount: null, currentSection: null })).expected, null); // legacy sends nothing
  const chosen = new Map([['a', sel]]);
  assert.equal(pruneSelection(chosen, [o], SE - 1).kept, chosen);
  assert.deepEqual(pruneSelection(chosen, [o], SE).dropped, ['a']);
  const moved = pruneSelection(chosen, [opt({ currentSection: 3, sectionStartsAtMs: SE, sectionEndsAtMs: SE + H })], SE + 1);
  assert.deepEqual(moved.dropped, ['a']);
  assert.equal(moved.kept.size, 0);
  assert.equal(pruneSelection(moved.kept, [], SE).dropped.length, 0); // already cleared: nothing lingers
  assert.deepEqual(pruneSelection(chosen, [], SE - 1).dropped, ['a']);
});

test('option boundaries are device instants; an ended section still reported as current is identified', () => {
  assert.equal(nextOptionBoundary([opt()], SE - H), SE);
  assert.equal(overdueBoundary([opt()], SE - 1), null);
  assert.equal(overdueBoundary([opt()], SE + 5), SE);
  assert.equal(nextOptionBoundary([], 0), null);
  assert.deepEqual(summarizeToday([opt()], 0), { kind: 'none' }); // strict circles are not in the legacy summary
});

test('closed-moment wording', () => {
  assert.equal(sectionClosedText(SS, SE, SS, 'UTC'), 'This moment closed at 10:30 AM. The next one opens at 3:00 PM.');
  assert.equal(sectionClosedText(SS, null, SS, 'UTC'), 'This moment closed at 10:30 AM.');
  assert.equal(sectionClosedText(null, SS - 1, SS, 'UTC'), 'This moment has closed.');
});

test('My photos: moment labels and truthful actions', () => {
  const rows = rowsFor(OPEN, CLOSE, 4);
  assert.equal(momentLabel(mine(), rows, 'UTC'), 'Moment 2, 10:30 AM to 3:00 PM');
  assert.equal(momentLabel(mine({ localDate: '2026-11-01' }), rows, 'UTC'), 'Moment 2');
  assert.equal(momentLabel(mine({ section: null }), rows, 'UTC'), null);
  assert.deepEqual(momentActions(mine(), rows, SE - 1), { canReplace: true, canRemove: true, explanation: null });
  assert.deepEqual(momentActions(mine(), rows, SE), { canReplace: false, canRemove: false, explanation: MOMENT_ENDED_TEXT });
  // the device clock never grants what the server denied
  assert.equal(momentActions(mine({ canReplace: false, canRemove: false }), rows, SS).canReplace, false);
  assert.match(momentActions(mine({ section: null, canReplace: false, canRemove: false }), [], 0).explanation ?? '', /delete it permanently/);
});

test('get_today_sections rows are validated at the boundary and carry the server clock anchor', () => {
  const good = { circle_id: 'c', local_date: '2026-12-01', section: 2, section_count: 4, starts_at: '2026-12-01T10:30:00+00:00', ends_at: '2026-12-01T15:00:00+00:00', state: 'open', post_id: null, post_status: null, server_now: '2026-12-01T11:00:00+00:00' };
  const [r] = parseSectionRows([good], 123);
  assert.deepEqual(r, { circleId: 'c', localDate: '2026-12-01', section: 2, sectionCount: 4, startsAtMs: SS, endsAtMs: SE, state: 'open', postId: null, postStatus: null, serverNowMs: at('2026-12-01T11:00:00Z'), fetchedAtMs: 123 });
  const bad = [null, 'x', { ...good, state: 'weird' }, { ...good, ends_at: good.starts_at }, { ...good, starts_at: 'nope' }, { ...good, section: 5 }, { ...good, section: 0 }, { ...good, section: 1.5 }, { ...good, section_count: 5 }, { ...good, section_count: 2 }, { ...good, circle_id: '' }];
  assert.deepEqual(parseSectionRows(bad, 0), []);
});

test('contradictory rows are dropped safely: duplicates, mixed counts, more than one date per circle', () => {
  const row = (section: number, over: Record<string, unknown> = {}) => ({ circle_id: 'c', local_date: '2026-12-01', section, section_count: 4, starts_at: '2026-12-01T10:30:00Z', ends_at: '2026-12-01T15:00:00Z', state: 'upcoming', ...over });
  const out = parseSectionRows([row(1), row(1), row(2, { section_count: 6 }), row(3), row(4, { local_date: '2026-11-30' }), row(2, { circle_id: 'd' })], 0);
  assert.deepEqual(out.map((r) => `${r.circleId}${r.section}`), ['c1', 'c3', 'd2']);
  assert.deepEqual(parseSectionRows([row(1, { local_date: '2026-11-30' }), row(2)], 0).map((r) => r.localDate), ['2026-12-01']);
});
