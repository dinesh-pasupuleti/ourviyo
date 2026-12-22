// Browse photos in Safari's engine with a synthetic 15-photo story: the photo must be VISIBLE (real pixels, real size), not just fetched.
import { readFileSync } from 'node:fs';
import * as H from './h.mjs';
const { L } = H;
const srv = H.serve();
const b = await L.webkit.launch();
const dir = new URL('../../scripts/ops/demo-photos/', import.meta.url).pathname;
const names = ['mountain-lake', 'picnic', 'sea-sail', 'bicycle-wall', 'campfire-night', 'city-dusk'];
const ids = Array.from({ length: 15 }, (_, i) => `77777777-7777-4777-8777-${String(i + 1).padStart(12, '0')}`);
const today = new Date().toISOString().slice(0, 10);
const story = () => ({ story_id: L.STORY, circle_id: L.C1, circle_name: 'Weekend crew', local_date: today, revision: 1, updating: false, reveal_at: new Date(Date.now() - 3600e3).toISOString(),
  posts: ids.map((id, i) => ({ id, user_id: i % 3 === 0 ? L.ME : L.FRIEND, width: 1080, height: 1440, caption: `Caption ${i + 1}`, chapter: 'morning', order: i })),
  contributors: [{ user_id: L.ME, display_name: 'Tess' }, { user_id: L.FRIEND, display_name: 'Sam' }],
  manifest: null });
function hook(path, body, route, json) {
  if (path === '/rest/v1/rpc/get_story') return json(story()), 1;
  if (path.startsWith('/img/')) {
    const i = ids.indexOf(path.slice(5));
    return route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' }, contentType: 'image/webp', body: readFileSync(`${dir}${names[(i < 0 ? 0 : i) % names.length]}.display.webp`) }), 1;
  }
}
/** What is actually on screen: every <img> with its box, whether it is inside the viewport, and the real pixels (not just a 200). */
const probe = (page) => page.evaluate(() => {
  const vw = innerWidth, vh = innerHeight;
  return [...document.querySelectorAll('img')].map((img) => {
    const r = img.getBoundingClientRect();
    let px = null;
    try {
      const c = document.createElement('canvas'); c.width = 16; c.height = 16;
      const g = c.getContext('2d'); g.drawImage(img, 0, 0, 16, 16);
      const d = g.getImageData(0, 0, 16, 16).data; const set = new Set();
      for (let i = 0; i < d.length; i += 4) set.add(`${d[i] >> 4},${d[i + 1] >> 4},${d[i + 2] >> 4}`);
      px = set.size;
    } catch (e) { px = 'err ' + e.message; }
    const visible = r.width > 40 && r.height > 40 && r.right > 0 && r.left < vw && r.bottom > 0 && r.top < vh;
    return { src: img.src.slice(0, 5), w: Math.round(r.width), h: Math.round(r.height), x: Math.round(r.left), y: Math.round(r.top), natural: img.naturalWidth, colors: px, visible, opacity: getComputedStyle(img).opacity };
  });
});
const onScreen = (rows) => rows.filter((r) => r.visible && r.natural > 0 && typeof r.colors === 'number' && r.colors > 8);
const photoIn = (rows) => onScreen(rows)[0] ?? null;
const counter = async (a) => (await H.text(a.page)).match(/(\d+) of 15/)?.[1] ?? null;
await H.section('Browse photos shows real picture pixels for the first photo', async () => {
  const be = H.backend(); be.net.hook = hook;
  const a = await H.app(b, { be, path: `/story/${L.STORY}/photo/${ids[0]}` });
  H.check(await H.until(async () => photoIn(await probe(a.page)) !== null, 20000) > 0, 'a photo with real pixels is inside the screen (a box of 0 px height is not "visible")');
  const rows = await probe(a.page);
  console.log('  note ' + JSON.stringify(rows.map((r) => ({ w: r.w, h: r.h, x: r.x, y: r.y, colors: r.colors }))));
  const p = photoIn(rows);
  H.check(p !== null && p.h >= 300, 'it is a real picture size, not a sliver (h=' + p?.h + ')');
  await a.page.screenshot({ path: `${L.WORK}/shots/browse-first.png` });
  await a.ctx.close();
});
await H.section('paging through all 15 photos: each one is visible when it is the current one', async () => {
  const be = H.backend(); be.net.hook = hook;
  const a = await H.app(b, { be, path: `/story/${L.STORY}/photo/${ids[0]}` });
  await H.until(async () => photoIn(await probe(a.page)) !== null, 20000);
  let shown = 0; const seen = [];
  for (let k = 0; k < 15; k++) {
    // scroll the page strip exactly like a swipe lands (one page of width)
    await a.page.evaluate((k) => {
      const strip = [...document.querySelectorAll('*')].find((el) => el.scrollWidth > el.clientWidth + 100 && getComputedStyle(el).overflowX !== 'visible' && el.querySelector('img'));
      strip.scrollLeft = strip.clientWidth * k; // (scrollTo with an options object is ignored here)
    }, k);
    const ok = await H.until(async () => (await probe(a.page)).some((r) => r.visible && r.natural > 0 && r.colors > 8 && Math.abs(r.x) <= 2), 8000);
    if (ok) shown++; else seen.push(k + 1);
    const said = await H.until(async () => (await counter(a)) === String(k + 1) && new RegExp(`Caption ${k + 1}(?!\\d)`).test(await H.text(a.page)), 5000);
    if (!said) { seen.push(`counter/caption@${k + 1}`); console.log('  note at', k + 1, 'counter', await counter(a), 'scrollLeft', await a.page.evaluate(() => [...document.querySelectorAll('*')].find((el) => el.scrollWidth > el.clientWidth + 100 && el.querySelector('img'))?.scrollLeft), (await H.text(a.page)).match(/Caption \d+/g)); }
    if (k === 7) await a.page.screenshot({ path: `${L.WORK}/shots/browse-8.png` });
  }
  H.check(shown === 15 && seen.length === 0, `all 15 photos show real pixels when scrolled to (${shown}/15${seen.length ? ', blank or wrong at ' + seen.join(',') : ''})`);
  H.check(await H.until(async () => (await counter(a)) === '15', 5000) > 0, 'the counter follows the paging (shows 15 of 15 on the last photo)');
  await a.ctx.close();
});
await H.section('opening a photo in the middle of the story (from the collage) shows that photo', async () => {
  const be = H.backend(); be.net.hook = hook;
  const a = await H.app(b, { be, path: `/story/${L.STORY}/photo/${ids[8]}` });
  H.check(await H.until(async () => photoIn(await probe(a.page)) !== null && (await counter(a)) === '9' && /Caption 9(?!\d)/.test(await H.text(a.page)), 20000) > 0, 'photo 9 is on screen with its counter and caption');
  await a.ctx.close();
});
await H.section('a photo that cannot load shows a visible message and Retry (not a blank screen)', async () => {
  const be = H.backend(); let broken = true;
  be.net.hook = (path, body, route, json, req) => { if (broken && path.startsWith('/img/')) return route.fulfill({ status: 404, headers: { 'access-control-allow-origin': '*' }, body: 'x' }), 1; return hook(path, body, route, json, req); };
  const a = await H.app(b, { be, path: `/story/${L.STORY}/photo/${ids[0]}` });
  H.check(await H.until(async () => { const r = await a.page.getByRole('button', { name: 'Retry' }).last().boundingBox().catch(() => null); return r && r.height > 20 && r.width > 40; }, 25000) > 0, 'Retry is on screen with a real size');
  H.check(/This photo didn.t load/.test(await H.text(a.page)), 'the message is shown');
  broken = false;
  await a.page.getByRole('button', { name: 'Retry' }).last().click();
  H.check(await H.until(async () => photoIn(await probe(a.page)) !== null, 20000) > 0, 'after Retry the picture appears');
  await a.ctx.close();
});
await H.section('while the link is still being fetched, a spinner box has a real size', async () => {
  const be = H.backend();
  be.net.hook = async (path, body, route, json, req) => { if (path === '/functions/v1/sign-images') { await H.wait(6000); } return hook(path, body, route, json, req); };
  const a = await H.app(b, { be, path: `/story/${L.STORY}/photo/${ids[0]}` });
  await H.wait(2500);
  const box = await a.page.evaluate(() => [...document.querySelectorAll('[aria-label$="loading"], [aria-label="Loading photo"]')].map((el) => { const r = el.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) }; }));
  console.log('  note ' + JSON.stringify(box));
  H.check(box.some((r) => r.w > 200 && r.h > 300), 'the loading placeholder fills the page');
  await a.ctx.close();
});
for (const [name, path, min] of [['the collage', `/story/${L.STORY}/collage`, 6], ['the Memories list covers', '/memories', 1]]) {
  await H.section(`${name} show real picture pixels`, async () => {
    const be = H.backend(); be.net.hook = hook;
    const a = await H.app(b, { be, path });
    await H.until(async () => (await probe(a.page)).filter((r) => r.natural > 0).length >= min, 20000);
    await H.wait(1500);
    const rows = (await probe(a.page)).filter((r) => r.natural > 0);
    console.log('  note ' + JSON.stringify(rows.slice(0, 4).map((r) => [r.w, r.h, r.colors])) + ` of ${rows.length}`);
    H.check(rows.length >= min && rows.every((r) => r.w >= 40 && r.h >= 40 && r.colors > 4), `${rows.length} pictures, each with a real size and real pixels`);
    await a.ctx.close();
  });
}
srv.close(); await b.close(); process.exit(H.bad ? 1 : 0);
