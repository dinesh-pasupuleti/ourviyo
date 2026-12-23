import * as L from './lib.mjs';
const srv = L.serve();
const b = await L.webkit.launch();
const be = L.makeBackend();
let done = false, sent = null;
const inner = be.handle;
be.handle = async (route) => {
  const path = new URL(route.request().url()).pathname;
  const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
  if (route.request().method() === 'OPTIONS') return inner(route);
  if (path === '/rest/v1/profiles' && !done) return route.fulfill({ status: 200, headers, contentType: 'application/json', body: JSON.stringify([{ id: L.ME, display_name: 'New member', timezone: 'UTC', onboarded_at: null, age_confirmed_at: null, timezone_changed_at: null, avatar_path: null, created_at: new Date().toISOString(), deletion_requested_at: null }]) });
  if (path === '/rest/v1/rpc/complete_onboarding') { sent = route.request().postDataJSON(); done = true; return route.fulfill({ status: 200, headers, contentType: 'application/json', body: 'null' }); }
  return inner(route);
};
const { page, problems } = await L.newApp(b, { signedIn: true, backend: be });
await page.goto(L.APP + '/'); await L.wait(5000);
console.log('TEXT:', (await L.text(page)).slice(0, 700), page.url(), problems, JSON.stringify(be.state.calls.map((c) => c.path)));
await page.locator('input:visible').first().fill('Tess');
const age = page.locator('[role="checkbox"], [role="switch"], input[type="checkbox"]');
if (await age.count()) await age.last().click();
await page.getByText("Yes, that's right").click(); await L.wait(400); await page.getByRole('button', { name: /Continue|Start|Done|Finish/ }).last().click();
await L.wait(3500);
console.log('sent:', JSON.stringify(sent));
const passed = sent?.p_time_zone === 'Europe/London' && /Good (morning|afternoon|evening|night), Tess/.test(await L.text(page));
if (!passed) process.exitCode = 1;
console.log(passed ? 'ok   onboarding completes with the detected time zone and lands on Home' : 'FAIL onboarding: ' + (await L.text(page)).slice(0, 700));
console.log(problems);
await b.close(); srv.close();
