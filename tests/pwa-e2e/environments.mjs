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

await H.section('typography: serif greeting, sans-serif functional text (the real stylesheet is served)', async () => {
  const a = await open(14, 'light');
  await sees(a, /Good afternoon/);
  const fam = (re) => a.page.evaluate((src) => { const r = new RegExp(src); const el = [...document.querySelectorAll('div,span')].find((e) => !e.children.length && r.test(e.textContent)); return el ? getComputedStyle(el).fontFamily : ''; }, re.source);
  const greeting = await a.page.getByTestId('greeting').evaluate((el) => getComputedStyle(el).fontFamily);
  H.check(/Georgia|serif/.test(greeting) && !/system-ui|Inter|Spline/.test(greeting), 'the greeting is serif: ' + greeting);
  for (const re of [/^Showing today for:/, /^Weekend crew$/, /^Play memories$/, /^0 of 4 photos added$/]) {
    const f = await fam(re);
    H.check(/system-ui|Inter|Spline|sans-serif/.test(f) && f !== '-webkit-standard', `${re.source} is sans-serif: ${f.slice(0, 40)}`);
  }
  await a.ctx.close();
});

await H.section('afternoon clouds stay clear of the greeting text', async () => {
  for (const view of [null, { width: 375, height: 667 }, { width: 320, height: 568 }]) {
    const a = await open(14, 'light', { view });
    await sees(a, /Good afternoon/);
    await H.wait(900);
    const r = await a.page.evaluate(() => {
      const box = (e) => { const b = e.getBoundingClientRect(); return [b.left, b.top, b.right, b.bottom]; };
      const texts = [...document.querySelectorAll('[data-testid="greeting"], [data-testid="tagline"]')].map(box);
      // a cloud's drawn shape is inside its box: use the box (generous) minus the drift
      const clouds = [...document.querySelectorAll('[data-testid="home-cloud"]')].map(box).slice(0, 2);
      let hit = 0;
      for (const c of clouds) for (const t of texts) if (c[0] - 14 < t[2] && c[2] + 14 > t[0] && c[1] < t[3] && c[3] > t[1]) hit++;
      return { hit, texts: texts.length, clouds: clouds.length };
    });
    H.check(r.texts >= 2 && r.clouds === 2 && r.hit === 0, `${view ? view.width : 393}px: the two header clouds do not cross the greeting (${JSON.stringify(r)})`);
    await a.page.screenshot({ path: `${L.WORK}/shots/env-clouds-${view ? view.width : 393}.png` });
    await a.ctx.close();
  }
});

await H.section('the avatar initial is readable in every scene, in light and dark', async () => {
  const lum = (c) => { const v = c.match(/[\d.]+/g).slice(0, 3).map(Number).map((x) => { x /= 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2]; };
  for (const scheme of ['light', 'dark']) for (const [key, hour] of [['morning', 8], ['afternoon', 14], ['evening', 19], ['night', 23]]) {
    const a = await open(hour, scheme);
    await sees(a, /Good (morning|afternoon|evening|night)/);
    const c = await a.page.evaluate(() => { const el = [...document.querySelectorAll('div,span')].find((e) => !e.children.length && e.textContent === 'T'); return el ? [getComputedStyle(el).color, getComputedStyle(el.parentElement).backgroundColor] : null; });
    const [f, g] = [lum(c[0]), lum(c[1])];
    const ratio = (Math.max(f, g) + 0.05) / (Math.min(f, g) + 0.05);
    H.check(ratio >= 4.5, `${scheme} ${key}: initial ${c[0]} on ${c[1]} = ${ratio.toFixed(1)}:1`);
    await a.ctx.close();
  }
});

await H.section('system bars: the top strip of the web app follows the sky; the whole page scrolls with the scene fixed', async () => {
  for (const [key, hour] of [['morning', 8], ['night', 23]]) {
    const a = await open(hour, 'light');
    await sees(a, /Good (morning|night)/);
    await H.wait(500);
    const tc = await a.page.evaluate(() => [...document.querySelectorAll('meta[name="theme-color"]')].map((m) => m.content));
    H.check(tc.length > 0 && tc.every((c) => /^#[0-9A-Fa-f]{6}$/.test(c) && c !== '#FBF6EF' && c !== '#17120F'), `${key}: theme-color follows the sky ${tc}`);
    // scroll the content to its very end: the scene still covers the screen and the last card is reachable above the bottom edge
    const info = await a.page.evaluate(async () => {
      const sc = [...document.querySelectorAll('*')].filter((el) => el.scrollHeight > el.clientHeight + 40 && ['auto', 'scroll'].includes(getComputedStyle(el).overflowY)).sort((x, y) => y.scrollHeight - x.scrollHeight)[0];
      if (!sc) return null;
      sc.scrollTop = sc.scrollHeight;
      await new Promise((r) => setTimeout(r, 400));
      const bg = document.querySelector('[data-testid="home-environment"]').getBoundingClientRect();
      return { scrolled: sc.scrollTop, total: sc.scrollHeight, view: sc.clientHeight, bgTop: bg.top, bgBottom: bg.bottom, vh: innerHeight };
    });
    H.check(info && info.scrolled > 200 && info.bgTop <= 0 && info.bgBottom >= info.vh, `${key}: scrolled to the end (${info && info.scrolled}/${info && info.total}) and the scene still covers the screen`);
    await a.page.screenshot({ path: `${L.WORK}/shots/env-${key}-light-end.png` });
    await a.ctx.close();
  }
  const a = await open(8, 'light');
  await sees(a, /Good morning/);
  await a.page.getByRole('button', { name: /Browse photos|All memories/ }).first().click().catch(() => {});
  await H.wait(1200);
  const tc = await a.page.evaluate(() => [...document.querySelectorAll('meta[name="theme-color"]')].map((m) => m.content));
  H.check(tc.includes('#FBF6EF') && tc.includes('#17120F'), 'leaving Home puts the original theme-color back ' + tc);
  await a.ctx.close();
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
