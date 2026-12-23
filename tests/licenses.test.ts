import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

import { filterLicenses, parseLicenses, reflow } from '../src/features/legal/licenses.ts';

const data: unknown = JSON.parse(readFileSync(new URL('../src/features/legal/licenses.generated.json', import.meta.url), 'utf8'));
const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url));

test('the generated notices parse, and every component has a license and a text', () => {
  const entries = parseLicenses(data);
  assert.ok(entries.length >= 90);
  for (const e of entries) {
    assert.ok(e.name && e.version && e.license, e.name);
    assert.ok(e.text.length > 40, `${e.name} has no license text`);
  }
});

test('the notices cover the runtime, the native libraries, the web runtimes and the NSFW model', () => {
  const names = new Set(parseLicenses(data).map((e) => e.name));
  for (const n of ['react-native', 'react-native-web', 'expo', '@supabase/supabase-js', 'react-native-reanimated', 'react-native-fast-tflite', '@jsquash/webp', '@litertjs/core', 'expo-image', 'react-native-screens', 'jpeg-js']) {
    assert.ok(names.has(n), `${n} is missing`);
  }
  assert.ok([...names].some((n) => n.startsWith('nsfw_model')));
  assert.ok([...names].some((n) => n.startsWith('Hermes')));
});

test('the notices are the ones for the current dependency set (run scripts/licenses/generate.mjs after changing dependencies)', () => {
  const lock = createHash('sha256').update(read('package-lock.json')).update(read('assets/models/LICENSE.txt')).digest('hex');
  assert.equal((data as { lock: string }).lock, lock);
});

test('every direct dependency that is bundled or native is listed', () => {
  const pkg = JSON.parse(read('package.json').toString()) as { dependencies: Record<string, string> };
  const names = new Set(parseLicenses(data).map((e) => e.name));
  const missing = Object.keys(pkg.dependencies).filter((d) => !names.has(d));
  // A direct dependency that is neither bundled nor native (none today) would be listed here; keep this list empty.
  assert.deepEqual(missing, []);
});

test('the plain-text notices shipped with the web build list every component', () => {
  const txt = read('docs/THIRD_PARTY_NOTICES.txt').toString();
  for (const e of parseLicenses(data)) assert.ok(txt.includes(`${e.name} ${e.version} (`), e.name);
  assert.ok(txt.includes('Permission is hereby granted'));
});

test('malformed data is rejected rather than shown as an empty page', () => {
  assert.throws(() => parseLicenses(null));
  assert.throws(() => parseLicenses({ packages: [], texts: [] }));
  assert.throws(() => parseLicenses({ packages: [{ name: 'a', version: '1', license: 'MIT', url: '', text: 3 }], texts: ['x'] }));
});

test('no template image is left unreferenced, and every referenced icon exists', () => {
  const app = JSON.parse(read('app.json').toString()) as unknown;
  const paths = JSON.stringify(app).match(/\.\/assets\/[^"]+/g) ?? [];
  assert.ok(paths.length >= 5);
  for (const p of paths) assert.ok(existsSync(new URL(`../${p}`, import.meta.url)), p);
  for (const gone of ['expo-logo', 'react-logo', 'expo-badge', 'tutorial-web', 'logo-glow']) assert.ok(!existsSync(new URL(`../assets/images/${gone}.png`, import.meta.url)));
});

test('display reflow joins hard-wrapped paragraphs but leaves indented licenses untouched', () => {
  assert.equal(reflow('one\ntwo\n\nthree\nfour'), 'one two\n\nthree four');
  const apache = '   Apache License\n   Version 2.0\nline';
  assert.equal(reflow(apache), apache);
});

test('search matches name or license, case-insensitively', () => {
  const entries = parseLicenses(data);
  assert.ok(filterLicenses(entries, 'REACT-NATIVE').some((e) => e.name === 'react-native'));
  assert.ok(filterLicenses(entries, 'apache').every((e) => /apache/i.test(e.name + e.license)));
  assert.equal(filterLicenses(entries, '').length, entries.length);
  assert.equal(filterLicenses(entries, 'zzzz-nothing').length, 0);
});

test('the Android licenses plugin is registered and its files exist', () => {
  const app = JSON.parse(read('app.json').toString()) as { expo: { plugins: unknown[] } };
  assert.ok(app.expo.plugins.includes('./plugins/android-licenses'));
  for (const f of ['index.js', 'licenses.gradle', 'apache-2.0.txt', 'rules.json']) assert.ok(existsSync(new URL(`../plugins/android-licenses/${f}`, import.meta.url)), f);
  assert.ok(read('plugins/android-licenses/apache-2.0.txt').toString().includes('Apache License'));
});

test('every vendored upstream license text is registered and non-empty', () => {
  const src = JSON.parse(read('scripts/licenses/upstream/SOURCES.json').toString()) as { files: Record<string, { url: string; packages: string[] }> };
  for (const [file, f] of Object.entries(src.files)) {
    assert.ok(read(`scripts/licenses/upstream/${file}`).length > 500, file);
    assert.ok(f.url.startsWith('https://github.com/') && f.packages.length > 0, file);
  }
});
