import assert from 'node:assert/strict';
import { test } from 'node:test';

import { savePhotos, saveSummary, type SavePorts } from '../src/features/photos/save-photos.ts';
import { parseServiceStatus, retentionNotice, uploadNotice, type ServiceStatus } from '../src/features/service/status.ts';

const raw = { maintenance: false, message: null, uploads_paused: false, storage: 'ok', used_bytes: 0, user_full: false, limit_bytes: 104857600, warn_percent: 75, retention_days: null, next_deletion_at: null, expiring_soon: 0 };
const status = (patch: Record<string, unknown> = {}): ServiceStatus => parseServiceStatus({ ...raw, ...patch })!;

test('an unreadable status is ignored rather than guessed', () => {
  for (const bad of [null, [], {}, { ...raw, storage: 'lots' }, { ...raw, maintenance: 'no' }, { ...raw, used_bytes: -1 }]) assert.equal(parseServiceStatus(bad), null);
});

test('upload notices: paused first, then the service, then my own room', () => {
  assert.equal(uploadNotice(status()), null);
  assert.match(uploadNotice(status({ uploads_paused: true, storage: 'full' }))!.message, /paused/);
  assert.match(uploadNotice(status({ storage: 'full' }))!.message, /no room/);
  assert.match(uploadNotice(status({ used_bytes: 104857600, user_full: true }))!.message, /is full/);
  assert.match(uploadNotice(status({ used_bytes: 90 * 1048576 }))!.message, /nearly full/);
  assert.match(uploadNotice(status({ storage: 'warning' }))!.message, /running low/);
});

test('a retention warning appears only when photos are actually due', () => {
  const date = () => '3 March';
  assert.equal(retentionNotice(status(), date), null);
  assert.equal(retentionNotice(status({ retention_days: 90 }), date), null);
  const n = retentionNotice(status({ retention_days: 90, expiring_soon: 2, next_deletion_at: '2027-03-03T00:00:00Z' }), date);
  assert.match(n!.message, /90 days.*2 of your photos.*3 March/);
});

function ports(patch: Partial<SavePorts> = {}): SavePorts & { waits: number } {
  const p = {
    waits: 0,
    page: async (cursor: unknown) => (cursor === null ? { ids: Array.from({ length: 60 }, (_, i) => `a${i}`), next: 1 } : { ids: ['b'], next: null }),
    sign: async (ids: string[]) => ids.map((id) => ({ id, url: id })),
    allow: async () => true,
    save: async () => true,
    pause: async () => {
      p.waits++;
    },
    ...patch,
  };
  return p;
}

test('saving goes through every page and waits once when told to slow down', async () => {
  let calls = 0;
  const p = ports({ sign: async (ids) => (++calls === 2 ? 'wait' : ids.map((id) => ({ id, url: id }))) });
  const out = await savePhotos(p, () => undefined);
  assert.deepEqual(out, { saved: 61, failed: 0, stopped: null });
  assert.equal(p.waits, 1);
});

test('saving reports refusal, lost connection and partial failure honestly', async () => {
  assert.equal((await savePhotos(ports({ allow: async () => false }), () => undefined)).stopped, 'permission');
  assert.equal((await savePhotos(ports({ sign: async () => null }), () => undefined)).stopped, 'offline');
  const out = await savePhotos(ports({ save: async (url) => url !== 'b' }), () => undefined);
  assert.deepEqual([out.saved, out.failed], [60, 1]);
  assert.match(saveSummary(out).message, /60 photos\. 1 could not/);
});
