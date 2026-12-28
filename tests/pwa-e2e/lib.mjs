import { chromium, webkit, devices } from 'playwright';
import http from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
export { chromium, webkit, devices };
import { fileURLToPath } from 'node:url';
export const WORK = fileURLToPath(new URL('./.build', import.meta.url));
export const DIST = WORK + '/dist';
export const FIXTURES = WORK + '/fixtures';
export const PORT = 8124;
export const APP = `http://localhost:${PORT}`;
export const BACKEND = 'https://fakedevelopmentref00.supabase.co';
const types = { html: 'text/html', js: 'text/javascript', wasm: 'application/wasm', json: 'application/json', webp: 'image/webp', png: 'image/png', css: 'text/css', webmanifest: 'application/manifest+json', ico: 'image/x-icon' };
// Serves dist-pwa like Cloudflare Pages: _headers applied, index.html for unknown paths (there is no top-level 404.html).
function headerRules() {
  const rules = [];
  for (const line of readFileSync(DIST + '/_headers', 'utf8').split('\n')) {
    if (!line.trim()) continue;
    if (/^\s/.test(line)) { const i = line.indexOf(':'); rules.at(-1).headers.push([line.slice(0, i).trim().toLowerCase(), line.slice(i + 1).trim()]); }
    else rules.push({ re: new RegExp('^' + line.trim().replace(/[.]/g, '\\.').replace(/\*/g, '.*') + '$'), headers: [] });
  }
  return rules;
}
export function serve() {
  return http.createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url, APP).pathname);
    let p = DIST + path;
    if (!existsSync(p) || statSync(p).isDirectory() || path === '/_headers') p = DIST + (existsSync(DIST + '/404.html') ? '/404.html' : '/index.html');
    const headers = { 'content-type': types[p.split('.').pop()] ?? 'application/octet-stream' };
    for (const rule of headerRules()) if (rule.re.test(path)) for (const [k, v] of rule.headers) headers[k] = k in headers ? headers[k] + ', ' + v : v;
    res.writeHead(200, headers);
    res.end(readFileSync(p));
  }).listen(PORT);
}
export const ME = '11111111-1111-4111-8111-111111111111';
export const FRIEND = '22222222-2222-4222-8222-222222222222';
export const C1 = '33333333-3333-4333-8333-333333333333';
export const C2 = '44444444-4444-4444-8444-444444444444';
export const STORY = '55555555-5555-4555-8555-555555555555';
export const P = ['66666666-6666-4666-8666-666666666661', '66666666-6666-4666-8666-666666666662', '66666666-6666-4666-8666-666666666663'];
export const TAG = '0123456789abcdef';
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
export function session() {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  return { access_token: `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: ME, exp, role: 'authenticated', session_id: 'x' })}.sig`, refresh_token: 'refresh', expires_in: 3600, expires_at: exp, token_type: 'bearer',
    user: { id: ME, aud: 'authenticated', email: 'tester@example.com', app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() } };
}
const photosDir = fileURLToPath(new URL('../../scripts/ops/demo-photos/', import.meta.url));
const pics = ['mountain-lake', 'picnic', 'sea-sail'];
export function makeBackend() {
  const state = { calls: [], uploads: [], optedIn: false, blocked: [], reported: [], deleted: false, deletionAttempts: 0, circles: [{ id: C1, name: 'Weekend crew' }, { id: C2, name: 'Family' }], unknown: [], posts: 0 };
  const iso = (ms) => new Date(ms).toISOString();
  const today = new Date().toISOString().slice(0, 10);
  const circleRow = (c) => ({ id: c.id, name: c.name, owner_id: ME, current_photo_limit: 4, frozen_through_date: null, created_at: iso(Date.now() - 864e5), deleted_at: null });
  const story = () => ({ story_id: STORY, circle_id: C1, circle_name: 'Weekend crew', local_date: today, revision: 1, updating: false, reveal_at: iso(Date.now() - 3600e3),
    posts: P.map((id, i) => ({ id, user_id: i === 0 ? ME : FRIEND, width: 1440, height: 1080, caption: i === 1 ? 'By the lake' : null, chapter: 'morning', order: i })),
    contributors: [{ user_id: ME, display_name: 'Tess' }, { user_id: FRIEND, display_name: 'Sam' }],
    manifest: { manifest_version: 1, generator_version: '1', story_id: STORY, revision: 1, photo_count: 3, cover_post_id: P[0], duration_ms: 9000, content_hash: 'a'.repeat(64), collage: { order: P },
      chapters: [{ key: 'morning', title_ms: 1500, scenes: P.map((id) => ({ layout: 'g1l1', variant: 0, ms: 2500, posts: [id] })) }] } });
  async function handle(route) {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    const json = (body, status = 200) => route.fulfill({ status, headers, contentType: 'application/json', body: JSON.stringify(body) });
    let body = null;
    try { body = req.postDataJSON(); } catch {}
    state.calls.push({ method: req.method(), path, body });
    if (path.startsWith('/img/')) { const i = P.indexOf(path.slice(5)); return route.fulfill({ status: 200, headers, contentType: 'image/webp', body: readFileSync(photosDir + pics[Math.max(0, i)] + '.display.webp') }); }
    if (path.startsWith('/storage/v1/object/photos/')) { state.uploads.push({ path, raw: req.postDataBuffer(), contentType: req.headers()['content-type'] }); return json({ Key: path }); }
    if (path.startsWith('/storage/v1/object/avatars/')) { state.avatarUploads = [...(state.avatarUploads ?? []), { path, bytes: req.postDataBuffer()?.length ?? 0, contentType: req.headers()['content-type'] }]; return json({ Key: path }); }
    if (path === '/functions/v1/sign-images' && Array.isArray(body.user_ids)) return json({ urls: Object.fromEntries(body.user_ids.filter((id) => /\.webp$/.test(state.avatars?.[id] ?? '')).map((id) => [id, `${BACKEND}/img/${P[0]}`])), expires_in: 300 });
    if (path === '/functions/v1/sign-images') return json({ urls: Object.fromEntries(body.post_ids.map((id) => [id, `${BACKEND}/img/${id}`])), expires_in: 300 });
    if (path === '/auth/v1/otp') return json({});
    if (path === '/auth/v1/verify') return json(session());
    if (path === '/auth/v1/token') return json(session());
    if (path === '/auth/v1/user') return json(session().user);
    if (path === '/auth/v1/logout') return route.fulfill({ status: 204, headers });
    const rest = path.replace('/rest/v1/', '');
    switch (rest) {
      case 'profiles': return json([{ id: ME, display_name: state.myName ?? 'Tess', timezone: 'Europe/London', onboarded_at: iso(Date.now()), age_confirmed_at: iso(Date.now()), timezone_changed_at: null, avatar_path: state.avatars?.[ME] ?? null, created_at: iso(Date.now()), deletion_requested_at: null }]);
      case 'circle_memberships': return json(state.circles.flatMap((c) => [{ circle_id: c.id, user_id: ME }, { circle_id: c.id, user_id: FRIEND }]));
      case 'circles': { const eq = url.searchParams.get('id') ?? ''; if (eq.startsWith('eq.')) return json(state.circles.filter((c) => c.id === eq.slice(3)).map(circleRow)); return json(state.circles.map(circleRow)); }
      case 'circle_photo_limits': return json([]);
      case 'circle_invites': return json([]);
      case 'notification_prefs': return json([{ capture_reminders_enabled: true, highlight_ready_enabled: true, quiet_hours_start: null, quiet_hours_end: null, push_opt_in_at: state.optedIn ? iso(Date.now()) : null, comment_notifications_enabled: !!state.comments, reply_notifications_enabled: !!state.replies, social_asked_at: state.socialAsked ? iso(Date.now()) : null }]);
      case 'rpc/app_status': return json({ maintenance: false, message: null, uploads_paused: false, storage: 'ok', used_bytes: 1048576, user_full: false, limit_bytes: 104857600, warn_percent: 80, expiring_soon: 0, retention_days: null, next_deletion_at: null });
      case 'rpc/registration_status': return json('open');
      case 'rpc/get_circle_members': return json([{ user_id: ME, display_name: 'Tess', avatar_path: null, is_owner: true, joined_at: iso(Date.now()) }, { user_id: FRIEND, display_name: 'Sam', avatar_path: null, is_owner: false, joined_at: iso(Date.now()) }]);
      case 'rpc/get_circle_transfer_request': case 'rpc/get_incoming_transfer_requests': case 'rpc/get_today_sections': return json([]);
      case 'rpc/get_submission_options': return json(state.circles.slice(0, 2).map((c) => ({ circle_id: c.id, local_date: today, photo_limit: 4, used: 0, remaining: 4, has_window: true, opens_at: iso(Date.now() - 6 * 3600e3), closes_at: iso(Date.now() + 6 * 3600e3), server_now: iso(Date.now()), section_count: null, current_section: null, section_starts_at: null, section_ends_at: null, section_available: true, next_section_starts_at: null })));
      case 'rpc/begin_submission': { const id = `7777777${++state.posts}-7777-4777-8777-777777777777`; return json([{ post_id: id, status: 'pending', display_path: `u/${id}/display.webp`, thumb_path: `u/${id}/thumb.webp`, expires_at: iso(Date.now() + 600e3) }]); }
      case 'rpc/commit_submission': return json('committed');
      case 'rpc/get_submission_state': return json([]);
      case 'rpc/list_my_contributions': return json([{ post_id: P[0], circle_id: C1, circle_name: 'Weekend crew', local_date: today, slot: 1, section: null, caption: 'Mine', captured_at: iso(Date.now()), committed_at: iso(Date.now()), width: 1440, height: 1080, can_remove: true, can_replace: true }]);
      case 'rpc/get_waiting_circles': return json([]);
      case 'rpc/get_schedule_notice': return json([]);
      case 'rpc/get_photo_social': case 'rpc/list_week_rewinds': case 'rpc/list_photo_comments': case 'rpc/list_photo_threads': case 'rpc/list_comment_replies': case 'rpc/list_photo_reactions': return json([]);
      case 'rpc/social_notifications_available': return json(!!state.socialAvailable);
      case 'rpc/set_social_notification_prefs': if (body.p_comments !== undefined) state.comments = body.p_comments; if (body.p_replies !== undefined) state.replies = body.p_replies; state.socialAsked = true; return json(null);
      case 'rpc/get_opened_stories': return json([STORY]);   // the default memory counts as opened: suites about Browse photos on the Home card; reveal.mjs covers the sealed state
      case 'rpc/mark_story_opened': return json(null);
      case 'rpc/skip_mystery': return json(null);
      case 'rpc/get_mystery_photos': return json({ games: [], stats: { guesses: 0, correct: 0, current_run: 0, best_run: 0 } });
      case 'rpc/get_circle_participation': { const n = state.universe ?? 2; const names = ['Tess', 'Sam', 'Ava', 'Noah', 'Mia', 'Leo', 'Zoe', 'Eli', 'Ivy', 'Max', 'Ada', 'Ben', 'Cy', 'Dee', 'Eve', 'Fay', 'Gus', 'Hal', 'Ian', 'Jo']; const posted = state.universePosted ?? [true, false]; return json({ circle_id: body.p_circle, local_date: body.p_date, members: Array.from({ length: n }, (_, i) => ({ user_id: i === 0 ? ME : i === 1 ? FRIEND : `99999999-9999-4999-8999-${String(i).padStart(12, '0')}`, display_name: names[i % names.length], me: i === 0, posted: posted[i] ?? false })) }); }
      case 'rpc/get_circle_milestones': return json(state.milestones ?? []);
      case 'rpc/get_avatars': return json((body.p_users ?? []).map((id) => ({ user_id: id, avatar_path: state.avatars?.[id] ?? null })));
      case 'rpc/begin_avatar_upload': return json(`${ME}/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.webp`);
      case 'rpc/set_avatar': { state.avatars = { ...(state.avatars ?? {}) }; state.avatars[ME] = body.p_kind === 'none' ? null : body.p_kind === 'builtin' ? `builtin:${body.p_value}` : body.p_value; return json(state.avatars[ME]); }
      case 'rpc/set_display_name': { state.myName = String(body.p_name).trim(); return json(state.myName); }
      case 'rpc/get_circle_streak': return json([{ current_streak: 0, longest_streak: 0, today_complete: false, last_complete_date: null }]);
      case 'rpc/get_highlight_status': return json([{ state: 'ready', circle_id: C1, story_id: STORY, local_date: today, reveal_at: iso(Date.now() - 3600e3), cover_post_id: P[0] }]);
      case 'rpc/get_story': return json(story());
      case 'rpc/list_memories': return json([{ story_id: STORY, circle_id: C1, circle_name: 'Weekend crew', local_date: today, photo_count: 3, contributor_count: 2, cover_post_id: P[0], reveal_at: iso(Date.now() - 3600e3), is_new: false, updating: false }]);
      case 'rpc/list_memory_months': return json([{ month: today.slice(0, 8) + '01', stories: 1 }]);
      case 'rpc/list_blocked_members': return json(state.blocked);
      case 'rpc/report_photo': state.reported.push(body); return json(null);
      case 'rpc/block_member': state.blocked.push({ user_id: body.p_user, display_name: 'Sam', blocked_at: iso(Date.now()) }); return json(null);
      case 'rpc/unblock_member': state.blocked = []; return json(null);
      case 'rpc/create_circle': state.circles.push({ id: '88888888-8888-4888-8888-888888888888', name: body.p_name }); return json('88888888-8888-4888-8888-888888888888');
      case 'rpc/create_invite': return json('ABCDEFGHJKMNPQRSTVWX');
      case 'rpc/redeem_invite': return json([{ status: 'ok', circle_id: C2 }]);
      case 'rpc/get_notification_tag': return json(TAG);
      case 'rpc/set_push_opt_in': state.optedIn = body.p_on; return json(null);
      case 'rpc/register_web_push_subscription': case 'rpc/unregister_web_push_subscription': case 'rpc/set_notification_toggles': case 'rpc/set_quiet_hours': return json(null);
      case 'rpc/request_account_deletion': state.deletionAttempts++; if (state.deletionAttempts === 1) return json({ code: 'P0001', message: 'reauth_required' }, 400); state.deleted = true; return json(null);
      case 'rpc/get_deletion_status': return json([]);
      default: state.unknown.push(req.method() + ' ' + path); return json([]);
    }
  }
  return { state, handle };
}
const turnstileStub = `window.turnstile = { render(el, o) { el.textContent = 'turnstile stub'; window.__turnstileRenders = (window.__turnstileRenders||0)+1; const t = window.__turnstileRenders; setTimeout(() => o.callback('XXXX.DUMMY.TOKEN.' + t), 300); return t; }, remove() {} };`;
export async function newApp(browser, { device = devices['iPhone 15'], standalone = true, signedIn = false, backend = makeBackend(), context = {}, init = null } = {}) {
  const ctx = await browser.newContext({ ...device, timezoneId: 'Europe/London', ...context });
  if (standalone) await ctx.addInitScript(() => Object.defineProperty(Navigator.prototype, 'standalone', { get: () => true, configurable: true }));
  if (init) await ctx.addInitScript(init);
  // the one-time unwrap of a daily memory is marked seen: these suites are about playback (reveal.mjs covers the unwrap)
  await ctx.addInitScript((k) => { try { localStorage.setItem(k, '1'); } catch {} }, 'ourviyo.unwrap.' + STORY.replace(/[^a-zA-Z0-9]/g, ''));
  if (signedIn) {
    const s = JSON.stringify(session());
    await ctx.addInitScript((s) => { if (!localStorage.getItem('__seeded')) { localStorage.setItem('__seeded', '1'); localStorage.setItem('ourviyo-auth', s); } }, s);
  }
  await ctx.route(BACKEND + '/**', backend.handle);
  await ctx.route('https://challenges.cloudflare.com/**', (r) => r.fulfill({ status: 200, contentType: 'text/javascript', body: turnstileStub }));
  const page = await ctx.newPage();
  const problems = [];
  page.on('pageerror', (e) => problems.push('pageerror: ' + String(e).slice(0, 400)));
  page.on('console', (m) => { const t = m.text(); if (/Content Security Policy|Refused to/i.test(t)) problems.push('csp: ' + t.slice(0, 400)); });
  return { ctx, page, backend, problems };
}
export const text = async (page) => (await page.locator('body').innerText()).replace(/\s+/g, ' ');
export const wait = (ms) => new Promise((r) => setTimeout(r, ms));
