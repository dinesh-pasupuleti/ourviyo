// Daily Reveal in Safari's engine: the unwrap (once, skippable, reduced motion), the six themes and the closing collage, the mystery photo game.
import { themeFor, THEME_KEYS } from '../../src/features/story/themes.ts';
import * as H from './h.mjs';
const { L } = H;
const srv = H.serve();
const b = await L.webkit.launch();
const pid = (n) => `77777777-7777-4777-8777-${String(n).padStart(12, '0')}`;
const uid = (n) => `88888888-8888-4888-8888-${String(n).padStart(12, '0')}`;
const today = new Date().toISOString().slice(0, 10);
const sees = async (a, re, ms = 15000) => (await H.until(H.has(a.page, re), ms)) > 0;
const playing = async (a, ms = 12000) => (await H.until(async () => (await a.page.getByRole('button', { name: /(Pause|Play) highlight/ }).count()) > 0, ms)) > 0;
const shot = (a, name) => a.page.screenshot({ path: `${L.WORK}/shots/reveal-${name}.png` });
const dayAt = (n) => new Date(Date.UTC(1970, 0, 1) + n * 86_400_000).toISOString().slice(0, 10);

await H.section('unwrap: first playback only, tap to open, then the memories play; Skip; reduced motion', async () => {
  const a = await H.app(b, { path: `/story/${L.STORY}`, unwrapped: false });
  H.check(await sees(a, /Your memories are ready/), 'a new daily memory opens with the unwrap');
  H.check((await a.page.getByRole('button', { name: /Skip the unwrap/ }).count()) === 1, 'there is a Skip button');
  await shot(a, 'unwrap-closed');
  await a.page.getByRole('button', { name: /Unwrap your memories/ }).click();
  await H.wait(900); await shot(a, 'unwrap-opening');
  await H.wait(700); await shot(a, 'unwrap-glow');
  H.check(await playing(a), 'after the opening the playback starts by itself');
  await shot(a, 'unwrap-then-playback');
  await a.page.reload();
  H.check(await playing(a) && !(await H.has(a.page, /Your memories are ready/)()), 'a second playback goes straight to the memories');
  H.check(a.errors.length === 0, 'no page errors ' + a.errors.join('|'));
  await a.ctx.close();

  const c = await H.app(b, { path: `/story/${L.STORY}`, unwrapped: false });
  await sees(c, /Your memories are ready/);
  await c.page.getByRole('button', { name: /Skip the unwrap/ }).click();
  H.check(await playing(c, 8000), 'Skip goes straight to the playback');
  await c.ctx.close();

  const d = await H.app(b, { path: null, unwrapped: false });
  await d.page.emulateMedia({ reducedMotion: 'reduce' });
  await d.page.goto(L.APP + `/story/${L.STORY}`);
  H.check(await sees(d, /Your memories are ready/), 'reduced motion: the unwrap is a calm card');
  await d.page.getByRole('button', { name: /Unwrap your memories/ }).click();
  H.check(await playing(d, 6000), 'reduced motion: tap opens it with a simple fade');
  H.check(d.errors.length === 0, 'no page errors ' + d.errors.join('|'));
  await d.ctx.close();

  const e = await H.app(b, { path: `/story/${L.STORY}/collage`, unwrapped: false });
  H.check(await sees(e, /Browse|Weekend crew/, 10000) && !(await H.has(e.page, /Your memories are ready/)()), 'Browse photos opens without any unwrap');
  await e.ctx.close();
});

await H.section('themes: each of the six renders, the same day always gets the same one, closing collage assembles', async () => {
  const found = {};
  for (let n = 20700; n < 20760 && Object.keys(found).length < 6; n++) { const k = themeFor(L.C1, dayAt(n)); if (!found[k]) found[k] = dayAt(n); }
  H.check(Object.keys(found).length === THEME_KEYS.length, 'six distinct days found for six themes');
  for (const [key, date] of Object.entries(found)) {
    const be = H.backend();
    be.net.hook = (path, body, route, json) => {
      if (path === '/rest/v1/rpc/get_story') { const s = be.state; json({ ...JSON.parse(JSON.stringify(storyFor(date))) }); return 1; }
    };
    const a = await H.app(b, { be, path: `/story/${L.STORY}` });
    H.check(await playing(a), `${key}: plays`);
    await H.wait(2600); await shot(a, `theme-${key}`);
    await H.wait(3000); await shot(a, `theme-${key}-2`);
    H.check(await sees(a, /Replay/, 25000), `${key}: ends on the closing card`);
    await H.wait(2600); await shot(a, `collage-${key}`);
    H.check((await a.page.getByLabel(/Collage of 3 photos/).count()) === 1, `${key}: the collage of the day's 3 photos is there`);
    H.check(a.errors.length === 0, `${key}: no page errors ` + a.errors.join('|'));
    await a.ctx.close();
  }
  function storyFor(date) {
    return { story_id: L.STORY, circle_id: L.C1, circle_name: 'Weekend crew', local_date: date, revision: 1, updating: false, reveal_at: new Date(Date.now() - 3600e3).toISOString(),
      posts: [1, 2, 3].map((n) => ({ id: pid(n), user_id: n === 1 ? L.ME : L.FRIEND, width: n === 2 ? 1440 : 1080, height: n === 2 ? 1080 : 1440, caption: n === 2 ? 'By the lake' : null, chapter: 'morning', order: n - 1 })),
      contributors: [{ user_id: L.ME, display_name: 'Tess' }, { user_id: L.FRIEND, display_name: 'Sam' }],
      manifest: { manifest_version: 1, generator_version: '1', story_id: L.STORY, revision: 1, photo_count: 3, cover_post_id: pid(1), duration_ms: 9000, content_hash: 'a'.repeat(64), collage: { order: [pid(1), pid(2), pid(3)] },
        chapters: [{ key: 'morning', title_ms: 1500, scenes: [{ layout: 'g1l0', variant: 0, ms: 2500, posts: [pid(1)] }, { layout: 'g2l1', variant: 0, ms: 2500, posts: [pid(2), pid(3)] }] }] } };
  }
});

const mkStory = (extra = {}) => ({ story_id: L.STORY, circle_id: L.C1, circle_name: 'Weekend crew', local_date: today, revision: 1, updating: false, reveal_at: new Date(Date.now() - 3600e3).toISOString(),
  posts: [1, 2, 3].map((n) => ({ id: pid(n), user_id: n === 1 ? L.ME : L.FRIEND, width: 1080, height: 1440, caption: n === 2 ? 'By the lake' : null, chapter: 'morning', order: n - 1 })),
  contributors: [{ user_id: L.ME, display_name: 'Tess' }, { user_id: L.FRIEND, display_name: 'Sam' }],
  manifest: { manifest_version: 1, generator_version: '1', story_id: L.STORY, revision: 1, photo_count: 3, cover_post_id: pid(1), duration_ms: 9000, content_hash: 'a'.repeat(64), collage: { order: [pid(1), pid(2), pid(3)] },
    chapters: [{ key: 'morning', title_ms: 1500, scenes: [{ layout: 'g1l0', variant: 0, ms: 2500, posts: [pid(1)] }, { layout: 'g2l1', variant: 0, ms: 2500, posts: [pid(2), pid(3)] }] }] }, ...extra });
const mystery = (init = 'open') => {
  const st = { state: init, fail: false, asked: 0, skips: [], answers: [] };
  const game = () => ({ circle_id: L.C1, circle_name: 'Weekend crew', story_id: L.STORY, local_date: today, post_id: pid(2), state: st.state,
    choices: [{ user_id: L.FRIEND, display_name: 'Sam' }, { user_id: uid(5), display_name: 'Priya' }, { user_id: uid(6), display_name: 'Lena' }],
    ...(st.state === 'answered' ? { correct: st.correct, chosen_user_id: st.choice, correct_user_id: L.FRIEND, correct_name: 'Sam', caption: 'By the lake' } : {}) });
  const stats = () => ({ guesses: st.state === 'answered' ? 3 : 2, correct: st.correct ? 3 : 2, current_run: st.correct ? 3 : 0, best_run: 3 });
  const be = () => { const be = H.backend(); be.net.hook = (path, body, route, json) => {
    if (path === '/rest/v1/rpc/get_mystery_photos') { st.asked++; if (st.fail) { json({ message: 'boom' }, 500); return 1; } json({ games: st.state === 'none' ? [] : [game()], stats: stats() }); return 1; }
    if (path === '/rest/v1/rpc/answer_mystery') { st.answers.push(body); st.state = 'answered'; st.choice = body.p_choice; st.correct = body.p_choice === L.FRIEND; json({ correct: st.correct, correct_user_id: L.FRIEND, correct_name: 'Sam', caption: 'By the lake' }); return 1; }
    if (path === '/rest/v1/rpc/skip_mystery') { st.skips.push(body); st.state = 'skipped'; json(null); return 1; }
    if (path === '/rest/v1/rpc/get_story' && st.rewind) { json(mkStory({ rewind: true })); return 1; }
  }; return be; };
  return { st, be };
};
const names = /^Guess (Sam|Priya|Lena)$/;
const playingNow = async (a) => (await a.page.getByRole('button', { name: /(Pause|Play) highlight/ }).count()) > 0;

await H.section('mystery photo is a step before the playback: unwrap -> question -> reveal -> playback', async () => {
  const m = mystery('open');
  const a = await H.app(b, { be: m.be(), path: `/story/${L.STORY}`, unwrapped: false });
  H.check(await sees(a, /Your memories are ready/), 'first the unwrap');
  await a.page.getByRole('button', { name: /Unwrap your memories/ }).click();
  H.check(await sees(a, /Who captured this\?/, 12000), 'then the mystery question, before any playback');
  H.check(!(await playingNow(a)), 'the playback has not started yet');
  H.check((await a.page.getByRole('button', { name: names }).count()) === 3, 'three multiple-choice answers with names (and avatars), no text field');
  H.check((await a.page.locator('input, textarea').count()) === 0, 'no text input');
  H.check(!(await H.has(a.page, /By the lake|took this one/)()), 'the author and the caption are hidden before the answer');
  await shot(a, 'mystery-question');
  await a.page.getByRole('button', { name: 'Guess Sam' }).click();
  H.check(await sees(a, /You got it!/), 'a right answer is celebrated');
  await H.wait(1100); await shot(a, 'mystery-correct');
  H.check((await H.has(a.page, /Sam/)()) && (await H.has(a.page, /By the lake/)()), 'the reveal shows the person and the original caption');
  H.check(await sees(a, /3 of 3 right/, 6000), 'personal stats are shown');
  H.check(await playing(a, 9000), 'after the answer animation the cinematic playback starts by itself');
  H.check(m.st.answers.length === 1, 'exactly one answer was sent');
  H.check(a.errors.length === 0, 'no page errors ' + a.errors.join('|'));
  await a.page.reload();
  H.check(await playing(a, 12000) && !(await H.has(a.page, /Who captured this/)()), 'a replay goes straight to the playback (answered once)');
  await a.ctx.close();
});

await H.section('mystery photo: Skip starts the playback at once and counts for the day, also on another device', async () => {
  const m = mystery('open');
  let a = await H.app(b, { be: m.be(), path: `/story/${L.STORY}` });   // unwrap already seen on this device: the question still comes (it is per account)
  H.check(await sees(a, /Who captured this\?/, 12000), 'the question shows even when the unwrap was seen (it is once per person and day, not per device)');
  const t0 = Date.now();
  await a.page.getByRole('button', { name: /Skip the question/ }).click();
  H.check(await playing(a, 4000), 'Skip goes straight to the playback');
  H.check(Date.now() - t0 < 4000, 'immediately');
  H.check((await H.until(async () => m.st.skips.length === 1, 4000)) > 0 && m.st.answers.length === 0, 'the skip was recorded on the server, no answer');
  await a.ctx.close();
  a = await H.app(b, { be: m.be(), path: `/story/${L.STORY}` });   // another device: the server says skipped
  H.check(await playing(a, 12000) && !(await H.has(a.page, /Who captured this/)()), 'on another device it is not offered again');
  await a.ctx.close();
});

await H.section('mystery photo: nothing to ask, a failure, a rewind and Browse photos all go on without it', async () => {
  let m = mystery('none');
  let a = await H.app(b, { be: m.be(), path: `/story/${L.STORY}` });
  H.check(await playing(a, 12000) && !(await H.has(a.page, /Who captured this/)()), 'no eligible question: straight to the playback');
  await a.ctx.close();
  m = mystery('open'); m.st.fail = true;
  a = await H.app(b, { be: m.be(), path: `/story/${L.STORY}` });
  H.check(await playing(a, 12000), 'loading fails: straight to the playback');
  H.check(a.errors.length === 0, 'no page errors ' + a.errors.join('|'));
  await a.ctx.close();
  m = mystery('open'); m.st.rewind = true;
  a = await H.app(b, { be: m.be(), path: `/story/${L.STORY}` });
  H.check(await playing(a, 12000) && m.st.asked === 0, 'a weekly rewind never asks (and never contacts the game)');
  await a.ctx.close();
  m = mystery('open');
  a = await H.app(b, { be: m.be(), path: `/story/${L.STORY}/collage` });
  H.check((await sees(a, /Browse|Weekend crew/, 10000)) && !(await H.has(a.page, /Who captured this/)()) && m.st.asked === 0, 'Browse photos is unrestricted');
  await a.ctx.close();
  m = mystery('open');
  a = await H.app(b, { be: m.be(), path: '/' });
  await sees(a, /Weekend crew/); await H.wait(800);
  H.check(!(await H.has(a.page, /Mystery photo/)()), 'no mystery card on Home any more');
  await a.ctx.close();
});

await H.section('mystery photo: personal stats on the Memories page', async () => {
  const m = mystery('answered'); m.st.correct = true;
  const a = await H.app(b, { be: m.be(), path: '/memories' });
  H.check(await sees(a, /Mystery photo · 3 of 3 right/, 10000), 'your totals and run are shown on Memories');
  await a.ctx.close();
});

await H.section('Home card: sealed until the playback is entered, then the photo and Browse photos; opened state is on the server', async () => {
  const opened = new Set(); const marks = [];
  const mk = () => { const be = H.backend(); be.net.hook = (path, body, route, json) => {
    if (path === '/rest/v1/rpc/get_opened_stories') { json([...opened]); return 1; }
    if (path === '/rest/v1/rpc/mark_story_opened') { marks.push(body.p_story); opened.add(body.p_story); json(null); return 1; }
    if (path === '/rest/v1/rpc/get_mystery_photos') { json({ games: [], stats: { guesses: 0, correct: 0, current_run: 0, best_run: 0 } }); return 1; }
  }; return be; };
  let a = await H.app(b, { be: mk(), path: '/', unwrapped: false });
  H.check(await sees(a, /Play memories/, 15000), 'the new memory shows Play memories');
  H.check((await a.page.getByTestId('sealed-envelope').count()) === 1, 'a sealed envelope replaces the thumbnail');
  H.check((await a.page.getByRole('button', { name: /Browse photos/ }).count()) === 0, 'Browse photos is hidden');
  H.check(await sees(a, /\bNew\b/), 'the New badge shows');
  H.check((await a.page.locator('img').count()) === 0 || !(await a.page.locator('img[src*="/img/"]').count()), 'no photo of the day is requested or shown');
  await shot(a, 'home-sealed');
  await a.page.getByRole('button', { name: /Play memories$/ }).first().click();
  H.check(await sees(a, /Your memories are ready/, 10000), 'the first opening starts with the unwrap');
  H.check(marks.length === 0, 'not opened yet while only the unwrap is up');
  await a.page.getByRole('button', { name: /Skip the unwrap/ }).click();
  H.check(await playing(a, 12000), 'with no mystery question it goes on to the playback');
  H.check((await H.until(async () => marks.length === 1, 5000)) > 0, 'entering the playback marks it opened (not finishing it)');
  await a.page.getByRole('button', { name: /Close highlight/ }).click();
  H.check(await sees(a, /Browse photos/, 10000), 'back on Home: Browse photos is there');
  H.check((await a.page.getByTestId('sealed-envelope').count()) === 0, 'the envelope is gone and the photo is back');
  H.check(!(await H.has(a.page, /\bNew\b/)()), 'the New badge is gone');
  await shot(a, 'home-opened');
  await a.ctx.close();
  a = await H.app(b, { be: mk(), path: '/', unwrapped: false });   // another device or a restart: the server knows
  H.check(await sees(a, /Browse photos/, 15000) && (await a.page.getByTestId('sealed-envelope').count()) === 0, 'on another device it is opened too');
  await a.ctx.close();
  opened.clear();
  a = await H.app(b, { be: mk(), path: `/story/${L.STORY}`, unwrapped: false });   // interrupted: closed while the unwrap is showing
  await sees(a, /Your memories are ready/);
  await a.page.goto(L.APP + '/');
  H.check(await sees(a, /Play memories/, 15000) && (await a.page.getByRole('button', { name: /Browse photos/ }).count()) === 0, 'leaving before the playback keeps it sealed');
  await a.ctx.close();
  const e = await H.app(b, { be: mk(), path: '/memories', unwrapped: false });
  H.check(await sees(e, /Memories/, 10000), 'the Memories archive is unaffected');
  await e.ctx.close();
});

srv.close(); await b.close(); process.exit(H.bad ? 1 : 0);
