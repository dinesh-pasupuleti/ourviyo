import * as L from './lib.mjs';
import { readdirSync, readFileSync } from 'node:fs';
const srv = L.serve();
const dir = L.DIST + '/_expo/static/js/web/';
const file = readdirSync(dir).find((f) => f.startsWith('entry-'));
const src = readFileSync(dir + file, 'utf8');
const patched = src.replace("u=.6},", "u=0},");
if (patched === src) throw new Error('threshold not found in ' + file);
for (const [name, e] of [['webkit', L.webkit], ['chromium', L.chromium]]) {
  const b = await e.launch();
  const { page, ctx, backend } = await L.newApp(b, { signedIn: true });
  await ctx.route('**/_expo/static/js/web/' + file.replace(/[[\]]/g, '?'), (r) => r.fulfill({ status: 200, contentType: 'text/javascript', body: patched }));
  await page.goto(L.APP + '/');
  await page.getByText('Add a photo', { exact: true }).click();
  await L.wait(1200);
  const fc = page.waitForEvent('filechooser');
  await page.getByText('Choose from library', { exact: true }).click();
  await (await fc).setFiles(L.FIXTURES + '/gps.jpg');
  const ok = await page.getByText(/looks like it contains nudity or sexual content/).waitFor({ timeout: 60000 }).then(() => true, () => false);
  const clean = !backend.state.calls.some((x) => /begin_submission|storage\/v1/.test(x.path));
  console.log(name, ok && clean ? 'ok   explicit verdict refuses the photo, nothing uploaded' : 'FAIL ' + JSON.stringify({ ok, clean }));
  if (!(ok && clean)) process.exitCode = 1;
  await b.close();
}
srv.close();
