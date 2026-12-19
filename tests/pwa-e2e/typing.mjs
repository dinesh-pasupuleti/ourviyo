// Every text field of the app, typed into as a person does: one character at a time, deleting, pasting, and typing in the middle.
// A keyboard that closes after each character shows up here as the input element being replaced or losing focus.
import * as L from './lib.mjs';
const srv = L.serve();
let bad = 0;
const check = (ok, what) => { console.log((ok ? '  ok   ' : '  FAIL ') + what); if (!ok) bad++; };

/** The state of the focused field: which element it is (an expando set once survives only while it is the same node), whether it kept focus, the text. */
const state = (page) => page.evaluate(() => {
  const e = document.activeElement;
  return { same: !!e && e.__ov === 'probe', tag: e?.tagName ?? null, value: e && 'value' in e ? e.value : null, blurs: window.__ovBlurs ?? -1, caret: e && 'selectionStart' in e ? e.selectionStart : null };
});

async function probe(page, name, locator, { text = 'hello world', formatted = false } = {}) {
  await locator.first().waitFor({ timeout: 15000 });
  await locator.first().fill(''); // some fields start with the current value
  await locator.first().click();
  await page.evaluate(() => {
    const e = document.activeElement;
    e.__ov = 'probe';
    window.__ovBlurs = 0;
    e.addEventListener('blur', () => { window.__ovBlurs++; });
    window.__ovRemoved = 0;
    new MutationObserver((records) => { for (const r of records) for (const n of r.removedNodes) if (n === e || n.contains?.(e)) window.__ovRemoved++; }).observe(document.body, { childList: true, subtree: true });
  });
  let lost = null;
  for (let i = 0; i < text.length; i++) {
    await page.keyboard.type(text[i], { delay: 40 });
    await L.wait(60); // a render happens between two key presses
    const s = await state(page);
    if (!s.same || s.blurs !== 0) { lost = `after character ${i + 1} (${JSON.stringify(s)})`; break; }
  }
  check(lost === null, `${name}: ${text.length} characters typed one by one, the same field keeps focus${lost ? ' - LOST ' + lost : ''}`);
  if (lost) return;
  const typed = await state(page);
  check(formatted ? typed.value.length >= text.length : typed.value === text, `${name}: the text is what was typed (${JSON.stringify(typed.value)})`);
  for (let i = 0; i < 3; i++) { await page.keyboard.press('Backspace'); await L.wait(60); }
  let s = await state(page);
  check(s.same && s.blurs === 0 && s.value.length < typed.value.length, `${name}: deleting three characters keeps focus (${JSON.stringify(s.value)})`);
  await page.keyboard.insertText('PASTED');
  await L.wait(120);
  s = await state(page);
  check(s.same && s.blurs === 0 && s.value.includes('PASTED') || formatted && s.same && s.blurs === 0, `${name}: pasting keeps focus and lands in the field (${JSON.stringify(s.value)})`);
  if (!formatted) {
    for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowLeft');
    await page.keyboard.type('X', { delay: 40 });
    await L.wait(120);
    const t = await state(page);
    check(t.same && t.blurs === 0 && t.value.indexOf('X') === s.value.length - 3, `${name}: a character typed in the middle goes at the cursor and the cursor stays there (${JSON.stringify(t.value)})`);
  }
  s = await state(page);
  check((await page.evaluate(() => window.__ovRemoved)) === 0 && s.same, `${name}: the input element was never removed from the page`);
}

for (const [ename, engine, opts] of [['webkit', L.webkit, {}], ['chromium', L.chromium, { device: L.devices['Pixel 7'] }]]) {
  const b = await engine.launch();
  console.log(ename);
  const open = async (path) => { const a = await L.newApp(b, { signedIn: true, ...opts }); await a.page.goto(L.APP + path); return a; };
  let a = await open('/circles/new');
  await probe(a.page, 'new circle: name', a.page.locator('input:visible, textarea:visible'), { text: 'Weekend crew' });
  await a.ctx.close();
  a = await open('/circles/join');
  await probe(a.page, 'join: invitation code', a.page.locator('input:visible, textarea:visible'), { text: 'ABCD1234', formatted: true });
  await a.ctx.close();
  a = await open('/settings');
  await a.page.getByText('Change time zone', { exact: true }).click({ timeout: 15000 });
  await probe(a.page, 'time zone: search', a.page.locator('input:visible, textarea:visible'), { text: 'Kolkata' });
  await a.ctx.close();
  {
    const be = L.makeBackend();
    const inner = be.handle;
    be.handle = async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/rest/v1/profiles' && route.request().method() !== 'OPTIONS') {
        return route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }, contentType: 'application/json', body: JSON.stringify([{ id: L.ME, display_name: 'New member', timezone: 'UTC', onboarded_at: null, age_confirmed_at: null }]) });
      }
      return inner(route);
    };
    const o = await L.newApp(b, { signedIn: true, backend: be, ...opts });
    await o.page.goto(L.APP + '/');
    await probe(o.page, 'onboarding: display name', o.page.locator('input:visible, textarea:visible'), { text: 'Tess Tester' });
    await o.ctx.close();
  }
  a = await open('/circles/' + L.C1 + '/settings');
  await probe(a.page, 'circle settings: circle name', a.page.locator('input:visible, textarea:visible'), { text: 'Our circle' });
  await a.ctx.close();
  a = await open('/');
  await a.page.getByText('Add a photo', { exact: true }).click({ timeout: 15000 });
  await L.wait(1200);
  const fc = a.page.waitForEvent('filechooser');
  await a.page.getByText('Choose from library', { exact: true }).click();
  await (await fc).setFiles(L.FIXTURES + '/gps.jpg');
  await a.page.getByText('Getting your photo ready').waitFor({ state: 'detached', timeout: 100000 });
  await probe(a.page, 'photo caption', a.page.locator('textarea:visible, input:visible'), { text: 'By the lake, with everyone.' });
  await a.ctx.close();
  await b.close();
}
console.log('failures:', bad);
process.exitCode = bad ? 1 : 0;
srv.close();
