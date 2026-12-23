import * as L from './lib.mjs';
const srv = L.serve();
const b = await (process.env.ENGINE === 'chromium' ? L.chromium : L.webkit).launch();
let bad = 0;
const check = (ok, what) => { console.log((ok ? '  ok   ' : '  FAIL ') + what); if (!ok) bad++; };
const path = (p) => new URL(p.url()).pathname;
const at = (p, want) => p.waitForURL((u) => u.pathname === want, { timeout: 8000 }).then(() => true, () => false);
const see = (p, t, ms = 8000) => p.getByText(t, typeof t === 'string' ? { exact: true } : {}).last().waitFor({ timeout: ms }).then(() => true, async () => { console.log('    page says:', (await L.text(p)).slice(-600)); return false; });
const tap = (p, t) => p.getByText(t, typeof t === 'string' ? { exact: true } : {}).last().click({ timeout: 8000 });
const btn = (p, name) => p.getByRole('button', { name, exact: true }).last().click({ timeout: 8000 });
const dialog = (p, name) => p.locator('[data-ourviyo-dialog] button').filter({ hasText: name }).first().click({ timeout: 8000 });
async function section(name, f) {
  console.log(name);
  try { await f(); } catch (e) { check(false, 'exception: ' + String(e).slice(0, 900)); }
}

await section('install screen', async () => {
  let a = await L.newApp(b, { standalone: false });
  await a.page.goto(L.APP + '/');
  check(await see(a.page, 'Add Ourviyo to your Home Screen'), 'shown in an iPhone browser tab');
  await tap(a.page, 'Continue in Safari for now');
  await a.page.reload(); await L.wait(2500);
  check(!(await a.page.getByText('Add Ourviyo to your Home Screen').count()), 'stays dismissed for the tab');
  await a.ctx.close();
  a = await L.newApp(b, {});
  await a.page.goto(L.APP + '/'); await L.wait(2500);
  check(!(await a.page.getByText('Add Ourviyo to your Home Screen').count()), 'not shown from the Home Screen');
  await a.ctx.close();
});

const app = await L.newApp(b, {});
const { page, backend, problems } = app;
await section('sign in with email code + Turnstile', async () => {
  await page.goto(L.APP + '/');
  await tap(page, 'Continue with email');
  await page.locator('input:visible').last().fill('tester@example.com');
  await btn(page, 'Send code');
  check(await see(page, 'Check your email', 15000), 'code screen reached');
  const vu = new URL(page.url());
  check(vu.pathname === '/verify' && !/tester|example|email|%40|@/.test(vu.search + vu.hash), 'the /verify URL carries no email address: ' + vu.pathname + vu.search + vu.hash);
  check(!JSON.stringify(await page.evaluate(() => history.state)).includes('tester@'), 'nor does history.state');
  check(await see(page, /t.*@example\.com/), 'the screen still shows the masked address');
  check(await page.locator('script[src*="challenges.cloudflare.com"]').count() === 1, 'control: Turnstile is loaded in the signed-out page');
  await page.evaluate(() => { window.__signedOutPage = true; });
  const otp = backend.state.calls.find((c) => c.path === '/auth/v1/otp');
  check(otp?.body?.gotrue_meta_security?.captcha_token === 'XXXX.DUMMY.TOKEN.1', 'OTP request carries the Turnstile token');
  await page.locator('input').last().pressSequentially('123456', { delay: 80 });
  check(await see(page, /Good (morning|afternoon|evening|night), Tess/, 15000), 'signed in, Home shown');
  await L.wait(2500);
  check(await see(page, /Good (morning|afternoon|evening|night), Tess/, 15000), 'Home shown after the reload');
  check(await page.evaluate(() => !window.__signedOutPage), 'sign-in replaced the page');
  check(await page.locator('script[src*="challenges.cloudflare.com"]').count() === 0 && await page.evaluate(() => !window.turnstile), 'the signed-in page has no Turnstile script');
  check(JSON.stringify(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('ourviyo-auth')))) === '["ourviyo-auth"]', 'the session is one localStorage value');
  await page.evaluate(() => { window.__once = true; });
  await L.wait(3500);
  check(await page.evaluate(() => window.__once === true), 'and it reloads only once');
});

await section('session survives a reload', async () => {
  await page.reload();
  check(await see(page, /Good (morning|afternoon|evening|night), Tess/, 15000), 'still signed in after reload');
});

await section('story player', async () => {
  await btn(page, 'Play memories').catch(() => tap(page, 'Play memories'));
  check(await see(page, 'Morning'), 'title card');
  check(path(page) === '/story/' + L.STORY, 'story route');
  await page.getByLabel('Pause highlight').click();
  check(await page.getByLabel('Play highlight').count() > 0, 'pause works');
  await L.wait(2500);
  check(!(await page.getByText('Replay', { exact: true }).count()), 'does not advance while paused');
  await page.getByLabel('Play highlight').click();
  check(await see(page, 'Replay', 20000), 'plays to the end card');
  const srcs = await page.evaluate(() => performance.getEntriesByType('resource').length && [...document.querySelectorAll('img')].map((i) => i.src));
  check(Array.isArray(srcs) && srcs.every((s) => !s.includes('fakedevelopmentref00.supabase.co')), 'no <img> points at a signed URL (photos are shown from memory)');
  await btn(page, 'Replay highlight');
  check(await see(page, 'Morning'), 'replay');
  await L.wait(2600);
  await page.mouse.click(330, 500); await L.wait(900);
  await page.mouse.click(330, 500); await L.wait(900);
  check(path(page) === '/story/' + L.STORY, 'tap to step keeps the player open');
  await page.mouse.move(200, 250); await page.mouse.down();
  for (let i = 1; i <= 25; i++) { await page.mouse.move(200, 250 + i * 14); await L.wait(30); }
  await page.mouse.up(); await L.wait(1500);
  check(path(page) === '/', 'drag down closes the player');
});

await section('collage, photo viewer, report and block', async () => {
  await btn(page, 'Play memories').catch(() => tap(page, 'Play memories'));
  check(await see(page, 'Replay', 60000), 'end card again');   // captioned scenes stay long enough to read
  // the Home card underneath the player now has a Browse photos button too (inert while the player is open): tap the live one
  await page.locator('xpath=//div[normalize-space(text())="Browse photos" and not(ancestor-or-self::*[@inert])]').first().click({ timeout: 8000 });
  check(await see(page, 'Play story'), 'collage');
  const tiles = page.getByRole('button', { name: /Sam|photo/i });
  await page.locator('[aria-label*="Sam"][role="button"], [aria-label*="Sam"][tabindex="0"]').last().click();
  await L.wait(1500);
  check(path(page).includes('/photo/'), 'viewer opens from a tile: ' + path(page));
  if (!(await page.getByText('Report photo', { exact: true }).count())) { await page.mouse.click(195, 330); await L.wait(600); }
  check(await see(page, 'Report photo'), 'report is offered on a friend\'s photo');
  await tap(page, 'Report photo');
  check(await see(page, 'Why are you reporting this photo? It will be hidden from you.'), 'report reasons');
  await page.locator('[role="button"]:visible, button:visible').filter({ hasText: /Nudity|sexual|Harass|Something else|Spam/i }).first().click();
  await L.wait(1800);
  check(backend.state.reported.length === 1, 'report_photo called');
});

await section('block', async () => {
  await page.goto(L.APP + `/story/${L.STORY}/collage`);
  check(await see(page, 'Play story', 15000), 'collage by deep link');
  await page.locator('[aria-label*="Sam"][role="button"], [aria-label*="Sam"][tabindex="0"]').last().click();
  await L.wait(1500);
  if (!(await page.getByText(/^Block /).count())) { await page.mouse.click(195, 330); await L.wait(600); }
  await tap(page, /^Block Sam/);
  check(await page.locator('[data-ourviyo-dialog]').count() === 1, 'confirmation dialog appears');
  await dialog(page, /^Block/);
  await L.wait(1500);
  check(backend.state.blocked.length === 1, 'block_member called');
});

await section('memories', async () => {
  await page.goto(L.APP + '/');
  await tap(page, 'All memories ›');
  check(await see(page, /Weekend crew/), 'memories list');
  check(await at(page, '/memories'), 'route'); await L.wait(800);
  await page.goBack(); await L.wait(1500);
  check(path(page) === '/', 'browser/system back returns Home');
});

await section('my photos + save to phone', async () => {
  await tap(page, 'My photos');
  check(await see(page, 'Save my photos to this phone'), 'my photos');
  await tap(page, 'Save my photos to this phone');
  check(await see(page, '1 photo is ready', 15000), 'ready dialog (share needs a fresh tap)');
  await page.evaluate(() => { window.__shared = null; Object.defineProperty(navigator, 'canShare', { value: () => true, configurable: true }); Object.defineProperty(navigator, 'share', { value: async (d) => { window.__shared = d.files.map((f) => f.type + ' ' + f.size); }, configurable: true }); });
  await dialog(page, 'Save');
  await L.wait(800);
  const shared = await page.evaluate(() => window.__shared);
  check(Array.isArray(shared) && shared.length === 1 && shared[0].startsWith('image/jpeg'), 'share sheet receives one JPEG: ' + JSON.stringify(shared));
  check(await see(page, /Saved 1 photo/), 'summary banner');
});

await section('create circle, invite', async () => {
  await page.goto(L.APP + '/');
  await tap(page, 'Create a circle');
  await page.locator('input:visible').last().fill('Book club');
  await btn(page, 'Create circle').catch(() => tap(page, /^Create/));
  check(await see(page, /Book club/, 12000), 'circle created');
  await tap(page, /Invite/);
  await tap(page, 'Create invitation');
  check(await see(page, 'ABCDE-FGHJK-MNPQR-STVWX'), 'invite code shown');
  await page.evaluate(() => { window.__text = null; Object.defineProperty(navigator, 'share', { value: async (d) => { window.__text = d.text; }, configurable: true }); });
  await tap(page, 'Share');
  await L.wait(700);
  check((await page.evaluate(() => window.__text ?? ''))?.includes('ABCDE-FGHJK-MNPQR-STVWX'), 'share sheet receives the invitation message');
});

await section('join by pasting the whole message', async () => {
  await page.goto(L.APP + '/');
  await tap(page, 'Join with a code');
  const input = page.locator('input:visible').last();
  await input.fill('Join my circle "Book club" on Ourviyo.  Invite code: ABCDE-FGHJK-MNPQR-STVWX ourviyo://join?code=ABCDEFGHJKMNPQRSTVWX  Open Ourviyo, tap Join with a code, and paste it.');
  await L.wait(500);
  check((await input.inputValue()) === 'ABCDE-FGHJK-MNPQR-STVWX', 'the code is taken out of the message: ' + (await input.inputValue()));
  check(!backend.state.calls.some((c) => c.path.endsWith('redeem_invite')), 'nothing is redeemed before the button');
  await btn(page, 'Join circle');
  await L.wait(2000);
  check(backend.state.calls.find((c) => c.path.endsWith('redeem_invite'))?.body?.p_code === 'ABCDEFGHJKMNPQRSTVWX', 'redeem_invite gets the code');
  check(path(page) === '/circles/' + L.C2, 'lands in the circle');
});

await section('circle settings', async () => {
  await tap(page, 'Circle settings');
  await L.wait(1500);
  check(path(page) === `/circles/${L.C2}/settings`, 'circle settings route: ' + path(page));
});

await section('deep-path reload and Back', async () => {
  await page.goto(L.APP + '/settings');
  check(await see(page, 'Sign out', 15000), 'reload on /settings renders Settings');
  await btn(page, 'Back');
  await L.wait(1500);
  check(path(page) === '/', 'Back after a deep-path reload goes Home: ' + path(page));
  await page.goto(L.APP + `/circles/${L.C1}/invite`);
  check(await see(page, 'Invite people', 15000), 'reload on a nested circle path');
  await btn(page, 'Back'); await L.wait(1500);
  check(path(page) !== `/circles/${L.C1}/invite`, 'Back leaves it: ' + path(page));
});

await section('settings, time zone, legal, support', async () => {
  await page.goto(L.APP + '/settings');
  check(await see(page, 'Blocked people', 15000) || await see(page, /Sam/), 'blocked list');
  await tap(page, 'Change time zone');
  check(await see(page, 'Your time zone'), 'time zone picker');
  await tap(page, /^Cancel/);
  await tap(page, 'Privacy policy');
  check(await see(page, /Privacy/), 'legal page');
  check(await at(page, '/legal/privacy'), 'legal route');
});

await section('leaving while editing: add photo guard does not break Back', async () => {
  await page.goto(L.APP + '/');
  await tap(page, 'Add a photo');
  check(await see(page, 'Take a photo'), 'add photo');
  await btn(page, 'Back'); await L.wait(1500);
  check(path(page) === '/', 'back to Home');
});

await section('sign out', async () => {
  await page.goto(L.APP + '/settings');
  await tap(page, 'Sign out');
  check(await page.locator('[data-ourviyo-dialog]').count() === 1, 'confirmation dialog');
  await dialog(page, /Cancel|Stay/);
  check(await see(page, 'Sign out'), 'cancel keeps the session');
  await page.evaluate((id) => { localStorage.setItem('ourviyo.notif.ask.' + id, '{}'); localStorage.setItem('ourviyo.notif.ask.someone-else', '{}'); }, L.ME);
  await tap(page, 'Sign out');
  await dialog(page, 'Sign out');
  check(await see(page, 'Continue with email', 15000), 'signed out');
  check(await page.evaluate(() => localStorage.getItem('ourviyo-auth') === null), 'no session left in localStorage');
  check(await page.evaluate(() => !Object.keys(localStorage).some((k) => k.startsWith('ourviyo.notif.ask.'))), 'no notification ask keys left');
});
check(problems.length === 0, 'no page errors or CSP violations ' + problems.join(' | '));
check(backend.state.unknown.length === 0, 'no unexpected backend calls ' + backend.state.unknown.join(' | '));
await app.ctx.close();

await section('delete account with CAPTCHA re-authentication', async () => {
  const a = await L.newApp(b, { signedIn: true });
  await a.page.goto(L.APP + '/delete-account');
  await tap(a.page, /Delete my account|Delete account|Continue/);
  if (await a.page.locator('[data-ourviyo-dialog]').count()) await dialog(a.page, /Delete/);
  check(await see(a.page, /Send a code to/, 12000), 'server asks for a fresh sign-in');
  await tap(a.page, /Send a code to/);
  await L.wait(2500);
  const otp = a.backend.state.calls.find((c) => c.path === '/auth/v1/otp');
  check(!!otp?.body?.gotrue_meta_security?.captcha_token, 're-auth code request carries a Turnstile token');
  await a.page.locator('input').last().pressSequentially('123456', { delay: 80 });
  await L.wait(1200);
  const confirm = a.page.getByRole('button', { name: /Verify/ });
  if (await confirm.count() && !a.backend.state.deleted) await confirm.last().click().catch(() => {});
  if (await a.page.locator('[data-ourviyo-dialog]').count()) await dialog(a.page, /Delete/);
  await L.wait(2500);
  check(a.backend.state.deleted, 'deletion requested after verifying');
  check(a.backend.state.deletionAttempts === 2, 'the deletion continued in the same page after the Turnstile re-auth');
  check(a.problems.length === 0, 'no page errors or CSP violations ' + a.problems.join(' | '));
  await a.ctx.close();
});

await section('password sign-in (reviewer account) uses the CAPTCHA token', async () => {
  const a = await L.newApp(b, {});
  await a.page.goto(L.APP + '/');
  await tap(a.page, 'Continue with email');
  const email = 'review@demo.example.invalid';
  await a.page.locator('input:visible').last().fill(email);
  await L.wait(600);
  await a.page.locator('input[type="password"], input:visible').last().fill('not-a-real-password');
  await a.page.getByRole('button', { name: /Sign in/ }).last().click();
  await L.wait(2500);
  const c = a.backend.state.calls.find((x) => x.path === '/auth/v1/token' && x.body?.password);
  check(!!c?.body?.gotrue_meta_security?.captcha_token, 'password grant carries a Turnstile token');
  check(await see(a.page, /Good (morning|afternoon|evening|night), Tess/, 15000) && await a.page.locator('script[src*="challenges.cloudflare.com"]').count() === 0, 'password sign-in also lands in a page without Turnstile');
  await a.ctx.close();
});

await section('dark mode and reduced motion', async () => {
  const a = await L.newApp(b, { signedIn: true, context: { colorScheme: 'dark', reducedMotion: 'reduce' } });
  await a.page.goto(L.APP + '/');
  check(await see(a.page, /Good (morning|afternoon|evening|night), Tess/, 15000), 'home in dark mode');
  check((await a.page.evaluate(() => getComputedStyle(document.body).backgroundColor)) === 'rgb(23, 18, 15)', 'dark page background');
  await a.page.screenshot({ path: L.WORK + '/shots/20-dark.png' });
  await btn(a.page, 'Play memories').catch(() => tap(a.page, 'Play memories'));
  await L.wait(4500);
  check(await a.page.getByLabel('Play highlight').count() > 0, 'reduced motion: the story waits for a tap instead of autoplaying');
  await a.ctx.close();
});

await section('headers and hosting files', async () => {
  const get = (p) => fetch(L.APP + p);
  for (const p of ['/', '/index.html', '/version.json', '/sw.js']) check((await get(p)).headers.get('cache-control') === 'no-cache', 'no-cache on ' + p);
  const h = (await get('/')).headers;
  check(/frame-ancestors 'none'/.test(h.get('content-security-policy')), "frame-ancestors 'none'");
  check(h.get('strict-transport-security') === 'max-age=31536000', 'HSTS');
  check(h.get('permissions-policy') === 'camera=(), microphone=(), geolocation=()', 'Permissions-Policy');
  check(h.get('cross-origin-opener-policy') === 'same-origin', 'COOP');
  const { existsSync } = await import('node:fs');
  for (const f of ['404.html', '_redirects', '.nojekyll']) check(!existsSync(L.DIST + '/' + f), 'no ' + f);
});

await section('frame guard without any headers', async () => {
  const a = await L.newApp(b, { signedIn: true });
  const { readFileSync } = await import('node:fs');
  await a.ctx.route(L.APP + '/', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: readFileSync(L.DIST + '/index.html') }));
  await a.ctx.route(L.APP + '/__host', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<iframe src="/" width="390" height="700"></iframe>' }));
  const scripts = [];
  a.page.on('request', (r) => { if (r.url().includes('/_expo/') && r.url().endsWith('.js')) scripts.push(r.url()); });
  await a.page.goto(L.APP + '/__host'); await L.wait(4500);
  const f = a.page.frames()[1];
  check(f && f.url() === L.APP + '/', 'control: the document itself loaded in the frame');
  check(scripts.length === 0 && (await f.evaluate(() => document.getElementById('root').childElementCount)) === 0, 'framed: no app script is requested and nothing is mounted');
  check(a.backend.state.calls.length === 0, 'framed: no backend call');
  await a.page.goto(L.APP + '/');
  check(await see(a.page, /Good (morning|afternoon|evening|night), Tess/, 15000), 'control: the same document mounts top-level');
  await a.ctx.close();
});

console.log('failures:', bad);
process.exitCode = bad ? 1 : 0;
await b.close(); srv.close();
