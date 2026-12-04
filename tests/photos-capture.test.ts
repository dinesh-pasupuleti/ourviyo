import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CAPTURE_MESSAGES, chooseFromLibrary, openAppSettings, recoverPendingPhoto, takePhoto, type PickerPort, type PortAsset, type PortPending, type PortPermission, type PortResult } from '../src/features/photos/capture.ts';

const asset = (extra: Partial<PortAsset> = {}): PortAsset => ({ uri: 'file:///cache/ImagePicker/a.jpeg', width: 3000, height: 4000, type: 'image', ...extra });
const ok = (a: PortAsset = asset()): PortResult => ({ canceled: false, assets: [a] });
const granted: PortPermission = { granted: true, canAskAgain: true, status: 'granted' };

function port(over: Partial<PickerPort> = {}) {
  const calls: string[] = [];
  const p: PickerPort = {
    requestCameraPermission: async () => (calls.push('permission'), granted),
    launchCamera: async () => (calls.push('camera'), ok()),
    launchLibrary: async () => (calls.push('library'), ok()),
    getPending: async () => null,
    openSettings: async () => void calls.push('settings'),
    ...over,
  };
  return { p, calls };
}

test('camera: permission is requested first, then the camera; the shot gets a capture instant', async () => {
  const { p, calls } = port({ launchCamera: async () => ok(asset({ exif: { DateTimeOriginal: '2026:12:01 10:00:00' } })) });
  const at = Date.parse('2026-12-01T10:00:30Z');
  const r = await takePhoto(p, { now: () => at, serverOffsetMs: () => 0, deviceOffsetMinutes: () => 0 });
  assert.ok(r.kind === 'photo');
  assert.equal(r.photo.source, 'camera');
  assert.deepEqual(r.photo.capture, { kind: 'instant', iso: '2026-12-01T10:00:00.000Z', local: '2026-12-01T10:00:00', offsetMinutes: 0 });
  assert.deepEqual(Object.keys(r.photo).sort(), ['capture', 'height', 'recovered', 'source', 'uri', 'width']);
  assert.deepEqual(calls.slice(0, 1), ['permission']);
});

test('camera permission denied (can ask again), denied for good, and restricted', async () => {
  const mk = (perm: PortPermission) => port({ requestCameraPermission: async () => perm, launchCamera: async () => assert.fail('must not launch') });
  const a = await takePhoto(mk({ granted: false, canAskAgain: true, status: 'denied' }).p);
  assert.deepEqual(a, { kind: 'permission_denied', canAskAgain: true, message: CAPTURE_MESSAGES.denied });
  const b = await takePhoto(mk({ granted: false, canAskAgain: false, status: 'denied' }).p);
  assert.deepEqual(b, { kind: 'permission_denied', canAskAgain: false, message: CAPTURE_MESSAGES.deniedSettings });
  const c = await takePhoto(mk({ granted: false, canAskAgain: false, status: 'restricted' }).p);
  assert.equal(c.kind, 'permission_restricted');
});

test('library needs no permission and reads the exact capture instant, dropping the exif object', async () => {
  const calls: string[] = [];
  const { p } = port({
    requestCameraPermission: async () => (calls.push('permission'), granted),
    launchLibrary: async () => (calls.push('library'), ok(asset({ exif: { DateTimeOriginal: '2026:12:01 12:21:58', OffsetTimeOriginal: '+01:00', GPSLatitude: 12.3 } }))),
  });
  const r = await chooseFromLibrary(p);
  assert.ok(r.kind === 'photo');
  assert.deepEqual(calls, ['library']);
  assert.deepEqual(r.photo.capture, { kind: 'instant', iso: '2026-12-01T11:21:58.000Z', local: '2026-12-01T12:21:58', offsetMinutes: 60 });
  assert.ok(!JSON.stringify(r).includes('GPS'));
  assert.ok(!('exif' in r.photo));
});

test('library capture time shapes: local, missing, invalid', async () => {
  const kinds: [Record<string, unknown> | null | undefined, string][] = [
    [{ DateTimeOriginal: '2026:12:01 12:21:58' }, 'local'],
    [null, 'missing'],
    [undefined, 'missing'],
    [{ DateTimeOriginal: 'garbage' }, 'invalid'],
  ];
  for (const [exif, kind] of kinds) {
    const r = await chooseFromLibrary(port({ launchLibrary: async () => ok(asset({ exif })) }).p);
    assert.ok(r.kind === 'photo');
    assert.equal(r.photo.capture.kind, kind);
  }
});

test('cancellation and empty selections', async () => {
  assert.deepEqual(await chooseFromLibrary(port({ launchLibrary: async () => ({ canceled: true }) }).p), { kind: 'cancelled' });
  assert.deepEqual(await takePhoto(port({ launchCamera: async () => ({ canceled: true }) }).p), { kind: 'cancelled' });
  assert.deepEqual(await chooseFromLibrary(port({ launchLibrary: async () => ({ canceled: false, assets: [] }) }).p), { kind: 'cancelled' });
});

test('unreadable assets and thrown errors become calm errors', async () => {
  for (const a of [asset({ width: 0 }), asset({ uri: '' }), asset({ type: 'video' })]) {
    const r = await chooseFromLibrary(port({ launchLibrary: async () => ok(a) }).p);
    assert.deepEqual(r, { kind: 'error', message: CAPTURE_MESSAGES.unreadable });
  }
  const t = await chooseFromLibrary(port({ launchLibrary: async () => { throw new Error('file:///secret/path'); } }).p);
  assert.deepEqual(t, { kind: 'error', message: CAPTURE_MESSAGES.failed });
  const c = await takePhoto(port({ requestCameraPermission: async () => { throw new Error('x'); } }).p);
  assert.equal(c.kind, 'error');
});

test('Android pending-result recovery: none, recovered photo (as library), cancelled, error', async () => {
  assert.equal(await recoverPendingPhoto(port().p), null);
  const rec = await recoverPendingPhoto(port({ getPending: async (): Promise<PortPending> => ok(asset({ exif: { DateTimeOriginal: '2026:12:01 12:21:58' } })) }).p);
  assert.ok(rec && rec.kind === 'photo');
  assert.equal(rec.photo.source, 'library');
  assert.equal(rec.photo.recovered, true);
  assert.equal(rec.photo.capture.kind, 'local');
  assert.equal(await recoverPendingPhoto(port({ getPending: async () => ({ canceled: true }) }).p), null);
  const e = await recoverPendingPhoto(port({ getPending: async () => ({ code: 'E_X', message: 'file:///secret' }) }).p);
  assert.deepEqual(e, { kind: 'error', message: CAPTURE_MESSAGES.failed });
  assert.equal(await recoverPendingPhoto(port({ getPending: async () => { throw new Error('x'); } }).p), null);
});

test('open settings helper calls the port and swallows failures', async () => {
  const { p, calls } = port();
  await openAppSettings(p);
  assert.deepEqual(calls, ['settings']);
  await openAppSettings(port({ openSettings: async () => { throw new Error('x'); } }).p);
});
