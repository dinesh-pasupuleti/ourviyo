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
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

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

// The build must be of the commit being released: a clean tree, HEAD equal to origin/main, and a build made from exactly that commit.
// A build left over from an earlier commit (or from a failed build) is refused.
const git = (...args) => spawnSync('git', args, { encoding: 'utf8' });
if (production) {
  let info;
  try {
    info = JSON.parse(readFileSync(`${BUILD}/build-info.json`, 'utf8'));
  } catch {
    fail(`${BUILD}/build-info.json is missing; the build is not from this version of the build script`);
  }
  if (info.target !== 'production') fail('the build was not made for production');
  if (info.dirty) fail('the build was made from a tree with uncommitted changes');
  if (git('fetch', '-q', 'origin', 'main').status !== 0) fail('cannot fetch origin/main to confirm the release commit');
  const head = git('rev-parse', 'HEAD').stdout.trim();
  if (head !== git('rev-parse', 'origin/main').stdout.trim()) fail('HEAD is not the pushed origin/main commit; push (or sync) first');
  if (git('status', '--porcelain').stdout.trim() !== '') fail('the working tree has uncommitted changes');
  if (info.commit !== head) fail(`the build is of commit ${String(info.commit).slice(0, 9)}, not the release commit ${head.slice(0, 9)}; rebuild`);
  if (JSON.parse(readFileSync(`${BUILD}/version.json`, 'utf8')).v?.length !== 20) fail('version.json is malformed');
  console.log(`deploy: build is of commit ${head.slice(0, 9)}, production target, clean tree`);
}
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
if (production && problems.length === 0) {
  // The live files must be byte-for-byte the files of this build.
  const liveInfo = await fetch(`${ORIGIN}/build-info.json`, { cache: 'no-store' }).then((r) => (r.ok ? r.text() : null)).catch(() => null);
  if (liveInfo !== readFileSync(`${BUILD}/build-info.json`, 'utf8')) problems.push('build-info.json on the live site is not this build');
  const bundleDir = `${BUILD}/_expo/static/js/web`;
  for (const name of readdirSync(bundleDir).filter((n) => n.endsWith('.js'))) {
    const live = await fetch(`${ORIGIN}/_expo/static/js/web/${name}`, { cache: 'no-store' }).then((r) => (r.ok ? r.arrayBuffer() : null)).catch(() => null);
    const sha = (b) => createHash('sha256').update(b).digest('hex');
    if (!live || sha(Buffer.from(live)) !== sha(readFileSync(`${bundleDir}/${name}`))) problems.push(`live bundle ${name} differs from the build`);
  }
}
if (problems.length > 0) fail(`live checks failed:\n  ${problems.join('\n  ')}`);
console.log(`deploy: ${ORIGIN} is serving this build, with security headers and deep links`);
