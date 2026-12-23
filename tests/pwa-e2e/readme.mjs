// README screenshots and animation frames: real screens of the current app against the mock backend with synthetic people and drawn pictures only.
// Not a test of behaviour (the other suites are): it fails only if a screen cannot be reached. Output: .build/shots/readme-*.png and gif-*.png.
import { execFileSync } from 'node:child_process';
import * as H from './h.mjs';
const { L } = H;
const srv = H.serve();
const b = await L.webkit.launch();
const sees = async (a, re, ms = 15000) => (await H.until(H.has(a.page, re), ms)) > 0;
const shot = async (a, name, settle = 900) => { await H.wait(settle); await a.page.screenshot({ path: `${L.WORK}/shots/readme-${name}.png` }); };
const atHour = (h) => { const d = new Date(); d.setUTCHours(h, 0, 0, 0); return d.getTime(); };
const jpg = `${L.WORK}/readme-photo.jpg`;
execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', new URL('../../scripts/ops/demo-photos/forest-path.display.webp', import.meta.url).pathname, jpg]);

await H.section('sign in and onboarding', async () => {
  const a = await H.app(b, { signedIn: false });
  await sees(a, /Continue|email/i);
  await shot(a, 'auth-signin');
  await a.page.getByRole('button', { name: 'Continue with email' }).click();
  await a.page.locator('input:visible').first().fill('tess@example.com');
  await shot(a, 'auth-email', 500);
  await a.page.getByRole('button', { name: /Send|Continue|code/i }).last().click().catch(() => undefined);
  await sees(a, /code/i, 8000);
  await shot(a, 'auth-code', 1500);
  await a.ctx.close();
  const be = H.backend();
  be.net.hook = (path, body, route, json) => { if (path === '/rest/v1/profiles') { json([{ id: L.ME, display_name: 'New member', timezone: 'Europe/London', onboarded_at: null, age_confirmed_at: null, timezone_changed_at: null, avatar_path: null, created_at: new Date().toISOString(), deletion_requested_at: null }]); return 1; } };
  const o = await H.app(b, { be });
  await sees(o, /name/i, 15000);
  await shot(o, 'onboarding-name', 1200);
  await o.page.locator('input:visible').first().fill('Tess');
  await shot(o, 'onboarding-filled', 500);
  await o.ctx.close();
});

await H.section('Home through the day, and in dark mode', async () => {
  for (const [h, key] of [[8, 'morning'], [14, 'afternoon'], [19, 'evening'], [23, 'night']]) {
    const a = await H.app(b, { tz: 'Europe/London', time: atHour(h) });
    await sees(a, /Capture your moment/);
    await shot(a, `home-${key}`, 1500);
    if (key === 'morning' || key === 'night') { await a.page.emulateMedia({ colorScheme: 'dark' }); await shot(a, `home-${key}-dark`, 1500); }
    await a.ctx.close();
  }
});

await H.section('circles: create, join, detail', async () => {
  for (const [path, re, name] of [['/circles/new', /Create|name/i, 'circle-new'], ['/circles/join', /code/i, 'circle-join'], [`/circles/${L.C1}`, /Weekend crew/, 'circle-detail']]) {
    const a = await H.app(b, { tz: 'Europe/London', path });
    await sees(a, re);
    await shot(a, name, 1200);
    await a.ctx.close();
  }
});

await H.section('capture and submission', async () => {
  const a = await H.app(b, { tz: 'Europe/London', path: '/add-photo' });
  await sees(a, /Take a photo/);
  await shot(a, 'capture-choose', 1200);
  let fc = a.page.waitForEvent('filechooser', { timeout: 15000 }).catch(() => null);
  await a.page.getByRole('button', { name: /Take a photo/ }).click();
  let chooser = await fc;
  if (!chooser) { fc = a.page.waitForEvent('filechooser'); await a.page.locator('[data-ourviyo-dialog] button').filter({ hasText: /Open/ }).click(); chooser = await fc; }
  await chooser.setFiles(jpg);
  await a.page.getByText('Choose circles', { exact: true }).waitFor({ timeout: 60000 });
  await a.page.getByText('Getting your photo ready').waitFor({ state: 'detached', timeout: 90000 });
  await shot(a, 'capture-ready', 1000);
  await H.tap(a.page, 'Choose circles');
  await sees(a, /Send to|Choose at least one/);
  await shot(a, 'capture-circles', 1000);
  await a.ctx.close();
});

await H.section('animation frames: launch, unwrap', async () => {
  const be = H.backend();
  be.net.hook = async (path) => { if (path === '/rest/v1/profiles') await new Promise((r) => setTimeout(r, 2400)); };
  const a = await H.app(b, { tz: 'Europe/London', be, path: null, time: atHour(8) });
  await a.page.goto(H.APP + '/', { waitUntil: 'commit' });
  await a.page.getByTestId('launch-screen').waitFor({ state: 'visible', timeout: 15000 });
  for (let i = 0; i < 9; i++) { await a.page.screenshot({ path: `${L.WORK}/shots/gif-launch-${String(i).padStart(2, '0')}.png` }); await H.wait(280); }
  await a.ctx.close();
  const u = await H.app(b, { path: `/story/${L.STORY}`, unwrapped: false });
  await sees(u, /Your memories are ready/);
  await shot(u, 'unwrap-closed', 600);
  await u.page.getByRole('button', { name: /Unwrap your memories/ }).click();
  for (let i = 0; i < 12; i++) { await u.page.screenshot({ path: `${L.WORK}/shots/gif-unwrap-${String(i).padStart(2, '0')}.png` }); await H.wait(160); }
  await u.ctx.close();
});

const pid = (n) => `77777777-7777-4777-8777-${String(n).padStart(12, '0')}`;
const today = new Date().toISOString().slice(0, 10);
const story = () => ({ story_id: L.STORY, circle_id: L.C1, circle_name: 'Weekend crew', local_date: today, revision: 1, updating: false, reveal_at: new Date(Date.now() - 3600e3).toISOString(),
  posts: [1, 2, 3].map((n) => ({ id: pid(n), user_id: n === 1 ? L.ME : L.FRIEND, width: 1080, height: 1440, caption: ['Morning hike', 'Picnic by the lake', 'Golden hour'][n - 1], chapter: 'morning', order: n - 1 })),
  contributors: [{ user_id: L.ME, display_name: 'Tess' }, { user_id: L.FRIEND, display_name: 'Sam' }], manifest: null });

await H.section('countdown, streak, weekly rewinds', async () => {
  const reveal = Date.now() + 5 * 3600e3 + 12 * 60e3 - 20e3;
  let be = H.backend();
  be.net.hook = (path, body, route, json) => { if (path === '/rest/v1/rpc/get_highlight_status') { json([{ state: 'arriving', circle_id: L.C1, local_date: today, reveal_at: new Date(reveal).toISOString(), contributor_ids: [L.FRIEND] }]); return 1; } };
  let a = await H.app(b, { be, tz: 'Europe/London', time: Date.now() });
  await sees(a, /Opens in 5 h/); await shot(a, 'countdown', 2000); await a.ctx.close();
  be = H.backend();
  be.net.hook = (path, body, route, json) => { if (path === '/rest/v1/rpc/get_circle_streak') { json([{ current_streak: 7, longest_streak: 12, today_complete: true, last_complete_date: today }]); return 1; } };
  a = await H.app(b, { be, tz: 'Europe/London', path: `/circles/${L.C1}` });
  await sees(a, /7 days/); await shot(a, 'streak', 2500); await a.ctx.close();
  be = H.backend();
  be.net.hook = (path, body, route, json) => {
    if (path === '/rest/v1/rpc/list_week_rewinds') { json([{ rewind_id: '99999999-9999-4999-8999-000000000500', circle_id: L.C1, circle_name: 'Weekend crew', week_start: '2026-12-14', photo_total: 30, moment_count: 12, cover_post_id: pid(1) }]); return 1; } };
  a = await H.app(b, { be, tz: 'Europe/London', path: '/memories' });
  await sees(a, /Weekly rewinds/); await shot(a, 'rewind', 2500); await a.ctx.close();
});

await H.section('reactions and comments', async () => {
  const be = H.backend();
  const comments = [
    { id: '99999999-9999-4999-8999-000000000001', user_id: L.FRIEND, display_name: 'Sam', body: 'What a day. That light!', created_at: new Date(Date.now() - 3600e3).toISOString(), mine: false },
    { id: '99999999-9999-4999-8999-000000000002', user_id: L.ME, display_name: 'Tess', body: 'Best picnic spot yet', created_at: new Date(Date.now() - 1800e3).toISOString(), mine: true }];
  be.net.hook = (path, body, route, json) => {
    if (path === '/rest/v1/rpc/get_story') { json(story()); return 1; }
    if (path === '/rest/v1/rpc/get_photo_social') { json((body.p_posts ?? []).map((id) => ({ post_id: id, reactions: id === pid(2) ? { fire: 2, heart: 1 } : {}, mine: id === pid(2) ? 'heart' : null, comment_count: id === pid(2) ? 2 : 0 }))); return 1; }
    if (path === '/rest/v1/rpc/list_photo_comments') { json(comments); return 1; }
    if (path === '/rest/v1/rpc/list_photo_reactions') { json([{ user_id: L.FRIEND, display_name: 'Sam', reaction: 'fire', reacted_at: new Date().toISOString() }]); return 1; }
  };
  const a = await H.app(b, { be, tz: 'Europe/London', path: `/story/${L.STORY}/photo/${pid(2)}` });
  await sees(a, /Comments \(2\)/); await shot(a, 'reactions', 2000);
  await a.page.getByRole('button', { name: /Comments \(2\)/ }).click();
  await sees(a, /What a day/); await shot(a, 'comments', 1200);
  await a.ctx.close();
});

await H.section('avatar crop', async () => {
  const a = await H.app(b, { tz: 'Europe/London', path: '/settings' });
  await sees(a, /Edit profile picture/);
  await a.page.getByRole('button', { name: 'Edit profile picture' }).first().click();
  await sees(a, /Choose from gallery/);
  let fc = a.page.waitForEvent('filechooser', { timeout: 15000 }).catch(() => null);
  await a.page.getByRole('button', { name: 'Choose from gallery' }).click();
  let chooser = await fc;
  if (!chooser) { fc = a.page.waitForEvent('filechooser'); await a.page.locator('[data-ourviyo-dialog] button').filter({ hasText: /Open/ }).click(); chooser = await fc; }
  await chooser.setFiles(jpg);
  await sees(a, /Position your picture/, 30000);
  await a.page.getByRole('button', { name: 'Zoom in' }).click();
  await shot(a, 'avatar-crop', 1200);
  await a.ctx.close();
});

srv.close(); await b.close(); process.exit(H.bad ? 1 : 0);
