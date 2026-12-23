import * as H from './h.mjs';
const { L } = H;
const srv = H.serve();
const b = await L.webkit.launch();
const blobs = (a) => a.page.evaluate(() => [...document.querySelectorAll('img')].map((i) => i.src).filter((s) => s.startsWith('blob:')));
const alive = (a, urls) => a.page.evaluate(async (urls) => { let n = 0; for (const u of urls) { try { await fetch(u); n++; } catch {} } return n; }, urls);
const see = async (a, re, what, ms = 15000) => { const t = await H.until(H.has(a.page, re), ms); H.check(t > 0, what + (t ? '' : ' | page says: ' + (await H.text(a.page)).slice(0, 500))); };
const resume = async (a) => { await H.hide(a.page); await H.wait(400); await H.show(a.page); };

await H.section('former member: removed while the collage is open and the app is in the background', async () => {
  const be = H.backend(); let member = true;
  be.net.hook = async (path, body, route, json) => { if (!member && path === '/rest/v1/rpc/get_story') return json({ code: 'P0002', message: 'not_available' }, 400), 1; };
  const a = await H.app(b, { be, path: `/story/${L.STORY}/collage` });
  H.check(await H.until(async () => (await blobs(a)).length >= 3, 20000), 'control: photos are on screen');
  const before = await blobs(a);
  H.check(await alive(a, before) === before.length, 'control: their object URLs resolve');
  await H.hide(a.page); member = false; await H.wait(500); await H.show(a.page);
  await see(a, /This highlight is not available/, 'on resume: "Not available"');
  H.check((await blobs(a)).length === 0, 'no photo left in the DOM');
  H.check(await alive(a, before) === 0, 'the object URLs are revoked');
  await a.ctx.close();
});

await H.section('blocked user: their photos leave the open story on resume', async () => {
  const be = H.backend(); let blocked = false;
  be.net.hook = async (path, body, route, json) => {
    if (!blocked || path !== '/rest/v1/rpc/get_story') return;
    const id = L.P[0];
    return json({ story_id: L.STORY, circle_id: L.C1, circle_name: 'Weekend crew', local_date: new Date().toISOString().slice(0, 10), revision: 2, updating: false, reveal_at: new Date(Date.now() - 3600e3).toISOString(),
      posts: [{ id, user_id: L.ME, width: 1440, height: 1080, caption: null, chapter: 'morning', order: 0 }], contributors: [{ user_id: L.ME, display_name: 'Tess' }],
      manifest: { manifest_version: 1, generator_version: '1', story_id: L.STORY, revision: 2, photo_count: 1, cover_post_id: id, duration_ms: 4000, content_hash: 'b'.repeat(64), collage: { order: [id] }, chapters: [{ key: 'morning', title_ms: 1500, scenes: [{ layout: 'g1l1', variant: 0, ms: 2500, posts: [id] }] }] } }), 1;
  };
  const a = await H.app(b, { be, path: `/story/${L.STORY}/collage` });
  H.check(await H.until(async () => (await blobs(a)).length >= 3, 20000), 'control: three photos');
  const before = await blobs(a);
  blocked = true; await resume(a);
  H.check(await H.until(async () => (await alive(a, before)) === 0, 15000), 'every object URL from before the block is revoked');
  await H.wait(2500);
  const now = await blobs(a);
  H.check(new Set(now).size <= 1, `only the remaining own photo can be on screen (${new Set(now).size} distinct)`);
  H.check(!/By the lake|Sam/.test(await H.text(a.page)), "the blocked person's name and caption are gone");
  await a.ctx.close();
});

await H.section('signed out on the server overnight (refresh token revoked)', async () => {
  const be = H.backend(); let revoked = false;
  be.net.hook = async (path, body, route, json, req) => {
    if (revoked && path === '/auth/v1/token') return json({ code: 'refresh_token_not_found', error_code: 'refresh_token_not_found', message: 'Invalid Refresh Token: Refresh Token Not Found' }, 400), 1;
  };
  const t0 = Date.now();
  const a = await H.app(b, { be, time: t0 });
  H.check(await H.until(async () => (await blobs(a)).length >= 1, 20000), 'control: a private cover is on Home');
  const before = await blobs(a);
  await H.hide(a.page); revoked = true;
  await a.page.clock.setSystemTime(t0 + 9 * 3600e3);
  await H.show(a.page);
  await see(a, /Continue with email/, 'on resume: the signed-out screen');
  H.check((await blobs(a)).length === 0, 'no photo in the DOM');
  H.check(await alive(a, before) === 0, 'the object URLs are revoked');
  H.check(!/Weekend crew|Good (morning|afternoon|evening|night), Tess/.test(await H.text(a.page)), 'no circle or name visible');
  H.check(await a.page.evaluate(() => localStorage.getItem('ourviyo-auth') === null), 'no stored session');
  await a.ctx.close();
});

await H.section('a signed image answer that arrives after access was lost is not kept', async () => {
  const be = H.backend(); let member = true; let hold = []; let holding = true;
  be.net.hook = async (path, body, route, json) => {
    if (!member && path === '/rest/v1/rpc/get_story') return json({ code: 'P0002', message: 'not_available' }, 400), 1;
    if (holding && path.startsWith('/img/')) await new Promise((r) => hold.push(r));
  };
  const a = await H.app(b, { be, path: null });
  await a.page.addInitScript(() => { window.__made = []; const real = URL.createObjectURL.bind(URL); URL.createObjectURL = (x) => { const u = real(x); window.__made.push(u); return u; }; });
  await a.page.goto(H.APP + `/story/${L.STORY}/collage`);
  H.check(await H.until(() => hold.length > 0, 20000), 'image downloads in flight');
  member = false; await resume(a);
  await see(a, /This highlight is not available/, 'access lost');
  holding = false; hold.forEach((r) => r());
  await H.wait(3000);
  H.check((await blobs(a)).length === 0 && (await a.page.evaluate(() => window.__made.length)) === 0, 'the late bytes never become a displayable object URL');
  await a.ctx.close();
});

await H.section('account switch in the same installed app', async () => {
  const B = '99999999-9999-4999-8999-999999999999'; let who = L.ME;
  const be = H.backend();
  be.net.hook = async (path, body, route, json) => {
    if (path === '/auth/v1/verify') { who = B; return json(H.session(Date.now(), B)), 1; }
    if (who === L.ME) return;
    if (path === '/auth/v1/token') return json(H.session(Date.now(), B)), 1;
    if (path === '/auth/v1/user') return json(H.session(Date.now(), B).user), 1;
    if (path === '/rest/v1/profiles') return json([{ id: B, display_name: 'Bea', timezone: 'Asia/Kolkata', onboarded_at: new Date().toISOString(), age_confirmed_at: new Date().toISOString(), timezone_changed_at: null, avatar_path: null, created_at: new Date().toISOString(), deletion_requested_at: null }]), 1;
    if (path === '/rest/v1/circle_memberships' || /get_highlight_status|list_memories|list_my_contributions|list_memory_months/.test(path)) return json([]), 1;
    if (path === '/rest/v1/rpc/get_story') return json({ code: 'P0002', message: 'not_available' }, 400), 1;
  };
  const a = await H.app(b, { be });
  H.check(await H.until(async () => (await blobs(a)).length >= 1, 20000), "control: A's cover is on Home");
  const before = await blobs(a);
  await H.tap(a.page, 'Settings');
  await H.tap(a.page, 'Sign out');
  await a.page.locator('[data-ourviyo-dialog] button').filter({ hasText: 'Sign out' }).click();
  await see(a, /Continue with email/, 'A signed out');
  H.check(await alive(a, before) === 0, "A's object URLs are revoked at sign-out");
  await H.tap(a.page, 'Continue with email');
  await a.page.locator('input:visible').last().fill('bea@example.com');
  await a.page.getByRole('button', { name: 'Send code', exact: true }).click();
  await see(a, /Check your email/, 'code screen');
  await a.page.locator('input').last().pressSequentially('123456', { delay: 80 });
  await see(a, /Good (morning|afternoon|evening|night), Bea/, 'B is signed in');
  await H.wait(2500);
  const t = await H.text(a.page);
  H.check(!/Weekend crew|Family|Tess/.test(t), "nothing of A's circles or name");
  H.check((await blobs(a)).length === 0, "none of A's photos");
  await a.page.goto(H.APP + `/story/${L.STORY}/collage`);
  await see(a, /This highlight is not available/, "A's old story link is not available to B");
  H.check((await blobs(a)).length === 0, 'and shows no photo');
  await a.ctx.close();
});

console.log('failures:', H.bad);
process.exitCode = H.bad ? 1 : 0;
await b.close(); srv.close();
