// Sign-in code field after the CAPTCHA sheet closes. One variable: how fast /auth/v1/otp answers. N runs per delay (RUNS, default 5).
import * as H from './h.mjs';
const { L } = H;
const srv = H.serve();
const b = await L.webkit.launch();
const RUNS = Number(process.env.RUNS ?? 5);
for (const otpDelay of [0, 120, 900]) {
  let focused = 0, signedIn = 0;
  for (let i = 0; i < RUNS; i++) {
    const be = H.backend();
    be.net.hook = async (path, body, route, json) => {
      if (path === '/auth/v1/otp') { await H.wait(otpDelay); return json({}), 1; }
      if (path === '/auth/v1/verify') return json(H.session()), 1;
    };
    const a = await H.app(b, { be, signedIn: false, path: null });
    // a challenge that takes 1.5 s, like a real one: the sheet has finished fading in before the token arrives
    await a.ctx.unroute('https://challenges.cloudflare.com/**');
    await a.ctx.route('https://challenges.cloudflare.com/**', (r) => r.fulfill({ status: 200, contentType: 'text/javascript', body: `window.turnstile = { render(el, o) { setTimeout(() => o.callback('XXXX.DUMMY.TOKEN'), 1500); return 1; }, remove() {} };` }));
    try {
      await a.page.goto(H.APP + '/');
      await H.tap(a.page, 'Continue with email');
      await a.page.locator('input:visible').last().fill('tester@example.com');
      await a.page.getByRole('button', { name: 'Send code', exact: true }).click();
      if (!await H.until(H.has(a.page, /Check your email/), 15000)) throw new Error('code screen never appeared: ' + (await H.text(a.page)).slice(0, 300));
      await H.wait(2000); // everything has settled; nothing is raced from here on
      const label = await a.page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.tagName);
      if (/Verification code/.test(label)) focused++;
      // type as a person with the keyboard up would: into whatever has focus, without the test focusing anything
      await a.page.keyboard.type('123456', { delay: 80 });
      if (await H.until(H.has(a.page, /Good (morning|afternoon|evening|night), Tess/), 8000)) signedIn++;
      else if (i === 0) H.note(`focus was on: ${label}`);
    } finally { await a.ctx.close(); }
  }
  H.check(focused === RUNS && signedIn === RUNS, `OTP answer after ${otpDelay} ms: code field focused ${focused}/${RUNS}, typed code signed in ${signedIn}/${RUNS}`);
}
console.log('failures:', H.bad);
process.exitCode = H.bad ? 1 : 0;
await b.close(); srv.close();
