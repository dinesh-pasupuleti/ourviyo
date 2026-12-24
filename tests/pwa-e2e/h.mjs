// QA harness on top of the implementer's mocked backend: controllable network, clock, visibility and deployment.
import http from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import * as L from './lib.mjs';
export { L };
export const APP = L.APP, BACKEND = L.BACKEND;
export const deploy = { dead: new Set(), version: null };
export function serve() {
  const types = { html: 'text/html', js: 'text/javascript', wasm: 'application/wasm', json: 'application/json', webp: 'image/webp', css: 'text/css', png: 'image/png', webmanifest: 'application/manifest+json' };
  const csp = readFileSync(L.DIST + '/_headers', 'utf8').match(/Content-Security-Policy: (.*)/)[1];
  return http.createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url, APP).pathname);
    if (path === '/version.json' && deploy.version) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ v: deploy.version })); }
    let p = L.DIST + path;
    // like Cloudflare Pages after a new deployment: a file that no longer exists gets index.html
    if (deploy.dead.has(path) || !existsSync(p) || statSync(p).isDirectory() || path === '/_headers') p = L.DIST + '/index.html';
    let body = readFileSync(p);
    if (p.endsWith('/index.html') && deploy.version) body = body.toString().replace(/(name="ourviyo-build" content=")[^"]+/, '$1' + deploy.version);
    res.writeHead(200, { 'content-type': types[p.split('.').pop()] ?? 'application/octet-stream', 'content-security-policy': csp, 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' });
    res.end(body);
  }).listen(L.PORT);
}
export let bad = 0;
export const check = (ok, what) => { console.log((ok ? '  ok   ' : '  FAIL ') + what); if (!ok) bad++; };
export const note = (what) => console.log('  note ' + what);
export async function section(name, f) {
  if (process.env.ONLY && !name.includes(process.env.ONLY)) return;
  console.log(name);
  try { await f(); } catch (e) { check(false, 'exception: ' + String(e?.stack ?? e).slice(0, 1200)); }
}
export const wait = L.wait, text = L.text;
export async function until(f, ms = 10000) { const t0 = Date.now(); for (;;) { const v = await f(); if (v) return Date.now() - t0 || 1; if (Date.now() - t0 > ms) return 0; await wait(200); } }
export const has = (page, re) => async () => re.test(await text(page).catch(() => ''));
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
export function session(nowMs = Date.now(), id = L.ME, n = 1) {
  const exp = Math.floor(nowMs / 1000) + 3600;
  return { access_token: `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: id, exp, role: 'authenticated', session_id: 'x', n })}.sig`, refresh_token: 'refresh-' + n, expires_in: 3600, expires_at: exp, token_type: 'bearer',
    user: { id, aud: 'authenticated', email: 'tester@example.com', app_metadata: {}, user_metadata: {}, created_at: new Date(nowMs).toISOString() } };
}
/** Backend wrapper: `net.online` cuts every backend call; `net.hook(path, body, route, json, req)` may answer first; `net.now` is the server clock. */
export function backend() {
  const base = L.makeBackend();
  const net = { online: true, hook: null, now: () => Date.now(), refreshes: 0, anon: [], state: base.state };
  const handle = async (route) => {
    const req = route.request();
    if (!net.online) return route.abort('internetdisconnected');
    const path = new URL(req.url()).pathname;
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' };
    const json = (body, status = 200) => route.fulfill({ status, headers, contentType: 'application/json', body: JSON.stringify(body) });
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    let body = null;
    try { body = req.postDataJSON(); } catch {}
    if (path.startsWith('/rest/') && (req.headers()['authorization'] ?? '').includes('sb_publishable')) net.anon.push(path);
    if (net.hook) { const r = await net.hook(path, body, route, json, req); if (r !== undefined) return; }
    if (path === '/auth/v1/token' && req.url().includes('refresh_token')) { net.refreshes++; base.state.calls.push({ method: 'POST', path, body }); return json(session(net.now(), L.ME, net.refreshes + 1)); }
    return base.handle(route);
  };
  return { net, state: base.state, handle };
}
export async function app(browser, { tz = 'Asia/Kolkata', time = null, signedIn = true, be = backend(), path = '/', unwrapped = true } = {}) {
  const ctx = await browser.newContext({ ...L.devices['iPhone 15'], timezoneId: tz });
  await ctx.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, 'standalone', { get: () => true, configurable: true });
    window.__vis = 'visible';
    Object.defineProperty(Document.prototype, 'visibilityState', { get: () => window.__vis, configurable: true });
    Object.defineProperty(Document.prototype, 'hidden', { get: () => window.__vis !== 'visible', configurable: true });
  });
  // the one-time unwrap before a daily memory is marked seen unless a test is about it
  if (unwrapped) await ctx.addInitScript((k) => { try { localStorage.setItem(k, '1'); } catch {} }, 'ourviyo.unwrap.' + L.STORY.replace(/[^a-zA-Z0-9]/g, ''));
  if (signedIn) {
    const s = JSON.stringify(session(time ?? Date.now()));
    await ctx.addInitScript((s) => { if (!localStorage.getItem('__seeded')) { localStorage.setItem('__seeded', '1'); localStorage.setItem('ourviyo-auth', s); } }, s);
  }
  await ctx.route(BACKEND + '/**', be.handle);
  await ctx.route('https://challenges.cloudflare.com/**', (r) => r.fulfill({ status: 200, contentType: 'text/javascript', body: `window.turnstile = { render(el, o) { setTimeout(() => o.callback('XXXX.DUMMY.TOKEN'), 300); return 1; }, remove() {} };` }));
  const page = await ctx.newPage();
  if (time !== null) await page.clock.install({ time });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 400)));
  if (path !== null) await page.goto(APP + path);
  return { ctx, page, be, net: be.net, state: be.state, errors };
}
export const hide = (page) => page.evaluate(() => { window.__vis = 'hidden'; document.dispatchEvent(new Event('visibilitychange')); });
export const show = (page) => page.evaluate(() => { window.__vis = 'visible'; document.dispatchEvent(new Event('visibilitychange')); });
export const goOnline = async (a) => { a.net.online = true; await a.page.evaluate(() => window.dispatchEvent(new Event('online'))); };
export const tap = (p, t) => p.getByText(t, typeof t === 'string' ? { exact: true } : {}).last().click({ timeout: 60000 });
