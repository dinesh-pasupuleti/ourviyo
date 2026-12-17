// Deploys dist-pwa/ (made by build.mjs, development backend only) to the free EAS Hosting preview alias, then checks the live site.
//
//   node scripts/pwa/deploy.mjs
//
// EAS Hosting ignores a `_headers` file. It applies the headers of an expo-server routes manifest instead, so the static build is
// laid out as a minimal server export: files under client/, index.html under server/ behind one catch-all HTML route (which is
// also the SPA fallback).
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';

const ALIAS = 'ios-preview';
const ORIGIN = `https://ourviyo--${ALIAS}.expo.app`;
const HEADERS = {
  'Content-Security-Policy': "frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Cache-Control': 'no-cache',
  'X-Robots-Tag': 'noindex, nofollow',
};

const fail = (message) => {
  console.error(`deploy: ${message}`);
  process.exit(1);
};

if (!existsSync('dist-pwa/index.html') || !existsSync('dist-pwa/version.json')) fail('dist-pwa/ is missing; run scripts/pwa/build.mjs first');
let devRef = '';
try {
  devRef = readFileSync('../ourviyo/supabase/.temp/project-ref', 'utf8').trim();
} catch {
  fail('the development project ref file cannot be read, so the build cannot be confirmed as a development build');
}
const index = readFileSync('dist-pwa/index.html', 'utf8');
if (!/^[a-z0-9]{10,40}$/.test(devRef) || !index.includes(`https://${devRef}.supabase.co`)) fail('dist-pwa/ was not built against the development project; run scripts/pwa/build.mjs with the development values');
if (existsSync('dist')) fail('dist/ already exists; remove or rename it first');

mkdirSync('dist/server/_expo', { recursive: true });
cpSync('dist-pwa', 'dist/client', { recursive: true });
renameSync('dist/client/index.html', 'dist/server/index.html');
rmSync('dist/client/_headers', { force: true });
writeFileSync('dist/server/_expo/routes.json', JSON.stringify({
  htmlRoutes: [{ file: './index.js', page: '/index', namedRegex: '^(?:/.*)?$', routeKeys: {} }],
  apiRoutes: [], notFoundRoutes: [], redirects: [], rewrites: [], headers: HEADERS,
}, null, 2));

const result = spawnSync('npx', ['--yes', 'eas-cli@latest', 'deploy', '--export-dir', 'dist', '--alias', ALIAS, '--non-interactive'], { stdio: 'inherit' });
rmSync('dist', { recursive: true, force: true });
if (result.status !== 0) fail('eas deploy failed');

const expected = JSON.parse(readFileSync('dist-pwa/version.json', 'utf8'));
let problems = [];
// The alias can take several minutes to switch to a new deployment.
for (let attempt = 0; attempt < 96; attempt++) {
  await new Promise((resolve) => setTimeout(resolve, 5000));
  problems = [];
  const live = await fetch(`${ORIGIN}/version.json`, { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  if (JSON.stringify(live) !== JSON.stringify(expected)) problems.push('version.json is not this build yet');
  for (const path of ['/', '/settings']) {
    const response = await fetch(ORIGIN + path, { cache: 'no-store' });
    if (!response.ok || !(await response.text()).includes('id="root"')) problems.push(`${path} does not serve the app`);
    for (const [name, value] of Object.entries(HEADERS)) {
      if (name !== 'Cache-Control' && response.headers.get(name) !== value) problems.push(`${path} is missing ${name}`);
    }
  }
  if (problems.length === 0) break;
}
if (problems.length > 0) fail(`live checks failed:\n  ${problems.join('\n  ')}`);
console.log(`deploy: ${ORIGIN} is serving this build, with security headers and deep links`);
