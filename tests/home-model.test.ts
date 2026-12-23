import assert from 'node:assert/strict';
import { test } from 'node:test';

import { anniversaryYears, pickCelebration, photoMilestone } from '../src/features/home/milestones.ts';
import { parseMilestoneRows, parseParticipation, participationLine } from '../src/features/home/model.ts';
import { greetingFor, hourIn, periodFor } from '../src/features/home/period.ts';
import { PROMPTS, promptFor } from '../src/features/home/prompts.ts';
import { layoutUniverse } from '../src/features/home/universe.ts';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

test('the part of the day follows the hour, and the greeting says it', () => {
  assert.deepEqual([4, 5, 11, 12, 16, 17, 20, 21, 23, 0].map(periodFor), ['night', 'morning', 'morning', 'afternoon', 'afternoon', 'evening', 'evening', 'night', 'night', 'night']);
  assert.equal(greetingFor('morning', 'Dinesh'), 'Good morning, Dinesh');
  assert.equal(greetingFor('night', null), 'Good night');
  const t = Date.UTC(2026, 11, 24, 12, 0);
  assert.equal(hourIn('Asia/Kolkata', t), 17);
  assert.equal(hourIn('Europe/London', t), 12);
  assert.ok(hourIn('Not/AZone', t) >= 0);
});

test('prompts rotate daily without repeating on consecutive days, and cycle through all of them', () => {
  const days = Array.from({ length: PROMPTS.length * 2 }, (_, i) => new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10));
  for (let i = 1; i < days.length; i++) assert.notEqual(promptFor(days[i]!), promptFor(days[i - 1]!));
  assert.equal(new Set(days.slice(0, PROMPTS.length).map(promptFor)).size, PROMPTS.length);
  assert.equal(promptFor('2026-12-24'), promptFor('2026-12-24'));
});

test('friends sit around the centre without overlapping, for 1 to 20 people on small and large phones', () => {
  for (const width of [240, 280, 320, 360]) {
    for (let n = 1; n <= 20; n++) {
      const l = layoutUniverse(n, width);
      assert.equal(l.spots.length, n, `n=${n} w=${width}`);
      for (const s of l.spots) assert.ok(s.x >= -0.5 && s.y >= -0.5 && s.x + l.d <= l.size + 0.5 && s.y + l.d <= l.size + 0.5, `inside n=${n} w=${width}`);
      for (let i = 0; i < n; i++) {
        for (let j = i + 1; j < n; j++) assert.ok(Math.hypot(l.spots[i]!.x - l.spots[j]!.x, l.spots[i]!.y - l.spots[j]!.y) >= l.d * 1.02, `overlap ${i}/${j} n=${n} w=${width}`);
        const c = Math.hypot(l.spots[i]!.x + l.d / 2 - l.size / 2, l.spots[i]!.y + l.d / 2 - l.size / 2);
        assert.ok(c >= l.centre / 2 + l.d / 2 - 0.5, `clear of the centre n=${n} w=${width}`);
      }
      assert.ok(l.d >= 28);
    }
  }
});

test('photo milestones and anniversaries', () => {
  assert.equal(photoMilestone(99, 0), null);
  assert.equal(photoMilestone(100, 0), 100);
  assert.equal(photoMilestone(100, 100), null);
  assert.equal(photoMilestone(1200, 100), 1000);
  assert.equal(anniversaryYears('2025-12-24', '2026-12-24'), 1);
  assert.equal(anniversaryYears('2025-12-24', '2026-12-23'), null);
  assert.equal(anniversaryYears('2026-12-24', '2026-12-24'), null);
  assert.equal(anniversaryYears('2024-02-29', '2025-02-28'), 1);
});

test('one celebration at a time, never twice', () => {
  const base = { circleId: id(1), circleName: 'Crew', today: '2026-12-24', celebrated: { photos: 0, anniversary: 0, streak: 0 } };
  assert.equal(pickCelebration({ ...base, photoTotal: 120, createdOn: '2026-06-01', streakCurrent: 3 })?.kind, 'photos');
  assert.equal(pickCelebration({ ...base, photoTotal: 20, createdOn: '2025-12-24', streakCurrent: 3 })?.kind, 'anniversary');
  assert.equal(pickCelebration({ ...base, photoTotal: 20, createdOn: '2026-06-01', streakCurrent: 7 })?.kind, 'streak');
  assert.equal(pickCelebration({ ...base, photoTotal: 120, createdOn: '2026-06-01', streakCurrent: 3, celebrated: { photos: 100, anniversary: 0, streak: 3 } }), null);
  assert.equal(pickCelebration({ ...base, photoTotal: null, createdOn: null, streakCurrent: null }), null);
});

test('participation parsing is strict and the line is plain', () => {
  const ok = parseParticipation({ circle_id: id(1), local_date: '2026-12-24', members: [{ user_id: id(2), display_name: 'Tess', me: true, posted: true }, { user_id: id(3), display_name: 'Sam', me: false, posted: false }] });
  assert.equal(ok?.people.length, 2);
  assert.equal(parseParticipation({ circle_id: 'x', local_date: '2026-12-24', members: [] }), null);
  assert.equal(parseParticipation({ circle_id: id(1), local_date: '2026-12-24', members: [{ user_id: id(2), posted: 'yes' }] }), null);
  assert.equal(parseParticipation({ circle_id: id(1), local_date: '2026-12-24', members: [{ user_id: id(2), posted: true }, { user_id: id(2), posted: false }] }), null);
  assert.equal(participationLine(ok!.people).text, '1 of 2 posted today.');
  assert.match(participationLine([]).text, /Invite/);
  assert.match(participationLine([{ userId: id(2), name: 'A', posted: false, me: false }, { userId: id(3), name: 'B', posted: false, me: false }]).text, /Nobody has posted/);
  assert.equal(parseMilestoneRows([{ circle_id: id(1), circle_name: 'Crew', photo_total: 12, created_on: '2026-01-01' }, { circle_id: 'bad' }]).length, 1);
});
