// Run after scripts/export-novart-studio.py. Local Chromium and deterministic
// fixture APIs only. No customer data, image provider or production access.
'use strict';
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');
const { require: ts } = require("node:module").createRequire(require("node:path").resolve(__dirname, "../apps/web/package.json"))("tsx/cjs/api");
const root = path.resolve(process.argv[2] || path.join(__dirname, '..'));
const output = path.join(root, '.novart-build/studio');
const manifest = JSON.parse(fs.readFileSync(path.join(output, 'manifest.json'), 'utf8'));
const assets = ts(path.join(root, 'apps/web/src/lib/studio-assets.ts'), __filename);
const delay = Number(process.env.DF_DELAY_MS || 120);
const count = Number(process.env.DF_PROJECTS || 80);
const actor = {id: 'test-user', name: '交互回归'};
const workspace = {id: 'test-ws', name: '工作台', role: 'OWNER'};
const context = {workspaceId: workspace.id, workspaces: [workspace], user: actor};
const projects = Array.from({length: count}, (_, i) => ({
  projectId: 'p' + i, projectName: '项目 ' + i, updatedAt: 1760000000000 - i * 1000,
  hasCanvas: true, archiveRevision: 0, archivedAt: null
}));
const bytes = key => fs.readFileSync(path.join(output, manifest.files[key].file));
const html = assets.studioHtml(bytes('/studio.html').toString(), context,
  manifest.files['/novart-product-bootstrap.js'].sha256);
const fixture = {
  '/studio/state': {revision: 0, profile: {nickname: actor.name, density: 'comfortable', motion: 'reduce'},
    brand: {name: workspace.name, colors: ['#7C5CFF','#202028','#F6F4FC'], font: 'sans', notes: ''}, favorites: []},
  '/studio/project-library': {projects}, '/workflow/assets': {assets: []},
  '/api/workbench/session': {...context, activeWorkspaceId: workspace.id},
  '/api/workspaces': [workspace]
};
let hits = [], errors = [];
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1'), key = url.pathname;
  hits.push(key);
  if (req.method !== 'GET') errors.push(req.method + ' ' + key);
  const asset = manifest.files[key];
  let body, type, policy = 'no-store';
  if (key === '/studio') { body = html; type = 'text/html; charset=utf-8'; }
  else if (asset && !asset.mime.includes('html')) {
    body = bytes(key); type = asset.mime;
    // Older builds served all shell resources with no-store.
    if (assets.studioAssetCacheControl) policy = assets.studioAssetCacheControl(url, asset.sha256);
  } else {
    type = 'application/json';
    const value = fixture[key] ?? (key.endsWith('/notifications') ? {items: []} : {requests: []});
    body = JSON.stringify(value);
  }
  setTimeout(() => {
    res.writeHead(200, {'Content-Type': type, 'Cache-Control': policy}); res.end(body);
  }, delay);
});
(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch({headless: true, executablePath: process.env.NOVART_CHROMIUM_EXECUTABLE});
  try {
    for (let run = 1; run <= Number(process.env.DF_RUNS || 3); run++) {
      const ctx = await browser.newContext({viewport: {width:1440, height:900}, locale:'zh-CN', timezoneId:'Asia/Shanghai'});
      const p = await ctx.newPage();
      await p.addInitScript(() => {
        const observer = new MutationObserver(() => {
          if (document.querySelector('#ns-recent-projects .ns-project-open:enabled')) {
            performance.mark('recent-project-enabled');
            observer.disconnect();
          }
        });
        observer.observe(document, {childList: true, subtree: true});
      });
      p.on('pageerror', e => errors.push(e.message));
      p.on('request', r => { if (new URL(r.url()).origin !== origin) errors.push('external request'); });
      for (const visit of ['cold','repeat']) {
        hits = [];
        if (visit === 'repeat') await p.reload({waitUntil:'commit'});
        else await p.goto(origin+'/studio?workspaceId=test-ws#/home', {waitUntil:'commit'});
        await p.waitForSelector('#ns-recent-projects .ns-project-open:visible');
        const metrics = await p.evaluate(() => {
          const entry = performance.getEntriesByType('resource').find(r => new URL(r.name).pathname === '/studio/project-library');
          return {firstPaintMs:Math.round(performance.getEntriesByName('first-contentful-paint')[0]?.startTime || 0),
            listMs:Math.round(entry.responseEnd),
            buttonMs:Math.round(performance.getEntriesByName('recent-project-enabled')[0].startTime),
            cards:document.querySelectorAll('#ns-recent-projects article').length};
        });
        assert.equal(metrics.cards, Math.min(4, count));
        await p.waitForLoadState('networkidle');
        assert.equal(hits.filter(h => h === '/studio/project-library').length, 1);
        assert.equal(hits.filter(h => h === '/studio/state').length, 1);
        const coverReads = hits.filter(h => h === '/workflow/assets').length;
        if (assets.studioAssetCacheControl) {
          assert.equal(coverReads, Math.min(4, count));
          assert.equal(await p.locator('#ns-recent-projects .ns-favorite[aria-disabled="false"]').count(), metrics.cards);
        }
        const files = hits.filter(h => manifest.files[h]);
        if (visit === 'repeat' && assets.studioAssetCacheControl) assert.equal(files.length, 0);
        console.log(JSON.stringify({run,visit,delay,count,...metrics,coverReads,files:files.length,
          css:files.filter(f=>f.endsWith('.css')).length,staticBytes:files.reduce((n,k)=>n+manifest.files[k].bytes,0)}));
        if (process.env.DF_CAPTURE && run === 1 && visit === 'repeat') {
          for (const w of [1440,390]) {
            await p.setViewportSize({width:w,height:900}); await p.waitForTimeout(300);
            await p.screenshot({animations:'disabled',path:path.join(process.env.DF_CAPTURE,'home-'+w+'.png')});
          }
        }
      }
      await p.evaluate(() => {location.hash = '/projects';});
      await p.waitForSelector('#ns-project-library .ns-project-open:visible');
      assert.equal(await p.locator('#ns-project-library .ns-project-open').count(), count);
      const search = p.locator('#ns-project-search');
      await search.fill('项目 ' + (count - 1));
      await p.waitForFunction(() => document.querySelectorAll('#ns-project-library .ns-project-open').length === 1);
      await p.waitForLoadState('networkidle');
      assert.equal(await p.locator('#ns-project-library article').getAttribute('data-project-id'), 'p' + (count - 1));
      await ctx.close();
      assert.deepEqual(errors, []);
    }
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; }).finally(() => server.close());
