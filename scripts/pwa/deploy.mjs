// Deploys a build made by build.mjs to the free EAS Hosting, then checks the live site.
//
//   node scripts/pwa/deploy.mjs                # dist-pwa/ (development backend only) to the preview alias
//   node scripts/pwa/deploy.mjs --production   # dist-pwa-production/ (production backend only) to the production deployment
//
// Each mode refuses a build made for the other backend: the development preview is never published as the production app.
//
// EAS Hosting ignores a `_headers` file. It applies the headers of an expo-server routes manifest instead, so the static build is
// laid out as a minimal server export: files under client/, index.html under server/ behind one catch-all HTML route (which is
// also the SPA fallback).
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';

const production = process.argv.includes('--production');
if (process.argv.slice(2).some((a) => a !== '--production')) {
  console.error('deploy: the only option is --production');
  process.exit(1);
}
const ALIAS = 'ios-preview';
const ORIGIN = production ? 'https://ourviyo.expo.app' : `https://ourviyo--${ALIAS}.expo.app`;
const BUILD = production ? 'dist-pwa-production' : 'dist-pwa';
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

if (!existsSync(`${BUILD}/index.html`) || !existsSync(`${BUILD}/version.json`)) fail(`${BUILD}/ is missing; run scripts/pwa/build.mjs first`);
const readRef = (file, what) => {
  try {
    const ref = readFileSync(file, 'utf8').trim();
    if (/^[a-z0-9]{10,40}$/.test(ref)) return ref;
  } catch {}
  return fail(`the ${what} project ref cannot be read, so the build cannot be confirmed`);
};
const devRef = readRef('../ourviyo/supabase/.temp/project-ref', 'development');
const prodRef = production ? readRef(`${homedir()}/OurviyoBackups/.prod-ref`, 'production') : '';
if (production && prodRef === devRef) fail('the development and production refs are the same');
const index = readFileSync(`${BUILD}/index.html`, 'utf8');
const wanted = production ? prodRef : devRef;
const other = production ? devRef : prodRef;
if (!index.includes(`https://${wanted}.supabase.co`) || (other !== '' && index.includes(other))) fail(`${BUILD}/ was not built against the ${production ? 'production' : 'development'} project only; run scripts/pwa/build.mjs${production ? ' with OURVIYO_PWA_TARGET=production' : ''}`);
if (existsSync('dist')) fail('dist/ already exists; remove or rename it first');

mkdirSync('dist/server/_expo', { recursive: true });
cpSync(BUILD, 'dist/client', { recursive: true });
renameSync('dist/client/index.html', 'dist/server/index.html');
rmSync('dist/client/_headers', { force: true });
writeFileSync('dist/server/_expo/routes.json', JSON.stringify({
  htmlRoutes: [{ file: './index.js', page: '/index', namedRegex: '^(?:/.*)?$', routeKeys: {} }],
  apiRoutes: [], notFoundRoutes: [], redirects: [], rewrites: [], headers: HEADERS,
}, null, 2));

const result = spawnSync('npx', ['--yes', 'eas-cli@latest', 'deploy', '--export-dir', 'dist', ...(production ? ['--prod'] : ['--alias', ALIAS]), '--non-interactive'], { stdio: 'inherit' });
rmSync('dist', { recursive: true, force: true });
if (result.status !== 0) fail('eas deploy failed');

const expected = JSON.parse(readFileSync(`${BUILD}/version.json`, 'utf8'));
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
