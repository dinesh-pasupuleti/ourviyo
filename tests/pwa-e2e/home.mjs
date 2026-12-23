// Living Home in Safari's engine: atmosphere by time of day, greeting, Memory Vault, Capture card, Friend Universe, celebrations, empty states, small screens.
import * as H from './h.mjs';
const { L } = H;
const srv = H.serve();
const b = await L.webkit.launch();
const sees = async (a, re, ms = 15000) => (await H.until(H.has(a.page, re), ms)) > 0;
const shot = async (a, name) => { await H.wait(900); await a.page.screenshot({ path: `${L.WORK}/shots/home-${name}.png`, fullPage: true }); };
const hook = (map) => (path, body, route, json) => { const f = map[path.replace('/rest/v1/rpc/', '')]; if (f) { json(f()); return 1; } };
const shotEl = async (a, id, name) => { const el = a.page.getByTestId(id).first(); await el.scrollIntoViewIfNeeded(); await H.wait(500); await el.screenshot({ path: `${L.WORK}/shots/home-${name}.png` }); };
const today = new Date().toISOString().slice(0, 10);
const atHour = (h) => { const d = new Date(); d.setUTCHours(h, 0, 0, 0); return d.getTime(); };   // the mock profile's zone is Europe/London (UTC in winter): local hour h at :00

await H.section('greeting and sky follow the viewer’s local time, light and dark', async () => {
  for (const [hour, word, key] of [[8, 'Good morning', 'morning'], [14, 'Good afternoon', 'afternoon'], [19, 'Good evening', 'evening'], [23, 'Good night', 'night']]) {
    const t = atHour(hour);
    const a = await H.app(b, { tz: 'Europe/London', time: t });
    const ok = await sees(a, new RegExp(word + ', Tess'));
    H.check(ok, `${hour}:00 says "${word}, Tess"`);
    if (!ok) H.note((await H.text(a.page)).slice(0, 200));
    await shot(a, `sky-${key}`);
    H.check(a.errors.length === 0, 'no page errors ' + a.errors.join('|'));
    await a.ctx.close();
  }
  const d = await H.app(b, { tz: 'Europe/London', time: atHour(19), path: null });
  await d.page.emulateMedia({ colorScheme: 'dark' });
  await d.page.goto(L.APP + '/');
  await sees(d, /Good evening/);
  await shot(d, 'dark-evening');
  await d.ctx.close();
});

await H.section('Memory Vault: sealed new memory, then opened memory', async () => {
  const be = H.backend();
  be.net.hook = hook({ get_opened_stories: () => [] });
  const a = await H.app(b, { tz: 'Europe/London', be });
  H.check(await sees(a, /New/), 'a New pill on the sealed memory');
  H.check((await a.page.getByRole('button', { name: /Play memories/ }).count()) === 1, 'one Play memories button');
  H.check((await a.page.getByRole('button', { name: /Browse photos/ }).count()) === 0, 'no Browse photos before the first opening');
  H.check(await sees(a, /ready/), 'says the memories are ready');
  await shot(a, 'vault-sealed');
  await a.ctx.close();
  const o = await H.app(b, { tz: 'Europe/London' });
  await sees(o, /Play memories/);
  H.check((await o.page.getByRole('button', { name: /Browse photos/ }).count()) === 1, 'after opening: Browse photos is there');
  H.check(!(await H.has(o.page, /\bNew\b/)()), 'no New pill once opened');
  await shot(o, 'vault-opened');
  await o.ctx.close();
});

await H.section('Memory Vault: countdown tiles before the reveal, with plain wording', async () => {
  const be = H.backend();
  const reveal = Date.now() + 5 * 3600e3 + 12 * 60e3 - 20e3;
  be.net.hook = hook({ get_highlight_status: () => [{ state: 'arriving', circle_id: L.C1, local_date: today, reveal_at: new Date(reveal).toISOString(), contributor_ids: [L.FRIEND] }] });
  const a = await H.app(b, { tz: 'Europe/London', be });
  H.check(await sees(a, /Memories unlock in/), 'says "Memories unlock in"');
  H.check(await sees(a, /HRS/) && await sees(a, /MIN/), 'hours and minutes tiles');
  H.check(await sees(a, /Opens in 5 h 12 min/), 'plain countdown for screen readers and the old wording');
  H.check(await sees(a, /same moment/), 'explains everyone gets it together');
  await shot(a, 'vault-arriving');
  await shotEl(a, 'memory-vault', 'el-vault-arriving');
  await a.ctx.close();
});

await H.section('Capture your moment: progress, window, prompt, disabled reasons', async () => {
  const a = await H.app(b, { tz: 'Europe/London' });
  H.check(await sees(a, /Capture your moment/), 'the Capture card is there');
  H.check(await sees(a, /0 of 4 photos added/), 'progress shows actual numbers');
  H.check(await sees(a, /left to add photos/), 'says how long the window stays open');
  H.check(await sees(a, /Today’s idea \(optional\)/), 'the daily idea is marked optional');
  H.check((await a.page.getByRole('progressbar').count()) >= 1, 'progress is exposed as a progress bar');
  await shot(a, 'capture-open');
  await shotEl(a, 'capture-card', 'el-capture');
  await a.page.getByRole('button', { name: /^Capture your moment/ }).first().click();
  H.check(await sees(a, /Add a photo|Choose|Camera|photo/i, 8000), 'the button goes to the add-photo screen');
  await a.ctx.close();

  const be = H.backend();
  be.net.hook = hook({ get_submission_options: () => [{ circle_id: L.C1, local_date: today, photo_limit: 4, used: 4, remaining: 0, has_window: true, opens_at: new Date(Date.now() - 6 * 3600e3).toISOString(), closes_at: new Date(Date.now() + 6 * 3600e3).toISOString(), server_now: new Date().toISOString(), section_count: null, current_section: null, section_starts_at: null, section_ends_at: null, section_available: false, next_section_starts_at: null }] });
  const c = await H.app(b, { tz: 'Europe/London', be });
  H.check(await sees(c, /4 of 4 photos added/), 'full progress');
  H.check(await sees(c, /all set for today/), 'completed state explains it is done');
  H.check((await c.page.getByRole('button', { name: /^Capture your moment/ }).count()) === 0, 'no capture button when done');
  await shot(c, 'capture-done');
  await shotEl(c, 'capture-card', 'el-capture-done');
  await c.ctx.close();

  const be2 = H.backend();
  be2.net.hook = hook({ get_submission_options: () => [{ circle_id: L.C1, local_date: today, photo_limit: 4, used: 1, remaining: 3, has_window: false, opens_at: new Date(Date.now() + 3600e3).toISOString(), closes_at: new Date(Date.now() + 6 * 3600e3).toISOString(), server_now: new Date().toISOString(), section_count: null, current_section: null, section_starts_at: null, section_ends_at: null, section_available: false, next_section_starts_at: null }] });
  const d = await H.app(b, { tz: 'Europe/London', be: be2 });
  H.check(await sees(d, /isn’t taking photos|aren’t available|hasn’t opened yet/), 'unavailable: says why');
  H.check((await d.page.getByRole('button', { name: /^Capture your moment/ }).first().isDisabled()), 'the button is disabled, with the reason beside it');
  await d.ctx.close();
});

await H.section('Friend Universe: count, glow, tap, list; privacy shape', async () => {
  const a = await H.app(b, { tz: 'Europe/London' });
  H.check(await sees(a, /1 of 2 posted today/), 'shows the real count');
  H.check(await sees(a, /1 of 2 posted today\./), 'says it in a sentence too');
  H.check((await a.page.getByRole('button', { name: /Sam, not yet today/ }).count()) === 1, 'each friend is a labelled button');
  await a.page.getByRole('button', { name: /Sam, not yet today/ }).click();
  H.check(await sees(a, /Sam hasn’t shared yet today\./, 4000), 'tapping a friend says whether they shared (and nothing more)');
  await shot(a, 'universe-two');
  await shotEl(a, 'friend-universe', 'el-universe-two');
  await a.page.getByRole('button', { name: 'Show as list' }).click();
  H.check(await sees(a, /Shared today/) && await sees(a, /Not yet/), 'the list alternative');
  H.check(!(await H.has(a.page, /photo of|caption/i)()), 'nothing about photo content');
  await a.ctx.close();
  for (const n of [7, 20]) {
    const be = H.backend(); be.state.universe = n; be.state.universePosted = Array.from({ length: n }, (_, i) => i % 3 !== 1);
    const c = await H.app(b, { tz: 'Europe/London', be });
    H.check(await sees(c, new RegExp(`\\d+ of ${n} posted`)), `${n} members shown`);
    H.check((await c.page.getByRole('button', { name: /, (shared today|not yet today)$/ }).count()) === n, `${n} avatars as buttons`);
    await shot(c, `universe-${n}`);
    await shotEl(c, 'friend-universe', `el-universe-${n}`);
    await c.ctx.close();
  }
  const s = await H.app(b, { tz: 'Europe/London', path: null });
  await s.page.setViewportSize({ width: 320, height: 568 });
  s.state.universe = 20; s.state.universePosted = Array.from({ length: 20 }, (_, i) => i % 2 === 0);
  await s.page.goto(L.APP + '/');
  await sees(s, /of 20 posted/);
  const overflow = await s.page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  H.check(overflow <= 1, 'no sideways overflow on a 320 px screen');
  await shot(s, 'small-20');
  await shotEl(s, 'friend-universe', 'el-small-20');
  await s.ctx.close();
});

await H.section('celebrations: once, with a warm message, never again', async () => {
  const be = H.backend(); be.state.milestones = [{ circle_id: L.C1, circle_name: 'Weekend crew', photo_total: 104, created_on: '2026-01-02' }];
  const a = await H.app(b, { tz: 'Europe/London', be });
  H.check(await sees(a, /100 photos together/), 'the 100-photo milestone appears');
  await shot(a, 'celebration');
  await shotEl(a, 'celebration-card', 'el-celebration');
  await a.page.getByRole('button', { name: 'Thanks!' }).click();
  H.check(!(await H.has(a.page, /100 photos together/)()), 'it can be dismissed');
  await a.page.reload();
  await sees(a, /Capture your moment/);
  await H.wait(1200);
  H.check(!(await H.has(a.page, /100 photos together/)()), 'it does not come back on the next visit');
  await a.ctx.close();
});

await H.section('alone in a circle: Invite friends; one add action, not three', async () => {
  const be = H.backend(); be.state.universe = 1; be.state.universePosted = [false]; be.state.circles = be.state.circles.slice(0, 1);
  const a = await H.app(b, { tz: 'Europe/London', be });
  H.check(await sees(a, /just you so far/), 'explains that you are alone');
  H.check((await a.page.getByRole('button', { name: 'Invite friends' }).count()) === 1, 'a prominent Invite friends button');
  H.check((await a.page.getByText('Add a photo', { exact: true }).count()) === 0 && (await a.page.getByRole('button', { name: /Add moment/ }).count()) === 0, 'no second add button below Capture');
  H.check((await a.page.getByRole('button', { name: /^Capture your moment/ }).count()) === 1, 'exactly one Capture your moment');
  await shot(a, 'alone');
  await a.page.getByRole('button', { name: 'Invite friends' }).click();
  H.check(await sees(a, /Invite|invite/, 8000) && /\/invite/.test(a.page.url()), 'it opens the existing invite screen');
  await a.ctx.close();
  const c = await H.app(b, { tz: 'Europe/London' });
  await sees(c, /Capture your moment/);
  H.check((await c.page.getByText('Add a photo', { exact: true }).count()) === 1, 'with two circles, the other circle keeps its own add action');
  await c.ctx.close();
});

await H.section('empty states: no circles guides to create or join', async () => {
  const be = H.backend(); be.state.circles = [];
  const a = await H.app(b, { tz: 'Europe/London', be });
  H.check(await sees(a, /Your circles will live here/), 'a meaningful empty state');
  H.check(await sees(a, /Start a circle with the people you love/), 'the tagline guides');
  H.check((await a.page.getByRole('button', { name: 'Create a circle' }).count()) >= 1 && (await a.page.getByRole('button', { name: 'Join with a code' }).count()) >= 1, 'create and join are offered');
  await shot(a, 'empty');
  await a.ctx.close();
});

await H.section('several circles: chips switch the focus, one vault card', async () => {
  const be = H.backend();
  be.net.hook = hook({ get_highlight_status: () => [{ state: 'ready', circle_id: L.C1, story_id: L.STORY, local_date: today, reveal_at: new Date(Date.now() - 3600e3).toISOString(), cover_post_id: L.P[0] }, { state: 'arriving', circle_id: L.C2, local_date: today, reveal_at: new Date(Date.now() + 4 * 3600e3).toISOString(), contributor_ids: [] }] });
  const a = await H.app(b, { tz: 'Europe/London', be });
  H.check(await sees(a, /Today in Weekend crew/) && await sees(a, /Opened/), 'the other circle is a compact row');
  H.check((await a.page.getByRole('tab').count()) === 2, 'two circle chips');
  await a.page.getByRole('tab', { name: /^Family/ }).click();
  H.check(await sees(a, /Family today/), 'the universe follows the chosen circle');
  await shot(a, 'multi');
  await a.ctx.close();
});


srv.close(); await b.close(); process.exit(H.bad ? 1 : 0);
