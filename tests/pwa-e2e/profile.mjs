// Profile pictures and names in Safari's engine: the tappable Home avatar, Edit profile picture, built-in avatars, gallery upload with the round crop,
// removal, display-name edit, and the picture showing up on other screens.
import * as H from './h.mjs';
const { L } = H;
const srv = H.serve();
const b = await L.webkit.launch();
const sees = async (a, re, ms = 15000) => (await H.until(H.has(a.page, re), ms)) > 0;
const shot = async (a, name) => { await H.wait(700); await a.page.screenshot({ path: `${L.WORK}/shots/profile-${name}.png` }); };
const rpcs = (a, name) => a.state.calls.filter((c) => c.path === `/rest/v1/rpc/${name}`);
const open = async (a) => { await a.page.getByTestId('home-profile-button').click(); await sees(a, /Profile and settings/); };

await H.section('Home avatar opens Profile and settings; one settings screen', async () => {
  const a = await H.app(b, { tz: 'Europe/London' });
  await sees(a, /Capture your moment/);
  const btn = a.page.getByTestId('home-profile-button');
  H.check((await btn.getAttribute('aria-label')) === 'Profile and settings' || (await a.page.getByRole('button', { name: 'Profile and settings' }).count()) >= 1, 'the avatar is a labelled button');
  const box = await btn.boundingBox();
  H.check(box && box.width >= 44 && box.height >= 44, 'a generous touch target');
  await btn.click();
  H.check(await sees(a, /Profile and settings/) && /\/settings/.test(a.page.url()), 'opens the existing settings route');
  H.check((await a.page.getByRole('button', { name: 'Edit profile picture' }).count()) >= 1, 'an Edit profile picture action');
  H.check(await sees(a, /Display name/) && await sees(a, /Change time zone/) && await sees(a, /Sign out/), 'the existing settings are still there');
  await shot(a, 'settings');
  await a.ctx.close();
});

await H.section('built-in avatar: chosen, saved, shown on Home at once', async () => {
  const a = await H.app(b, { tz: 'Europe/London' });
  await sees(a, /Capture your moment/);
  await open(a);
  await a.page.getByRole('button', { name: 'Edit profile picture' }).first().click();
  H.check(await sees(a, /Choose from gallery/) && await sees(a, /Take a photo/) && await sees(a, /Choose an avatar/), 'three ways to set a picture');
  H.check(!(await H.has(a.page, /Use my initials instead/)()), 'no remove option while there is no picture');
  await shot(a, 'editor');
  await a.page.getByText('Choose an avatar', { exact: true }).click();
  H.check((await a.page.getByRole('radio').count()) === 20, 'twenty built-in avatars');
  await shot(a, 'builtin');
  H.check(await a.page.getByRole('button', { name: 'Use this avatar' }).isDisabled(), 'nothing is saved before one is chosen');
  await a.page.getByRole('radio', { name: 'Woman, medium skin' }).click();
  await a.page.getByRole('button', { name: 'Use this avatar' }).click();
  H.check(await sees(a, /Profile picture updated/), 'confirmed by the server before it says so');
  H.check(rpcs(a, 'set_avatar').length === 1 && rpcs(a, 'set_avatar')[0].body.p_kind === 'builtin' && rpcs(a, 'set_avatar')[0].body.p_value === '6', 'set_avatar(builtin, 6)');
  await a.page.getByRole('button', { name: 'Done' }).click();
  await a.page.goBack();
  H.check(await sees(a, /Capture your moment/), 'back on Home');
  H.check(/👩🏽/.test(await a.page.getByTestId('home-profile-button').innerText()), 'the Home avatar shows the new picture');
  await shot(a, 'home-builtin');
  await a.ctx.close();
});

await H.section('gallery photo: round crop, small WebP upload, picture shown; remove returns to initials', async () => {
  const a = await H.app(b, { tz: 'Europe/London' });
  await sees(a, /Capture your moment/);
  await open(a);
  await a.page.getByRole('button', { name: 'Edit profile picture' }).first().click();
  await sees(a, /Choose from gallery/);
  let fc = a.page.waitForEvent('filechooser', { timeout: 15000 }).catch(() => null);
  await a.page.getByRole('button', { name: 'Choose from gallery' }).click();
  let chooser = await fc;
  if (!chooser) { fc = a.page.waitForEvent('filechooser'); await a.page.locator('[data-ourviyo-dialog] button').filter({ hasText: /Open/ }).click(); chooser = await fc; }
  await chooser.setFiles(`${L.FIXTURES}/gps.jpg`);
  H.check(await sees(a, /Position your picture/, 30000), 'a round crop preview comes first');
  H.check((await a.page.getByTestId('avatar-crop').count()) === 1, 'the preview is there');
  await a.page.getByRole('button', { name: 'Zoom in' }).click();
  H.check(await sees(a, /Zoom 125%/), 'zoom works');
  await shot(a, 'crop');
  H.check(rpcs(a, 'begin_avatar_upload').length === 0, 'nothing is sent before "Use this picture"');
  await a.page.getByRole('button', { name: 'Use this picture' }).click();
  H.check(await sees(a, /Profile picture updated/, 90000), 'saved and confirmed');
  const up = a.state.avatarUploads ?? [];
  H.check(up.length === 1 && /image\/webp/.test(up[0].contentType ?? '') , 'one WebP upload to the avatars bucket');
  H.check(up.length === 1 && up[0].bytes > 0 && up[0].bytes < 60_000, `small upload (${up[0]?.bytes} bytes incl. form framing)`);
  H.check(rpcs(a, 'set_avatar').length === 1 && rpcs(a, 'set_avatar')[0].body.p_kind === 'upload', 'confirmed with set_avatar(upload)');
  H.check(await sees(a, /Use my initials instead/), 'a remove option now exists');
  await shot(a, 'uploaded');
  await a.page.getByRole('button', { name: 'Use my initials instead' }).click();
  H.check(await sees(a, /Using your initials/) && rpcs(a, 'set_avatar').at(-1).body.p_kind === 'none', 'removed on the server');
  H.check(a.errors.length === 0, 'no page errors ' + a.errors.join('|'));
  await a.ctx.close();
});

await H.section('the picture shows wherever the person appears', async () => {
  const be = H.backend(); be.state.avatars = { [L.FRIEND]: 'builtin:9', [L.ME]: 'builtin:12' };
  const a = await H.app(b, { tz: 'Europe/London', be });
  H.check(await sees(a, /🦊/), 'a friend\'s picture is on the Friend Universe');
  H.check(/🦁/.test(await a.page.getByTestId('home-profile-button').innerText()), 'my own picture is on the Home avatar');
  await a.ctx.close();
});

await H.section('display name: edit, validate, reflect', async () => {
  const a = await H.app(b, { tz: 'Europe/London' });
  await sees(a, /Capture your moment/);
  await open(a);
  const field = a.page.getByLabel('Display name');
  H.check(!(await H.has(a.page, /Save name/)()), 'no Save button until it changes');
  await field.fill('');
  await a.page.getByRole('button', { name: 'Save name' }).click();
  H.check(await sees(a, /Enter the name your friends know you by/) && rpcs(a, 'set_display_name').length === 0, 'an empty name is refused before any call');
  await field.fill('Tessa');
  await a.page.getByRole('button', { name: 'Save name' }).click();
  H.check(await sees(a, /Name updated/), 'confirmed');
  H.check(rpcs(a, 'set_display_name').at(-1)?.body?.p_name === 'Tessa', 'saved on the server ' + JSON.stringify(rpcs(a, 'set_display_name').map((c) => c.body)));
  await a.page.goBack();
  H.check(await sees(a, /Good (morning|afternoon|evening|night), Tessa/), 'the greeting on Home uses the new name');
  await a.ctx.close();
});

srv.close(); await b.close(); process.exit(H.bad ? 1 : 0);
