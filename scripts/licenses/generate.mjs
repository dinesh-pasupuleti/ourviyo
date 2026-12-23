// Generates the third-party notices from what is actually distributed, not from the whole of node_modules:
//   - every package that Metro put into the Android bundle or the web bundle (read from the source maps of a real export),
//   - every native library the app links (expo-modules-autolinking, plus direct dependencies that ship android/ or ios/ code),
//   - the runtimes the web build copies next to the bundle (jSquash WebP, LiteRT WebAssembly) and the NSFW model.
// Output (deterministic, committed): src/features/legal/licenses.generated.json (the in-app page) and docs/THIRD_PARTY_NOTICES.txt
// (shipped with the web build as /THIRD_PARTY_NOTICES.txt). `--check` regenerates and fails if either differs from what is committed.
//
//   node scripts/licenses/generate.mjs [--check]
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const check = process.argv.includes('--check');
const fail = (m) => {
  console.error(`licenses: ${m}`);
  process.exit(1);
};
const JSON_OUT = join(root, 'src/features/legal/licenses.generated.json');
const TXT_OUT = join(root, 'docs/THIRD_PARTY_NOTICES.txt');

const tmp = mkdtempSync(join(tmpdir(), 'ourviyo-lic-'));
const env = {
  ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('EXPO_PUBLIC_'))),
  EXPO_NO_DOTENV: '1', EXPO_PUBLIC_SUPABASE_URL: 'https://example.invalid', EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'x', EXPO_PUBLIC_TURNSTILE_SITE_KEY: 'x', EXPO_PUBLIC_VAPID_PUBLIC_KEY: 'x',
};
const run = (args, extra = {}) => spawnSync('npx', ['expo', 'export', ...args], { cwd: root, env: { ...env, ...extra }, stdio: 'ignore' });
let names = new Set();
try {
  if (run(['--platform', 'android', '--source-maps', '--output-dir', join(tmp, 'android')]).status !== 0) fail('the Android export failed');
  if (run(['--platform', 'web', '--source-maps', '--output-dir', join(tmp, 'web')], { OURVIYO_WEB: '1', EXPO_NO_BUNDLE_SPLITTING: '1' }).status !== 0) fail('the web export failed');
  for (const dir of ['android', 'web']) {
    const maps = readdirSync(join(tmp, dir), { recursive: true }).filter((f) => String(f).endsWith('.map'));
    if (maps.length === 0) fail(`no source map for ${dir}`);
    for (const f of maps) {
      const map = JSON.parse(readFileSync(join(tmp, dir, String(f)), 'utf8'));
      // Metro writes an index map (sections) for some bundles and a plain map for others.
      const sources = map.sections ? map.sections.flatMap((x) => x.map?.sources ?? []) : map.sources ?? [];
      if (sources.length === 0) fail(`the source map for ${dir} lists no sources`);
      for (const src of sources) {
        const i = String(src).lastIndexOf('node_modules/');
        if (i < 0) continue;
        const parts = String(src).slice(i + 13).split('/');
        names.add(parts[0].startsWith('@') ? `${parts[0]}/${parts[1]}` : parts[0]);
      }
    }
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
const fromBundles = names.size;

const pkgJson = (name) => {
  const file = join(root, 'node_modules', name, 'package.json');
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
};
// Native libraries.
const auto = spawnSync('npx', ['expo-modules-autolinking', 'resolve', '--platform', 'android', '--json'], { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 });
if (auto.status !== 0) fail('autolinking failed');
for (const m of JSON.parse(auto.stdout.slice(auto.stdout.indexOf('{'))).modules ?? []) names.add(m.packageName);
const rootPkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
for (const dep of Object.keys(rootPkg.dependencies ?? {})) {
  if (existsSync(join(root, 'node_modules', dep, 'android')) || existsSync(join(root, 'node_modules', dep, 'ios'))) names.add(dep);
}
// What the web build copies next to the bundle (scripts/pwa/build.mjs), and the React Native runtime itself.
for (const n of ['@jsquash/webp', '@litertjs/core', 'react-native', 'react', 'react-dom']) names.add(n);

const LICENSE_FILES = /^(licen[sc]e|copying|notice)([-._].*)?$/i;
const read = (f) => readFileSync(f, 'utf8').replace(/\r\n/g, '\n').trim();
const MIT_BODY = `Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.`;
const entries = [];
const problems = [];
for (const name of [...names].sort()) {
  const j = pkgJson(name);
  if (!j) {
    continue; // an autolinked build tool that is not installed here is not distributed
  }
  const dir = join(root, 'node_modules', name);
  const files = readdirSync(dir).filter((f) => LICENSE_FILES.test(f)).sort();
  const lic = files.filter((f) => /^licen[sc]e/i.test(f) || /^copying/i.test(f));
  const parts = [...lic, ...files.filter((f) => /^notice/i.test(f))].map((f) => read(join(dir, f)));
  const declared = typeof j.license === 'string' ? j.license : j.license?.type ?? (Array.isArray(j.licenses) ? j.licenses.map((l) => l.type).join(' OR ') : 'UNKNOWN');
  const repo = typeof j.repository === 'string' ? j.repository : j.repository?.url ?? j.homepage ?? '';
  const url = String(repo).replace(/^git\+/, '').replace(/^git:\/\//, 'https://').replace(/\.git$/, '').replace(/^github:/, 'https://github.com/');
  let text = parts.join('\n\n');
  if (!text) {
    // The package ships no license file. Reuse the license of the project it is published from (same repository and license), or,
    // failing that, the standard text for the declared license with the author named in package.json. Never silently skip.
    const sibling = name.startsWith('@react-native/') ? 'react-native' : name.startsWith('expo-') || name === '@expo/ui' ? 'expo' : null;
    const author = typeof j.author === 'string' ? j.author.replace(/\s*<[^>]*>/, '') : j.author?.name ?? '';
    const siblingLic = sibling ? readdirSync(join(root, 'node_modules', sibling)).find((f) => /^licen[sc]e/i.test(f)) : null;
    if (siblingLic) {
      text = `${read(join(root, 'node_modules', sibling, siblingLic))}\n\n(This package ships no license file; the license above is that of the ${sibling} project it is published from, as declared: ${declared}.)`;
    } else if (declared === 'MIT' && author) {
      text = `MIT License\n\nCopyright (c) ${author}\n\n${MIT_BODY}\n\n(This package ships no license file; this is the standard MIT text with the author named in its package.json.)`;
    } else if (declared === 'Apache-2.0') {
      const donor = entries.find((e) => e.license === 'Apache-2.0' && e.text.includes('Apache License'));
      if (!donor) fail(`${name}: no Apache-2.0 text available`);
      text = `${donor.text.replace(/\n\n\(This package.*$/s, '')}\n\n(This package ships no license file; the standard Apache License 2.0 above applies, as declared in its package.json. Copyright holders: the authors of ${url || name}.)`;
    } else {
      fail(`${name}: no license file and no safe fallback (declared ${declared})`);
    }
    problems.push(`${name}: no license file in the package; used the fallback`);
  }
  entries.push({ name, version: j.version, license: declared, url: /^https:\/\//.test(url) ? url : '', text });
}
// The Hermes JavaScript engine ships inside React Native's native libraries (not as an npm package); it is MIT-licensed by Meta,
// the same text as React Native's own license.
const rn = entries.find((e) => e.name === 'react-native');
if (!rn) fail('react-native is missing');
entries.push({ name: 'Hermes JavaScript engine (bundled with React Native)', version: rn.version, license: 'MIT', url: 'https://github.com/facebook/hermes', text: rn.text });
// The NSFW model (not an npm package).
entries.push({
  name: 'nsfw_model (nsfw-screen.tflite)', version: '1.2.0', license: 'MIT', url: 'https://github.com/GantMan/nsfw_model',
  text: read(join(root, 'assets/models/LICENSE.txt')),
});
const own = entries.filter((e) => e.name === 'ourviyo');
if (own.length > 0) fail('the app itself must not be listed');
if (entries.length < 50) fail(`only ${entries.length} packages found; the bundle scan did not work`);

// Deduplicate texts: licenses are mostly identical.
const texts = [];
const index = new Map();
const packages = entries.sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version)).map((e) => {
  const h = createHash('sha256').update(e.text).digest('hex');
  if (!index.has(h)) {
    index.set(h, texts.length);
    texts.push(e.text);
  }
  return { name: e.name, version: e.version, license: e.license, url: e.url, text: index.get(h) };
});
// `lock` ties the notices to the dependency set they were generated for (tests and the release scripts compare it).
const lock = createHash('sha256').update(readFileSync(join(root, 'package-lock.json'))).update(readFileSync(join(root, 'assets/models/LICENSE.txt'))).digest('hex');
const json = JSON.stringify({ lock, packages, texts }) + '\n';
const lines = [
  'Ourviyo: third-party software notices',
  '',
  'Ourviyo includes the software below. Each component is used under its own license, reproduced in full. The list is generated from',
  'the packages actually built into the Android app and the iPhone web app, the native libraries they link, and the content-screening model.',
  '',
  ...packages.map((p) => `${p.name} ${p.version} (${p.license})${p.url ? ` ${p.url}` : ''}`),
  '',
];
const used = new Map();
packages.forEach((p) => used.set(p.text, [...(used.get(p.text) ?? []), `${p.name} ${p.version}`]));
for (const [t, who] of [...used].sort((a, b) => a[0] - b[0])) lines.push('='.repeat(100), `Applies to: ${who.join(', ')}`, '='.repeat(100), '', texts[t], '');
const txt = lines.join('\n');

if (check) {
  const same = existsSync(JSON_OUT) && existsSync(TXT_OUT) && readFileSync(JSON_OUT, 'utf8') === json && readFileSync(TXT_OUT, 'utf8') === txt;
  if (!same) fail('the committed notices are out of date; run: node scripts/licenses/generate.mjs');
  console.log(`licenses: up to date (${packages.length} components)`);
} else {
  writeFileSync(JSON_OUT, json);
  writeFileSync(TXT_OUT, txt);
  console.log(`licenses: ${packages.length} components (${fromBundles} from the bundles), ${texts.length} distinct texts, ${(json.length / 1024).toFixed(0)} KB`);
}
for (const p of problems) console.log(`  note: ${p}`);
