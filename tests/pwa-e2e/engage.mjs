// Engagement features in Safari's engine: reactions and comments in the viewer, the streak card, weekly rewinds in Memories, the reveal countdown.
import { readFileSync } from 'node:fs';
import * as H from './h.mjs';
const { L } = H;
const srv = H.serve();
const b = await L.webkit.launch();
const dir = new URL('../../scripts/ops/demo-photos/', import.meta.url).pathname;
const pid = (n) => `77777777-7777-4777-8777-${String(n).padStart(12, '0')}`;
const uid = (n) => `88888888-8888-4888-8888-${String(n).padStart(12, '0')}`;
const today = new Date().toISOString().slice(0, 10);
const uuid = (n) => `99999999-9999-4999-8999-${String(n).padStart(12, '0')}`;
const story = () => ({ story_id: L.STORY, circle_id: L.C1, circle_name: 'Weekend crew', local_date: today, revision: 1, updating: false, reveal_at: new Date(Date.now() - 3600e3).toISOString(),
  posts: [1, 2, 3].map((n) => ({ id: pid(n), user_id: n === 1 ? L.ME : L.FRIEND, width: 1080, height: 1440, caption: `Caption ${n}`, chapter: 'morning', order: n - 1 })),
  contributors: [{ user_id: L.ME, display_name: 'Tess' }, { user_id: L.FRIEND, display_name: 'Sam' }], manifest: null });
const img = (path, route) => route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' }, contentType: 'image/webp', body: readFileSync(`${dir}picnic.display.webp`) });
/** A fake social backend: one reaction per member and photo, comments newest first. */
function social(opts = {}) {
  const old = new Date(Date.now() - 7200e3).toISOString();
  const st = { mine: new Map(), others: { [pid(2)]: { fire: 1 } }, comments: [{ id: uuid(1), user_id: L.FRIEND, display_name: 'Sam', body: 'What a day', created_at: new Date(Date.now() - 3600e3).toISOString(), mine: false }], calls: [],
    replies: opts.replies ? [{ root: uuid(1), id: uuid(40), user_id: L.FRIEND, display_name: 'Sam', body: 'Agreed!', created_at: new Date(Date.now() - 1800e3).toISOString(), mine: false, reply_to_name: null },
                              { root: uuid(50), id: uuid(41), user_id: L.FRIEND, display_name: 'Sam', body: 'Still here', created_at: new Date(Date.now() - 900e3).toISOString(), mine: false, reply_to_name: null }] : [],
    gone: opts.replies ? [{ id: uuid(50), created_at: old }] : [] };
  const repliesOf = (root) => st.replies.filter((r) => r.root === root);
  const hook = (path, body, route, json) => {
    if (path === '/rest/v1/rpc/get_story') return json(story()), 1;
    if (path.startsWith('/img/')) return img(path, route), 1;
    if (path === '/rest/v1/rpc/get_photo_social') return json((body.p_posts ?? []).map((id) => {
      const counts = { ...(st.others[id] ?? {}) }; const m = st.mine.get(id) ?? null; if (m) counts[m] = (counts[m] ?? 0) + 1;
      return { post_id: id, reactions: counts, mine: m, comment_count: id === pid(2) ? st.comments.length + st.replies.length : 0 }; })), 1;
    if (path === '/rest/v1/rpc/set_photo_reaction') { st.calls.push(['react', body.p_post, body.p_reaction ?? null]); if (body.p_reaction) st.mine.set(body.p_post, body.p_reaction); else st.mine.delete(body.p_post); return json(null), 1; }
    if (path === '/rest/v1/rpc/list_photo_reactions') return json([{ user_id: L.FRIEND, display_name: 'Sam', reaction: 'fire', reacted_at: new Date().toISOString() }]), 1;
    if (path === '/rest/v1/rpc/list_photo_comments') return json(st.comments), 1;
    if (path === '/rest/v1/rpc/list_photo_threads') return json([...st.comments.map((c) => ({ ...c, reply_count: repliesOf(c.id).length, unavailable: false })),
      ...st.gone.map((g) => ({ id: g.id, user_id: null, display_name: null, body: '', created_at: g.created_at, mine: false, reply_count: repliesOf(g.id).length, unavailable: true }))]
      .sort((x, y) => Date.parse(y.created_at) - Date.parse(x.created_at))), 1;
    if (path === '/rest/v1/rpc/list_comment_replies') return json(repliesOf(body.p_root).map(({ root, ...r }) => r)), 1;
    if (path === '/rest/v1/rpc/add_photo_reply') { st.calls.push(['reply', body.p_reply_to, body.p_body]);
      const target = st.replies.find((r) => r.id === body.p_reply_to); const root = target ? target.root : body.p_reply_to;
      const r = { root, id: uuid(st.replies.length + 60), user_id: L.ME, display_name: 'Tess', body: body.p_body, created_at: new Date().toISOString(), mine: true, reply_to_name: target ? target.display_name : null };
      st.replies.push(r); const { root: _root, ...row } = r; return json({ ...row, parent_id: root }), 1; }
    if (path === '/rest/v1/rpc/add_photo_comment') { st.calls.push(['comment', body.p_body]);
      if (/shit/.test(body.p_body)) return json({ message: 'comment_not_allowed', code: 'P0001' }, 400), 1;
      const c = { id: uuid(st.comments.length + 10), user_id: L.ME, display_name: 'Tess', body: body.p_body, created_at: new Date().toISOString(), mine: true }; st.comments.unshift(c); return json(c), 1; }
    if (path === '/rest/v1/rpc/delete_photo_comment') { st.calls.push(['delete', body.p_comment]); st.comments = st.comments.filter((c) => c.id !== body.p_comment); st.replies = st.replies.filter((r) => r.id !== body.p_comment); return json(null), 1; }
    if (path === '/rest/v1/rpc/report_comment') { st.calls.push(['report', body.p_comment, body.p_reason]); return json(null), 1; }
  };
  return { st, hook };
}
const open = async (s, path) => { const be = H.backend(); be.net.hook = s.hook; return H.app(b, { be, path }); };
const sees = async (a, re, ms = 15000) => (await H.until(H.has(a.page, re), ms)) > 0;
const box = (page, loc) => loc.first().evaluate((el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, vh: innerHeight, vw: innerWidth }; });

await H.section('reactions: six choices, one per member and photo, counts and changes', async () => {
  const s = social(); const a = await open(s, `/story/${L.STORY}/photo/${pid(2)}`);
  H.check(await sees(a, /Comments \(1\)/), 'the count of comments is on the photo (1)');
  for (const k of ['heart', 'laugh', 'fire', 'love', 'wow', 'tear']) H.check((await a.page.getByTestId(`react-${k}`).count()) === 1, `reaction button ${k} exists`);
  H.check((await a.page.getByTestId('react-fire').first().innerText()).includes('1'), 'the existing 🔥 count of 1 shows');
  await a.page.getByTestId('react-heart').first().click();
  H.check((await H.until(async () => s.st.calls.some((c) => c[0] === 'react' && c[2] === 'heart'), 5000)) > 0, 'tapping ❤️ sends heart');
  H.check((await a.page.getByTestId('react-heart').first().getAttribute('aria-selected')) === 'true' || (await a.page.getByTestId('react-heart').first().innerText()).includes('1'), 'it shows at once as yours with a count');
  await a.page.getByTestId('react-laugh').first().click();
  await H.until(async () => s.st.calls.some((c) => c[2] === 'laugh'), 5000);
  const t = await a.page.getByTestId('react-heart').first().innerText();
  H.check(!/1/.test(t), 'choosing another moves it: the heart count is gone');
  await a.page.getByTestId('react-laugh').first().click();
  H.check((await H.until(async () => s.st.calls.filter((c) => c[0] === 'react').slice(-1)[0]?.[2] === null, 5000)) > 0, 'tapping the same one again removes it');
  await a.page.screenshot({ path: `${L.WORK}/shots/engage-reactions.png` });
  H.check(a.errors.length === 0, 'no page errors ' + a.errors.join('|'));
  await a.ctx.close();
});

await H.section('comments sheet: open, who reacted, post, refusal, delete, fits a small phone with the keyboard', async () => {
  const s = social(); const a = await open(s, `/story/${L.STORY}/photo/${pid(2)}`);
  await sees(a, /Comments \(1\)/);
  await a.page.getByRole('button', { name: /Comments \(1\)/ }).click();
  H.check(await sees(a, /What a day/), 'the existing comment shows');
  H.check(await sees(a, /Sam/) && (await a.page.getByTestId('comment-item').count()) === 1, 'with the contributor name');
  H.check(await sees(a, /🔥 Sam/), 'who reacted is listed with their name');
  H.check(await sees(a, /ago/), 'and a time');
  const field = a.page.getByLabel('Add a comment').last();
  await field.fill('Lovely light');
  await a.page.getByTestId('comments-sheet').getByRole('button', { name: 'Post', exact: true }).click();
  H.check((await H.until(async () => s.st.calls.some((c) => c[0] === 'comment' && c[1] === 'Lovely light'), 5000)) > 0, 'posting sends the comment');
  H.check(await sees(a, /Lovely light/) && (await a.page.getByTestId('comment-item').count()) === 2, 'it appears at the top of the list');
  await field.fill('x'.repeat(260));
  H.check((await field.inputValue()).length === 200, 'the box stops at 200 characters');
  await field.fill('this is shit');
  await a.page.getByTestId('comments-sheet').getByRole('button', { name: 'Post', exact: true }).click();
  H.check(await sees(a, /can't be posted/), 'a refused comment shows a kind message');
  const sheet = a.page.getByTestId('comments-sheet');
  await sheet.getByRole('button', { name: 'Delete', exact: true }).first().click();
  H.check((await H.until(async () => s.st.calls.some((c) => c[0] === 'delete'), 5000)) > 0 && (await a.page.getByTestId('comment-item').count()) === 1, 'deleting your own comment removes it');
  await sheet.getByRole('button', { name: 'Report', exact: true }).first().click();
  H.check(await sees(a, /Why are you reporting this\?/), 'reporting asks for a reason');
  await sheet.getByRole('button', { name: /Bullying or harassment/ }).click();
  H.check((await H.until(async () => s.st.calls.some((c) => c[0] === 'report' && c[2] === 'harassment'), 5000)) > 0, 'the report is sent');
  H.check((await H.until(async () => (await a.page.getByTestId('comment-item').count()) === 0, 5000)) > 0, 'and the comment disappears for the reporter');
  const r = await box(a.page, a.page.getByTestId('comments-sheet'));
  H.check(r.y >= 0 && r.y + r.h <= r.vh + 1, `the sheet stays inside the screen (y=${r.y}, h=${r.h}, vh=${r.vh})`);
  const c = await box(a.page, a.page.getByTestId('comments-sheet').getByRole('button', { name: 'Post', exact: true }));
  H.check(c.y + c.h <= c.vh, 'the Post button is on screen');
  await a.page.screenshot({ path: `${L.WORK}/shots/engage-comments.png` });
  await a.page.getByTestId('comments-sheet').getByRole('button', { name: 'Close', exact: true }).click();
  H.check((await H.until(async () => (await a.page.getByTestId('comments-sheet').count()) === 0, 5000)) > 0, 'Done closes the sheet');
  await a.ctx.close();
});

await H.section('replies: view a thread, reply to a reply, delete, a neutral placeholder, and the notification deep link', async () => {
  const s = social({ replies: true }); const a = await open(s, `/story/${L.STORY}/photo/${pid(2)}`);
  await sees(a, /Comments \(3\)/);
  H.check(await sees(a, /Comments \(3\)/), 'the count includes replies and leaves out the placeholder');
  await a.page.getByRole('button', { name: /Comments \(3\)/ }).click();
  const sheet = a.page.getByTestId('comments-sheet');
  H.check(await sees(a, /What a day/) && (await sheet.getByRole('button', { name: 'View 1 reply' }).count()) === 2, 'each thread offers "View 1 reply"');
  H.check((await sheet.getByTestId('comment-unavailable').count()) === 1 && await sees(a, /This comment isn’t available\./), 'a comment that is gone is one neutral line');
  H.check(!/Sam/.test(await sheet.getByTestId('comment-unavailable').innerText()), 'with no name');
  await sheet.getByRole('button', { name: 'View 1 reply' }).first().click();
  H.check(await sees(a, /Agreed!/) && (await sheet.getByTestId('reply-item').count()) === 1, 'opening the thread shows the reply with its author');
  await sheet.getByTestId('reply-item').getByRole('button', { name: 'Reply', exact: true }).click();
  H.check(await sees(a, /Replying to Sam/), 'replying names who you answer');
  await a.page.getByLabel('Add a reply').last().fill('Me too');
  await sheet.getByRole('button', { name: 'Reply', exact: true }).last().click();
  H.check((await H.until(async () => s.st.calls.some((c) => c[0] === 'reply' && c[1] === uuid(40) && c[2] === 'Me too'), 5000)) > 0, 'the reply goes to the reply that was answered');
  H.check(await sees(a, /Me too/) && (await sheet.getByTestId('reply-item').count()) === 2, 'and appears in the thread');
  H.check(await sees(a, /Replying to Sam/) && (await a.page.getByTestId('replying-to').count()) === 0, 'saying who it answers, and the composer is back to a new comment');
  await sheet.getByTestId('reply-item').last().getByRole('button', { name: 'Delete', exact: true }).click();
  H.check((await H.until(async () => (await sheet.getByTestId('reply-item').count()) === 1, 5000)) > 0, 'a reply of your own can be deleted');
  await sheet.getByTestId('reply-item').first().getByRole('button', { name: 'Report', exact: true }).click();
  await sheet.getByRole('button', { name: /Bullying or harassment/ }).click();
  H.check((await H.until(async () => (await sheet.getByTestId('reply-item').count()) === 0, 5000)) > 0 && s.st.calls.some((c) => c[0] === 'report' && c[1] === uuid(40)), 'a reply can be reported and is hidden from the reporter');
  await a.page.screenshot({ path: `${L.WORK}/shots/engage-replies.png` });
  await a.ctx.close();

  const t = social({ replies: true }); const d = await open(t, `/story/${L.STORY}/photo/${pid(2)}?comment=${uuid(1)}`);
  H.check(await sees(d, /Agreed!/), 'a comment notification opens the photo, the sheet and the thread');
  H.check((await d.page.getByTestId('comments-sheet').count()) === 1, 'with the comments sheet open');
  await d.ctx.close();
  const u = social({ replies: true }); const e = await open(u, `/story/${L.STORY}/photo/${pid(2)}?comment=${uuid(99)}`);
  H.check(await sees(e, /That comment isn't available any more\./), 'a comment that is gone says so kindly');
  await e.ctx.close();
});

await H.section('circle screen: the streak card shows current and longest', async () => {
  const be = H.backend(); let streak = { current_streak: 7, longest_streak: 12, today_complete: true, last_complete_date: today };
  be.net.hook = (path, body, route, json) => { if (path === '/rest/v1/rpc/get_circle_streak') return json([streak]), 1; };
  const a = await H.app(b, { be, path: `/circles/${L.C1}` });
  H.check(await sees(a, /7 days/), 'current streak: 7 days');
  H.check(await sees(a, /Longest: 12 days/), 'longest: 12 days');
  H.check(await sees(a, /7 days in a row/), 'the 7-day milestone is celebrated');
  await a.page.screenshot({ path: `${L.WORK}/shots/engage-streak.png` });
  await a.page.reload(); await sees(a, /7 days/);
  H.check(!(await sees(a, /7 days in a row/, 2500)), 'and only once on this device');
  await a.ctx.close();
  const be2 = H.backend(); be2.net.hook = (path, body, route, json) => { if (path === '/rest/v1/rpc/get_circle_streak') return json([{ current_streak: 0, longest_streak: 4, today_complete: false, last_complete_date: null }]), 1; };
  const a2 = await H.app(b, { be: be2, path: `/circles/${L.C1}` });
  H.check(await sees(a2, /Start a streak/) && await sees(a2, /Longest: 4 days/), 'a broken streak shows an invitation and keeps the longest');
  await a2.ctx.close();
});

await H.section('Memories: weekly rewinds with Play Rewind and Browse Photos', async () => {
  const be = H.backend(); const RW = uuid(500);
  be.net.hook = (path, body, route, json) => {
    if (path === '/rest/v1/rpc/list_week_rewinds') return json([{ rewind_id: RW, circle_id: L.C1, circle_name: 'Weekend crew', week_start: '2026-12-14', photo_total: 30, moment_count: 12, cover_post_id: pid(1) }]), 1;
    if (path === '/rest/v1/rpc/get_story') return json({ ...story(), story_id: RW, local_date: '2026-12-14', rewind: true }), 1;
    if (path.startsWith('/img/')) return img(path, route), 1;
  };
  const a = await H.app(b, { be, path: '/memories' });
  H.check(await sees(a, /Weekly rewinds/), 'the section is there');
  H.check(await sees(a, /14–20 December/), 'with the week');
  H.check(await sees(a, /12 moments from 30 photos/), 'and how many moments');
  H.check((await a.page.getByRole('button', { name: /^Play Rewind/ }).count()) === 1 && (await a.page.getByRole('button', { name: /^Browse Photos/ }).count()) === 1, 'both buttons');
  await a.page.screenshot({ path: `${L.WORK}/shots/engage-rewinds.png` });
  await a.page.getByRole('button', { name: /^Browse Photos/ }).click();
  H.check(await sees(a, /Weekly rewind · 14–20 December/), 'Browse Photos opens the rewind\'s photos with its title');
  await a.ctx.close();
  const be2 = H.backend(); be2.net.hook = (path, body, route, json) => { if (path === '/rest/v1/rpc/list_week_rewinds') return json([]), 1; };
  const a2 = await H.app(b, { be: be2, path: '/memories' });
  await H.wait(1500);
  H.check(!(await sees(a2, /Weekly rewinds/, 1500)), 'a circle without a completed week shows no empty section');
  await a2.ctx.close();
});

await H.section('Home: a live countdown to the shared reveal, no polling, refreshes when due', async () => {
  const be = H.backend(); let polls = 0; let ready = false;
  const reveal = Date.now() + 5 * 3600e3 + 12 * 60e3 - 20e3;
  be.net.hook = (path, body, route, json) => {
    if (path === '/rest/v1/rpc/get_highlight_status') { polls++; return json([ready ? { state: 'ready', circle_id: L.C1, story_id: L.STORY, local_date: today, reveal_at: new Date(reveal).toISOString(), cover_post_id: pid(1) }
      : { state: 'arriving', circle_id: L.C1, local_date: today, reveal_at: new Date(reveal).toISOString(), contributor_ids: [L.FRIEND] }]), 1; }
  };
  const a = await H.app(b, { be, path: '/' , time: Date.now() });
  H.check(await sees(a, /Opens in 5 h 12 min/), 'shows "Opens in 5 h 12 min"');
  await a.page.screenshot({ path: `${L.WORK}/shots/engage-countdown.png` });
  const before = polls;
  await a.page.clock.fastForward(60 * 60e3);
  H.check(await sees(a, /Opens in 4 h 12 min/), 'an hour later: 4 h 12 min');
  H.check(polls - before <= 2, `no extra polling while waiting (${polls - before} reads in an hour)`);
  await a.page.clock.fastForward(4 * 3600e3 + 11 * 60e3 + 30e3);
  H.check(await sees(a, /Opens in (\d+) s|Opens in 1 min|Opens in 2 min/), 'in the last minutes it counts in seconds');
  ready = true;
  await a.page.clock.fastForward(40e3);
  H.check(await sees(a, /Play memories/, 20000), 'when the time comes the card becomes the memory (it is asked for again)');
  H.check(a.errors.length === 0, 'no page errors ' + a.errors.join('|'));
  await a.ctx.close();
});

srv.close(); await b.close(); process.exit(H.bad ? 1 : 0);
