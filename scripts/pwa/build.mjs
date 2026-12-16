// Builds the iPhone web app (docs/PWA.md) into dist-pwa/: a static directory for any HTTPS host that serves it at the root.
//
//   EXPO_PUBLIC_SUPABASE_URL=... EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY=... EXPO_PUBLIC_TURNSTILE_SITE_KEY=... \
//   EXPO_PUBLIC_VAPID_PUBLIC_KEY=... node scripts/pwa/build.mjs
//   (or: node --env-file=<file> scripts/pwa/build.mjs). Only the four public values are read; none is printed.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const out = join(root, 'dist-pwa');
const fail = (message) => {
  console.error(`pwa build: ${message}`);
  process.exit(1);
};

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
rmSync(out, { recursive: true, force: true });
const result = spawnSync('npx', ['expo', 'export', '--platform', 'web', '--clear', '--output-dir', out], {
  cwd: root,
  stdio: 'inherit',
  env: { ...childEnv, ...env, EXPO_NO_DOTENV: '1', OURVIYO_WEB: '1' },
});
if (result.status !== 0) fail('expo export failed');

const copy = (from, to) => {
  mkdirSync(dirname(join(out, to)), { recursive: true });
  cpSync(join(root, from), join(out, to));
};
for (const file of ['meta.js', 'codec/enc/webp_enc.js', 'codec/enc/webp_enc.wasm', 'codec/enc/webp_enc_simd.js', 'codec/enc/webp_enc_simd.wasm', 'LICENSE']) {
  copy(`node_modules/@jsquash/webp/${file}`, `vendor/webp/${file.split('/').pop()}`);
}
for (const file of ['litert_wasm_internal.js', 'litert_wasm_internal.wasm']) copy(`node_modules/@litertjs/core/wasm/${file}`, `vendor/litert/${file}`);
copy('assets/models/nsfw-screen.tflite', 'vendor/litert/nsfw-screen.tflite');
copy('assets/models/LICENSE.txt', 'vendor/litert/nsfw-screen.LICENSE.txt');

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
writeFileSync(indexPath, html);

// SPA fallback for hosts that serve 404.html (GitHub Pages) and for hosts that read _redirects (Cloudflare Pages, Netlify).
writeFileSync(join(out, '404.html'), html);
writeFileSync(join(out, '_redirects'), '/*    /index.html   200\n');
writeFileSync(join(out, '.nojekyll'), '');
writeFileSync(join(out, '_headers'), [
  '/*',
  `  Content-Security-Policy: ${csp}; frame-ancestors 'none'`,
  '  X-Content-Type-Options: nosniff',
  '  Referrer-Policy: no-referrer',
  '/version.json',
  '  Cache-Control: no-store',
  '/sw.js',
  '  Cache-Control: no-cache',
  '',
].join('\n'));
writeFileSync(join(out, 'version.json'), JSON.stringify({ v: version }) + '\n');
console.log(`pwa build: dist-pwa/ ready (build ${version})`);
