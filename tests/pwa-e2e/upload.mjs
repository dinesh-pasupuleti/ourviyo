import * as H from './h.mjs';
const { L } = H;
const srv = H.serve();
const b = await L.webkit.launch();
const PHOTO = H.L.FIXTURES + '/gps.jpg';
/** A backend that keeps posts by request id, like the real one, plus per-test fault injection. */
function world() {
  const be = H.backend();
  const w = { be, posts: new Map(), objects: new Set(), begins: [], puts: [], commits: 0, fault: null };
  be.net.hook = async (path, body, route, json) => {
    if (w.fault) { const r = await w.fault(path, body, route, json); if (r) return 1; }
    if (path === '/rest/v1/rpc/get_submission_options') { const now = Date.now(); return json([L.C1, L.C2].map((id) => ({ circle_id: id, local_date: '2026-12-16', photo_limit: 4, used: 0, remaining: 4, has_window: true, opens_at: new Date(now - 30 * 3600e3).toISOString(), closes_at: new Date(now + 6 * 3600e3).toISOString(), server_now: new Date(now).toISOString(), section_count: null, current_section: null, section_starts_at: null, section_ends_at: null, section_available: true, next_section_starts_at: null }))), 1; }
    if (path === '/rest/v1/rpc/begin_submission') { w.begins.push(body); return json([row(w, body)]), 1; }
    if (path.startsWith('/storage/v1/object/photos/')) { w.puts.push(path); if (w.objects.has(path)) return json({ statusCode: '409', error: 'Duplicate', message: 'The resource already exists' }, 400), 1; w.objects.add(path); return json({ Key: path }), 1; }
    if (path === '/rest/v1/rpc/commit_submission') { w.commits++; w.commit(body); return json('ready'), 1; }
    if (path === '/rest/v1/rpc/get_submission_state') { const p = w.posts.get(body.p_request); return json(p ? [{ post_id: p.id, status: p.status, expires_at: new Date(Date.now() + 6e5).toISOString(), section_ends_at: null }] : []), 1; }
  };
  w.commit = (body) => { for (const p of w.posts.values()) if (p.id === body.p_post) p.status = 'ready'; };
  w.ready = () => [...w.posts.values()].filter((p) => p.status === 'ready').map((p) => p.circle).sort();
  return w;
}
function row(w, body) {
  let p = w.posts.get(body.p_request);
  if (!p) { p = { id: `7777777${w.posts.size + 1}-7777-4777-8777-777777777777`, circle: body.p_circle, status: 'pending' }; w.posts.set(body.p_request, p); }
  return { post_id: p.id, status: p.status, display_path: `u/${p.id}/display.webp`, thumb_path: `u/${p.id}/thumb.webp`, expires_at: new Date(Date.now() + 6e5).toISOString() };
}
async function toSend(w, circles = ['Weekend crew', 'Family']) {
  const a = await H.app(b, { be: w.be });
  H.check(await H.until(H.has(a.page, /Add a photo/), 20000), 'home');
  await H.tap(a.page, 'Add a photo');
  await H.wait(1200);
  const fc = a.page.waitForEvent('filechooser');
  await H.tap(a.page, 'Choose from library');
  await (await fc).setFiles(PHOTO);
  await a.page.getByText('Getting your photo ready').waitFor({ state: 'detached', timeout: 90000 });
  await H.tap(a.page, 'Choose circles');
  for (const c of circles) await a.page.getByRole('checkbox', { name: new RegExp(c) }).click();
  a.send = a.page.getByText(`Send to ${circles.length} ${circles.length === 1 ? 'circle' : 'circles'}`);
  a.see = async (re, what, ms = 30000) => { const t = await H.until(H.has(a.page, re), ms); H.check(t > 0, what + (t ? '' : ' | page says: ' + (await H.text(a.page)).slice(0, 600))); };
  return a;
}
const both = [L.C1, L.C2].sort();
const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);

await H.section('double tap on Send', async () => {
  const w = world();
  const a = await toSend(w);
  await a.send.evaluate((el) => { el.click(); el.click(); });
  await a.see(/Sent to Weekend crew and Family/, 'both circles sent');
  await H.wait(1500);
  H.check(w.begins.length === 2 && w.posts.size === 2 && w.commits === 2, `2 begins, 2 posts, 2 commits (got ${w.begins.length}/${w.posts.size}/${w.commits})`);
  await a.ctx.close();
});

await H.section('network drops during the upload, double tap on Retry', async () => {
  const w = world();
  const a = await toSend(w, ['Weekend crew']);
  w.fault = async (path, body, route) => path.startsWith('/storage/') ? (await route.abort('connectionreset'), 1) : 0;
  await a.send.click();
  await a.see(/Connection problem\. Check your connection and tap retry/, 'clear message with a retry');
  w.fault = null;
  await a.page.getByText('Retry', { exact: true }).evaluate((el) => { el.click(); el.click(); });
  await a.see(/Sent to Weekend crew/, 'retry completes');
  H.check(w.begins.length === 1 && w.posts.size === 1 && w.commits === 1, `resumed the same post (begins ${w.begins.length}, posts ${w.posts.size}, commits ${w.commits})`);
  await a.ctx.close();
});

await H.section('file reached storage but the response was lost', async () => {
  const w = world();
  const a = await toSend(w, ['Weekend crew']);
  let once = false;
  w.fault = async (path, body, route) => { if (path.startsWith('/storage/') && !once) { once = true; w.objects.add(path); await route.abort('connectionreset'); return 1; } return 0; };
  await a.send.click();
  await a.see(/Connection problem/, 'retry offered');
  await H.tap(a.page, 'Retry');
  await a.see(/Sent to Weekend crew/, '409 already-exists counts as uploaded');
  H.check(w.posts.size === 1 && w.ready().length === 1, 'one post');
  await a.ctx.close();
});

await H.section('commit applied on the server but the response was lost', async () => {
  const w = world();
  const a = await toSend(w, ['Weekend crew']);
  w.fault = async (path, body, route) => { if (path === '/rest/v1/rpc/commit_submission') { w.commits++; w.commit(body); await route.abort('connectionreset'); return 1; } return 0; };
  await a.send.click();
  await a.see(/Sent to Weekend crew/, 'reconciled to Sent by itself');
  H.check(w.commits === 1 && w.posts.size === 1, `one commit, one post (${w.commits}/${w.posts.size})`);
  await a.ctx.close();
});

await H.section('commit applied, then the network stays down: unknown, retry checks and does not resend', async () => {
  const w = world();
  const a = await toSend(w, ['Weekend crew']);
  let down = false;
  w.fault = async (path, body, route) => { if (path === '/rest/v1/rpc/commit_submission') { w.commits++; w.commit(body); down = true; } if (down) { await route.abort('internetdisconnected'); return 1; } return 0; };
  await a.send.click();
  await a.see(/couldn't confirm whether this photo was sent\. Tap retry to check; it will not be sent twice/i, 'honest unknown state with retry');
  H.check(!/Nothing was shared/.test(await H.text(a.page)), 'does not claim nothing was shared');
  down = false; w.fault = null;
  await H.tap(a.page, 'Retry');
  await a.see(/Sent to Weekend crew/, 'retry finds it sent');
  H.check(w.commits === 1 && w.posts.size === 1 && w.begins.length === 1, `no duplicate (${w.begins.length}/${w.posts.size}/${w.commits})`);
  await a.ctx.close();
});

await H.section('backgrounded mid-upload, request dies while suspended', async () => {
  const w = world();
  const a = await toSend(w, ['Weekend crew']);
  let held = null;
  w.fault = async (path, body, route) => { if (path.startsWith('/storage/') && !held) { held = route; return 1; } return 0; };
  await a.send.click();
  H.check(await H.until(() => held !== null, 20000), 'upload in flight');
  await H.hide(a.page); await H.wait(2500);
  await held.abort('connectionreset');
  await H.wait(800);
  await H.show(a.page);
  await a.see(/Connection problem/, 'on return: message and Retry, not a stuck spinner');
  H.check(new URL(a.page.url()).pathname === '/add-photo', 'still on the same screen with the photo');
  await H.tap(a.page, 'Retry');
  await a.see(/Sent to Weekend crew/, 'retry completes');
  H.check(w.posts.size === 1, 'one post');
  await a.ctx.close();
});

await H.section('backgrounded mid-upload, request finishes while hidden', async () => {
  const w = world();
  const a = await toSend(w, ['Weekend crew']);
  let release = null;
  w.fault = async (path) => { if (path.startsWith('/storage/') && path.includes('display') && !release) await new Promise((r) => { release = r; }); return 0; };
  await a.send.click();
  H.check(await H.until(() => release !== null, 20000), 'upload in flight');
  await H.hide(a.page); release(); await H.wait(3500);
  H.check(w.commits === 0 && !w.puts.some((p) => p.includes('thumb')), 'no new calls are started while hidden');
  await H.show(a.page);
  await a.see(/Sent to Weekend crew/, 'continues by itself on return');
  H.check(w.posts.size === 1 && w.commits === 1, 'one post, one commit');
  await a.ctx.close();
});

await H.section('two circles, one fails mid-upload', async () => {
  const w = world();
  const a = await toSend(w);
  w.fault = async (path, body, route) => {
    const fam = [...w.posts.values()].find((p) => p.circle === L.C2);
    return fam && path.startsWith('/storage/') && path.includes(fam.id) ? (await route.abort('connectionreset'), 1) : 0;
  };
  await a.send.click();
  await a.see(/Sent to Weekend crew\. Couldn't send to Family\./, 'partial result names both outcomes');
  H.check(await a.page.getByText('Retry', { exact: true }).count() === 1, 'exactly one Retry, on the failed circle');
  H.check(same(w.ready(), [L.C1]), 'only Weekend crew is committed');
  w.fault = null;
  await H.tap(a.page, 'Retry');
  await a.see(/Sent to Weekend crew and Family/, 'retry sends only the missing one');
  H.check(w.begins.length === 2 && w.posts.size === 2 && w.commits === 2 && same(w.ready(), both), `no duplicates (${w.begins.length}/${w.posts.size}/${w.commits})`);
  await a.ctx.close();
});

await H.section('begin reached the server but the response was lost', async () => {
  const w = world();
  const a = await toSend(w, ['Weekend crew']);
  let once = false;
  w.fault = async (path, body, route) => { if (path === '/rest/v1/rpc/begin_submission' && !once) { once = true; w.begins.push(body); row(w, body); await route.abort('connectionreset'); return 1; } return 0; };
  await a.send.click();
  await a.see(/Sent to Weekend crew/, 'resumed by itself');
  H.check(w.posts.size === 1 && new Set(w.begins.map((x) => x.p_request)).size === 1, 'same request id, one post');
  await a.ctx.close();
});

console.log('failures:', H.bad);
process.exitCode = H.bad ? 1 : 0;
await b.close(); srv.close();
