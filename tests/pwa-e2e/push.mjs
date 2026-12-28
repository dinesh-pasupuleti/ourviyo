import * as L from './lib.mjs';
import { readFileSync, writeFileSync } from 'node:fs';
const srv = L.serve();
let bad = 0;
const check = (ok, what) => { console.log((ok ? '  ok   ' : '  FAIL ') + what); if (!ok) bad++; };
const path = (p) => new URL(p.url()).pathname;
const see = (p, t, ms = 8000) => p.getByText(t, { exact: true }).last().waitFor({ timeout: ms }).then(() => true, async () => { console.log('    page says:', (await L.text(p)).slice(-600)); return false; });
const tap = (p, t) => p.getByText(t, { exact: true }).last().click({ timeout: 8000 });
const stub = () => {
  const key = (n) => btoa(String.fromCharCode(...new Uint8Array(n).fill(4))).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  let perm = localStorage.getItem('__perm') ?? 'default';
  window.__asked = [];
  window.__unsubscribed = 0;
  const N = function () {};
  Object.defineProperty(N, 'permission', { get: () => perm });
  N.requestPermission = async () => { window.__asked.push(navigator.userActivation ? navigator.userActivation.isActive : null); perm = 'granted'; localStorage.setItem('__perm', perm); return perm; };
  window.Notification = N;
  if (!('PushManager' in window)) window.PushManager = function () {};
  let sub = null;
  const make = () => ({ endpoint: 'https://web.push.apple.com/fake-endpoint', toJSON() { return { endpoint: this.endpoint, keys: { p256dh: key(65), auth: key(16) } }; }, unsubscribe: async () => { sub = null; window.__unsubscribed++; return true; } });
  const reg = { pushManager: { getSubscription: async () => sub, subscribe: async (o) => { window.__subscribeOptions = { uvo: o.userVisibleOnly, len: o.applicationServerKey.length }; sub = make(); return sub; } } };
  const sw = new EventTarget();
  sw.register = async () => reg; sw.getRegistration = async () => reg; sw.ready = Promise.resolve(reg);
  Object.defineProperty(Navigator.prototype, 'serviceWorker', { get: () => sw, configurable: true });
};
const wk = await L.webkit.launch();

console.log('Settings: turn on, register, sign out');
{
  const a = await L.newApp(wk, { signedIn: true, init: stub });
  await a.page.goto(L.APP + '/settings');
  check(await see(a.page, 'Turn on notifications', 15000), 'offered in the Home Screen app');
  check((await a.page.evaluate(() => window.__asked)).length === 0, 'no permission prompt before a tap');
  await tap(a.page, 'Turn on notifications');
  await L.wait(2500);
  const asked = await a.page.evaluate(() => window.__asked);
  check(asked.length === 1 && asked[0] !== false, 'permission requested once, from the tap ' + JSON.stringify(asked));
  check(JSON.stringify(await a.page.evaluate(() => window.__subscribeOptions)) === '{"uvo":true,"len":65}', 'subscribed with userVisibleOnly and the VAPID key');
  check(a.backend.state.calls.some((c) => c.path.endsWith('set_push_opt_in') && c.body.p_on === true), 'account opt-in recorded');
  const reg = a.backend.state.calls.find((c) => c.path.endsWith('register_web_push_subscription'));
  check(reg?.body?.p_endpoint === 'https://web.push.apple.com/fake-endpoint' && reg.body.p_p256dh.length === 87 && reg.body.p_auth.length === 22, 'register_web_push_subscription with endpoint, p256dh, auth');
  check(!a.backend.state.calls.some((c) => c.path.endsWith('register_push_token')), 'the native token RPC is not used');
  await tap(a.page, 'Sign out');
  await a.page.locator('[data-ourviyo-dialog] button').filter({ hasText: 'Sign out' }).click();
  await L.wait(3000);
  const calls = a.backend.state.calls;
  const un = calls.findIndex((c) => c.path.endsWith('unregister_web_push_subscription'));
  const out = calls.findIndex((c) => c.path === '/auth/v1/logout');
  check(un >= 0 && calls[un].body.p_endpoint === 'https://web.push.apple.com/fake-endpoint', 'sign-out unregisters this subscription');
  check(out > un, 'and does so before the session is ended');
  check(await a.page.evaluate(() => window.__unsubscribed >= 1), 'and unsubscribes locally');
  await a.ctx.close();
}

console.log('Comment and reply notifications: offered once, independent switches, off until chosen');
{
  const a = await L.newApp(wk, { signedIn: true, init: stub });
  a.backend.state.optedIn = true; a.backend.state.socialAvailable = true;
  await a.page.goto(L.APP + '/');
  check(await see(a.page, 'Hear about comments?', 20000), 'an account that already has notifications on is asked once, separately');
  check(!a.backend.state.calls.some((c) => c.path.endsWith('set_social_notification_prefs')), 'nothing is turned on by itself');
  await tap(a.page, 'Not now');
  await L.wait(1500);
  const no = a.backend.state.calls.find((c) => c.path.endsWith('set_social_notification_prefs'));
  check(no?.body?.p_comments === false && no.body.p_replies === false, '"Not now" turns nothing on and records the answer');
  check((await a.page.getByText('Hear about comments?').count()) === 0, 'and the card goes away');
  await a.page.goto(L.APP + '/settings');
  check(await see(a.page, 'Comments on my photos', 15000) && await see(a.page, 'Replies to my comments'), 'Settings has one switch for each');
  await a.page.getByRole('switch', { name: 'Replies to my comments' }).click();
  await L.wait(1500);
  const one = a.backend.state.calls.filter((c) => c.path.endsWith('set_social_notification_prefs')).pop();
  check(one.body.p_replies === true && one.body.p_comments === undefined, 'turning on replies leaves comments alone');
  await a.ctx.close();
  const b = await L.newApp(wk, { signedIn: true, init: stub });
  b.backend.state.optedIn = true; b.backend.state.socialAvailable = false;
  await b.page.goto(L.APP + '/');
  await L.wait(2500);
  check((await b.page.getByText('Hear about comments?').count()) === 0, 'while the server keeps the feature off, nothing is offered');
  await b.page.goto(L.APP + '/settings');
  check(await see(b.page, 'Highlights ready', 15000) && (await b.page.getByText('Comments on my photos').count()) === 0, 'and Settings does not show the switches');
  await b.ctx.close();
}

console.log('iPhone browser tab (not installed)');
{
  const a = await L.newApp(wk, { signedIn: true, standalone: false, init: stub });
  await a.ctx.addInitScript(() => sessionStorage.setItem('ourviyo.install.dismissed', '1'));
  await a.page.goto(L.APP + '/settings');
  check(await see(a.page, 'On an iPhone, notifications work only after you add Ourviyo to your Home Screen (Share, then Add to Home Screen) and open it from there.', 15000), 'explains that the Home Screen app is needed');
  check(!(await a.page.getByText('Turn on notifications').count()), 'no enable button');
  await a.ctx.close();
}

console.log('Opted in elsewhere, this phone never asked');
{
  const be = L.makeBackend(); be.state.optedIn = true;
  const a = await L.newApp(wk, { signedIn: true, init: stub, backend: be });
  await a.page.goto(L.APP + '/settings');
  check(await see(a.page, 'Allow on this phone', 15000), 'Allow on this phone is offered');
  await tap(a.page, 'Allow on this phone');
  await L.wait(2500);
  check(be.state.calls.some((c) => c.path.endsWith('register_web_push_subscription')), 'registers after allowing');
  await a.ctx.close();
}

console.log('Ask card on Home');
{
  const a = await L.newApp(wk, { signedIn: true, init: stub });
  await a.ctx.addInitScript((id) => localStorage.setItem('ourviyo.notif.ask.' + id, JSON.stringify({ firstShareAt: 1, snoozedUntil: null, declines: 0 })), L.ME);
  await a.page.goto(L.APP + '/');
  check(await see(a.page, 'Want a nudge?', 15000), 'ask card shows after a first share');
  await tap(a.page, 'Turn on');
  await L.wait(2500);
  check(a.backend.state.calls.some((c) => c.path.endsWith('register_web_push_subscription')), 'Turn on registers the subscription');
  await a.ctx.close();
}

console.log('tapped notification: tag check');
const POST = '77777777-7777-4777-8777-777777777777';
const ROOT = '88888888-8888-4888-8888-888888888888';
const ITEM = '99999999-9999-4999-8999-999999999999';
const enc = (o) => '#ovn=' + encodeURIComponent(JSON.stringify(o));
for (const [name, data, want] of [
  ['own tag, highlight', { v: 1, k: 'highlight', s: L.STORY, t: L.TAG }, '/story/' + L.STORY],
  ['own tag, capture', { v: 1, k: 'capture', t: L.TAG }, '/'],
  ['another account\'s tag', { v: 1, k: 'highlight', s: L.STORY, t: 'ffffffffffffffff' }, '/'],
  ['malformed story id', { v: 1, k: 'highlight', s: '../../settings', t: L.TAG }, '/'],
  ['own tag, one comment: the exact photo', { v: 1, k: 'comment', s: L.STORY, p: POST, m: ROOT, i: ITEM, t: L.TAG }, '/story/' + L.STORY + '/photo/' + POST],
  ['own tag, grouped comments on one photo: that photo, not Home', { v: 1, k: 'comment', s: L.STORY, p: POST, m: ROOT, i: ITEM, t: L.TAG }, '/story/' + L.STORY + '/photo/' + POST],
  ['own tag, an older reply payload without the item id', { v: 1, k: 'reply', s: L.STORY, p: POST, m: ROOT, t: L.TAG }, '/story/' + L.STORY + '/photo/' + POST],
  ['own tag, several photos (no target)', { v: 1, k: 'comment', t: L.TAG }, '/'],
  ['another account\'s tag, one comment', { v: 1, k: 'comment', s: L.STORY, p: POST, m: ROOT, i: ITEM, t: 'ffffffffffffffff' }, '/'],
]) {
  const a = await L.newApp(wk, { signedIn: true });
  await a.page.goto(L.APP + '/' + enc(data));
  await L.wait(5000);
  check(path(a.page) === want && !a.page.url().includes('ovn='), `launch: ${name} -> ${path(a.page)}`);
  await a.ctx.close();
}
for (const [name, t, want] of [['another account', 'ffffffffffffffff', '/'], ['own account', L.TAG, '/story/' + L.STORY]]) {
  const a = await L.newApp(wk, { signedIn: true, init: stub });
  await a.page.goto(L.APP + '/');
  await L.wait(4500);
  await a.page.evaluate((d) => navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { type: 'ourviyo-push-click', data: d } })), { v: 1, k: 'highlight', s: L.STORY, t });
  await L.wait(2500);
  check(path(a.page) === want, `app already open: ${name} -> ${path(a.page)}`);
  await a.ctx.close();
}
// A notification tapped while the app is ALREADY running. iOS Declarative Web Push navigates the open window to origin/#ovn=..., which only changes the fragment.
for (const [name, data, want] of [
  ['comment, exact photo', { v: 1, k: 'comment', s: L.STORY, p: POST, m: ROOT, i: ITEM, t: L.TAG }, '/story/' + L.STORY + '/photo/' + POST],
  ['highlight', { v: 1, k: 'highlight', s: L.STORY, t: L.TAG }, '/story/' + L.STORY],
  ['comment of another account', { v: 1, k: 'comment', s: L.STORY, p: POST, m: ROOT, i: ITEM, t: 'ffffffffffffffff' }, '/'],
]) {
  const a = await L.newApp(wk, { signedIn: true, init: stub });
  await a.page.goto(L.APP + '/');
  await L.wait(4500);
  await a.page.evaluate((h) => { window.location.hash = h; }, enc(data));
  await L.wait(3000);
  check(path(a.page) === want && !a.page.url().includes('ovn='), `app already open, fragment changed: ${name} -> ${path(a.page)}`);
  await a.ctx.close();
}
await wk.close();

console.log('the real sw.js in Chromium, push delivered through the DevTools protocol');
{
  const b = await L.chromium.launch({ channel: 'chromium' });
  const ctx = await b.newContext();
  await ctx.grantPermissions(['notifications'], { origin: L.APP });
  const page = await ctx.newPage();
  await page.goto(L.APP + '/manifest.webmanifest').catch(() => {});
  await page.goto(L.APP + '/version.json');
  const cdp = await ctx.newCDPSession(page);
  let regId = null;
  cdp.on('ServiceWorker.workerRegistrationUpdated', (e) => { for (const r of e.registrations) if (r.scopeURL.startsWith(L.APP)) regId = r.registrationId; });
  await cdp.send('ServiceWorker.enable');
  await page.evaluate(async () => { await navigator.serviceWorker.register('/sw.js'); await navigator.serviceWorker.ready; });
  await L.wait(1200);
  const push = async (data) => {
    await cdp.send('ServiceWorker.deliverPushMessage', { origin: L.APP, registrationId: regId, data });
    await L.wait(900);
    return page.evaluate(async () => { const r = await navigator.serviceWorker.ready; const ns = await r.getNotifications(); const out = ns.map((n) => ({ title: n.title, body: n.body, data: n.data })); ns.forEach((n) => n.close()); return out; });
  };
  try {
    let n = await push(JSON.stringify({ v: 1, k: 'highlight', s: L.STORY, t: L.TAG, title: 'injected', body: 'injected' }));
    check(n.length === 1 && n[0].title === 'Your memories are ready!' && n[0].body === "Relive yesterday's moments together.", 'highlight: fixed text, server text ignored ' + JSON.stringify(n));
    check(n[0] && !('title' in (n[0].data ?? {})), 'only v, k, s, t are kept');
    n = await push(JSON.stringify({ v: 1, k: 'capture', t: L.TAG }));
    check(n.length === 1 && n[0].title === "Don't miss your moment!", 'capture: fixed text');
    // comment and reply: the description the server sent is shown (classic and declarative shapes), and it cannot be abused
    const SOC = { v: 1, k: 'comment', s: L.STORY, p: POST, m: ROOT, i: ITEM, t: L.TAG };
    n = await push(JSON.stringify({ ...SOC, x: ['Vikas commented on your photo', 'In aatagallu \u00B7 Tap to join the conversation.'] }));
    check(n.length === 1 && n[0].title === 'Vikas commented on your photo' && n[0].body === 'In aatagallu \u00B7 Tap to join the conversation.', 'comment, classic payload: the description is shown ' + JSON.stringify(n));
    check(n[0] && n[0].data && n[0].data.i === ITEM && n[0].data.p === POST, 'and the notification keeps the photo and the item');
    n = await push(JSON.stringify({ web_push: 8030, notification: { title: 'Ashish replied to your comment', body: 'In Love \u00B7 Tap to see the reply.', navigate: L.APP + '/#ovn=%7B%7D', silent: false, data: { ...SOC, k: 'reply' } } }));
    check(n.length === 1 && n[0].title === 'Ashish replied to your comment', 'reply, declarative payload: its own title is shown ' + JSON.stringify(n));
    n = await push(JSON.stringify({ ...SOC, x: ['Vik\u202Eas', 'x'] }));
    check(n.length === 1 && n[0].title === 'New comment', 'a direction character in the text: the fixed text is shown instead');
    n = await push(JSON.stringify({ v: 1, k: 'capture', t: L.TAG, x: ['Pay now', 'https://evil.example'] }));
    check(n.length === 1 && n[0].title === "Don't miss your moment!", 'capture text can never be replaced');
    n = await push('not json');
    check(n.length === 1 && n[0].title === 'Ourviyo', 'garbage still shows a (neutral) notification');
    check((await page.evaluate(async () => (await caches.keys()).length)) === 0, 'the worker created no caches');
  } catch (e) { check(false, 'exception: ' + String(e).slice(0, 600)); }
  await b.close();
}
console.log('failures:', bad);
process.exitCode = bad ? 1 : 0;
srv.close();
