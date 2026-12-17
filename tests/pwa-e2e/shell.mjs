import * as L from './lib.mjs';
const srv = L.serve();
const b = await L.webkit.launch();
let bad = 0;
const check = (ok, what) => { console.log((ok ? '  ok   ' : '  FAIL ') + what); if (!ok) bad++; };
const path = (p) => new URL(p.url()).pathname;
const tap = (p, t) => p.getByText(t, { exact: true }).last().click({ timeout: 8000 });

console.log('auto update');
{
  const a = await L.newApp(b, { signedIn: true });
  let version = null, checks = 0;
  await a.ctx.route('**/version.json', (r) => { checks++; return version ? r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ v: version }) }) : r.continue(); });
  let loads = 0;
  a.page.on('request', (r) => { if (r.isNavigationRequest() && r.frame() === a.page.mainFrame()) loads++; });
  await a.page.goto(L.APP + '/'); await L.wait(4500);
  check(checks >= 1 && loads === 1, 'same build on launch: no reload');
  await tap(a.page, 'Add a photo'); await L.wait(1500);
  check(path(a.page) === '/add-photo', 'on Add a photo');
  version = 'bbbbbbbbbbbbbbbbbbbb';
  await a.page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await L.wait(8000);
  check(loads === 1 && path(a.page) === '/add-photo', 'new build available while adding a photo: no reload for 8 s');
  await a.page.getByRole('button', { name: 'Back', exact: true }).last().click();
  await L.wait(8000);
  check(loads === 2, 'back on Home: reloaded once');
  await L.wait(8000);
  check(loads === 2, 'and does not loop when the server keeps answering with that build id');
  await a.ctx.close();
}

console.log('keyboard (simulated visualViewport)');
{
  const a = await L.newApp(b, { signedIn: true, init: () => {
    const vv = new EventTarget();
    vv.height = window.innerHeight; vv.scale = 1;
    Object.defineProperty(window, 'visualViewport', { value: vv, configurable: true });
    window.__keyboard = (h) => { vv.height = window.innerHeight - h; vv.dispatchEvent(new Event('resize')); };
  } });
  await a.page.goto(L.APP + '/circles/join'); await L.wait(4500);
  const input = a.page.locator('input:visible').last();
  await input.focus();
  await a.page.evaluate(() => window.__keyboard(330)); await L.wait(600);
  let s = await a.page.evaluate(() => ({ root: document.getElementById('root').getBoundingClientRect().height, win: window.innerHeight, field: document.activeElement.getBoundingClientRect().bottom, y: window.scrollY }));
  check(Math.abs(s.root - (s.win - 330)) < 2, `app shrinks to the visible area (${s.root} of ${s.win})`);
  check(s.field <= s.win - 330 + 1, `focused field is above the keyboard (bottom ${Math.round(s.field)})`);
  check(s.y === 0, 'the document itself does not scroll');
  await a.page.evaluate(() => window.__keyboard(0)); await L.wait(600);
  s = await a.page.evaluate(() => ({ root: document.getElementById('root').getBoundingClientRect().height, win: window.innerHeight }));
  check(Math.abs(s.root - s.win) < 2, 'full height again when the keyboard closes');
  check(parseFloat(await input.evaluate((e) => getComputedStyle(e).fontSize)) >= 16, 'inputs are at least 16px (no iOS focus zoom)');
  check((await a.page.evaluate(() => getComputedStyle(document.body).overscrollBehaviorY)) === 'none', 'shell has overscroll-behavior none');
  check((await a.page.locator('meta[name=viewport]').getAttribute('content')).includes('viewport-fit=cover'), 'viewport-fit=cover');
  const m = await a.page.evaluate(async () => (await fetch('/manifest.webmanifest')).json());
  check(m.display === 'standalone' && m.orientation === 'portrait' && m.icons.length === 2, 'manifest: standalone, portrait, icons');
  await a.ctx.close();
}

console.log('slide transition');
for (const reduced of [false, true]) {
  const a = await L.newApp(b, { signedIn: true, context: { reducedMotion: reduced ? 'reduce' : 'no-preference' } });
  await a.page.goto(L.APP + '/'); await L.wait(4500);
  await a.page.evaluate(() => {
    window.__shift = 0;
    const t0 = performance.now();
    const tick = () => {
      for (const e of document.querySelectorAll('#root div[style*="translate"]')) {
        const m = /translateX\(([-\d.]+)px/.exec(e.style.transform);
        if (m) window.__shift = Math.max(window.__shift, Math.abs(Number(m[1])));
      }
      if (performance.now() - t0 < 4000) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await tap(a.page, 'Settings'); await L.wait(2000);
  const shift = await a.page.evaluate(() => window.__shift);
  check(reduced ? shift < 5 : shift > 50, reduced ? `reduced motion: no slide (max translateX ${shift})` : `screens slide in (max translateX ${Math.round(shift)} px)`);
  await a.ctx.close();
}
console.log('failures:', bad);
process.exitCode = bad ? 1 : 0;
await b.close(); srv.close();
