#!/usr/bin/env node
// Refuses a store release while something a public app must have is missing.  node --experimental-strip-types scripts/setup/release-check.mjs
import { existsSync, readFileSync } from 'node:fs';

import { SUPPORT_EMAIL } from '../../src/constants/support.ts';

const json = (file) => JSON.parse(readFileSync(file, 'utf8'));
const app = json('app.json').expo;
const problems = [];
if (!/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(SUPPORT_EMAIL)) problems.push('src/constants/support.ts has no support email address.');
if (app.version !== json('package.json').version) problems.push('app.json and package.json disagree on the version.');
if (!existsSync('assets/models/nsfw-screen.tflite')) problems.push('The photo screening model is missing.');
if (json('eas.json').build.production.environment !== 'production') problems.push('The production build does not use the production environment.');
if (!existsSync('website/support.html')) problems.push('website/support.html (the App Store support page) does not exist.');

if (problems.length) {
  console.error(`NOT READY:\n- ${problems.join('\n- ')}`);
  process.exit(1);
}
console.log('Release check passed.');
