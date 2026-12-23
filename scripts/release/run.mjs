// Production releases with guards. Each step must succeed before the next starts; any failure aborts and leaves nothing deployable behind.
//
//   node scripts/release/run.mjs pwa       build the iPhone web app for production from HEAD, then deploy it
//   node scripts/release/run.mjs android   publish the Android OTA update from HEAD, then verify what is being served
//
// Both refuse to run unless the tree is clean and HEAD is the pushed origin/main commit. Neither prints a project ref or key.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const target = process.argv[2];
if (target !== 'pwa' && target !== 'android') {
  console.error('usage: node scripts/release/run.mjs pwa|android');
  process.exit(1);
}
const fail = (m) => {
  console.error(`release: ${m}`);
  process.exit(1);
};
const run = (cmd, args, opts = {}) => spawnSync(cmd, args, { cwd: root, encoding: 'utf8', maxBuffer: 256 << 20, ...opts });
const git = (...a) => run('git', a).stdout.trim();

if (run('git', ['fetch', '-q', 'origin', 'main']).status !== 0) fail('cannot fetch origin/main');
const head = git('rev-parse', 'HEAD');
if (head !== git('rev-parse', 'origin/main')) fail('HEAD is not the pushed origin/main commit');
if (git('status', '--porcelain') !== '') fail('the working tree has uncommitted changes');
const readRef = (file) => {
  try {
    const v = readFileSync(file, 'utf8').trim();
    if (/^[a-z0-9]{10,40}$/.test(v)) return v;
  } catch {}
  return fail('a project ref file cannot be read, so the backend cannot be confirmed');
};
const mainCheckout = existsSync(join(root, 'supabase/.temp/project-ref')) ? root : join(root, '..', 'ourviyo');
const devRef = readRef(join(mainCheckout, 'supabase/.temp/project-ref'));
const prodRef = readRef(join(homedir(), 'OurviyoBackups', '.prod-ref'));
if (devRef === prodRef) fail('the development and production refs are the same');
console.log(`release: ${target} from commit ${head.slice(0, 9)}, clean tree, pushed`);

if (target === 'pwa') {
  // The only value taken from a file is the PUBLIC web-push key; the rest comes from the EAS production environment.
  const vapidFile = process.env.OURVIYO_VAPID_FILE || join(homedir(), '.ourviyo-pwa-push-prod.txt');
  const line = existsSync(vapidFile) ? readFileSync(vapidFile, 'utf8').split('\n').find((l) => l.startsWith('EXPO_PUBLIC_VAPID_PUBLIC_KEY=')) : undefined;
  if (!line) fail('the production public VAPID key file is missing');
  const out = join(root, 'dist-pwa-production');
  rmSync(out, { recursive: true, force: true }); // never deploy output of an earlier run
  const env = { ...process.env, OURVIYO_PWA_TARGET: 'production', EXPO_PUBLIC_VAPID_PUBLIC_KEY: line.split('=').slice(1).join('=').trim() };
  const build = run('npx', ['--yes', 'eas-cli@latest', 'env:exec', 'production', 'node scripts/pwa/build.mjs', '--non-interactive'], { env, stdio: 'inherit', encoding: undefined });
  if (build.status !== 0) {
    rmSync(out, { recursive: true, force: true });
    fail('the production build failed; nothing was deployed');
  }
  const info = JSON.parse(readFileSync(join(out, 'build-info.json'), 'utf8'));
  if (info.commit !== head || info.dirty || info.target !== 'production') fail('the build is not of this commit');
  const deploy = run('node', ['scripts/pwa/deploy.mjs', '--production'], { stdio: 'inherit', encoding: undefined });
  if (deploy.status !== 0) fail('the deployment failed its checks');
  console.log('release: iPhone web app deployed and verified');
} else {
  const appJson = JSON.parse(readFileSync(join(root, 'app.json'), 'utf8')).expo;
  const projectId = appJson.extra?.eas?.projectId;
  const runtime = typeof appJson.runtimeVersion === 'string' ? appJson.runtimeVersion : appJson.runtimeVersion?.policy === 'appVersion' ? appJson.version : undefined;
  if (typeof projectId !== 'string' || typeof runtime !== 'string') fail('app.json has no EAS project id or a runtime version');
  // 1. Export the production bundle here, with the production environment and no local .env files, and check it BEFORE publishing.
  const outDir = join(tmpdir(), `ourviyo-ota-${process.pid}`);
  rmSync(outDir, { recursive: true, force: true });
  const exp = run('npx', ['--yes', 'eas-cli@latest', 'env:exec', 'production', `npx expo export --platform android --output-dir ${outDir}`, '--non-interactive'], { env: { ...process.env, EXPO_NO_DOTENV: '1' } });
  if (exp.status !== 0) fail('the production export failed; nothing was published');
  const jsDir = join(outDir, '_expo', 'static', 'js', 'android');
  const bundles = existsSync(jsDir) ? readdirSync(jsDir).filter((f) => f.endsWith('.hbc')) : [];
  if (bundles.length !== 1) fail('expected exactly one Android bundle');
  const bundle = readFileSync(join(jsDir, bundles[0]));
  const text = bundle.toString('latin1');
  if (!text.includes(`${prodRef}.supabase.co`)) fail('the bundle does not point at the production backend; nothing was published');
  if (text.includes(devRef)) fail('the bundle contains the development backend; nothing was published');
  const sha = createHash('sha256').update(bundle).digest('base64url');
  // 2. Publish exactly that export.
  const pub = run('npx', ['--yes', 'eas-cli@latest', 'update', '--skip-bundler', '--input-dir', outDir, '--channel', 'production', '--platform', 'android', '--environment', 'production', '--message', `Release ${head.slice(0, 9)}`, '--json', '--non-interactive']);
  rmSync(outDir, { recursive: true, force: true });
  if (pub.status !== 0) fail('eas update failed; nothing was published');
  let result;
  try {
    result = JSON.parse(pub.stdout.slice(pub.stdout.indexOf('[')));
  } catch {
    fail('cannot read the eas update result');
  }
  const android = result.find((u) => u.platform === 'android');
  if (!android || !android.id) fail('no Android update in the result');
  if (android.gitCommitHash && android.gitCommitHash !== head) fail(`the update records commit ${android.gitCommitHash.slice(0, 9)}, not ${head.slice(0, 9)}; roll it back with eas update:rollback`);
  // 3. What a phone on this channel is served now must be that update, with that bundle (the manifest carries the bundle's hash).
  const res = await fetch(`https://u.expo.dev/${projectId}`, {
    headers: { 'expo-runtime-version': runtime, 'expo-platform': 'android', 'expo-channel-name': 'production', 'expo-protocol-version': '1', accept: 'multipart/mixed, application/expo+json' },
  });
  const body = await res.text();
  if (!res.ok || !body.includes(android.id)) fail('the channel is not serving the published update; check it in the EAS dashboard');
  if (!new RegExp(`"launchAsset":\\{"hash":"${sha}"`).test(body)) fail('the served bundle is not the bundle that was verified');
console.log(`release: Android update ${android.id} is served on the production channel (commit ${head.slice(0, 9)}, production backend only, bundle hash matches the verified export)`);
}
