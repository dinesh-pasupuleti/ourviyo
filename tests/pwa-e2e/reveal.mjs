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

await H.section('mystery photo: Home card, four choices with names, one answer, reveal, no card afterwards, skip stores nothing', async () => {
  const st = { answered: null, calls: [] };
  const game = () => ({ circle_id: L.C1, circle_name: 'Weekend crew', story_id: L.STORY, local_date: today, post_id: pid(2), state: st.answered ? 'answered' : 'open',
    choices: [{ user_id: L.FRIEND, display_name: 'Sam' }, { user_id: uid(5), display_name: 'Priya' }, { user_id: uid(6), display_name: 'Lena' }],
    ...(st.answered ? { correct: st.answered.correct, chosen_user_id: st.answered.choice, correct_user_id: L.FRIEND, correct_name: 'Sam', caption: 'By the lake' } : {}) });
  const stats = () => ({ guesses: st.answered ? 3 : 2, correct: st.answered?.correct ? 3 : 2, current_run: st.answered?.correct ? 3 : 0, best_run: 3 });
  const mk = () => { const be = H.backend(); be.net.hook = (path, body, route, json) => {
    if (path === '/rest/v1/rpc/get_mystery_photos') { json({ games: [game()], stats: stats() }); return 1; }
    if (path === '/rest/v1/rpc/answer_mystery') { st.calls.push(body); st.answered = { choice: body.p_choice, correct: body.p_choice === L.FRIEND }; json({ correct: st.answered.correct, correct_user_id: L.FRIEND, correct_name: 'Sam', caption: 'By the lake' }); return 1; }
  }; return be; };
  let a = await H.app(b, { be: mk(), path: '/' });
  H.check(await sees(a, /Mystery photo/), 'the Home card invites you to the mystery photo');
  await shot(a, 'mystery-home');
  await a.page.getByRole('button', { name: /Guess who captured/ }).click();
  H.check(await sees(a, /Who captured this\?/), 'the game opens');
  H.note('guess buttons: ' + (await a.page.getByRole('button', { name: /^Guess (Sam|Priya|Lena)$/ }).count()));
  H.check((await a.page.getByRole('button', { name: /^Guess (Sam|Priya|Lena)$/ }).count()) === 3, 'three multiple-choice answers (names with avatars, no text field)');
  H.check((await a.page.locator('input, textarea').count()) === 0, 'no text input');
  H.check(!(await H.has(a.page, /By the lake|took this one/)()), 'the author and the caption are hidden before the answer');
  await shot(a, 'mystery-question');
  await a.page.getByRole('button', { name: 'Guess Sam' }).click();
  H.check(await sees(a, /You got it!/), 'a right answer says so');
  await H.wait(1100); await shot(a, 'mystery-correct');
  H.check((await H.has(a.page, /Sam/)()) && (await H.has(a.page, /By the lake/)()), 'the reveal shows the person and the original caption');
  H.check(await sees(a, /3 of 3 right/), 'personal stats are shown');
  H.check(st.calls.length === 1, 'exactly one answer was sent');
  H.check(a.errors.length === 0, 'no page errors ' + a.errors.join('|'));
  await a.ctx.close();

  st.answered = null; st.calls = [];
  a = await H.app(b, { be: mk(), path: '/' });
  await sees(a, /Mystery photo/);
  await a.page.getByRole('button', { name: /Guess who captured/ }).click();
  await sees(a, /Who captured this\?/);
  await a.page.getByRole('button', { name: 'Guess Priya' }).click();
  H.check(await sees(a, /Not this time/), 'a wrong answer is gentle');
  await H.wait(1100); await shot(a, 'mystery-wrong');
  await a.page.getByRole('button', { name: 'Done' }).click();
  H.check(await sees(a, /Weekend crew/) && (await H.until(async () => !(await H.has(a.page, /Mystery photo/)()), 8000)) > 0, 'back on Home the card is gone once answered');
  await a.ctx.close();

  st.answered = null; st.calls = [];
  a = await H.app(b, { be: mk(), path: '/' });
  await sees(a, /Mystery photo/);
  await a.page.getByRole('button', { name: /Guess who captured/ }).click();
  await sees(a, /Who captured this\?/);
  await a.page.getByRole('button', { name: 'Skip for now' }).click();
  H.check(await sees(a, /Weekend crew/) && st.calls.length === 0, 'Skip returns to Home and records nothing');
  await a.ctx.close();

  a = await H.app(b, { path: '/' });
  await sees(a, /Weekend crew/); await H.wait(800);
  H.check(!(await H.has(a.page, /Mystery photo/)()), 'no game, no card');
  await a.ctx.close();
});

srv.close(); await b.close(); process.exit(H.bad ? 1 : 0);
