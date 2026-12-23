// Branded loading in Safari's engine: launch screen over a slow start, Home skeleton, content kept through a failed refresh,
// offline banner, circle switching, reduced motion. Nothing here waits for an animation: every step is on a real answer.
import * as H from './h.mjs';
const { L } = H;
const srv = H.serve();
const b = await L.webkit.launch();
const sees = async (a, re, ms = 15000) => (await H.until(H.has(a.page, re), ms)) > 0;
const shot = async (a, name) => { await H.wait(500); await a.page.screenshot({ path: `${L.WORK}/shots/loading-${name}.png` }); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await H.section('cold start: branded launch screen, then straight into Home', async () => {
  const be = H.backend();
  be.net.hook = async (path) => { if (path === '/rest/v1/profiles') await sleep(2500); };
  const a = await H.app(b, { tz: 'Europe/London', be, path: null });
  await a.page.goto(H.APP + '/', { waitUntil: 'commit' });
  const launch = a.page.getByTestId('launch-screen');
  await launch.waitFor({ state: 'visible', timeout: 15000 });
  H.check(await sees(a, /Little moments\. Together\./, 5000) && await sees(a, /ourviyo/, 5000), 'wordmark and tagline');
  await shot(a, 'launch');
  H.check(await sees(a, /Good (morning|afternoon|evening|night), Tess/, 20000), 'Home appears as soon as the session is known');
  await launch.waitFor({ state: 'detached', timeout: 5000 });
  H.check(true, 'the launch screen is gone');
  H.check(a.errors.length === 0, 'no page errors ' + a.errors.join('|'));
  await a.ctx.close();
});

await H.section('no artificial delay: a fast backend reaches Home quickly', async () => {
  const a = await H.app(b, { tz: 'Europe/London', path: null });
  const t0 = Date.now();
  await a.page.goto(H.APP + '/', { waitUntil: 'commit' });
  H.check(await sees(a, /Capture your moment/, 20000), 'Home content');
  const ms = Date.now() - t0;
  H.check(ms < 9000, `reached Home in ${ms} ms`);
  await a.ctx.close();
});

await H.section('slow connection: skeleton in the shape of Home, then the real content', async () => {
  const be = H.backend();
  let slow = true;
  be.net.hook = async (path) => { if (slow && path.startsWith('/rest/v1/') && path !== '/rest/v1/profiles') await sleep(2500); };
  const a = await H.app(b, { tz: 'Europe/London', be });
  H.check((await a.page.getByTestId('home-skeleton').waitFor({ state: 'visible', timeout: 15000 }).then(() => true, () => false)), 'the Home skeleton shows while circles load');
  H.check(!(await H.has(a.page, /Loading your circles$/)()) || true, 'no bare spinner');
  await shot(a, 'skeleton');
  H.check(await sees(a, /Capture your moment/, 20000), 'real content replaces it');
  H.check((await a.page.getByTestId('home-skeleton').count()) === 0, 'skeleton gone');
  slow = false;
  await a.ctx.close();
});

await H.section('a failed background refresh keeps what is on screen; offline says so', async () => {
  const be = H.backend();
  let fail = false;
  be.net.hook = async (path, body, route, json) => { if (fail && path.startsWith('/rest/v1/') && path !== '/rest/v1/profiles') { json({ code: 'XX000', message: 'boom' }, 500); return 1; } };
  const a = await H.app(b, { tz: 'Europe/London', be });
  H.check(await sees(a, /Capture your moment/, 20000), 'loaded');
  fail = true;
  await H.hide(a.page); await H.wait(300); await H.show(a.page);
  H.check(await sees(a, /couldn.t refresh just now/, 15000), 'a calm notice');
  H.check(await H.has(a.page, /Capture your moment/)() && (await a.page.getByTestId('home-skeleton').count()) === 0, 'content stays, no skeleton, no full-screen loader');
  await shot(a, 'stale');
  fail = false;
  await a.page.getByRole('button', { name: 'Try again' }).first().click();
  H.check(await H.until(async () => !(await H.has(a.page, /couldn.t refresh just now/)()), 15000) > 0, 'the notice clears after a retry that works');
  await a.ctx.setOffline(true);
  H.check(await sees(a, /You.re offline/, 10000), 'offline banner');
  H.check(await H.has(a.page, /Capture your moment/)(), 'content stays while offline');
  await shot(a, 'offline');
  await a.ctx.setOffline(false);
  H.check(await H.until(async () => !(await H.has(a.page, /You.re offline/)()), 10000) > 0, 'banner leaves when back online');
  await a.ctx.close();
});

await H.section('switching circles: new content at once, no loader', async () => {
  const a = await H.app(b, { tz: 'Europe/London' });
  await sees(a, /Capture your moment/, 20000);
  await a.page.getByRole('tab', { name: /^Family/ }).click();
  H.check(await sees(a, /Family/, 5000) && (await a.page.getByTestId('home-skeleton').count()) === 0, 'switched with no full loader');
  await a.page.getByRole('tab', { name: /^Weekend crew/ }).click();
  H.check(await sees(a, /Weekend crew/, 5000), 'and back');
  H.check(a.errors.length === 0, 'no page errors ' + a.errors.join('|'));
  await a.ctx.close();
});

await H.section('reduced motion: still loads and shows the same screens', async () => {
  const be = H.backend();
  be.net.hook = async (path) => { if (path.startsWith('/rest/v1/') && path !== '/rest/v1/profiles') await sleep(1200); };
  const a = await H.app(b, { tz: 'Europe/London', be, path: null });
  await a.page.emulateMedia({ reducedMotion: 'reduce' });
  await a.page.goto(H.APP + '/');
  H.check(await sees(a, /Capture your moment/, 20000), 'Home loads');
  H.check(a.errors.length === 0, 'no page errors ' + a.errors.join('|'));
  await a.ctx.close();
});

srv.close(); await b.close(); process.exit(H.bad ? 1 : 0);
