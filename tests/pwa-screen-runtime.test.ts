// Regression: the screening runtime was loaded by file name, which forces the relaxed-SIMD build. Safari cannot compile that
// build, so every photo on an iPhone was refused as unchecked.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('the runtime is loaded from a directory, so LiteRT can pick the build the browser supports', () => {
  const source = read('src/features/safety/screen-expo.web.ts');
  assert.match(source, /const BASE = '\/vendor\/litert\/';/);
  assert.match(source, /loadLiteRt\(BASE\)/);
  assert.doesNotMatch(source, /loadLiteRt\([^)]*\.js/);
});

test('the build ships both runtimes LiteRT can pick without threads or JSPI', () => {
  const build = read('scripts/pwa/build.mjs');
  for (const name of ['litert_wasm_internal', 'litert_wasm_compat_internal']) {
    for (const ext of ['.js', '.wasm']) assert.ok(build.includes(`'${name}${ext}'`), name + ext);
  }
});
