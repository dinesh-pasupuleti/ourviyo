// Full photo flow in the macOS system WebKit (Safari's engine). Playwright's WebKit is a newer build with different WebAssembly
// features (it has relaxed SIMD, Safari does not), so it cannot stand in for Safari here. macOS only; skipped elsewhere.
import { spawn, spawnSync } from 'node:child_process';
import http from 'node:http';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as L from './lib.mjs';

if (process.platform !== 'darwin' || spawnSync('swiftc', ['--version']).status !== 0) {
  console.log('  note skipped: needs macOS with the Swift compiler');
  process.exit(0);
}
const binary = `${L.WORK}/system-webkit`;
const compiled = spawnSync('swiftc', ['-O', '-o', binary, fileURLToPath(new URL('./system-webkit.swift', import.meta.url))], { stdio: ['ignore', 'ignore', 'inherit'] });
if (compiled.status !== 0) process.exit(1);

const backend = L.makeBackend();
const types = { html: 'text/html', js: 'text/javascript', wasm: 'application/wasm', json: 'application/json', webp: 'image/webp', png: 'image/png', css: 'text/css' };
const csp = readFileSync(`${L.DIST}/_headers`, 'utf8').match(/Content-Security-Policy: (.*)/)[1];
const server = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c)).on('end', async () => {
    const url = new URL(req.url, L.APP);
    const body = Buffer.concat(chunks);
    if (url.pathname === '/__stats') return res.end(JSON.stringify({ uploads: backend.state.uploads.length }));
    if (url.pathname === '/__photo') return res.writeHead(200, { 'content-type': 'image/jpeg' }).end(readFileSync(`${L.FIXTURES}/gps.jpg`));
    if (url.pathname.startsWith('/__backend/')) {
      const target = L.BACKEND + req.url.slice('/__backend'.length);
      return backend.handle({
        request: () => ({ method: () => req.method, url: () => target, headers: () => req.headers, postDataBuffer: () => body, postDataJSON: () => JSON.parse(body.toString()) }),
        fulfill: ({ status, headers = {}, contentType, body: out }) => res.writeHead(status, { ...headers, ...(contentType ? { 'content-type': contentType } : {}) }).end(out),
      });
    }
    let file = L.DIST + decodeURIComponent(url.pathname);
    if (!existsSync(file) || statSync(file).isDirectory()) file = `${L.DIST}/index.html`;
    res.writeHead(200, { 'content-type': types[file.split('.').pop()] ?? 'application/octet-stream', 'content-security-policy': csp, 'cache-control': 'no-store' });
    res.end(readFileSync(file));
  });
}).listen(L.PORT);

const init = `${L.WORK}/system-webkit-init.js`;
writeFileSync(init, `
  Object.defineProperty(Navigator.prototype, 'standalone', { get: () => true, configurable: true });
  // the window is off screen; the app does not send from a hidden page
  Object.defineProperty(Document.prototype, 'visibilityState', { get: () => 'visible', configurable: true });
  Object.defineProperty(Document.prototype, 'hidden', { get: () => false, configurable: true });
  if (!localStorage.getItem('ourviyo-auth')) localStorage.setItem('ourviyo-auth', ${JSON.stringify(JSON.stringify(L.session()))});
  const realFetch = window.fetch.bind(window);
  window.fetch = async (input, options) => {
    const request = new Request(input, options);
    if (!request.url.startsWith(${JSON.stringify(L.BACKEND + '/')})) return realFetch(input, options);
    const hasBody = !['GET', 'HEAD'].includes(request.method);
    return realFetch('/__backend/' + request.url.slice(${L.BACKEND.length + 1}), { method: request.method, headers: request.headers, body: hasBody ? await request.arrayBuffer() : undefined });
  };
  HTMLInputElement.prototype.click = new Proxy(HTMLInputElement.prototype.click, {
    apply(click, input, args) {
      if (input.type !== 'file') return Reflect.apply(click, input, args);
      realFetch('/__photo').then((r) => r.blob()).then((blob) => {
        const files = new DataTransfer();
        files.items.add(new File([blob], 'IMG_0001.jpg', { type: 'image/jpeg', lastModified: Date.now() }));
        input.files = files.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
      });
    },
  });
`);

const child = spawn(binary, [L.APP, init], { stdio: 'inherit' });
child.on('exit', (code) => {
  server.close();
  process.exit(code ?? 1);
});
