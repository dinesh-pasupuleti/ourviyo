// The Home environments in Safari's engine: four parts of the day, light and dark, from the status bar to the bottom edge. Writes the previews.
import * as H from './h.mjs';
const { L } = H;
const srv = H.serve();
const b = await L.webkit.launch();
const sees = async (a, re, ms = 15000) => (await H.until(H.has(a.page, re), ms)) > 0;
const atHour = (h) => { const d = new Date(); d.setUTCHours(h, 0, 0, 0); return d.getTime(); };   // the mock profile's zone is Europe/London (UTC in winter)
const PERIODS = [['morning', 8, 'Good morning'], ['afternoon', 14, 'Good afternoon'], ['evening', 19, 'Good evening'], ['night', 23, 'Good night']];

async function open(hour, scheme, { view = null, reduced = false } = {}) {
  const a = await H.app(b, { tz: 'Europe/London', time: atHour(hour), path: null });
  if (view) await a.page.setViewportSize(view);
  await a.page.emulateMedia({ colorScheme: scheme, ...(reduced ? { reducedMotion: 'reduce' } : {}) });
  await a.page.goto(L.APP + '/');
  return a;
}
const metrics = (a) => a.page.evaluate(() => {
  const bg = document.querySelector('[data-testid="home-environment"]');
  const r = bg?.getBoundingClientRect();
  return { gradient: bg ? getComputedStyle(bg).backgroundImage : '', top: r?.top ?? -1, bottom: r?.bottom ?? -1, left: r?.left ?? -1, right: r?.right ?? -1, vh: innerHeight, vw: innerWidth, overflowX: document.documentElement.scrollWidth - innerWidth };
});

await H.section('four environments, light and dark: one seamless background behind the whole screen', async () => {
  for (const scheme of ['light', 'dark']) {
    for (const [key, hour, word] of PERIODS) {
      const a = await open(hour, scheme);
      H.check(await sees(a, new RegExp(word + ', Tess')), `${scheme} ${key}: greeting is there`);
      await H.wait(1200);
      const m = await metrics(a);
      H.check(/linear-gradient/.test(m.gradient), `${scheme} ${key}: the sky is one gradient`);
      H.check(m.top <= 0 && m.bottom >= m.vh && m.left <= 0 && m.right >= m.vw, `${scheme} ${key}: it covers the whole screen (${JSON.stringify([m.top, m.bottom, m.vh])})`);
      H.check(m.overflowX <= 0, `${scheme} ${key}: no sideways scrolling`);
      H.check((await a.page.getByTestId('capture-card').count()) === 1 && (await a.page.getByTestId('memory-vault').count()) === 1, `${scheme} ${key}: capture section and memory card are still there`);
      H.check(a.errors.length === 0, `${scheme} ${key}: no page errors ${a.errors.join('|')}`);
      await a.page.screenshot({ path: `${L.WORK}/shots/env-${key}-${scheme}.png` });
      await a.page.screenshot({ path: `${L.WORK}/shots/env-${key}-${scheme}-full.png`, fullPage: true });
      await a.ctx.close();
    }
  }
});

await H.section('scrolling keeps the scene fixed behind the content; the primary buttons stay terracotta', async () => {
  const a = await open(19, 'light');
  await sees(a, /Good evening/);
  await H.wait(800);
  const before = await metrics(a);
  await a.page.evaluate(() => { for (const el of document.querySelectorAll('*')) if (el.scrollHeight > el.clientHeight + 40 && getComputedStyle(el).overflowY !== 'visible') el.scrollTop = 400; });
  await H.wait(400);
  const after = await metrics(a);
  H.check(before.top === after.top && before.bottom === after.bottom, 'the background does not move when the content scrolls');
  const color = await a.page.getByRole('button', { name: /Create a circle|Capture|Play memories/ }).first().evaluate((el) => getComputedStyle(el).backgroundColor).catch(() => '');
  H.check(/^rgb\(180, 73, 43\)$/.test(color), 'a primary button keeps the terracotta fill ' + color);
  await a.page.screenshot({ path: `${L.WORK}/shots/env-evening-light-scrolled.png` });
  await a.ctx.close();
});

await H.section('small screens: nothing is cut off', async () => {
  for (const [name, view] of [['se', { width: 375, height: 667 }], ['tiny', { width: 320, height: 568 }]]) {
    for (const [key, hour] of [['morning', 8], ['night', 23]]) {
      const a = await open(hour, 'light', { view });
      await sees(a, /Good (morning|night)/);
      await H.wait(1000);
      const m = await metrics(a);
      H.check(m.overflowX <= 0 && m.top <= 0 && m.bottom >= m.vh, `${name} ${key}: fits and the scene fills the screen (${m.vw}x${m.vh})`);
      const clipped = await a.page.getByTestId('greeting').evaluate((el) => { const r = el.getBoundingClientRect(); return r.left < 0 || r.right > innerWidth; });
      H.check(!clipped, `${name} ${key}: the greeting is not cut off`);
      await a.page.screenshot({ path: `${L.WORK}/shots/env-small-${name}-${key}.png` });
      await a.ctx.close();
    }
  }
});

await H.section('reduced motion: the scene is still and nothing else changes', async () => {
  const a = await open(23, 'dark', { reduced: true });
  await sees(a, /Good night/);
  await H.wait(1200);
  const op = () => a.page.evaluate(() => [...document.querySelectorAll('[data-testid="home-environment"] > div')].map((el) => getComputedStyle(el).opacity).join(','));
  const one = await op(); await H.wait(1500); const two = await op();
  H.check(one === two, 'the stars do not twinkle');
  await a.ctx.close();
});

srv.close();
b.close();
process.exit(H.bad ? 1 : 0);
