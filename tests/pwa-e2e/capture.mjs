import * as H from './h.mjs';
const { L } = H;
const srv = H.serve();
const b = await L.webkit.launch();
const T = (iso) => Date.parse(iso);
const NOW = T('2026-12-16T14:00:00+05:30');
const S0 = '2026-12-16T12:00:00+05:30', S1 = '2026-12-16T16:00:00+05:30';
async function pick(file, { camera = false, serverRefuses = null } = {}) {
  const be = H.backend();
  const skew = NOW - Date.now();
  const begins = [];
  be.net.now = () => Date.now() + skew;
  be.net.hook = async (path, body, route, json) => {
    if (path === '/rest/v1/profiles') return json([{ id: L.ME, display_name: 'Tess', timezone: 'Asia/Kolkata', onboarded_at: new Date().toISOString(), age_confirmed_at: new Date().toISOString(), timezone_changed_at: null, avatar_path: null, created_at: new Date().toISOString(), deletion_requested_at: null }]), 1;
    if (path === '/rest/v1/rpc/get_submission_options') return json([{ circle_id: L.C1, local_date: '2026-12-16', photo_limit: 4, used: 1, remaining: 3, has_window: true, opens_at: S0, closes_at: S1, server_now: new Date(be.net.now()).toISOString(), section_count: 4, current_section: 2, section_starts_at: S0, section_ends_at: S1, section_available: true, next_section_starts_at: S1 }]), 1;
    if (path === '/rest/v1/rpc/begin_submission') { begins.push(body); if (serverRefuses) return json({ code: 'P0001', message: serverRefuses }, 400), 1; return json([{ post_id: '77777771-7777-4777-8777-777777777777', status: 'ready', display_path: 'a', thumb_path: 'b', expires_at: null }]), 1; }
  };
  const a = await H.app(b, { be, time: NOW });
  a.begins = begins;
  H.check(await H.until(H.has(a.page, /Add a photo|My photos/), 20000), 'home');
  await a.page.goto(H.APP + '/add-photo');
  await H.until(H.has(a.page, /Take a photo/), 15000);
  await H.wait(1500);
  let fc = a.page.waitForEvent('filechooser', { timeout: 15000 }).catch(() => null);
  await H.tap(a.page, camera ? 'Take a photo' : 'Choose from library');
  let chooser = await fc;
  if (!chooser) { fc = a.page.waitForEvent('filechooser'); await a.page.locator('[data-ourviyo-dialog] button').filter({ hasText: /Open/ }).click(); chooser = await fc; }
  await chooser.setFiles(`${H.L.FIXTURES}/${file}.jpg`);
  await a.page.getByText('Choose circles', { exact: true }).waitFor({ timeout: 60000 });
  await a.page.getByText('Getting your photo ready').waitFor({ state: 'detached', timeout: 90000 });
  await H.tap(a.page, 'Choose circles');
  H.check(await H.until(H.has(a.page, /Send to|Choose at least one/), 15000), 'destinations step');
  await H.wait(800);
  a.box = a.page.getByRole('checkbox', { name: /Weekend crew/ });
  a.label = await a.box.getAttribute('aria-label');
  a.disabled = (await a.box.getAttribute('aria-disabled')) === 'true' || await a.box.isDisabled();
  return a;
}
const send = async (a) => { await a.box.click(); await H.tap(a.page, 'Send to 1 circle'); await H.until(() => a.begins.length > 0, 15000); return a.begins[0]; };

await H.section('library, no EXIF at all', async () => {
  const a = await pick('noexif');
  H.check(a.disabled && /no capture time/.test(a.label), 'blocked with the reason: ' + a.label);
  H.check(/Take a new photo with the camera/.test(await H.text(a.page)), 'the camera is offered as the way out');
  H.check(a.begins.length === 0, 'nothing sent');
  await a.ctx.close();
});
await H.section('library, EXIF without offset', async () => {
  const a = await pick('nooffset');
  H.check(!a.disabled, 'selectable, left to the server: ' + a.label);
  const s = await send(a);
  H.check(s?.p_captured_local === '2026-12-16T13:40:00' && s.p_captured_offset_minutes === undefined && s.p_capture_source === 'library', 'wall clock sent as recorded, no invented offset: ' + JSON.stringify(s));
  await a.ctx.close();
});
await H.section('library, today with +05:30', async () => {
  const a = await pick('today');
  H.check(!a.disabled && /12:00 PM to 4:00 PM|during the current moment/.test(a.label), 'selectable, Kolkata times: ' + a.label);
  const s = await send(a);
  H.check(s?.p_captured_local === '2026-12-16T13:40:00' && s.p_captured_offset_minutes === 330, 'offset 330 sent: ' + JSON.stringify(s));
  await a.ctx.close();
});
await H.section('library, yesterday with offset', async () => {
  const a = await pick('yesterday');
  H.check(a.disabled && /before the current moment began \(12:00 PM\)/.test(a.label), 'blocked, moment start in IST: ' + a.label);
  await a.ctx.close();
});
await H.section('library, yesterday without offset: the server refuses', async () => {
  const a = await pick('yesterday-nooffset', { serverRefuses: 'capture_outside_section' });
  H.check(!a.disabled, 'client leaves it to the server: ' + a.label);
  await send(a);
  H.check(await H.until(H.has(a.page, /Couldn't send/), 15000), 'the refusal is shown: ' + (await H.text(a.page)).slice(0, 400));
  H.check(a.begins.length === 1, 'no automatic repeat');
  const t = await H.text(a.page);
  H.check(!/Retry/.test(t) && /Take a new photo with the camera/.test(t), 'no pointless Retry; the camera is offered');
  await a.ctx.close();
});
for (const f of ['noexif', 'nooffset', 'yesterday']) {
  await H.section(`camera input returning ${f}`, async () => {
    const a = await pick(f, { camera: true });
    H.check(!a.disabled, 'selectable: ' + a.label);
    const s = await send(a);
    const at = Date.parse(s?.p_captured_local + 'Z');
    H.check(s?.p_capture_source === 'camera' && s.p_captured_offset_minutes === 0 && at >= T(S0) && at < T('2026-12-16T14:03:00+05:30'), 'stamped inside the current moment on the server clock: ' + JSON.stringify(s));
    await a.ctx.close();
  });
}
console.log('failures:', H.bad);
process.exitCode = H.bad ? 1 : 0;
await b.close(); srv.close();
