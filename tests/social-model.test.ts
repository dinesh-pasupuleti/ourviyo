import assert from 'node:assert/strict';
import { test } from 'node:test';

import { COMMENT_MAX, countdownParts, emojiFor, milestoneToCelebrate, parseComment, parseComments, parseReactors, parseReplies, parseReply, parseThread, parseThreads, viewRepliesLabel, parseRewindRows, parseSocialRows, parseStreak, reactionTotal, relativeTime, weekLabel } from '../src/features/social/model.ts';

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

test('exactly the six reactions map to their emoji', () => {
  assert.equal(emojiFor('heart'), '❤️');
  assert.equal(emojiFor('tear'), '🥹');
});

test('social rows keep only the six keys and sane counts', () => {
  const m = parseSocialRows([
    { post_id: U(1), reactions: { heart: 2, fire: 1, thumbs: 9, laugh: -1, wow: 1.5 }, mine: 'fire', comment_count: 3 },
    { post_id: 'nope', reactions: {}, mine: null, comment_count: 0 },
    { post_id: U(2), reactions: null, mine: 'bogus', comment_count: -2 },
  ]);
  assert.equal(m.size, 2);
  const a = m.get(U(1))!;
  assert.deepEqual(a.counts, { heart: 2, fire: 1 });
  assert.equal(a.mine, 'fire');
  assert.equal(reactionTotal(a), 3);
  assert.equal(m.get(U(2))!.mine, null);
  assert.equal(m.get(U(2))!.comments, 0);
  assert.equal(parseSocialRows('x').size, 0);
});

test('reactors and comments are validated and de-duplicated', () => {
  assert.equal(parseReactors([{ user_id: U(1), display_name: 'Asha', reaction: 'heart' }, { user_id: U(2), reaction: 'zzz' }, null]).length, 1);
  const c = { id: U(5), user_id: U(1), display_name: 'Asha', body: 'Lovely', created_at: '2026-06-15T10:00:00Z', mine: true };
  assert.equal(parseComment(c)?.mine, true);
  assert.equal(parseComment({ ...c, body: '' }), null);
  assert.equal(parseComment({ ...c, body: 'x'.repeat(COMMENT_MAX + 1) }), null);
  assert.equal(parseComments([c, c, { ...c, id: U(6) }]).length, 2);
  assert.equal(parseComment({ ...c, display_name: '' })?.displayName, 'Member');
});

test('relative time wording', () => {
  const now = Date.parse('2026-06-15T12:00:00Z');
  assert.equal(relativeTime(now - 10_000, now), 'just now');
  assert.equal(relativeTime(now - 5 * 60_000, now), '5 min ago');
  assert.equal(relativeTime(now - 3 * 3_600_000, now), '3 h ago');
  assert.equal(relativeTime(now - 30 * 3_600_000, now), 'Yesterday');
  assert.equal(relativeTime(now + 5_000, now), 'just now');
});

test('streak parsing and milestones', () => {
  assert.deepEqual(parseStreak([{ current_streak: 4, longest_streak: 9, today_complete: true, last_complete_date: '2026-06-14' }]), { current: 4, longest: 9, todayComplete: true, lastCompleteDate: '2026-06-14' });
  assert.equal(parseStreak([{ current_streak: 5, longest_streak: 2, today_complete: false, last_complete_date: null }]), null);
  assert.equal(parseStreak([]), null);
  assert.equal(milestoneToCelebrate(2, 0), null);
  assert.equal(milestoneToCelebrate(3, 0), 3);
  assert.equal(milestoneToCelebrate(3, 3), null);
  assert.equal(milestoneToCelebrate(8, 3), 7);
  assert.equal(milestoneToCelebrate(31, 0), 30);   // jumped past some: the highest reached
  assert.equal(milestoneToCelebrate(0, 7), null);
});

test('rewind rows and week labels', () => {
  const rows = parseRewindRows([{ rewind_id: U(1), circle_id: U(2), circle_name: 'Family', week_start: '2026-12-14', photo_total: 30, moment_count: 12, cover_post_id: U(3) }, { rewind_id: 'x' }]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.momentCount, 12);
  assert.equal(weekLabel('2026-12-14'), '14–20 December');
  assert.equal(weekLabel('2026-12-28'), '28 December – 3 January');
});

test('countdown wording and the next change', () => {
  assert.equal(countdownParts(5 * 3_600_000 + 12 * 60_000 - 30_000).text, '5 h 12 min');
  assert.equal(countdownParts(3 * 3_600_000).text, '3 h');
  assert.equal(countdownParts(12 * 60_000).text, '12 min');
  assert.equal(countdownParts(61_000).text, '61 s');
  assert.equal(countdownParts(0).text, 'now');
  assert.equal(countdownParts(-5).nextTickMs, 0);
  // never reads 0 min while waiting; rolls over exactly at the minute
  assert.equal(countdownParts(100_000).text, '2 min');
  assert.equal(countdownParts(100_000).nextTickMs, 10_000);        // seconds phase begins at 90 s
  assert.equal(countdownParts(10 * 60_000 + 5_000).nextTickMs, 5_000);
  assert.equal(countdownParts(45_300).nextTickMs, 300);
  assert.ok(countdownParts(7 * 3_600_000).nextTickMs <= 60_000);
});

test('threads: live comments, neutral placeholders and per-viewer reply counts', () => {
  const live = { id: U(1), user_id: U(9), display_name: 'Ann', body: 'hi', created_at: '2026-12-20T10:00:00Z', mine: false, reply_count: 2, unavailable: false };
  const gone = { id: U(2), user_id: null, display_name: null, body: '', created_at: '2026-12-20T09:00:00Z', mine: false, reply_count: 1, unavailable: true };
  const t = parseThreads([live, gone, live, { ...live, id: 'bad' }, { ...gone, id: U(3), user_id: U(8), display_name: 'Leak', body: 'leak' }]);
  assert.equal(t.length, 3, 'a duplicate and a malformed row are dropped');
  assert.deepEqual(t[1], { id: U(2), userId: null, displayName: null, body: '', createdAtMs: Date.parse('2026-12-20T09:00:00Z'), mine: false, replyCount: 1, unavailable: true });
  const leaked = t[2];
  assert.equal(leaked.unavailable, true);
  assert.equal(leaked.userId, null, 'a placeholder never carries an author, a name or text, whatever the server sends');
  assert.equal(leaked.displayName, null);
  assert.equal(leaked.body, '');
  assert.equal(parseThread({ ...live, user_id: null }), null, 'a live comment needs an author');
  assert.equal(parseThread({ ...live, reply_count: -1 })?.replyCount, 0);
  assert.equal(parseThread({ ...live, reply_count: 1.5 })?.replyCount, 0);
});

test('replies: validated; "replying to" only when the server names someone', () => {
  const r = { id: U(5), user_id: U(9), display_name: 'Bo', body: 'yes', created_at: '2026-12-20T11:00:00Z', mine: true, reply_to_name: 'Ann' };
  assert.deepEqual(parseReply(r), { id: U(5), userId: U(9), displayName: 'Bo', body: 'yes', createdAtMs: Date.parse('2026-12-20T11:00:00Z'), mine: true, replyToName: 'Ann' });
  assert.equal(parseReply({ ...r, reply_to_name: null })?.replyToName, null);
  assert.equal(parseReply({ ...r, reply_to_name: '  ' })?.replyToName, null);
  assert.equal(parseReply({ ...r, body: '' }), null);
  assert.equal(parseReply({ ...r, body: 'x'.repeat(COMMENT_MAX + 1) }), null);
  assert.equal(parseReply({ ...r, user_id: 'nope' }), null);
  assert.equal(parseReplies([r, r, { ...r, id: U(6) }, null]).length, 2);
  assert.equal(parseReplies('x').length, 0);
});

test('"View n replies" wording', () => {
  assert.equal(viewRepliesLabel(1, 0), 'View 1 reply');
  assert.equal(viewRepliesLabel(4, 0), 'View 4 replies');
  assert.equal(viewRepliesLabel(30, 20), 'View more replies');
});

test('a located comment is validated and keeps the server cursors as text', async () => {
  const { parseLocation } = await import('../src/features/social/model.ts');
  const ok = { post_id: U(1), root_id: U(2), is_reply: true, thread_before: '2026-12-23T10:00:00.123457+00:00', replies_after: '2026-12-23T10:05:00.000001+00:00' };
  assert.deepEqual(parseLocation(ok), { postId: U(1), rootId: U(2), isReply: true, threadBefore: ok.thread_before, repliesAfter: ok.replies_after });
  assert.deepEqual(parseLocation({ ...ok, is_reply: false, replies_after: undefined }), { postId: U(1), rootId: U(2), isReply: false, threadBefore: ok.thread_before, repliesAfter: null });
  for (const bad of [null, {}, { ...ok, post_id: 'x' }, { ...ok, root_id: 3 }, { ...ok, thread_before: 'soon' }, { ...ok, replies_after: undefined }, { ...ok, is_reply: 'yes' }]) assert.equal(parseLocation(bad), null);
});

test('how a notification target is reached: no search when it is loaded, a lookup only when needed', async () => {
  const { planFocus, HIGHLIGHT_HOLD_MS } = await import('../src/features/social/focus.ts');
  const base = { replyPage: 20, threadId: 'T', loadedReplyIds: [] as string[] };
  assert.equal(HIGHLIGHT_HOLD_MS, 3000);
  assert.equal(planFocus({ ...base, threadLoaded: false, replyCount: 0, itemId: 'T' }), 'locate', 'a thread beyond the loaded pages is looked up');
  assert.equal(planFocus({ ...base, threadLoaded: true, replyCount: 0, itemId: 'T' }), 'ready', 'a comment notification is just scrolled to');
  assert.equal(planFocus({ ...base, threadLoaded: true, replyCount: 3, itemId: null }), 'ready', 'an older notification (no item) opens the thread as before');
  assert.equal(planFocus({ ...base, threadLoaded: true, replyCount: 12, itemId: 'R' }), 'replies', 'a small thread: its first page holds the reply');
  assert.equal(planFocus({ ...base, threadLoaded: true, replyCount: 21, itemId: 'R' }), 'locate', 'a big thread: the reply may be beyond the first page');
  assert.equal(planFocus({ ...base, threadLoaded: true, replyCount: 21, itemId: 'R', loadedReplyIds: ['R'] }), 'ready', 'already loaded: nothing to fetch');
});
