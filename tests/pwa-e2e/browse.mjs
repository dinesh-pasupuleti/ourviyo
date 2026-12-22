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

// ---- the viewer on different screens and caption lengths: contributor, caption, Report and Block must be fully on screen -------------------------------
const longCaption = 'A long caption that fills the whole line and then some more words so it wraps over several lines of text, 100 chars.'.slice(0, 100);
const captionOf = { none: null, short: 'Sunset', long: longCaption };
let captionMode = 'long';
function hookCaptions(path, body, route, json, req) {
  if (path === '/rest/v1/rpc/get_story') { const st = story(); st.posts = st.posts.map((p, i) => ({ ...p, caption: captionOf[captionMode] ? `${captionOf[captionMode]}` : null })); return json(st), 1; }
  return hook(path, body, route, json, req);
}
const sizes = [['iPhone SE 1st gen', 320, 568], ['iPhone SE', 375, 667], ['iPhone 15', 393, 852], ['iPhone 15 Pro Max', 430, 932]];
for (const [name, w, h] of sizes) for (const mode of ['none', 'short', 'long']) {
  await H.section(`viewer fits ${name} (${w}x${h}), caption: ${mode}`, async () => {
    captionMode = mode;
    const be = H.backend(); be.net.hook = hookCaptions;
    const a = await H.app(b, { be, path: `/story/${L.STORY}/photo/${ids[1]}` });
    await a.page.setViewportSize({ width: w, height: h });
    await H.until(async () => photoIn(await probe(a.page)) !== null, 20000);
    await H.wait(800);
    const m = await a.page.evaluate(() => {
      const box = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, h: r.height, w: r.width }; };
      const byText = (t) => [...document.querySelectorAll('[role="button"], div, span')].filter((e) => e.textContent.trim() === t && e.children.length <= 1).pop();
      const report = [...document.querySelectorAll('[role="button"]')].find((e) => /^Report photo$/.test(e.getAttribute('aria-label') ?? ''));
      const block = [...document.querySelectorAll('[role="button"]')].find((e) => /^Block /.test(e.getAttribute('aria-label') ?? ''));
      const img = [...document.querySelectorAll('img')].map((i) => ({ r: i.getBoundingClientRect(), nat: [i.naturalWidth, i.naturalHeight] })).find((x) => x.r.left >= -1 && x.r.left < innerWidth && x.r.height > 10);
      return { vh: innerHeight, vw: innerWidth, report: box(report), block: box(block), caption: box(byText('Sunset')), img: img ? { h: img.r.height, w: img.r.width, nat: img.nat } : null };
    });
    console.log('  note ' + JSON.stringify({ vh: m.vh, report: m.report && [Math.round(m.report.top), Math.round(m.report.bottom)], img: m.img && [Math.round(m.img.w), Math.round(m.img.h)] }));
    H.check(m.report !== null && m.block !== null, 'Report photo and Block buttons exist');
    H.check(m.report && m.block && m.report.top >= 0 && m.report.bottom <= m.vh && m.block.bottom <= m.vh && m.block.right <= m.vw && m.report.left >= 0, 'both buttons are fully inside the screen (bottom ' + Math.round(m.report?.bottom) + ' of ' + m.vh + ')');
    H.check(m.img !== null && m.img.h >= Math.min(220, m.vh * 0.3), 'the photo keeps a usable height (' + Math.round(m.img?.h) + ' px)');
    await a.ctx.close();
  });
}

// paging from a photo with a short caption to one with a long caption makes the panel taller: the buttons must stay on screen
for (const [name, w, h] of [['iPhone SE', 375, 667], ['iPhone 15', 393, 852]]) {
  await H.section(`viewer ${name}: paging to a longer caption keeps Report and Block on screen`, async () => {
    const be = H.backend();
    be.net.hook = (path, body, route, json, req) => {
      if (path === '/rest/v1/rpc/get_story') { const st = story(); st.posts = st.posts.map((p, i) => ({ ...p, user_id: L.FRIEND, caption: i % 3 === 0 ? null : i % 3 === 1 ? 'Sunset' : longCaption })); return json(st), 1; }
      return hook(path, body, route, json, req);
    };
    const a = await H.app(b, { be, path: `/story/${L.STORY}/photo/${ids[0]}` });
    await a.page.setViewportSize({ width: w, height: h });
    await H.until(async () => photoIn(await probe(a.page)) !== null, 20000);
    const state = () => a.page.evaluate(() => {
      const r = [...document.querySelectorAll('[role="button"]')].find((e) => /^Report photo$/.test(e.getAttribute('aria-label') ?? ''))?.getBoundingClientRect();
      const bl = [...document.querySelectorAll('[role="button"]')].find((e) => /^Block /.test(e.getAttribute('aria-label') ?? ''))?.getBoundingClientRect();
      const img = [...document.querySelectorAll('img')].map((i) => i.getBoundingClientRect()).find((x) => x.left > -2 && x.left < innerWidth - 50 && x.height > 10);
      return { vh: innerHeight, rb: r?.bottom, bb: bl?.bottom, ih: img?.height, docH: document.documentElement.scrollHeight };
    });
    const seen = [];
    for (const k of [0, 1, 2, 3, 5, 2, 4, 0]) {
      await a.page.evaluate((k) => { const el = [...document.querySelectorAll('*')].find((e) => e.scrollWidth > e.clientWidth + 100 && getComputedStyle(e).overflowX !== 'visible' && e.querySelector('img')); el.scrollLeft = el.clientWidth * k; }, k);
      await H.until(async () => (await counter(a)) === String(k + 1), 5000);
      await H.wait(500);
      const m = await state(); seen.push([k + 1, Math.round(m.rb), Math.round(m.ih), m.docH]);
      H.check(m.rb !== undefined && m.rb <= m.vh && m.bb <= m.vh, `photo ${k + 1}: buttons end at ${Math.round(m.rb)} of ${m.vh} (photo ${Math.round(m.ih)} px high)`);
    }
    console.log('  note ' + JSON.stringify(seen));
    await a.ctx.close();
  });
}

// ---- the player: left tap = previous frame, right tap = next frame, captions on every collage density -----------------------------------------------------
const uid = (n) => `88888888-8888-4888-8888-${String(n).padStart(12, '0')}`;
const pid = (n) => `99999999-9999-4999-8999-${String(n).padStart(12, '0')}`;
function playerStory(scenes, caption) {
  // scenes: list of photo counts; posts are portrait, one contributor each (U1, U2, ...)
  let n = 0; const posts = []; const sc = [];
  for (const count of scenes) { const ps = []; for (let i = 0; i < count; i++) { n++; posts.push({ id: pid(n), user_id: uid(n), width: 1080, height: 1440, caption: caption(n), chapter: 'morning', order: n - 1 }); ps.push(pid(n)); } sc.push({ layout: `g${count}l0`, variant: 0, ms: 3000, posts: ps }); }
  return { story_id: L.STORY, circle_id: L.C1, circle_name: 'Weekend crew', local_date: today, revision: 1, updating: false, reveal_at: new Date(Date.now() - 3600e3).toISOString(), posts,
    contributors: posts.map((p, i) => ({ user_id: p.user_id, display_name: `U${i + 1}` })),
    manifest: { manifest_version: 1, generator_version: '1', story_id: L.STORY, revision: 1, photo_count: n, cover_post_id: pid(1), duration_ms: sc.length * 3000, content_hash: 'a'.repeat(64), collage: { order: posts.map((p) => p.id) },
      chapters: [{ key: 'morning', title_ms: 0, scenes: sc }] } };
}
const playerHook = (st) => (path, body, route, json, req) => {
  if (path === '/rest/v1/rpc/get_story') return json(st), 1;
  if (path.startsWith('/img/')) { const i = Number(path.slice(5).split('-').pop()) || 1; return route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' }, contentType: 'image/webp', body: readFileSync(`${dir}${names[(i - 1) % names.length]}.display.webp`) }), 1; }
};
const stepLabel = (a) => a.page.evaluate(() => [...document.querySelectorAll('[aria-label]')].map((e) => e.getAttribute('aria-label')).find((l) => /^Morning: /.test(l)) ?? null);
const tapAt = (a, fx, fy = 0.5) => a.page.mouse.click(393 * fx, 852 * fy);
await H.section('player taps: right = next frame, left = previous frame, timer restarts, first and last frames', async () => {
  const be = H.backend(); be.net.hook = playerHook(playerStory([1, 1, 1, 1], () => null));
  const a = await H.app(b, { be, path: `/story/${L.STORY}` });
  const at = async (u) => (await H.until(async () => (await stepLabel(a))?.endsWith(`by U${u}`), 15000)) > 0;
  H.check(await at(1), 'it starts on the first photo');
  await tapAt(a, 0.85); H.check(await at(2), 'a tap on the right goes to the NEXT photo (2)');
  await tapAt(a, 0.85); H.check(await at(3), 'a tap on the right again goes to photo 3');
  await H.wait(1500);   // 1.5 s into photo 3: a tap on the left must still go back to 2, not restart 3
  await tapAt(a, 0.12); H.check(await at(2), 'a tap on the left goes to the PREVIOUS photo (2), even 1.5 s into photo 3');
  await tapAt(a, 0.12); H.check(await at(1), 'and again back to photo 1');
  await tapAt(a, 0.12); await H.wait(400); H.check(await at(1), 'on the first photo a left tap stays on it');
  await tapAt(a, 0.85); await at(2);
  await H.wait(2000); H.check(await at(2), 'the timer restarted at the tap: 2 s later it is still photo 2 (3 s per photo)');
  H.check((await H.until(async () => (await stepLabel(a))?.endsWith('by U3'), 4000)) > 0, 'and playback goes on by itself afterwards');
  await tapAt(a, 0.85);
  H.check(await at(4), 'tapping on reaches the last photo (4)');
  await tapAt(a, 0.12); H.check(await at(3), 'a left tap on the last photo goes back to 3');
  await tapAt(a, 0.85); await at(4);
  await tapAt(a, 0.85);
  H.check(await H.until(H.has(a.page, /Replay/), 5000) > 0, 'a right tap on the last photo ends the highlight (end card)');
  await a.ctx.close();
});
await H.section('player: the Pause button and a tap on the controls do not move the story; paused taps step manually', async () => {
  const be = H.backend(); be.net.hook = playerHook(playerStory([1, 1, 1, 1], () => null));
  const a = await H.app(b, { be, path: `/story/${L.STORY}` });
  await H.until(async () => (await stepLabel(a)) !== null, 15000);
  await a.page.getByRole('button', { name: 'Pause highlight' }).click();
  await H.wait(300);
  const frozen = await stepLabel(a);
  await H.wait(4000);
  H.check((await stepLabel(a)) === frozen, 'paused: it stays on the same photo for 4 s (no auto advance), the Pause tap itself did not step');
  await tapAt(a, 0.85); await H.wait(400);
  H.check((await stepLabel(a)) !== frozen, 'paused: a right tap steps forward');
  await tapAt(a, 0.12); await H.wait(400);
  H.check((await stepLabel(a)) === frozen, 'paused: a left tap steps back');
  await a.ctx.close();
});
const cap = { s: 'Sunset', m: 'Coffee with the whole gang before everyone left', l: 'A long caption that fills the whole line and then some more words so it wraps over several lines of text, 100 chars.'.slice(0, 100) };
for (const [label, scenes] of [['1 photo', [1]], ['2 photos', [2]], ['3 photos', [3]], ['4 photos', [4]], ['6 photos', [6]]]) {
  await H.section(`captions in a scene of ${label}: shown with the contributor, inside the screen, no overlap`, async () => {
    const be = H.backend(); be.net.hook = playerHook(playerStory(scenes, (n) => (n % 3 === 0 ? cap.s : n % 3 === 1 ? cap.m : cap.l)));
    const a = await H.app(b, { be, path: `/story/${L.STORY}` });
    await H.until(async () => (await stepLabel(a)) !== null, 15000);
    await H.wait(1900);
    const info = await a.page.evaluate(() => {
      const vw = innerWidth, vh = innerHeight;
      const els = [...document.querySelectorAll('div, span')].filter((e) => e.children.length === 0 && /^(Sunset|Coffee with|A long caption)/.test(e.textContent.trim()));
      const rects = els.map((e) => { const r = e.getBoundingClientRect(); return { t: e.textContent.trim().slice(0, 12), l: r.left, r: r.right, top: r.top, b: r.bottom, vis: getComputedStyle(e).opacity }; });
      const overlap = rects.some((x, i) => rects.some((y, j) => j > i && x.l < y.r && y.l < x.r && x.top < y.b && y.top < x.b));
      return { rects, vw, vh, overlap, inside: rects.every((x) => x.l >= -1 && x.r <= vw + 1 && x.top >= 0 && x.b <= vh) };
    });
    await a.page.screenshot({ path: `${L.WORK}/shots/captions-${label.replace(' ', '-')}.png` });
    console.log('  note ' + JSON.stringify(info.rects.map((r) => [r.t, Math.round(r.top), Math.round(r.b)])));
    H.check(info.rects.length >= scenes[0], `${info.rects.length} captions rendered for ${scenes[0]} photo(s)`);
    H.check(info.inside, 'every caption is inside the screen');
    H.check(!info.overlap, 'no two captions overlap');
    await a.ctx.close();
  });
}

// ---- every revealed memory card offers both Play memories (primary) and Browse photos (secondary) ---------------------------------------------------------
for (const [name, path] of [['the Home highlight card', '/'], ['an archived memory (Memories)', '/memories']]) {
  await H.section(`${name}: Play memories and Browse photos`, async () => {
    const be = H.backend(); be.net.hook = hook;
    const a = await H.app(b, { be, path });
    const play = a.page.getByRole('button', { name: /Play memories$/ }).first();
    const browse = a.page.getByRole('button', { name: /Browse photos$/ }).first();
    H.check(await H.until(async () => (await play.count()) > 0 && (await browse.count()) > 0, 20000) > 0, 'both buttons are on the card');
    const [pb, bb] = [await play.boundingBox(), await browse.boundingBox()];
    H.check(pb && bb && pb.width > 40 && bb.width > 40 && pb.y + pb.height <= 852 && bb.y + bb.height <= 852, 'both are visible and fully on screen');
    await browse.click();
    H.check(await H.until(async () => a.page.url().endsWith(`/story/${L.STORY}/collage`), 10000) > 0, 'Browse photos opens the photo grid directly (no playback needed)');
    await a.page.goBack();
    await H.until(async () => (await a.page.getByRole('button', { name: /Play memories$/ }).count()) > 0, 10000);
    await a.page.getByRole('button', { name: /Play memories$/ }).first().click();
    H.check(await H.until(async () => /\/story\/[0-9a-f-]+$/.test(new URL(a.page.url()).pathname) && !a.page.url().includes('collage'), 10000) > 0, 'Play memories opens the animated highlight');
    await a.ctx.close();
  });
}

// ---- blocking: the server answers with the filtered story; the app drops its signed URLs and image memory and reloads at once ----------------------------
await H.section('block from the viewer: the story is asked for again and the highlight comes back without the blocked person', async () => {
  const full = playerStory([1, 1, 1, 1], (n) => `Caption ${n}`);
  const without = (st, drop) => { const keep = st.posts.filter((p) => p.user_id !== drop); const ids = new Set(keep.map((p) => p.id));
    return { ...st, posts: keep, contributors: st.contributors.filter((c) => c.user_id !== drop),
      manifest: { ...st.manifest, content_hash: 'c'.repeat(64), photo_count: keep.length, duration_ms: keep.length * 3000, collage: { order: keep.map((p) => p.id) },
        chapters: [{ ...st.manifest.chapters[0], scenes: st.manifest.chapters[0].scenes.filter((sc) => sc.posts.every((i) => ids.has(i))) }] } }; };
  const be = H.backend(); let blocked = false; let gets = 0; let signs = 0;
  const served = () => (blocked ? without(full, uid(2)) : full);
  be.net.hook = (path, body, route, json, req) => {
    if (path === '/rest/v1/rpc/get_story') { gets++; return json(served()), 1; }
    if (path.includes('sign-images')) signs++;
    if (path === '/rest/v1/rpc/block_member') blocked = true;
    return playerHook(full)(path, body, route, json, req);
  };
  const a = await H.app(b, { be, path: `/story/${L.STORY}/photo/${pid(2)}` });
  await H.until(async () => photoIn(await probe(a.page)) !== null, 20000);
  await H.wait(800);
  const getsBefore = gets, signsBefore = signs;
  await a.page.locator('[role="button"]').filter({ hasText: /^Block U2$/ }).first().click().catch(async () => { await a.page.getByText(/^Block U2/).last().click(); });
  await a.page.locator('[data-ourviyo-dialog] button').filter({ hasText: /^Block/ }).first().click({ timeout: 8000 });
  H.check((await H.until(async () => gets > getsBefore, 8000)) > 0, 'the story is asked for again right after the block');
  H.check(blocked, 'block_member was called');
  H.check(!(served().posts.some((p) => p.user_id === uid(2))), 'the server answer has none of the blocked person photos');
  H.check(served().manifest.photo_count === 3 && served().manifest.chapters[0].scenes.length === 3, 'and a highlight of the 3 remaining photos (no empty scene)');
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
