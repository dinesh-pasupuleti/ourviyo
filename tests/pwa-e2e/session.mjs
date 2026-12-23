import * as H from './h.mjs';
const { L } = H;
const srv = H.serve();
const b = await L.webkit.launch();
const see = async (a, re, what, ms = 15000) => { const t = await H.until(H.has(a.page, re), ms); H.check(t > 0, what + (t ? ` (${Math.round(t / 1000)} s)` : ' | page says: ' + (await H.text(a.page)).slice(0, 500))); };
const mark = (a) => a.page.evaluate(() => { window.__same = 1; });
const same = (a) => a.page.evaluate(() => window.__same === 1).catch(() => false);
const home = async (be = H.backend(), o = {}) => { const a = await H.app(b, { be, ...o }); await see(a, /Good (morning|afternoon|evening|night), Tess[\s\S]*Weekend crew[\s\S]*Play/, 'control: Home with highlight', 25000); await H.wait(2500); return a; };
const path = (a) => new URL(a.page.url()).pathname;

await H.section('token expired after 9 h in the background, network fine on resume', async () => {
  const t0 = Date.now(); const be = H.backend(); let skew = 0; be.net.now = () => Date.now() + skew;
  const a = await home(be, { time: t0 });
  await mark(a); await H.hide(a.page);
  skew = 9 * 3600e3; await a.page.clock.setSystemTime(t0 + skew);
  await H.show(a.page);
  H.check(await H.until(() => a.net.refreshes > 0, 10000), 'token refreshed');
  await see(a, /Good (morning|afternoon|evening|night), Tess[\s\S]*Play/, 'Home still works');
  H.check(a.net.anon.length === 0, 'no unauthenticated REST calls');
  H.check(await same(a), 'no reload');
  await a.ctx.close();
});

await H.section('resume before the radio is up (8 s), token still valid, then online', async () => {
  const a = await home();
  await mark(a); await H.hide(a.page); a.net.online = false; await H.wait(500); await H.show(a.page);
  await see(a, /Try again/, 'offline: an error with Try again');
  await H.wait(6000);
  await H.goOnline(a);
  await see(a, /Good (morning|afternoon|evening|night), Tess[\s\S]*Weekend crew[\s\S]*Play/, 'back online: Home with the highlight returns without a tap', 10000);
  H.check(await same(a), 'and without a reload');
  await a.ctx.close();
});

await H.section('resume offline for 45 s with an expired token, then online', async () => {
  const t0 = Date.now(); const be = H.backend(); let skew = 0; be.net.now = () => Date.now() + skew;
  const a = await home(be, { time: t0 });
  await H.hide(a.page); a.net.online = false;
  skew = 9 * 3600e3; await a.page.clock.setSystemTime(t0 + skew);
  await H.show(a.page);
  await H.wait(45000);
  H.check(await a.page.evaluate(() => !!localStorage.getItem('ourviyo-auth')), 'the session is kept while offline');
  H.note('while offline the screen says: ' + (await H.text(a.page)).slice(0, 220));
  await H.goOnline(a);
  await see(a, /Good (morning|afternoon|evening|night), Tess[\s\S]*Weekend crew[\s\S]*Play/, 'back online: Home with the highlight, no tap, no sign-in', 15000);
  await a.ctx.close();
});

await H.section('cold launch (app was killed overnight), expired token, offline, then online', async () => {
  const be = H.backend(); be.net.online = false;
  const a = await H.app(b, { be, time: Date.now() - 10 * 3600e3, path: null });
  await a.page.clock.setSystemTime(Date.now());
  await a.page.goto(H.APP + '/');
  await H.wait(40000);
  H.note('after 40 s offline the screen says: ' + (await H.text(a.page)).slice(0, 220));
  await H.goOnline(a);
  await see(a, /Good (morning|afternoon|evening|night), Tess/, 'back online: signed in on Home, no code needed', 15000);
  await a.ctx.close();
});

await H.section('online event during an unfinished add-photo with an expired token: no reload', async () => {
  const t0 = Date.now(); const a = await home(H.backend(), { time: t0 });
  await H.tap(a.page, 'Add a photo');
  await see(a, /Take a photo/, 'on add-photo');
  await mark(a);
  await a.page.clock.setSystemTime(t0 + 9 * 3600e3);
  await a.page.evaluate(() => window.dispatchEvent(new Event('online')));
  await H.wait(5000);
  H.check(await same(a) && path(a) === '/add-photo', 'the page was not replaced');
  await a.ctx.close();
});

const killOld = () => { H.deploy.version = 'newbuild0000000001'; H.deploy.dead.add('/_expo/static/js/web/add-photo-7e433f61ddfd8fd0479e0523d46a5eda.js'); };
const undo = () => { H.deploy.version = null; H.deploy.dead.clear(); };

await H.section('deploy while the app is open in the foreground: screens not yet visited still open', async () => {
  const a = await home();
  const js = [];
  a.page.on('request', (r) => { if (r.url().includes('/_expo/') && r.url().endsWith('.js')) js.push(r.url()); });
  await mark(a); killOld();
  try {
    await H.tap(a.page, 'Add a photo');
    await see(a, /Take a photo/, 'Add a photo opens in the old page');
    H.check(js.length === 0, 'no script was fetched for it: ' + js.join(','));
    H.check(a.errors.length === 0, 'no page errors: ' + a.errors.join(' | '));
  } finally { undo(); }
  await a.ctx.close();
});

await H.section('the same while offline: a screen never visited still opens', async () => {
  const a = await home();
  await a.ctx.setOffline(true); a.net.online = false;
  await H.tap(a.page, 'Settings');
  await see(a, /Sign out/, 'Settings opens with no network');
  H.check(a.errors.every((e) => !/AsyncRequireError/.test(e)), 'no chunk load error');
  await a.ctx.close();
});

await H.section('deploy while backgrounded on Home: updates on return, still signed in', async () => {
  const a = await home();
  await mark(a); await H.hide(a.page);
  const otp = () => a.state.calls.filter((c) => c.path === '/auth/v1/otp').length;
  H.deploy.version = 'newbuild0000000002';
  try {
    await H.show(a.page);
    H.check(await H.until(async () => !(await same(a)), 15000), 'the page was replaced by the new build');
    await see(a, /Good (morning|afternoon|evening|night), Tess[\s\S]*Weekend crew[\s\S]*Play/, 'still signed in, Home and highlight shown', 25000);
    H.check(await a.page.evaluate(() => document.querySelector('meta[name="ourviyo-build"]').content === 'newbuild0000000002'), 'running the new build');
    H.check(otp() === 0, 'no sign-in was needed');
    await mark(a); await H.wait(8000);
    H.check(await same(a), 'and it reloads only once');
  } finally { undo(); }
  await a.ctx.close();
});

await H.section('deploy while backgrounded on add-photo: waits, then updates once back on Home', async () => {
  const a = await home();
  await H.tap(a.page, 'Add a photo');
  await see(a, /Take a photo/, 'on add-photo');
  await mark(a); await H.hide(a.page);
  H.deploy.version = 'newbuild0000000003';
  try {
    await H.show(a.page);
    await H.wait(8000);
    H.check(await same(a) && path(a) === '/add-photo', 'no reload while adding a photo');
    await a.page.getByRole('button', { name: 'Back', exact: true }).last().click();
    H.check(await H.until(async () => !(await same(a)), 15000), 'reloads once Home is reached');
    await see(a, /Good (morning|afternoon|evening|night), Tess/, 'still signed in', 25000);
  } finally { undo(); }
  await a.ctx.close();
});

console.log('failures:', H.bad);
process.exitCode = H.bad ? 1 : 0;
await b.close(); srv.close();
