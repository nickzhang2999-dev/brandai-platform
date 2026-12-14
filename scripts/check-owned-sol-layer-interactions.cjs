/* Exercise the real editor against project-scoped synthetic PNGs and archive replies. */
'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

exports.run = async ({page, fixture, check, fixtureSettled, fixturePng, contracts, setStage, state, seed}) => {
  const selected = () => page.locator('[data-owned-id][data-selected="true"]');
  const button = name => page.getByRole('button',{name,exact:true});
  const layerButton = id => page.locator(`[data-layer-id="${id}"] .oc-layer-select`);
  const composer = page.locator('textarea[aria-label=对话设计需求]');
  const instruction = page.getByRole('textbox',{name:'设计需求',exact:true});
  const prepare = button('准备图层改稿'), approve = button('确认只改此图层一次');
  const apply = button('确认替换此图层');
  const archivePanel = page.getByRole('region',{name:'图层改稿归档',exact:true});
  const assetBytes=new Map();
  function asset(assetId,pixel) {
    const width=12,height=8,bytes=fixturePng(width,height,pixel);
    const url=`/api/workspaces/${fixture.workspaceId}/assets/${assetId}/raw`;
    assetBytes.set(url,bytes);
    return {assetId,assetSha256:crypto.createHash('sha256').update(bytes).digest('hex'),width,height,url,mimeType:'image/png'};
  }
  const product=asset('layer-fixture-product',()=>[33,30,20,255]);
  const first=asset('sdl_fixture_0',(x,y)=>[52,42,92,x>=2 && y>=2 ? 255 : 0]);
  const second=asset('sdl_fixture_1',(x,y)=>[33,110,88,x<7 && y<4 ? 255 : 0]);
  const revision=asset('layer-fixture-edit-output',(x,y)=>[70,30,250,x<7 && y<4 ? 255 : 0]);
  const doc=contracts.emptyOwnedDocument(), sourceShapeId='shape:layer-fixture-source';
  doc.items=[{id:sourceShapeId,kind:'image',x:140,y:180,w:240,h:160,rotation:0.1,opacity:1,flipX:true,
    parentId:doc.pageId,url:product.url,assetId:product.assetId,assetSha256:product.assetSha256,crop:{x:0,y:0,w:0.9,h:1}}];
  const placed=await contracts.placeOwnedLayers(doc,{sourceShapeId,assetId:product.assetId,assetSha256:product.assetSha256,
    requestId:'fixture-sdl',status:'SUCCEEDED',layers:[{...first,order:0},{...second,order:1}]},fixture.workspaceId);
  await seed(placed.document,{...product,fileName:'product.png',sizeBytes:assetBytes.get(product.url).length,kind:'image',id:product.assetId});
  const [firstId,secondId]=placed.itemIds;
  const identity={shapeId:secondId,assetId:second.assetId,assetSha256:second.assetSha256,width:second.width,height:second.height};
  const target={shapeId:secondId,assetSha256:second.assetSha256};
  const briefId='spb_'+'a'.repeat(64),requestId='sgr_'+'b'.repeat(32),versionId='sol-layer-output-v1';
  const now=new Date().toISOString();
  const archive={...revision,versionId};
  const posts=[];
  let row, paidReady=false, showConfirmed=false, alphaVerified=false, sourceMatches=true;
  let presentedSourceAssetId=identity.assetId;
  let archiveGate, releaseArchive, followUpTarget;
  await page.route(url=>assetBytes.has(url.pathname),route=>route.fulfill({contentType:'image/png',body:assetBytes.get(new URL(route.request().url()).pathname)}));
  const task=(ready)=>({requestId,projectId:fixture.projectId,generationId:'layer-edit-fixture',
    sourceShapeId:secondId,mode:'modify',mutationId:'42a1bc34-82cb-4309-ac43-e94df8efabcd',displayText:'测试夹具图层改稿',
    layerEdit:{...identity,assetId:presentedSourceAssetId,assetSha256:sourceMatches?identity.assetSha256:first.assetSha256,alphaVerified},
    expiresAt:now,archiveExpiresAt:null,archiveProcessingExpiresAt:null,error:null,archiveError:null,canRetryArchive:false,
    status:ready?'SUCCEEDED':'RUNNING',progress:null,resultState:ready?'READY':'NOT_REQUESTED',results:ready?[archive]:[]});
  await page.route(url=>url.pathname.endsWith('/studio/generation')&&url.searchParams.get('requestId')===requestId,async route=>{
    if(archiveGate)await archiveGate;
    return route.fulfill({json:task(true)});
  });
  await page.route(url=>url.pathname.endsWith('/studio/generation')&&!url.searchParams.has('requestId'),route=>{
    if (route.request().method()!=='GET') return route.fallback();
    return route.fulfill({json:{requests:showConfirmed?[task(true)]:[]}});
  });
  await page.route('**/sol-poster-brief',route=>{
    const request=route.request();
    if(request.method()==='GET') {
      const allowance=(limit,available)=>({limit,used:0,remaining:available?limit:0,state:available?'available':'disabled'});
      const budget={text:allowance(2,paidReady),edit:allowance(1,paidReady),generate:allowance(0,false),vision:allowance(0,false)};
      return route.fulfill({headers:{'X-Sol-Conversation':'1','X-Sol-Pilot':paidReady?'1':'0','X-Sol-Agent':'1',
        'X-Sol-Layer-Edit':paidReady?'1':'0','X-Sol-Pilot-Budget':JSON.stringify(budget)},
        json:row?[{...row,layerEdit:{...identity,assetId:presentedSourceAssetId},editRequestId:showConfirmed?requestId:undefined}]:[]});
    }
    const input=request.postDataJSON();
    posts.push(input);
    if (input.action==='confirm-edit') return route.fulfill({status:202,json:task(false)});
    if (input.target.assetSha256===revision.assetSha256) {
      followUpTarget=input.target;
      return route.fulfill({status:422,json:{error:'测试替身：只核对下一次编辑传入的已保存版本。'}});
    }
    row={id:briefId,target,mutationId:input.mutationId,documentRevision:input.documentRevision,contextRevision:input.contextRevision,
      layerEdit:identity,status:'SUCCEEDED',error:null,product:'图层夹具',brand:'合成品牌',createdAt:now,result:null,
      review:{versionId:null,checkedHash:null,evidence:[],recommendation:'改这层的颜色',editInstruction:'将选中层改成暖紫色'}};
    return route.fulfill({status:202,json:row});
  });
  await page.reload();
  await page.locator(`[data-owned-id="${secondId}"]`).waitFor();
  await button('图层').click();
  await layerButton(secondId).click({modifiers:['Shift']});
  assert.equal(await selected().count(),2);
  assert.equal(await composer.isDisabled(),true);
  await layerButton(secondId).click();
  assert.deepEqual(await selected().evaluateAll(m=>m.map(item=>item.dataset.ownedId)),[secondId]);
  await page.getByRole('button',{name:/^工作方式/}).click();
  await page.getByRole('button',{name:/^设计方案/}).click();
  await page.getByText('图层改图当前不可用，已有改稿仍可查看。',{exact:true}).waitFor();
  await page.waitForFunction(()=>document.querySelector('[data-testid=owned-editor]').dataset.saveState==='saved');
  await instruction.fill('把这一层改成暖紫色，保留其他两层');
  assert.equal(await prepare.isDisabled(),true);
  assert.equal(posts.length,0);
  check('real-layer-list-preserves-group-and-selects-one-png-without-model-access');

  setStage('layer-prepare-and-explicit-approval');
  async function refreshSol() {
    const read=page.waitForResponse(r=>r.url().endsWith('/sol-poster-brief')&&r.request().method()==='GET');
    await button('刷新记录').click();
    await (await read).finished();
  }
  paidReady=true; await refreshSol();
  await prepare.click(); await approve.waitFor();
  assert.equal(posts.length,1);
  assert.deepEqual(posts[0].target,target);
  assert.deepEqual(posts[0].conversation,{access:'prepare-edit',message:'把这一层改成暖紫色，保留其他两层'});
  assert.equal(posts[0].styleAssetId,undefined);
  await layerButton(firstId).click();
  assert.equal(await approve.isDisabled(),true);
  assert.equal(posts.length,1);
  await layerButton(secondId).click();
  presentedSourceAssetId='sdl_fixture_same_sha_other_asset';await refreshSol();
  await page.waitForFunction(()=>[...document.querySelectorAll('button')].some(el=>el.textContent==='确认只改此图层一次'&&el.disabled));
  assert.equal(await approve.isDisabled(),true);
  assert.equal(posts.length,1);
  presentedSourceAssetId=identity.assetId;await refreshSol();
  await approve.click();
  await page.getByText('本次改图提交状态待确认，可刷新记录查看。',{exact:true}).waitFor();
  assert.equal(await approve.count(),0);
  assert.equal(posts.length,2);
  assert.deepEqual(posts[1].target,target);
  assert.equal(posts[1].briefId,briefId);
  assert.equal(posts[1].action,'confirm-edit');
  assert.equal(posts[1].returnResult,false);
  check('layer-proposal-and-one-explicit-approval-bind-the-same-shape-and-png');

  setStage('layer-archive-validation');
  const original=state().canvas, writes=state().writes;
  paidReady=false;showConfirmed=true;await refreshSol();
  await archivePanel.getByRole('link',{name:'查看修改前的图层',exact:true}).waitFor();
  await button('读取图层改稿').click();
  await page.getByText('图层身份、尺寸或透明范围尚未核验，原图层仍保留。',{exact:true}).waitFor();
  assert.equal(await apply.count(),0);
  alphaVerified=true;sourceMatches=false;
  await button('读取图层改稿').click();
  await page.getByText('图层身份、尺寸或透明范围尚未核验，原图层仍保留。',{exact:true}).waitFor();
  assert.equal(await apply.count(),0);
  sourceMatches=true;
  await button('读取图层改稿').click();await apply.waitFor();
  assert.equal(state().canvas,original);
  assert.equal(state().writes,writes);
  assert.equal(await prepare.isDisabled(),true);
  assert.equal(await archivePanel.getByRole('link',{name:'查看修改前的图层',exact:true}).getAttribute('href'),second.url);
  assert.equal(await archivePanel.getByRole('link',{name:'查看归档图层改稿',exact:true}).getAttribute('href'),revision.url);
  presentedSourceAssetId='sdl_fixture_same_sha_other_asset';await refreshSol();
  await archivePanel.getByRole('link',{name:'查看修改前的图层',exact:true}).waitFor();
  await button('读取图层改稿').click();await apply.waitFor();
  assert.equal(await apply.isDisabled(),true);
  presentedSourceAssetId=identity.assetId;await refreshSol();
  await button('读取图层改稿').click();
  await page.waitForFunction(()=>[...document.querySelectorAll('button')].some(el=>el.textContent==='确认替换此图层'&&!el.disabled));
  check('archived-layer-remains-readable-with-binding-off-and-only-a-matching-alpha-proof-is-actionable');

  setStage('layer-replacement-mode-change');
  archiveGate=new Promise(resolve=>{releaseArchive=resolve;});
  const loading=page.waitForRequest(request=>request.url().includes(`requestId=${requestId}`));
  await apply.click();await loading;
  await page.getByRole('button',{name:/^工作方式/}).click();
  await page.getByRole('button',{name:/^仅讨论/}).click();
  await button('工作方式 · 仅讨论').waitFor();
  releaseArchive();archiveGate=undefined;
  await page.getByRole('button',{name:/^工作方式/}).click();
  await page.getByRole('button',{name:/^设计方案/}).click();
  await page.getByRole('alert').filter({hasText:'未替换图层'}).waitFor({timeout:5000});
  assert.equal(state().canvas,original);assert.equal(state().writes,writes);
  check('switching-to-discussion-aborts-pending-layer-replacement-without-saving');
  setStage('layer-replacement-switch-and-save');
  archiveGate=new Promise(resolve=>{releaseArchive=resolve;});
  const inFlight=page.waitForRequest(request=>request.url().includes(`requestId=${requestId}`));
  await apply.click();await inFlight;
  await layerButton(firstId).click();
  releaseArchive();archiveGate=undefined;
  await page.getByRole('alert').filter({hasText:'原图层、版本或选区已变化'}).waitFor();
  assert.equal(await apply.isDisabled(),true);
  assert.equal(state().canvas,original);
  assert.equal(state().writes,writes);
  await layerButton(secondId).click();
  await apply.click();
  await page.getByText('已保存选中图层的修改。可在记录里回看原图层。',{exact:true}).waitFor();
  await fixtureSettled(()=>state().writes===writes+1);
  const originalItems=(await contracts.decodeOwnedCanvas(original)).items;
  const revisedItems=(await contracts.decodeOwnedCanvas(state().canvas)).items;
  assert.deepEqual(revisedItems,originalItems.map(item=>item.id!==secondId?item:{
    ...item,url:revision.url,assetId:revision.assetId,assetSha256:revision.assetSha256,versionId,
  }));
  const rawHash=async url=>crypto.createHash('sha256').update(Buffer.from(await page.evaluate(async url=>{
    const data=await fetch(url);
    return Array.from(new Uint8Array(await data.arrayBuffer()));
  },url))).digest('hex');
  assert.equal(await rawHash(second.url),second.assetSha256);
  assert.equal(await rawHash(revision.url),revision.assetSha256);
  assert.equal(posts.length,2);
  await page.reload();
  await page.locator(`[data-owned-id="${secondId}"]`).waitFor();
  await button('图层').click();await layerButton(secondId).click();
  await page.getByRole('button',{name:/^工作方式/}).click();
  await page.getByRole('button',{name:/^设计方案/}).click();
  await page.getByText('选中图层已使用此归档版本。',{exact:true}).waitFor();
  assert.equal(await apply.count(),0);
  assert.equal(state().writes,writes+1);
  check('switching-selection-aborts-delayed-apply-and-explicit-replacement-is-in-place-after-reopen');
  paidReady=true;await refreshSol();
  await page.waitForFunction(()=>document.querySelector('[data-testid=owned-editor]').dataset.saveState==='saved');
  await instruction.fill('继续只改这个图层');
  await prepare.click();
  await fixtureSettled(()=>followUpTarget!==undefined);
  assert.deepEqual(followUpTarget,{shapeId:secondId,assetSha256:revision.assetSha256});
  assert.equal(state().conversationPosts.length,0);
  assert.equal(state().generationPosts,0);
  check('later-layer-preparation-identifies-the-current-archive-not-the-old-image');
};
