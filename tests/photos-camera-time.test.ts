import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CAMERA_TOLERANCE_MS, cameraCapture, exifInstants, selectCameraInstant, utcCapture, type CaptureClock, type DeviceOffset } from '../src/features/photos/camera-time.ts';
import { captureParams, recoverPendingPhoto, takePhoto, type PickedPhoto, type PickerPort, type PortAsset } from '../src/features/photos/capture.ts';
import { parseExifCaptureTime } from '../src/features/photos/capture-time.ts';
import { buildDestinationRows, captureSelection, pruneSelection } from '../src/features/photos/destinations.ts';
import { CLOCK_MAX_AGE_MS, forgetServerClock, freshServerOffsetMs, rememberServerClock } from '../src/features/photos/server-clock.ts';
import { infoForCode, removalMessage, SECTION_ENDED_MESSAGE } from '../src/features/photos/submission-errors.ts';
import { createRunner, type CaptureParams, type RunnerApi } from '../src/features/photos/submission-runner.ts';
import type { Destination } from '../src/features/photos/submission-machine.ts';
import type { SectionRow } from '../src/features/photos/sections.ts';
import type { Contribution, SubmissionOption } from '../src/features/photos/types.ts';

const at = (iso: string) => Date.parse(iso);
const S = 1000;
const MIN = 60 * S;
const H = 60 * MIN;
const OPENED = at('2026-12-01T10:28:00Z');
const RETURNED = at('2026-12-01T10:33:00Z');
const session = { openedAtMs: OPENED, returnedAtMs: RETURNED };
const utc: DeviceOffset = () => 0;
const plus = (minutes: number): DeviceOffset => () => minutes;
const exif = (wall: string, offset?: string) => parseExifCaptureTime({ DateTimeOriginal: wall, ...(offset ? { OffsetTimeOriginal: offset } : {}) });
const pick = (e: ReturnType<typeof exif>, off: DeviceOffset = utc) => selectCameraInstant(e, session, RETURNED, off);

test('EXIF consistent with the camera session is used: tolerance before opening only; never after the camera returned', () => {
  assert.equal(pick(exif('2026:12:01 10:31:00', '+00:00')), at('2026-12-01T10:31:00Z'));
  assert.equal(pick(exif('2026:12:01 16:01:00', '+05:30')), at('2026-12-01T10:31:00Z'));
  assert.equal(pick(exif('2026:12:01 10:26:00', '+00:00')), OPENED - CAMERA_TOLERANCE_MS);
  assert.equal(pick(exif('2026:12:01 10:33:00', '+00:00')), RETURNED);
  assert.equal(pick(exif('2026:12:01 10:35:00', '+00:00')), OPENED); // after return: impossible, fall back to the opening time
});

test('EXIF inconsistent, missing or unreadable falls back to the moment the camera was OPENED, never the return', () => {
  for (const e of [exif('2026:12:01 10:25:59', '+00:00'), exif('2026:12:01 10:35:01', '+00:00'), exif('2026:11:01 10:31:00', '+00:00'), exif('garbage'), parseExifCaptureTime(null), parseExifCaptureTime({})]) {
    assert.equal(pick(e), OPENED);
  }
});

test('EXIF without an offset is read with the device offset at that time', () => {
  assert.equal(pick(exif('2026:12:01 16:01:00'), plus(330)), at('2026-12-01T10:31:00Z'));
  assert.equal(pick(exif('2026:12:01 10:31:00'), plus(330)), OPENED); // read in the device zone it is hours away
});

test('DST-like offsets: a fold picks the reading inside the session, a gap has no reading', () => {
  // zone is +120 before 01:00Z and +60 from then on: local 02:00 to 03:00 happens twice
  const back: DeviceOffset = (t) => (t < at('2026-10-25T01:00:00Z') ? 120 : 60);
  const folded = exif('2026:10:25 02:30:00');
  assert.deepEqual(exifInstants(folded, back), [at('2026-10-25T00:30:00Z'), at('2026-10-25T01:30:00Z')]);
  const second = { openedAtMs: at('2026-10-25T01:29:00Z'), returnedAtMs: at('2026-10-25T01:31:00Z') };
  assert.equal(selectCameraInstant(folded, second, second.returnedAtMs, back), at('2026-10-25T01:30:00Z'));
  const both = { openedAtMs: at('2026-10-25T00:00:00Z'), returnedAtMs: at('2026-10-25T02:00:00Z') };
  assert.equal(selectCameraInstant(folded, both, both.returnedAtMs, back), at('2026-10-25T00:30:00Z')); // earliest: conservative
  const forward: DeviceOffset = (t) => (t < at('2026-03-29T01:00:00Z') ? 60 : 120);
  const gap = exif('2026:03:29 02:30:00');
  assert.deepEqual(exifInstants(gap, forward), []);
  const s = { openedAtMs: at('2026-03-29T01:29:00Z'), returnedAtMs: at('2026-03-29T01:31:00Z') };
  assert.equal(selectCameraInstant(gap, s, s.returnedAtMs, forward), s.openedAtMs);
});

const clock = (times: number[], serverOffset: number | null = 0, off: DeviceOffset = utc): CaptureClock => {
  const queue = [...times];
  return { now: () => queue.shift() ?? assert.fail('unexpected clock read'), serverOffsetMs: () => serverOffset, deviceOffsetMinutes: off };
};

test('a skewed device clock is corrected once; EXIF and session are compared in device time', () => {
  for (const skew of [20 * MIN, -20 * MIN]) {
    const dev = { openedAtMs: OPENED + skew, returnedAtMs: RETURNED + skew };
    const wall = new Date(at('2026-12-01T10:31:00Z') + skew).toISOString().slice(0, 19).replace(/-/g, ':').replace('T', ' ');
    assert.deepEqual(cameraCapture(exif(wall, '+00:00'), dev, clock([]), -skew), utcCapture(at('2026-12-01T10:31:00Z')));
    assert.deepEqual(cameraCapture(parseExifCaptureTime(null), dev, clock([]), -skew), utcCapture(OPENED));
  }
});

test('the value is a whole-second UTC wall clock, rounded down so it is never later than the shot', () => {
  assert.deepEqual(utcCapture(at('2026-12-01T10:29:59.999Z')), { kind: 'instant', iso: '2026-12-01T10:29:59.000Z', local: '2026-12-01T10:29:59', offsetMinutes: 0 });
});

const ticks = (wall: number, mono: number) => ({ wall: () => wall, mono: () => mono });

test('the server offset is usable only while fresh: learned recently and the device clock unchanged; otherwise unknown, never 0', () => {
  forgetServerClock();
  assert.equal(freshServerOffsetMs(ticks(0, 0)), null);
  rememberServerClock(undefined, ticks(0, 0));
  rememberServerClock({ serverNowMs: null, fetchedAtMs: 5 }, ticks(0, 0));
  assert.equal(freshServerOffsetMs(ticks(0, 0)), null);
  rememberServerClock({ serverNowMs: 1000, fetchedAtMs: 400 }, ticks(1_000_000, 5_000));
  assert.equal(freshServerOffsetMs(ticks(1_000_000 + 1_000, 5_000 + 1_000)), 600);
  assert.equal(freshServerOffsetMs(ticks(1_000_000 + CLOCK_MAX_AGE_MS, 5_000 + CLOCK_MAX_AGE_MS)), 600);
  assert.equal(freshServerOffsetMs(ticks(1_000_000 + CLOCK_MAX_AGE_MS + 1, 5_000 + CLOCK_MAX_AGE_MS + 1)), null); // too old
  assert.equal(freshServerOffsetMs(ticks(1_000_000 + 91_000, 5_000 + 1_000)), null); // the device clock jumped 90 s
  assert.equal(freshServerOffsetMs(ticks(1_000_000 - 90_000, 5_000 + 1_000)), null); // jumped backwards
  assert.equal(freshServerOffsetMs(ticks(1_000_000, 1_000)), null); // monotonic clock restarted
  forgetServerClock();
});

const asset = (extra: Partial<PortAsset> = {}): PortAsset => ({ uri: 'file:///cache/ImagePicker/a.jpeg', width: 30, height: 40, type: 'image', ...extra });
function port(a: PortAsset, order: string[] = []): PickerPort {
  return {
    requestCameraPermission: async () => (order.push('permission'), { granted: true, canAskAgain: true, status: 'granted' }),
    launchCamera: async () => (order.push('camera'), { canceled: false, assets: [a] }),
    launchLibrary: async () => ({ canceled: false, assets: [a] }),
    getPending: async () => ({ canceled: false, assets: [a] }),
    openSettings: async () => undefined,
  };
}
async function shot(a: PortAsset, c: CaptureClock, order?: string[]): Promise<PickedPhoto> {
  const r = await takePhoto(port(a, order), c);
  assert.ok(r.kind === 'photo');
  return r.photo;
}

test('takePhoto reads the clock immediately around the camera and keeps nothing of the exif object', async () => {
  const order: string[] = [];
  const times = [OPENED, RETURNED];
  const c: CaptureClock = { now: () => (order.push('now'), times.shift() ?? 0), serverOffsetMs: () => 0, deviceOffsetMinutes: utc };
  const p = await shot(asset({ exif: { DateTimeOriginal: '2026:12:01 10:31:00', GPSLatitude: 12.3, Make: 'secret' } }), c, order);
  assert.deepEqual(order, ['permission', 'now', 'camera', 'now']);
  assert.deepEqual(p.capture, utcCapture(at('2026-12-01T10:31:00Z')));
  assert.ok(!/GPS|secret|exif/i.test(JSON.stringify(p)));
  const none = await shot(asset(), clock([OPENED, RETURNED], 5 * MIN));
  assert.deepEqual(none.capture, utcCapture(OPENED + 5 * MIN));
});

test('recovered result (no opening time): only its own readable, non-future EXIF time; never a substitute; no correction', async () => {
  const recover = async (e: Record<string, unknown> | null) => {
    const r = await recoverPendingPhoto(port(asset({ exif: e })), clock([RETURNED], 7 * H));
    assert.ok(r && r.kind === 'photo');
    assert.equal(r.photo.source, 'library');
    return r.photo.capture;
  };
  assert.deepEqual(await recover({ DateTimeOriginal: '2026:12:01 10:00:00', OffsetTimeOriginal: '+00:00' }), exif('2026:12:01 10:00:00', '+00:00'));
  assert.deepEqual(await recover({ DateTimeOriginal: '2026:12:01 10:00:00' }), exif('2026:12:01 10:00:00'));
  assert.deepEqual(await recover(null), { kind: 'missing' });
  assert.deepEqual(await recover({ DateTimeOriginal: '2026:12:01 18:00:00', OffsetTimeOriginal: '+00:00' }), { kind: 'missing' });
  assert.equal((await recover({ DateTimeOriginal: 'garbage' })).kind, 'invalid');
  assert.equal(selectCameraInstant(parseExifCaptureTime(null), null, RETURNED, utc), null);
});

// ===== sections =====
const SS = at('2026-12-01T10:30:00Z');
const SE = at('2026-12-01T15:00:00Z');
const opt = (extra: Partial<SubmissionOption> = {}): SubmissionOption => ({
  circleId: 'a', localDate: '2026-12-01', hasWindow: true, opensAtMs: at('2026-12-01T06:00:00Z'), closesAtMs: at('2026-12-02T08:00:00Z'), photoLimit: 4, used: 0, remaining: 3,
  sectionCount: 4, currentSection: 2, sectionStartsAtMs: SS, sectionEndsAtMs: SE, sectionAvailable: true, nextSectionStartsAtMs: SE, ...extra,
});
const third = opt({ currentSection: 3, sectionStartsAtMs: SE, sectionEndsAtMs: SE + 4 * H, nextSectionStartsAtMs: SE + 4 * H });
const cam = (ms: number) => ({ source: 'camera' as const, capture: utcCapture(ms) });
const rowFor = (o: SubmissionOption, ms: number, now: number, list: Contribution[] = [], sections: SectionRow[] = []) =>
  buildDestinationRows([{ id: 'a', name: 'Family' }], [o], list, cam(ms), now, 'UTC', { sections, quietCircles: new Set() })[0];

test('the message text is exact', () => {
  assert.equal(SECTION_ENDED_MESSAGE, 'This moment belongs to a section that has ended. Take a new photo to share in your current section.');
  for (const code of ['capture_outside_section', 'section_changed', 'section_closed']) {
    const i = infoForCode(code);
    assert.deepEqual([i.message, i.retryable, i.offerCamera], [SECTION_ENDED_MESSAGE, false, true], code);
  }
  assert.match(removalMessage('section_closed') ?? '', /can't be taken back/);
  assert.equal(removalMessage('window_closed'), null);
});

test('picker: a camera shot from a previous section is blocked and offers a new shot; the current one is accepted', () => {
  const old = rowFor(third, SE - S, SE + MIN);
  assert.deepEqual([old.disabledReason, old.offerCamera, old.replacePostId], [SECTION_ENDED_MESSAGE, true, null]);
  assert.equal(rowFor(third, SE, SE + MIN).disabledReason, null); // start inclusive
  assert.equal(rowFor(opt(), SS - S, SS + MIN).disabledReason, SECTION_ENDED_MESSAGE);
  assert.match(rowFor(opt(), SS + H, SS + MIN).disabledReason ?? '', /future/);
  // replacing does not get around it
  const mine: Contribution = { postId: 'old', circleId: 'a', circleName: 'Family', localDate: '2026-12-01', slot: 3, section: 3, caption: null, capturedAtMs: null, committedAtMs: 1, width: 1, height: 1, canRemove: true, canReplace: true };
  const rep = rowFor({ ...third, sectionAvailable: false }, SE - S, SE + MIN, [mine]);
  assert.deepEqual([rep.disabledReason, rep.replacePostId], [SECTION_ENDED_MESSAGE, null]);
});

test('picker: crossing the boundary on screen, and no open section afterwards, say the same thing', () => {
  assert.equal(rowFor(opt(), SE - MIN, SE - S).disabledReason, null);
  assert.equal(rowFor(opt(), SE - MIN, SE).disabledReason, SECTION_ENDED_MESSAGE);
  // a stale row and a shot taken after it ended: do not claim the shot is old
  assert.match(rowFor(opt(), SE + S, SE + MIN).disabledReason ?? '', /This moment closed at 3:00 PM/);
  const none = opt({ currentSection: null, sectionStartsAtMs: null, sectionEndsAtMs: null, sectionAvailable: false, nextSectionStartsAtMs: SE + H });
  const ended: SectionRow = { circleId: 'a', localDate: '2026-12-01', section: 2, sectionCount: 4, startsAtMs: SS, endsAtMs: SE, state: 'missed', postId: null, postStatus: null };
  assert.equal(rowFor(none, SE - MIN, SE + MIN, [], [ended]).disabledReason, SECTION_ENDED_MESSAGE);
  assert.match(rowFor(none, SE + S, SE + MIN, [], [ended]).disabledReason ?? '', /Next moment opens/);
});

test('picker: independent per circle, judged in server time, and legacy windows are unchanged', () => {
  const device = SE + MIN - 20 * MIN; // slow device
  const anchor = { serverNowMs: SE + MIN, fetchedAtMs: device };
  const whole = opt({ circleId: 'b', sectionCount: 1, currentSection: 1, sectionStartsAtMs: SS - H, sectionEndsAtMs: SE + 8 * H, ...anchor });
  const legacy = opt({ circleId: 'c', sectionCount: null, currentSection: null, ...anchor });
  const rows = buildDestinationRows([{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C' }], [{ ...third, ...anchor }, whole, legacy], [], cam(SE - MIN), device, 'UTC');
  assert.deepEqual(rows.map((r) => r.disabledReason), [SECTION_ENDED_MESSAGE, null, null]);
});

test('choosing after the boundary never counts an old shot for the new section', () => {
  const chosen = new Map([['a', captureSelection(opt())]]);
  assert.deepEqual(pruneSelection(chosen, [third], SE + S).dropped, ['a']);
  const again = captureSelection(third); // even a fresh choice cannot be selected: the row is disabled
  assert.deepEqual(again.expected, { section: 3, date: '2026-12-01' });
  assert.equal(rowFor(third, SE - MIN, SE + S).disabledReason, SECTION_ENDED_MESSAGE);
});

test('every circle, retry, restart and replacement sends exactly the same capture value', async () => {
  const photo = await shot(asset(), clock([OPENED, RETURNED], 3 * S)); // the clock is never read again
  const params = captureParams(photo);
  assert.deepEqual(params, { source: 'camera', local: '2026-12-01T10:28:03', offsetMinutes: 0 });
  const seen: CaptureParams[] = [];
  let calls = 0;
  const api: RunnerApi = {
    begin: async (a) => {
      seen.push(structuredClone(a.capture));
      calls++;
      if (a.circleId === 'b') return { ok: false, kind: 'server', code: 'section_already_used' };
      if (calls <= 2) return { ok: false, kind: 'server', code: 'rate_limited' };
      return { ok: false, kind: 'server', code: 'pending_expired' };
    },
    upload: async () => ({ kind: 'uploaded' }),
    commit: async () => ({ ok: true, status: 'ready' }),
    getState: async () => ({ ok: true, row: null }),
  };
  const dest = (id: string): Destination => ({ circleId: id, circleName: id, requestId: `r-${id}`, replacePostId: null, canReplace: true });
  let n = 0;
  const bytes = { bytes: new Uint8Array([1]), width: 1, height: 1 };
  const runner = createRunner({ display: bytes, thumb: bytes, dispose: () => undefined }, params, [dest('a'), dest('b')], null, { api, newId: () => `f${++n}`, now: () => 0, onChange: () => undefined });
  const settle = async () => { for (let i = 0; i < 20; i++) await new Promise<void>((r) => setImmediate(r)); };
  runner.start();
  await settle();
  runner.retry('a'); // same id
  await settle();
  runner.retry('a'); // new id
  runner.chooseReplace('b', 'old');
  await settle();
  assert.ok(seen.length >= 5, String(seen.length));
  for (const s of seen) assert.deepEqual(s, params);
});

test('library parameters keep their rules', () => {
  assert.deepEqual(captureParams({ source: 'library', capture: exif('2026:12:01 10:00:00', '+05:30') }), { source: 'library', local: '2026-12-01T10:00:00', offsetMinutes: 330 });
  assert.deepEqual(captureParams({ source: 'library', capture: exif('2026:12:01 10:00:00') }), { source: 'library', local: '2026-12-01T10:00:00' });
  assert.deepEqual(captureParams({ source: 'library', capture: { kind: 'missing' } }), { source: 'library' });
});

test('a stale or unknown server clock is synced before and after the camera, and without it the shot is refused (never guessed)', async () => {
  // fast device clock, nothing learned yet: the sync before opening provides the offset, so a shot at server 10:29 stays in 10:29
  let offsetMs: number | null = null;
  let syncs = 0;
  const times = [OPENED + 90_000, RETURNED + 90_000];
  const c: CaptureClock = { now: () => times.shift() ?? assert.fail('unexpected clock read'), serverOffsetMs: () => offsetMs, deviceOffsetMinutes: utc };
  const ok = await takePhoto(port(asset()), c, async () => { syncs++; offsetMs = -90_000; });
  assert.ok(ok.kind === 'photo' && syncs === 1);
  assert.deepEqual(ok.photo.capture, utcCapture(OPENED));
  // the sync keeps failing: fail closed with a clear message, no photo
  const r = await takePhoto(port(asset()), clock([OPENED, RETURNED], null), async () => { throw new Error('offline'); });
  assert.ok(r.kind === 'error' && /couldn't check the time/i.test(r.message));
  // stale only after a long camera session: the second sync supplies it
  let n = 0;
  let late: number | null = 0;
  const t2 = [OPENED, RETURNED];
  const c2: CaptureClock = { now: () => { const v = t2.shift() ?? 0; if (t2.length === 0) late = null; return v; }, serverOffsetMs: () => late, deviceOffsetMinutes: utc };
  const r2 = await takePhoto(port(asset()), c2, async () => { n++; late = 0; });
  assert.ok(r2.kind === 'photo' && n === 1);
});

test('an EXIF time after the camera returned is never used (it could move the shot into the next section)', () => {
  const session = { openedAtMs: OPENED, returnedAtMs: RETURNED };
  const after = new Date(RETURNED + 60_000).toISOString().slice(0, 19).replace(/-/g, ':').replace('T', ' ');
  assert.equal(selectCameraInstant(exif(after, '+00:00'), session, RETURNED, utc), OPENED);
});

test('a device clock change while the camera is open is refused (the opening time and offset would mix two clocks)', async () => {
  let wall = OPENED;
  let mono = 1_000;
  const c: CaptureClock = { now: () => wall, mono: () => mono, serverOffsetMs: () => 0, deviceOffsetMinutes: utc };
  const jump: PickerPort = { ...port(asset()), launchCamera: async () => { wall += 120_000 - 90_000; mono += 120_000; return { canceled: false, assets: [asset()] }; } };
  const r = await takePhoto(jump, c);
  assert.ok(r.kind === 'error' && /couldn't check the time/i.test(r.message));
  const steady: PickerPort = { ...port(asset()), launchCamera: async () => { wall += 120_000; mono += 120_000; return { canceled: false, assets: [asset()] }; } };
  assert.equal((await takePhoto(steady, c)).kind, 'photo');
});
