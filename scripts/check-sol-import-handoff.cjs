// Run with node scripts/check-sol-import-handoff.cjs. Synthetic loopback only.
'use strict';
const assert = require('node:assert/strict');
const sharp = require('../apps/web/node_modules/sharp');

exports.run = async ({page,origin,fixture,product,check,requests,assets,publish,saved,read,screenshot}) => {
  const dock = page.locator('.sol-desk');
  const mode = async (current,next) => {
    await dock.getByRole('button',{name:'工作方式 · '+current,exact:true}).click();
    await dock.locator('.sd-option').filter({hasText:next}).click();
  };
  const click = name=>dock.getByRole('button',{name,exact:true}).click();
  const text='让瓶子的颜色更柔和，保留标签';
  await dock.locator('.sd-welcome').waitFor();
  await page.locator('[data-owned-id="'+product+'"]').click();
  await saved();
  await dock.getByRole('textbox',{name:'画布设计要求'}).fill(text);
  await mode('画布设计','对话改图');
  await click('带入上一段草稿');
  const target=dock.getByTestId('conversation-target');
  await target.waitFor();
  assert.equal(await dock.getByRole('textbox',{name:'对话设计需求'}).inputValue(),text);
  assert.ok((await target.innerText()).trim());
  await dock.getByRole('textbox',{name:'对话设计需求'}).fill('另一份需求');
  await mode('对话改图','画布设计');
  assert.equal(await dock.getByRole('textbox',{name:'画布设计要求'}).inputValue(),text);
  await dock.locator('[data-object-id="'+product+'"]:visible').waitFor();
  assert.equal(requests.length,0);
  check('carry-image-and-text-preserves-existing-canvas-draft-no-dispatch');

  const bytes = new Map();
  for(const [name,color] of [['one.png','#508084'],['two.png','#574a89'],['retry.png','#ebbbcc']]){
    bytes.set(name,await sharp({create:{width:34,height:46,channels:4,background:color}}).png().toBuffer());
  }
  const seen=[], tasks=[];
  await page.route(origin+'/studio/materials?*',route=>route.fulfill({json:[...assets.values()]}));
  await page.route(origin+'/studio/material-upload?*',async route=>{
    const req=route.request();
    if (req.method()==='GET') return route.fulfill({json:{tasks}});
    const raw=req.postDataBuffer().toString('latin1');
    const mutationId=raw.match(/name="mutationId"\r\n\r\n([^\r]+)/)?.[1], name=raw.match(/filename="([^"]+)"/)?.[1];
    assert.ok(mutationId && bytes.has(name));
    assert.equal(req.headers()['x-novart-user'],fixture.userId);
    assert.equal(new URL(req.url()).searchParams.get('workspaceId'),fixture.workspaceId);
    seen.push(name);
    const failed=name==='retry.png' && seen.filter(n=>n===name).length===1;
    const receipt={projectId:fixture.projectId,taskId:'upload-'+seen.length,mutationId,expiresAt:new Date(Date.now()+90000).toISOString(),progress:100,
      ...(failed ? {status:'FAILED',error:'受控保存失败'} : {status:'SUCCEEDED',material:publish('test-'+name.slice(0,-4),bytes.get(name),34,46)})};
    tasks.push(receipt);
    return route.fulfill({json:receipt,status:202});
  });
  const file=(name,key=name)=>({name,mimeType:'image/png',buffer:bytes.get(key)??Buffer.alloc(0)});
  await page.locator('input[aria-label="选择图片"]').setInputFiles([file('one.png'),file('same.png','one.png'),file('empty.png'),file('two.png'),file('retry.png')]);
  const batch=page.locator('[aria-label="批量导入图片"]');
  await batch.locator('[data-upload-state=placed]').nth(1).waitFor();
  await batch.locator('[data-upload-state=failed]').waitFor();
  assert.equal(await batch.locator('[data-upload-state=duplicate]').count(),1);
  assert.equal(await batch.locator('[data-upload-state=invalid]').count(),1);
  await batch.getByRole('button',{name:'重试这张'}).click();
  await batch.locator('[data-upload-state=placed]').nth(2).waitFor();
  await saved(); await screenshot('batch-import');
  assert.deepEqual(seen.sort(),['one.png','retry.png','retry.png','two.png']);
  assert.equal(new Set(tasks.map(t=>t.mutationId)).size,4);
  await batch.getByRole('button',{name:'设置素材职责'}).click();
  await page.locator('[aria-label="素材职责 test-one.png"]').waitFor();
  // The viewport follows the last placed item and may cull the old frame.
  await page.reload();await page.locator('[data-owned-id="'+product+'"]').waitFor({state:'attached'});await saved();
  const imported=(await read()).items.filter(item=>item.assetId?.startsWith('journey-test-'));
  assert.equal(imported.length,3);
  assert.equal(new Set(imported.map(item=>item.assetId)).size,3);
  const hidden = imported.find(item=>item.assetId==='journey-test-one');
  assert.ok(hidden);
  await page.locator('.oc-top-left button[aria-label="图层"]').click();
  const layer=page.locator('[data-layer-id="'+hidden.id+'"]');
  await layer.getByRole('button',{name:'隐藏图层'}).click();
  await layer.getByRole('button',{name:'显示图层'}).waitFor();
  await saved();
  await page.locator('input[aria-label="选择图片"]').setInputFiles([file('one.png'),file('two.png')]);
  await batch.locator('[data-upload-state=hidden]').waitFor();
  await batch.locator('[data-upload-state=existing]').waitFor();
  assert.equal(await batch.locator('[data-upload-state=placed]').count(),0);
  assert.equal((await read()).items.filter(item=>item.assetId?.startsWith('journey-test-')).length,3);
  assert.equal((await read()).items.find(item=>item.id===hidden.id)?.hidden,true);
  assert.equal(seen.length,4);
  assert.equal(requests.length,0);
  check('batch-import-deduplicate-validate-retry-one-reuse-project-materials-and-reopen');
};

if(require.main===module) {
  process.env.NOVART_OWNED_IMPORT_HANDOFF='1';
  process.env.NOVART_OWNED_DESIGN_JOURNEY='1';
  require('./test-novart-owned-canvas-browser.cjs');
}
