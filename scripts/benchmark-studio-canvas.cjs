// Compare the real React canvas against the same local originals and generated
// thumbnails. Run with an installed base checkout as argument for the control.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright-core');
const root = path.resolve(process.argv[2] || path.join(__dirname, '..'));
const web = path.join(root, 'apps/web');
const fromWeb = require('node:module').createRequire(path.join(web, 'package.json'));
const sharp = fromWeb('sharp');
const { require: ts } = fromWeb('tsx/cjs/api');
const { renderImagePreview, IMAGE_PREVIEW_WIDTH } = ts(path.join(web, 'src/lib/image-preview.ts'), __filename);
const packages = path.join(root, 'node_modules/.pnpm');
const esbuild = require(path.join(packages, fs.readdirSync(packages).find(n => n.startsWith('esbuild@0.28.')), 'node_modules/esbuild'));
const raw = id => '/api/workspaces/local/assets/a' + id + '/raw';
const scene = count => ({
  items: Array.from({length: count}, (_, i) => ({id: 'shape:a' + i, kind: 'image', rotation: 0, opacity: 1,
    x: i < 8 ? 80 + i % 4 * 275 : 4200, y: 120 + Math.floor(i / 4) * 250, w: 240, h: 160, imageNumber: i + 1, url: raw(i)})),
  camera: {x: 0, y: 0, zoom: 1}, pageId: 'page:p', source: {}, warnings: []
});
const bundle = esbuild.buildSync({
  stdin: {resolveDir: web, loader: 'tsx', contents: [
    'import { createRoot } from "react-dom/client";',
    'import { OwnedCanvas } from "./src/components/owned-canvas/OwnedCanvas";',
    'window.loaded = []; window.errors = [];',
    'document.addEventListener("load", e => { if (e.target.localName === "image") window.loaded.push([e.target.getAttribute("href"),performance.now()]); },true);',
    'const app = createRoot(document.getElementById("app"));',
    'window.show = (doc) => { window.doc = doc; app.render(<OwnedCanvas document={doc} onChange={next => window.doc = next} />); };',
  ].join('\n')},
  bundle: true, write: false, outfile: 'app.js', platform: 'browser', format: 'iife', jsx: 'automatic',
  tsconfig: path.join(web, 'tsconfig.json'), define: {'process.env.NODE_ENV': '"production"'},
});
const output = suffix => bundle.outputFiles.find(f => f.path.endsWith(suffix)).contents;
const html = '<!doctype html><style>body{margin:0}#app{width:1280px;height:800px}</style>' +
  '<link rel="stylesheet" href="/app.css"><div id="app"></div><script src="/app.js"></script>';

(async () => {
  // Synthetic texture with soft gradients and fine detail, generated once per run.
  const pixels = Buffer.alloc(1536 * 1024 * 3);
  for (let i = 0; i < pixels.length; i += 3) {
    const x = i / 3 % 1536, y = Math.floor(i / 4608);
    pixels[i] = x / 6; pixels[i + 1] = y / 4; pixels[i + 2] = 128 + Math.cos(x * y / 6500) * 100;
  }
  const png = await sharp(pixels, {raw: {width: 1536, height: 1024, channels: 3}}).png().toBuffer();
  const webp = await renderImagePreview(png, IMAGE_PREVIEW_WIDTH);
  const errors = [];
  let requests, peak, running, pending;
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost'), name = url.pathname;
    if (name === '/') { res.setHeader('Content-Type', 'text/html'); return res.end(html); }
    if (name === '/app.js') { res.setHeader('Content-Type','application/javascript'); return res.end(output('app.js')); }
    if (name === '/app.css') { res.setHeader('Content-Type','text/css'); return res.end(output('app.css')); }
    if (!name.startsWith('/api/')) { res.statusCode = 404; return res.end(); }
    const small = url.search === '?w=320';
    const unavailable = pending && small, body = unavailable ? Buffer.from('{}') : small ? webp : png;
    requests.push({url: req.url, bytes: body.length});
    peak = Math.max(peak, ++running);
    setTimeout(() => {
      running--;
      res.writeHead(unavailable ? 202 : 200, {'Content-Type': unavailable ? 'application/json' : small ? 'image/webp' : 'image/png', 'Cache-Control': 'private, no-store'});
      res.end(body);
    }, 120 + Math.round(body.length / 1024));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({headless: true, executablePath: process.env.NOVART_CHROMIUM_EXECUTABLE});
  try {
    const origin = 'http://127.0.0.1:' + server.address().port;
    const optimized = fs.existsSync(path.join(web, 'src/components/owned-canvas/OwnedImagePreview.tsx'));
    for (const mode of ['initial', 'initial', 'initial', ...(optimized ? ['pending', 'zoom', 'queue'] : [])]) {
      requests = []; peak = running = 0; pending = mode === 'pending';
      const p = await browser.newPage({viewport:{width:1280,height:800}});
      p.on('pageerror', e => errors.push(e.message));
      p.on('request', r => { if (!r.url().startsWith(origin)) errors.push('external request'); });
      await p.goto(origin);
      const doc = scene(mode === 'queue' ? 9 : mode === 'initial' ? 3 : 1);
      if (mode === 'zoom') doc.items[0].w = 810;
      if (mode === 'queue') await p.evaluate(() => Object.defineProperty(document, 'hidden', {configurable:true, value:true}) && true);
      await p.evaluate(data => { window.start = performance.now(); window.show(data); }, doc);
      if (mode === 'queue') {
        await p.locator('[data-owned-id="shape:a0"]').first().waitFor();
        await p.waitForTimeout(180);
        assert.equal(requests.length, 0, 'Inactive canvas requested images');
        await p.evaluate(() => {
          delete document.hidden;
          window.start = performance.now();
          document.dispatchEvent(new Event('visibilitychange'));
        });
      }
      const visible = Math.min(doc.items.length, 8);
      await p.waitForFunction(n => window.loaded.length >= n, visible, {timeout: 8000});
      const ms = await p.evaluate(() => Math.round(window.loaded.at(-1)[1] - window.start));
      const urls = requests.map(r => r.url);
      console.log(JSON.stringify({mode, ms, bytes: requests.reduce((n, r) => n + r.bytes, 0), requests: requests.length, peak}));
      if (mode === 'initial') {
        assert.deepEqual(urls.sort(), doc.items.map(i => i.url + (optimized ? '?w=320' : '')).sort());
        await p.locator('[data-owned-id="shape:a0"]').first().click();
        await p.waitForFunction(url => window.loaded.some(([src]) => src === url), raw(0), {timeout:5000});
        assert.deepEqual(await p.evaluate(() => window.doc.items.map(i => i.url)), doc.items.map(i => i.url));
      } else if (mode === 'pending') {
        assert.deepEqual(urls, [raw(0) + '?w=320', raw(0)]);
        assert.equal(await p.locator('[data-image-error]').count(), 0);
      } else if (mode === 'zoom') assert.deepEqual(urls, [raw(0)]);
      else { assert.equal(urls.length, 8); assert.ok(peak <= 4); assert.ok(urls.every(url => !url.includes('/a8/'))); }
      await p.close();
    }
    assert.deepEqual(errors, []);
  } finally { await browser.close(); server.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
