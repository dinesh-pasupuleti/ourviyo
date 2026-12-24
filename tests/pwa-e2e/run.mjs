// Builds the web app against a fake backend into .build/dist (never dist-pwa/), generates fixtures and runs the suites in turn.
//   npm run setup            once, in this directory
//   npm test                 all suites
//   npm test -- photo time   only the named suites
import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const work = join(here, '.build');
const ALL = ['system-webkit', 'browse', 'engage', 'environments', 'reveal', 'home', 'profile', 'loading', 'readme', 'flows', 'photo', 'explicit', 'push', 'shell', 'onboarding', 'access', 'capture', 'focus', 'session', 'time', 'upload', 'typing'];
const picked = process.argv.slice(2);
const unknown = picked.filter((name) => !ALL.includes(name));
if (unknown.length > 0) {
  console.error(`unknown suite: ${unknown.join(', ')}`);
  process.exit(2);
}
rmSync(work, { recursive: true, force: true });
mkdirSync(join(work, 'shots'), { recursive: true });
writeFileSync(join(work, 'fake-ref'), 'fakedevelopmentref00\n');
const run = (args, options = {}) => spawnSync(process.execPath, args, { stdio: 'inherit', ...options }).status === 0;
const env = {
  ...process.env,
  OURVIYO_PWA_OUT: join(work, 'dist'),
  OURVIYO_DEV_PROJECT_REF_FILE: join(work, 'fake-ref'),
  EXPO_PUBLIC_SUPABASE_URL: 'https://fakedevelopmentref00.supabase.co',
  EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_fake_key_for_local_tests_only',
  EXPO_PUBLIC_TURNSTILE_SITE_KEY: '1x00000000000000000000AA',
  EXPO_PUBLIC_VAPID_PUBLIC_KEY: 'BAdKIhMX1Rz3H0ae39H8YXpELDdBt-I9BtvPOQfxcjRg-Cu_tzNOJN_w0klSd8_Ta7opZLUn_IzKILYhJVgsjMM',
};
if (!run(['scripts/pwa/build.mjs'], { cwd: root, env })) process.exit(1);
if (!run([join(here, 'fixtures.mjs')])) process.exit(1);
const failed = [];
for (const name of picked.length > 0 ? picked : ALL.filter((n) => n !== 'readme')) {   // 'readme' only makes screenshots: run it by name
  console.log(`\n=== ${name}`);
  if (!run([join(here, `${name}.mjs`)], { cwd: here, timeout: 15 * 60e3 })) failed.push(name);
}
console.log(failed.length > 0 ? `\nFAILED: ${failed.join(', ')}` : '\nall suites passed');
process.exit(failed.length > 0 ? 1 : 0);
