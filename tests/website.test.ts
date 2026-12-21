import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';

import { legalPage } from '../scripts/website-legal-page.mjs';
import { PRIVACY, TERMS } from '../src/features/legal/content.ts';
import { Palette } from '../src/constants/palette.ts';
import { SUPPORT_EMAIL } from '../src/constants/support.ts';

const read = (file: string) => readFileSync(`website/${file}`, 'utf8');

test('the public legal pages match the text shown in the app', () => {
  assert.equal(read('privacy.html'), legalPage(PRIVACY));
  assert.equal(read('terms.html'), legalPage(TERMS));
});

test('the website exposes no key, backend address, build service link or any email address but the support one', () => {
  for (const file of readdirSync('website').filter((f) => !f.endsWith('.png'))) {
    const text = read(file).replaceAll(SUPPORT_EMAIL, '');
    for (const pattern of [/sb_(publishable|secret)_/, /supabase\.(co|com)/, /eyJ[\w-]{20,}/, /expo\.(dev|io)/, /[\w.+-]+@[\w-]+\.\w{2,}/, /localhost:\d/]) {
      if (file === 'README.md' && pattern.source.includes('localhost')) continue;
      assert.doesNotMatch(text, pattern, `${file} matches ${pattern}`);
    }
  }
});

test('the only outside links are the versioned APK and the iPhone web app address', () => {
  const release = JSON.parse(read('release.json')) as { android: { version: string; build: number; url: string }; ios: { webAppUrl: string | null } };
  const { version, build, url } = release.android;
  assert.equal(url, `https://github.com/dinesh-pasupuleti/ourviyo/releases/download/android-v${version}-${build}/ourviyo-${version}-${build}.apk`);
  assert.ok(release.ios.webAppUrl === null || /^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)*\.expo\.app\/?$/.test(release.ios.webAppUrl));
  assert.doesNotMatch(read('app.js') + read('index.html'), /testflight/i);   // no native Apple release
  for (const file of ['index.html', 'privacy.html', 'terms.html', 'support.html', 'styles.css']) assert.doesNotMatch(read(file), /(src|href)="https?:|url\(\s*['"]?https?:/, file);
});

test('both download options are always on the page', () => {
  for (const id of ['android-button', 'ios-button']) assert.ok(read('index.html').includes(`id="${id}"`), id);
  assert.doesNotMatch(read('app.js'), /(android|ios)-button'\)\.hidden|\.remove\(\)/);
});

test('the page colors are the app palette', () => {
  const css = read('styles.css');
  for (const theme of [Palette.light, Palette.dark]) for (const key of ['text', 'background', 'primary', 'accent'] as const) assert.ok(css.includes(theme[key]), theme[key]);
});

test('the support page gives the address for help, reports and privacy requests', () => {
  const page = read('support.html');
  assert.ok(page.includes(`href="mailto:${SUPPORT_EMAIL}"`));
  for (const words of [/invitation/i, /report/i, /block/i, /delete your account/i, /privacy/i, /24 hours/]) assert.match(page, words);
});

test('the install guide has six labelled illustrations, both buttons, the in-app browser notice and no beta or development text', () => {
  const html = read('index.html');
  for (let i = 1; i <= 6; i++) {
    assert.ok(html.includes(`src="install-${i}.svg"`), `step ${i} image`);
    const svg = read(`install-${i}.svg`);
    assert.match(svg, /Illustration, not a real screenshot/);   // never passed off as a real screenshot
    assert.match(svg, /role="img" aria-label="[^"]{20,}"/);
  }
  assert.match(html, /Add to Home Screen/);
  assert.match(html, /Open as Web App/);
  assert.match(html, /No App Store needed/);
  assert.ok(html.includes('id="inapp"'));
  assert.doesNotMatch(html + read('app.js') + read('release.json'), /testflight|beta|ios-preview|development/i);
  for (const link of ['support.html', 'privacy.html', 'terms.html']) assert.ok(html.includes(`href="${link}"`), link);
  const release = JSON.parse(read('release.json')) as { ios: { webAppUrl: string } };
  assert.equal(release.ios.webAppUrl, 'https://ourviyo.expo.app');   // exclusively the production web app
});

test('the page shows no checksum, while release.json keeps it for integrity checks', () => {
  assert.doesNotMatch(read('index.html') + read('app.js') + read('styles.css'), /checksum|SHA-256|sha256/i);
  assert.match(read('release.json'), /"sha256": "[0-9a-f]{64}"/);
});

test('the page explains how Ourviyo works above the install buttons', () => {
  const html = read('index.html');
  assert.ok(html.indexOf('id="about-title"') > 0 && html.indexOf('id="about-title"') < html.indexOf('id="android-button"'));
  assert.match(html, /choose 1, 4 or 6 photos per person per day/);
});
