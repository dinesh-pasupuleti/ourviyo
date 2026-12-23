// Builds the iPhone web app (docs/PWA.md) into dist-pwa/: a static directory for any HTTPS host that serves it at the root.
//
//   EXPO_PUBLIC_SUPABASE_URL=... EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY=... EXPO_PUBLIC_TURNSTILE_SITE_KEY=... \
//   EXPO_PUBLIC_VAPID_PUBLIC_KEY=... node scripts/pwa/build.mjs
//   (or: node --env-file=<file> scripts/pwa/build.mjs). Only the four public values are read; none is printed.
//
// It builds only against ONE of two projects, and says which: by default the DEVELOPMENT project (the backend hostname must be
// <ref>.supabase.co for the project ref stored in the main checkout's supabase/.temp/project-ref; another file:
// OURVIYO_DEV_PROJECT_REF_FILE). With OURVIYO_PWA_TARGET=production it builds only against the PRODUCTION project (ref in
// ~/OurviyoBackups/.prod-ref; another file: OURVIYO_PROD_PROJECT_REF_FILE) into dist-pwa-production/, and refuses the development
// project. A ref is never printed.
// The output is made for Cloudflare Pages: _headers is applied, and SPA fallback is automatic because there is no top-level 404.html.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const production = process.env.OURVIYO_PWA_TARGET === 'production';
if (process.env.OURVIYO_PWA_TARGET !== undefined && !production && process.env.OURVIYO_PWA_TARGET !== 'development') {
  console.error('pwa build: OURVIYO_PWA_TARGET must be development or production');
  process.exit(1);
}
const deployable = join(root, production ? 'dist-pwa-production' : 'dist-pwa');
const out = process.env.OURVIYO_PWA_OUT ? resolve(process.env.OURVIYO_PWA_OUT) : deployable;
const fail = (message) => {
  console.error(`pwa build: ${message}`);
  process.exit(1);
};
if (out !== deployable && !out.startsWith(join(root, 'tests', 'pwa-e2e', '.build') + '/')) fail('OURVIYO_PWA_OUT must be inside tests/pwa-e2e/.build/');

const REQUIRED = ['EXPO_PUBLIC_SUPABASE_URL', 'EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY', 'EXPO_PUBLIC_TURNSTILE_SITE_KEY', 'EXPO_PUBLIC_VAPID_PUBLIC_KEY'];
const env = Object.fromEntries(REQUIRED.map((name) => [name, (process.env[name] ?? '').trim()]));
const missing = REQUIRED.filter((name) => !env[name]);
if (missing.length > 0) fail(`missing ${missing.join(', ')}`);

let supabase;
try {
  supabase = new URL(env.EXPO_PUBLIC_SUPABASE_URL);
} catch {
  fail('EXPO_PUBLIC_SUPABASE_URL is not a URL');
}
if (supabase.protocol !== 'https:' || supabase.username || supabase.password || !/^[a-z0-9.-]+$/i.test(supabase.hostname)) fail('EXPO_PUBLIC_SUPABASE_URL must be a plain https origin');
// The main checkout is `ourviyo`, next to this worktree (or this very directory once the branch is merged).
const refFile = process.env.OURVIYO_DEV_PROJECT_REF_FILE || join(root, '..', 'ourviyo', 'supabase', '.temp', 'project-ref');
let devRef = '';
try {
  devRef = readFileSync(refFile, 'utf8').trim();
} catch {
  fail('the development project ref file cannot be read, so the backend cannot be confirmed');
}
if (!/^[a-z0-9]{10,40}$/.test(devRef)) fail('the development project ref file does not hold a project ref');
if (production) {
  let prodRef = '';
  try {
    prodRef = readFileSync(process.env.OURVIYO_PROD_PROJECT_REF_FILE || join(homedir(), 'OurviyoBackups', '.prod-ref'), 'utf8').trim();
  } catch {
    fail('the production project ref file cannot be read, so the backend cannot be confirmed as the production project');
  }
  if (!/^[a-z0-9]{10,40}$/.test(prodRef)) fail('the production project ref file does not hold a project ref');
  if (prodRef === devRef) fail('the development and production refs are the same; refusing to build');
  if (supabase.hostname !== `${prodRef}.supabase.co` || supabase.port !== '') fail('EXPO_PUBLIC_SUPABASE_URL is not the production project; a production build is made only against production');
} else if (supabase.hostname !== `${devRef}.supabase.co` || supabase.port !== '') {
  fail('EXPO_PUBLIC_SUPABASE_URL is not the development project; the web app is only built against development');
}
const key = env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
const jwtRole = () => {
  try {
    return JSON.parse(Buffer.from(key.split('.')[1] ?? '', 'base64url').toString()).role;
  } catch {
    return null;
  }
};
if (key.startsWith('sb_secret_') || jwtRole() === 'service_role') fail('EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY holds a secret key');
if (!/^[0-9A-Za-z_-]{10,64}$/.test(env.EXPO_PUBLIC_TURNSTILE_SITE_KEY)) fail('EXPO_PUBLIC_TURNSTILE_SITE_KEY is malformed');
const vapid = Buffer.from(env.EXPO_PUBLIC_VAPID_PUBLIC_KEY, 'base64url');
if (!/^[A-Za-z0-9_-]+$/.test(env.EXPO_PUBLIC_VAPID_PUBLIC_KEY) || vapid.length !== 65 || vapid[0] !== 4) fail('EXPO_PUBLIC_VAPID_PUBLIC_KEY is not an uncompressed P-256 public key (base64url)');

// Nothing else from the environment may be compiled into a public bundle.
const childEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('EXPO_PUBLIC_')));
// A build checked against any other ref file (the tests' fake backend) must not land where deploy.mjs looks.
if (process.env.OURVIYO_DEV_PROJECT_REF_FILE && out === deployable) fail('a build with OURVIYO_DEV_PROJECT_REF_FILE needs its own OURVIYO_PWA_OUT');
rmSync(out, { recursive: true, force: true });
const result = spawnSync('npx', ['expo', 'export', '--platform', 'web', '--clear', '--output-dir', out], {
  cwd: root,
  stdio: 'inherit',
  // One bundle: a route chunk fetched on demand is gone after the next deployment (or unreachable offline), which leaves an
  // app that is already open on a blank screen.
  env: { ...childEnv, ...env, EXPO_NO_DOTENV: '1', OURVIYO_WEB: '1', EXPO_NO_BUNDLE_SPLITTING: '1' },
});
if (result.status !== 0) fail('expo export failed');
const bundles = readdirSync(join(out, '_expo', 'static', 'js', 'web')).filter((name) => name.endsWith('.js'));
if (bundles.length !== 1 || !bundles[0].startsWith('entry-')) fail(`expected one app bundle, found ${bundles.length}: route chunks must not be loaded on demand`);

const copy = (from, to) => {
  mkdirSync(dirname(join(out, to)), { recursive: true });
  cpSync(join(root, from), join(out, to));
};
for (const file of ['meta.js', 'codec/enc/webp_enc.js', 'codec/enc/webp_enc.wasm', 'codec/enc/webp_enc_simd.js', 'codec/enc/webp_enc_simd.wasm', 'LICENSE']) {
  copy(`node_modules/@jsquash/webp/${file}`, `vendor/webp/${file.split('/').pop()}`);
}
// Both runtimes: LiteRT loads the compat one where relaxed SIMD is missing (Safari, including every iPhone).
for (const file of ['litert_wasm_internal.js', 'litert_wasm_internal.wasm', 'litert_wasm_compat_internal.js', 'litert_wasm_compat_internal.wasm']) copy(`node_modules/@litertjs/core/wasm/${file}`, `vendor/litert/${file}`);
copy('assets/models/nsfw-screen.tflite', 'vendor/litert/nsfw-screen.tflite');
copy('assets/models/LICENSE.txt', 'vendor/litert/nsfw-screen.LICENSE.txt');
// Third-party notices for everything in this build (generated by scripts/licenses/generate.mjs; the same text is in the app).
copy('docs/THIRD_PARTY_NOTICES.txt', 'THIRD_PARTY_NOTICES.txt');
{
  // The notices must match the dependencies this build was made from.
  const lockHash = createHash('sha256').update(readFileSync(join(root, 'package-lock.json'))).update(readFileSync(join(root, 'assets/models/LICENSE.txt'))).digest('hex');
  if (JSON.parse(readFileSync(join(root, 'src/features/legal/licenses.generated.json'), 'utf8')).lock !== lockHash) fail('the third-party notices are out of date; run node scripts/licenses/generate.mjs and commit the result');
}
// Which commit this build came from. deploy.mjs refuses a build that is not of the commit being released, or of a dirty tree.
{
  const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  const head = git('rev-parse', 'HEAD');
  const dirty = git('status', '--porcelain');
  if (head.status !== 0 || dirty.status !== 0) fail('cannot read the git state');
  writeFileSync(join(out, 'build-info.json'), JSON.stringify({ commit: head.stdout.trim(), dirty: dirty.stdout.trim() !== '', target: production ? 'production' : 'development' }) + '\n');
}

const files = readdirSync(out, { recursive: true, withFileTypes: true })
  .filter((e) => e.isFile())
  .map((e) => relative(out, join(e.parentPath, e.name)))
  .sort();
const hash = createHash('sha256');
for (const file of files) hash.update(file).update('\0').update(readFileSync(join(out, file))).update('\0');
const version = hash.digest('hex').slice(0, 20);

const csp = [
  "default-src 'none'",
  "script-src 'self' 'wasm-unsafe-eval' https://challenges.cloudflare.com",
  "worker-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' blob: data:",
  "font-src 'self' data:",
  `connect-src 'self' blob: ${supabase.origin}`,
  'frame-src https://challenges.cloudflare.com',
  "manifest-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "object-src 'none'",
].join('; ');
const indexPath = join(out, 'index.html');
let html = readFileSync(indexPath, 'utf8');
const marker = '<!-- ourviyo:head -->';
if (!html.includes(marker)) fail('index.html has no head marker');
html = html.replace(marker, `<meta http-equiv="Content-Security-Policy" content="${csp}">\n  <meta name="ourviyo-build" content="${version}">`);
if (/<script(?![^>]*\bsrc=)[^>]*>/i.test(html)) fail('index.html contains an inline script, which the Content-Security-Policy would block');
// The app's scripts are not loaded by the page itself: public/start.js loads them, and only in a top-level window.
const appScripts = [];
html = html.replace(/<script\b[^>]*\bsrc="([^"]+)"[^>]*>\s*<\/script>\s*/gi, (_tag, src) => {
  appScripts.push(src);
  return '';
});
if (appScripts.length === 0 || !appScripts.every((src) => /^\/_expo\/[^"\s]+\.js$/.test(src))) fail('index.html does not reference the app scripts in the expected form');
if (!html.includes('</body>')) fail('index.html has no </body>');
html = html.replace('</body>', `<script src="/start.js" data-app="${appScripts.join(' ')}"></script>\n</body>`);
writeFileSync(indexPath, html);

// No 404.html and no _redirects, on purpose. Cloudflare Pages serves index.html for unknown paths only while there is no
// top-level 404.html, and it applies _redirects even where a file exists, so a catch-all rule would shadow the assets.
writeFileSync(join(out, '_headers'), [
  '/*',
  `  Content-Security-Policy: ${csp}; frame-ancestors 'none'`,
  '  X-Content-Type-Options: nosniff',
  '  Referrer-Policy: no-referrer',
  '  Strict-Transport-Security: max-age=31536000',
  // the camera is used only through a file input (the system camera), which this policy does not govern
  '  Permissions-Policy: camera=(), microphone=(), geolocation=()',
  '  Cross-Origin-Opener-Policy: same-origin',
  ...['/', '/index.html', '/version.json', '/sw.js'].flatMap((path) => [path, '  Cache-Control: no-cache']),
  '',
].join('\n'));
writeFileSync(join(out, 'version.json'), JSON.stringify({ v: version }) + '\n');   // the build id only: the target is not written into a public file
console.log(`pwa build: ${relative(root, out)}/ ready (build ${version})`);
