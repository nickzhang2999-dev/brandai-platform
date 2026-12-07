// Optional private replay. Only verified archive bytes are served on loopback.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

exports.run = async ({ page, fixture, check, seed }) => {
  const dir = process.env.SOL_EDIT_REVIEW_REPLAY_DIR;
  const bridge = new URL(process.env.SOL_EDIT_REVIEW_TEST_ORIGIN);
  assert.equal(bridge.hostname, '127.0.0.1'); assert.equal(bridge.protocol, 'http:');
  const { requests, message } = JSON.parse(fs.readFileSync(path.join(dir, 'edit-review-private.json'), 'utf8').replace(/^\uFEFF/, ''));
  const source = message.references.find(ref => ref.referenceId === message.intent.targetReferenceId);
  const { requestId, results: [output] } = message.generation;
  const bytesByAsset = new Map();
  const items = [];
  const raw = id => `/api/workspaces/${fixture.workspaceId}/assets/${id}/raw`;
  for (const name of fs.readdirSync(dir).filter(name => name.endsWith('.png'))) {
    const bytes = fs.readFileSync(path.join(dir, name)), hash = sha(bytes);
    if (hash === source.assetSha256) bytesByAsset.set(source.assetId, bytes);
    const result = requests.flatMap(row => row.results).find(r => r.assetSha256 === hash);
    if (!result) continue;
    bytesByAsset.set(result.assetId, bytes);
    items.push({ id: 'shape:' + result.assetId, kind:'image', assetId:result.assetId, versionId:result.versionId,
      assetSha256:hash, url:raw(result.assetId), x:items.length*160, y:60, w:135, h:135*result.height/result.width, rotation:0, opacity:1 });
  }
  assert.equal(items.length, 4); assert.equal(bytesByAsset.size, 5);
  message.projectId = fixture.projectId; message.generation.projectId = fixture.projectId;
  output.url = raw(output.assetId);
  await seed(items,message);
  await page.route('**/assets/*/raw*', route => {
    const id = new URL(route.request().url()).pathname.split('/').at(-2);
    return bytesByAsset.has(id) ? route.fulfill({ body:bytesByAsset.get(id),contentType:'image/png' }) : route.fallback();
  });
  const decisions = [];
  await page.route('**/edit-review/*', async route => {
    const req = route.request();
    assert.equal(new URL(req.url()).pathname, `/api/workspaces/${fixture.workspaceId}/projects/${fixture.projectId}/edit-review/${output.versionId}`);
    assert.equal(req.headers()['x-novart-user'], fixture.userId);
    const body = req.postData();
    if (req.method() === 'PUT') decisions.push(JSON.parse(body));
    const response = await fetch(bridge, { method:req.method(), body, headers:{'Content-Type':'application/json'} });
    await route.fulfill({status:response.status, contentType:'application/json', body:await response.text()});
  });
  const review = page.getByRole('region',{name:'修改前后核对'});
  async function reopen() {
    await page.reload();
    for (const item of items) await page.locator(`[data-owned-id="${item.id}"]`).waitFor({state:'attached'});
    await review.getByRole('button',{name:'核对修改前后'}).click();
    const before=review.getByRole('img',{name:'实际使用的底图',exact:true}), after=review.getByRole('img',{name:'修改稿',exact:true});
    for (const [img,id] of [[before,source.assetId],[after,output.assetId]]) {
      assert.equal(await img.getAttribute('src'),raw(id));
      await img.evaluate(async el => { await el.decode(); });
    }
    const expected = items.map(i => [i.url,i.assetSha256]);
    for (const [url,hash] of expected) {
      const asset = await page.evaluate(async u => {
        const bytes = await (await fetch(u)).arrayBuffer();
        return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)), b=>b.toString(16).padStart(2,'0')).join('');
      },url);
      assert.equal(asset,hash);
    }
  }
  await reopen();
  await review.getByText('图片已生成 · 修改效果待人工核对',{exact:true}).waitFor();
  assert.equal(await review.getByText('人工核对：符合修改要求',{exact:true}).count(),0);
  check('archived-wrong-output-awaits-human-review-with-actual-source-and-result');
  const reason='退回这份修改稿，按原始底图重新核对。';
  await review.getByRole('textbox',{name:'返工原因'}).fill(reason);
  await review.getByRole('button',{name:'需要返工',exact:true}).click();
  await review.getByText('人工核对：需要返工',{exact:true}).waitFor();
  await reopen();
  await review.getByText('人工核对：需要返工',{exact:true}).waitFor();
  if (process.env.NOVART_OWNED_SCREENSHOT) await review.screenshot({path:process.env.NOVART_OWNED_SCREENSHOT});
  assert.equal(decisions.length,1);
  assert.deepEqual(decisions[0],{requestId,revision:0,outputSha256:output.assetSha256,
    sourceAssetId:source.assetId,sourceSha256:source.assetSha256,sourceVersionId:null,decision:'NEEDS_CHANGES',reason});
  check('reopened-review-retains-rejection-and-all-four-archive-hashes');
};
