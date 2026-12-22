import * as H from './h.mjs';
const { L } = H;
const srv = H.serve();
const b = await L.webkit.launch();
const T = (iso) => Date.parse(iso);
const REVEAL = T('2027-01-01T08:00:00+05:30');
async function make(startIso, { tz = 'Asia/Kolkata' } = {}) {
  const be = H.backend();
  let skew = T(startIso) - Date.now();
  be.net.now = () => Date.now() + skew;
  be.net.hook = async (path, body, route, json) => {
    if (path === '/rest/v1/profiles') return json([{ id: L.ME, display_name: 'Tess', timezone: 'Asia/Kolkata', onboarded_at: new Date().toISOString(), age_confirmed_at: new Date().toISOString(), timezone_changed_at: null, avatar_path: null, created_at: new Date().toISOString(), deletion_requested_at: null }]), 1;
    if (path === '/rest/v1/rpc/get_highlight_status') {
      const row = be.net.now() < REVEAL
        ? { state: 'arriving', circle_id: L.C1, local_date: '2026-12-31', reveal_at: new Date(REVEAL).toISOString(), contributor_ids: [L.FRIEND] }
        : { state: 'ready', circle_id: L.C1, story_id: L.STORY, local_date: '2026-12-31', reveal_at: new Date(REVEAL).toISOString(), cover_post_id: L.P[0] };
      return json([row]), 1;
    }
  };
  const a = await H.app(b, { be, tz, time: T(startIso) });
  a.ff = async (ms) => { skew += ms; await a.page.clock.fastForward(ms); };
  a.jump = async (iso) => { skew = T(iso) - Date.now(); await a.page.clock.setSystemTime(T(iso)); };
  a.signs = () => a.state.calls.filter((c) => c.path === '/functions/v1/sign-images').length;
  return a;
}
const see = async (a, re, what, ms = 15000) => { const t = await H.until(H.has(a.page, re), ms); H.check(t > 0, what + (t ? '' : ' | page says: ' + (await H.text(a.page)).slice(0, 500))); };

await H.section('Kolkata: left open 23:30 on 31 Dec, resumed 08:05 on 1 Jan, token long expired', async () => {
  const a = await make('2026-12-31T23:30:00+05:30');
  await see(a, /Arrives tomorrow at 8:00 AM/, 'evening: "Arrives tomorrow at 8:00 AM"');
  H.check(!/Play/.test(await H.text(a.page)), 'evening: no Play, no cover');
  await a.page.evaluate(() => { window.__same = 1; });
  await H.wait(2000);
  await H.hide(a.page);
  await a.jump('2027-01-01T08:05:00+05:30');
  const before = a.net.refreshes;
  await H.show(a.page);
  await see(a, /Weekend crew.*Play memories.*Browse photos/, 'morning, across the year boundary: the ready card with Play memories and Browse photos is shown without any tap');
  if (/Today in Weekend crew/.test(await H.text(a.page))) H.note('for the first seconds the card is titled "Today in Weekend crew" (stale clock state, corrected by the 60 s tick)');
  await a.ff(61_000);
  await see(a, /Yesterday in Weekend crew/, 'within a minute: "Yesterday in Weekend crew"');
  H.check(a.net.refreshes > before, `the expired access token was refreshed on resume (${a.net.refreshes - before})`);
  H.check(a.net.anon.length === 0, 'no REST call went out unauthenticated: ' + a.net.anon.join(','));
  H.check(await a.page.evaluate(() => window.__same === 1), 'same page: no reload or reinstall was needed');
  H.check(!/Arrives/.test(await H.text(a.page)), 'the arriving card is gone');
  await H.tap(a.page, 'Play memories');
  H.check(await H.until(() => a.page.url().includes('/story/')), 'the highlight opens');
  await a.ctx.close();
});

await H.section('Kolkata: app visible across 08:00:00, card flips by itself', async () => {
  const a = await make('2027-01-01T07:58:30+05:30');
  await see(a, /Arrives at 8:00 AM/, 'before: "Arrives at 8:00 AM" (same local day)');
  await H.wait(2500);
  H.check(!/Play/.test(await H.text(a.page)), '07:58: still hidden');
  await a.ff(110_000);
  await see(a, /Yesterday in Weekend crew/, 'after 08:00 with no interaction and no visibility change: ready');
  await a.ctx.close();
});

await H.section('profile Kolkata, phone set to London: wording follows the profile zone', async () => {
  const a = await make('2027-01-01T07:30:00+05:30', { tz: 'Europe/London' });
  await see(a, /Arrives at 8:00 AM/, '02:00 London time on the phone still says "Arrives at 8:00 AM"');
  await a.ctx.close();
});

await H.section('phone set to Los Angeles (previous calendar day): story still "Yesterday"', async () => {
  const a = await make('2027-01-01T08:10:00+05:30', { tz: 'America/Los_Angeles' });
  await see(a, /Yesterday in Weekend crew/, 'uses the Kolkata date, not the device date');
  await a.ctx.close();
});

await H.section('Kolkata: 23:59 vs 00:01 relabels the same story', async () => {
  const a = await make('2027-01-01T23:58:00+05:30');
  await see(a, /Yesterday in Weekend crew/, '23:58 on 1 Jan: Yesterday');
  await H.hide(a.page);
  await a.jump('2027-01-02T00:02:00+05:30');
  await H.show(a.page);
  await a.ff(65_000);
  await see(a, /Thursday in Weekend crew/, '00:02 on 2 Jan: weekday of 31 Dec');
  await a.ctx.close();
});

console.log('failures:', H.bad);
process.exitCode = H.bad ? 1 : 0;
await b.close(); srv.close();
