import * as L from './lib.mjs';
import { validateImageBytes } from '../../src/features/photos/image-validate.ts';
import { readFileSync } from 'node:fs';
const srv = L.serve();
const engines = [['webkit', L.webkit, {}], ['chromium', L.chromium, { device: L.devices['Pixel 7'] }]];
let bad = 0;
const check = (ok, what) => { console.log((ok ? '  ok   ' : '  FAIL ') + what); if (!ok) bad++; };
const cases = [
  { name: 'library, healthy', button: 'Choose from library', block: null },
  { name: 'camera, healthy', button: 'Take a photo', block: null, camera: true },
  { name: 'wasm runtime missing', button: 'Choose from library', block: '**/vendor/litert/litert_wasm_internal.wasm' },
  { name: 'runtime js missing', button: 'Choose from library', block: '**/vendor/litert/litert_wasm_internal.js' },
  { name: 'model missing', button: 'Choose from library', block: '**/vendor/litert/nsfw-screen.tflite' },
  { name: 'model corrupt', button: 'Choose from library', corrupt: true },
  { name: 'webp encoder missing', button: 'Choose from library', block: '**/vendor/webp/*.wasm', encoder: true },
];
for (const [ename, engine, opts] of engines) {
  const b = await engine.launch();
  for (const c of cases) {
    console.log(`${ename}: ${c.name}`);
    const { page, ctx, backend, problems } = await L.newApp(b, { signedIn: true, ...opts });
    if (c.block) await ctx.route(c.block, (r) => r.abort());
    if (c.corrupt) await ctx.route('**/vendor/litert/nsfw-screen.tflite', (r) => r.fulfill({ status: 200, body: Buffer.alloc(4096, 7) }));
    await page.goto(L.APP + '/');
    await page.getByText('Add a photo', { exact: true }).click({ timeout: 15000 });
    await L.wait(1200);
    const fc = page.waitForEvent('filechooser');
    const t0 = Date.now();
    await page.getByText(c.button, { exact: true }).click();
    const chooser = await fc;
    const attrs = await chooser.element().evaluate((e) => ({ accept: e.accept, capture: e.getAttribute('capture') }));
    check(attrs.accept === 'image/*' && (attrs.capture === 'environment') === !!c.camera, `file input ${JSON.stringify(attrs)}`);
    await chooser.setFiles(L.FIXTURES + '/gps.jpg');
    if (c.block || c.corrupt) {
      const msg = c.encoder ? /Something went wrong while preparing|couldn't read this photo|too big/ : /couldn't check this photo, so it was not sent/;
      const seen = await page.getByText(msg).waitFor({ timeout: 100000 }).then(() => true, () => false);
      check(seen, 'photo refused with the right message');
      if (!seen) console.log(await L.text(page));
      await L.wait(500);
      check(!backend.state.calls.some((x) => /begin_submission|storage\/v1/.test(x.path)), 'no begin_submission and no upload');
      check(await page.getByRole('button', { name: 'Choose circles' }).isDisabled().catch(() => false) || (await page.getByRole('button', { name: 'Choose circles' }).getAttribute('aria-disabled')) === 'true', 'Choose circles is disabled');
    } else {
      await page.getByText('Getting your photo ready').waitFor({ state: 'detached', timeout: 100000 });
      console.log(`  processing took ${Date.now() - t0} ms`);
      if (await page.getByText(/couldn't/).count()) console.log(await L.text(page));
      await page.getByText('Choose circles', { exact: true }).click();
      await page.getByRole('checkbox', { name: /Weekend crew/ }).click();
      await page.getByRole('checkbox', { name: /Family/ }).click();
      await page.getByText('Send to 2 circles').click();
      await page.getByText('Done', { exact: true }).waitFor({ timeout: 30000 }).catch(async () => console.log(await L.text(page)));
      const begins = backend.state.calls.filter((x) => x.path.endsWith('begin_submission'));
      check(begins.length === 2, 'one begin_submission per circle');
      check(backend.state.uploads.length === 4, `4 uploads (got ${backend.state.uploads.length})`);
      const b0 = begins[0]?.body ?? {};
      check(b0.p_capture_source === (c.camera ? 'camera' : 'library'), `capture source ${b0.p_capture_source}`);
      check(typeof b0.p_captured_local === 'string' && b0.p_captured_offset_minutes === 0, `capture time sent with offset ${b0.p_captured_offset_minutes}`);
      for (const u of backend.state.uploads) {
        let bytes = u.raw;
        const at = bytes.indexOf('RIFF');
        if (at > 0) bytes = bytes.subarray(at, at + 8 + bytes.readUInt32LE(at + 4));
        const v = validateImageBytes(new Uint8Array(bytes));
        const latin = bytes.toString('latin1');
        const kind = u.path.includes('thumb') ? 'thumb' : 'display';
        const dims = kind === 'thumb' ? [270, 360] : [1080, 1440];
        check(v.ok && v.format === 'webp' && v.width === dims[0] && v.height === dims[1], `${kind}: ${JSON.stringify(v)} (upright ${dims.join('x')})`);
        check(!/Exif|EXIF|XMP |SECRETMAKE|GPS|http:\/\/ns\.adobe/.test(latin), `${kind}: no Exif/XMP/GPS/make bytes in the whole request body`);
      }
    }
    check(problems.length === 0, 'no page errors or CSP violations ' + problems.join(' | '));
    await ctx.close();
  }
  await b.close();
}
const src = readFileSync(L.FIXTURES + '/gps.jpg').toString('latin1');
check(src.includes('SECRETMAKE') && src.includes('Exif'), 'control: the source file does contain Exif and the camera make');
console.log('failures:', bad);
process.exitCode = bad ? 1 : 0;
srv.close();
