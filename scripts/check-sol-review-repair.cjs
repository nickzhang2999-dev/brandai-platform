'use strict';
// Actual editor + Chromium. Per-page loopback API and synthetic images only.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

exports.run = async ({context, origin, fixture, fixturePng, contracts, check, setStage}) => {
  const page = await context.newPage();
  const errors = [], submissions = [], posts = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(10000);
  const {projectId, workspaceId} = fixture;
  const base = '/api/workspaces/' + workspaceId + '/projects/' + projectId;
  const images = new Map();
  const asset = (id, color) => {
    const bytes = fixturePng(200, 120, () => [color, 52, 200, 255]);
    const url = '/api/workspaces/' + workspaceId + '/assets/' + id + '/raw';
    images.set(url, bytes);
    return {assetId:id, assetSha256:hash(bytes), url, width:200, height:120, mimeType:'image/png'};
  };
  const originals = [asset('repair-source-a', 23), asset('repair-source-b', 136)];
  const revised = asset('repair-version-c', 185);
  const doc = contracts.emptyOwnedDocument();
  doc.source.novartOwnedCanvas={...doc.source.novartOwnedCanvas,imageSequence:originals.length};
  originals.forEach((image, i) => doc.items.push({
    id:'shape:' + image.assetId, kind:'image', parentId:doc.pageId, x:110+i*250, y:156, w:200, h:120,
    rotation:0, opacity:1, url:image.url, assetId:image.assetId, versionId:'original-v'+i, assetSha256:image.assetSha256, imageNumber:i+1,
  }));
  const revision = 5, canvas = await contracts.encodeOwnedCanvas(doc);
  let saved = canvas, savedRevision = revision;
  const source = originals[1];
  const target = {shapeId:'shape:'+source.assetId, assetSha256:source.assetSha256};
  const visualHash = hash('synthetic-render'), requestId = 'svi_' + hash('fixture').slice(0,32);
  const originLink = {taskId:'sco_' + hash('canvas-review'), revision, area:2};
  let invalid = true, task, receiptAvailable=false, historical, showHint=true;
  const row = () => ({
    id:originLink.taskId, status:'SUCCEEDED', revision, error:null,
    message:'核对两稿的结构差异', recommendation:'请复核第二稿左侧的长带。',
    visual:{scope:'rendered_canvas', revision, renderSha256:visualHash, width:450, height:120,
      evidence:['同图结构观察 · 图区 1 · 参照商品没有长带','可见结构有差异 · 图区 2 · 左侧出现一条多余的长带'],
      repairTargets:[{...target, area:2, ...(showHint && {defectBox:[100,100,250,650]}), ...(invalid && {assetSha256:originals[0].assetSha256})}]},
    visualReceipt:{requestId, inputSha256:visualHash, scope:'rendered_canvas', state:'valid', serviceDispatch:'attempted',
      provider:{requestId,dispatch:'attempted'}, localReservation:'reserved', settlement:'pending', updatedAt:new Date().toISOString()},
  });
  const materials = () => [...originals, ...(task ? [revised] : [])].map(item => ({
    ...item,id:item.assetId,fileName:item.assetId+'.png',kind:'image',sizeBytes:images.get(item.url).length,
  }));
  await page.route(url => url.origin === origin, async route => {
    const request=route.request(), url=new URL(request.url()), path=url.pathname;
    const reply=(json,status=200,headers={})=>route.fulfill({json,status,headers});
    if(path.endsWith('/editor-document')) {
      if(request.method()!=='GET') {
        const input=request.postDataJSON();
        if(!task || input.revision!==savedRevision){errors.push('unexpected document write');return reply({error:'fixture conflict'},409);}
        saved=input.canvas;savedRevision++;
      }
      return reply({projectId,workspaceId,format:'novart-native-v1',canvas:saved,revision:savedRevision,
        checksum:hash(saved),updatedAt:new Date().toISOString(),readOnly:false});
    }
    if(request.method()==='POST') {
      posts.push(path);
      if(path!==base+'/studio-image-tools')return reply({error:'Unexpected submission'},422);
      const input = contracts.StudioImageToolInput.parse(request.postDataJSON());
      submissions.push(input);
      task = contracts.StudioGenerationView.parse({
        requestId:'repair-task', projectId, mutationId:input.mutationId, generationId:'repair-generation',
        reviewOrigin:input.reviewOrigin, mode:'modify', sourceShapeId:input.target.shapeId,
        status:'SUCCEEDED', progress:null, expiresAt:'2099-01-01T00:00:00.000Z',
        archiveExpiresAt:null, archiveProcessingExpiresAt:null, displayText:input.instruction,
        resultState:'READY', results:[{...revised,versionId:'repair-version'}],
        error:null, archiveError:null, canRetryArchive:false,
      });
      // A transport loss after acceptance must never trigger another edit,
      // even after a reload. Recovery only reads the archived task.
      return route.fulfill({status:202,contentType:'application/json',body:'{"incomplete":'});
    }
    if(request.method()!=='GET')return route.fallback();
    if(images.has(path))return route.fulfill({body:images.get(path),contentType:'image/png'});
    if(path==='/studio/materials')return reply(materials());
    if(path==='/workflow/assets')return reply(contracts.workflowAssets(projectId,saved,materials().map(m=>({
      sha256:m.assetSha256,url:m.url,mimeType:m.mimeType,
    }))));
    if(path==='/studio/generation' && historical)return reply(url.searchParams.has('requestId') ? historical : {requests:[historical]});
    if(path==='/studio/generation')return reply(url.searchParams.has('requestId') ? task : {requests:receiptAvailable?[task]:[]});
    if(path===base+'/studio-image-tools' && url.searchParams.has('mutationId')){
      return receiptAvailable && task && url.searchParams.get('mutationId')===task.mutationId
        ? reply(task) : reply({error:'no matching receipt yet'},404);
    }
    if(path===base+'/studio-image-tools')return reply({revision:'studio-image-tools-r1',
      removeBackground:{available:false,reason:'Fixture'},inpaint:{available:true,reason:null},
      maskConvention:'white-edit-black-preserve',maxMaskBytes:1048576,maxPixels:16777216});
    if(path===base+'/sol-poster-brief') {
      if(url.searchParams.has('canvasTask'))return reply(row());
      return reply([],200,{'X-Sol-Conversation':'1','X-Sol-Pilot':'1','X-Sol-Agent':'1',
        'X-Sol-Pilot-Budget':JSON.stringify(Object.fromEntries(['text','vision','generate','edit'].map(k=>
          [k,{limit:8,used:0,state:'available'}])))});
    }
    return route.fallback();
  });
  const button = name => page.getByRole('button',{name,exact:true});
  const open = button('修正图区 2'), confirm = button('确认局部修正一次');
  const suggestion = button('采用建议框');
  const verified = page.getByRole('checkbox',{name:/已核对选区/});
  const mask = page.getByTestId('owned-inpaint-mask');
  const enter = async () => {
    await page.goto(origin+'/studio-editor');
    await page.locator('[data-testid=owned-editor][data-save-state=saved]').waitFor();
    await page.getByText('左侧出现一条多余的长带',{exact:true}).waitFor();
  };
  try {
    setStage('review-repair-mismatched-source');
    await enter();
    assert.equal(await open.count(),0);
    invalid=false;
    setStage('review-repair-failed-readback');
    const failure='选区内没有可见变化。未替换原图，系统不会自动重发。';
    const unknown='未取得修订图。请核对原任务，系统不会自动重发。';
    const sizeFailure='返回图片的分辨率低于本次要求。送图 608×608，请求 816×816，收到 512×512。未替换原图，系统不会自动重发。';
    for(const [error,expected] of [[failure,failure],[sizeFailure,sizeFailure],[failure+'private-provider-detail',unknown],[sizeFailure+'private-provider-detail',unknown]]){
      // Load an existing failed task, without submitting another edit.
      historical=contracts.StudioGenerationView.parse({
        requestId:'repair-history', projectId, mutationId:crypto.randomUUID(), generationId:'repair-history-generation',
        reviewOrigin:originLink, mode:'modify', sourceShapeId:target.shapeId,
        status:'FAILED', progress:null, expiresAt:'2099-01-01T00:00:00.000Z',
        archiveExpiresAt:null, archiveProcessingExpiresAt:null, displayText:'移除左侧长带',
        resultState:'NOT_REQUESTED', results:[], error, archiveError:null, canRetryArchive:false,
      });
      await enter();
      const region=page.getByRole('region',{name:'根据审稿修正'});
      await region.getByText(expected,{exact:true}).waitFor();
      assert.equal(await open.count(),0);
      assert.doesNotMatch(await region.innerText(),/先预览选区|private-provider-detail/);
      await button('查看图区 2 的修正记录').click();
      const card=page.locator('[data-task-id="repair-history"]');
      await card.getByRole('alert').waitFor();
      assert.equal(await card.getByRole('alert').innerText(),expected);
      assert.doesNotMatch(await card.textContent(),/private-provider-detail|重新编辑|复审修订图/);
      assert.equal(saved,canvas);
      assert.deepEqual(posts,[]);
    }
    historical=undefined;
    check('review-repair-shows-safe-failure-on-review-and-task-with-no-new-post');
    setStage('review-repair-open');
    await enter();
    await open.hover();
    await page.locator('[data-sol-highlight="'+target.shapeId+'"]').waitFor();
    await open.click();
    await mask.waitFor();
    assert.equal(await page.getByAltText('待修改原图').getAttribute('src'),source.url);
    assert.equal(await confirm.isDisabled(),true);
    await suggestion.click();
    assert.equal(await confirm.isDisabled(),true);
    await verified.check();
    assert.equal(await confirm.isEnabled(),true);
    await page.getByRole('textbox',{name:'蒙版修改说明'}).fill('只修正选中的长带，保留旁边商品。');
    assert.equal(await verified.isChecked(),false);
    assert.equal(await confirm.isDisabled(),true);
    await verified.check();
    const paint = async (x,from,to) => {
      const rect = await mask.boundingBox();
      await page.mouse.move(rect.x+rect.width*x,rect.y+rect.height*from);
      await page.mouse.down();
      await page.mouse.move(rect.x+rect.width*x,rect.y+rect.height*to,{steps:5});
      await page.mouse.up();
    };
    const painted = (x,y)=>mask.evaluate((canvas,[x,y])=>canvas.getContext('2d').getImageData(x,y,1,1).data[3]>0,[x,y]);
    assert.equal(await painted(34,45),true);
    assert.equal(await painted(34,91),false);
    await paint(.17,.6,.85);
    assert.equal(await painted(34,91),true);
    assert.equal(await verified.isChecked(),false);
    assert.equal(await confirm.isDisabled(),true);
    await verified.check();
    await button('撤销涂抹').click();
    assert.equal(await painted(34,91),false);
    assert.equal(await painted(34,45),true);
    assert.equal(await verified.isChecked(),false);
    await verified.check();
    await button('清空').click();
    assert.equal(await painted(34,45),false);
    assert.equal(await confirm.isDisabled(),true);
    await paint(.65,.35,.61);
    assert.equal(await painted(34,45),false);
    assert.equal(await painted(130,52),true);
    assert.equal(await verified.isChecked(),false);
    await verified.check();
    assert.equal(await confirm.isEnabled(),true);
    await button('关闭蒙版工具').click();
    await mask.waitFor({state:'hidden'});
    assert.deepEqual(posts,[]);
    check('review-repair-rejects-wrong-source-and-never-sends-on-open-paint-or-cancel');
    setStage('review-repair-without-hint');
    showHint=false;
    await enter();
    await open.click();
    await page.getByRole('slider',{name:'蒙版画笔范围',disabled:false}).waitFor();
    assert.equal(await suggestion.count(),0);
    await paint(.4,.1,.85);
    assert.equal(await confirm.isDisabled(),true);
    await verified.check();
    assert.equal(await confirm.isEnabled(),true);
    await button('关闭蒙版工具').click();
    assert.deepEqual(posts,[]);
    check('review-repair-verifies-each-final-mask-with-or-without-a-hint');
    setStage('review-repair-submit-one-mask');
    showHint=true;
    await enter();
    await open.click();
    await suggestion.click();
    assert.equal(await verified.isChecked(),false);
    assert.equal(await confirm.isDisabled(),true);
    await verified.check();
    assert.deepEqual(posts,[]);
    await confirm.click();
    await page.getByRole('dialog').getByRole('alert').waitFor();
    assert.equal(submissions.length,1);
    const [input]=submissions;
    const exact=res=>new URL(res.url()).searchParams.get('mutationId')===input.mutationId && res.request().method()==='GET';
    assert.equal(await page.getByRole('textbox',{name:'蒙版修改说明'}).isDisabled(),true);
    assert.equal(await button('清空').isDisabled(),true);
    assert.equal(await button('撤销涂抹').isDisabled(),true);
    await paint(.65,.35,.61);
    assert.equal(await painted(130,52),false);
    const query=page.waitForResponse(exact);
    await button('检查上次修正').click();
    assert.equal((await query).status(),404);
    await page.getByRole('dialog').getByText(/修正请求尚未确认/).waitFor();
    assert.deepEqual(posts,[base+'/studio-image-tools']);
    assert.equal(input.operation,'inpaint');
    assert.deepEqual(input.target,target);
    assert.deepEqual(input.reviewOrigin,originLink);
    assert.equal(input.projectId,projectId);
    assert.equal(input.documentRevision,revision);
    assert.equal(input.decompositionRequestId,undefined);
    const dimensions=await page.evaluate(async src=>{
      const image=new Image();image.src=src;await image.decode();
      const canvas=document.createElement('canvas');
      canvas.width=image.naturalWidth;canvas.height=image.naturalHeight;
      const ctx=canvas.getContext('2d');ctx.drawImage(image,0,0);
      const pixels=ctx.getImageData(0,0,canvas.width,canvas.height).data;
      let incorrect=0;
      for(let y=0;y<canvas.height;y++)for(let x=0;x<canvas.width;x++){
        const i=4*(y*canvas.width+x), expected=x>=20&&x<50&&y>=12&&y<78?255:0;
        if(pixels[i]!==expected||pixels[i+1]!==expected||pixels[i+2]!==expected||pixels[i+3]!==255)incorrect++;
      }
      return [canvas.width,canvas.height,incorrect];
    },input.mask);
    assert.deepEqual(dimensions,[200,120,0]);
    check('review-repair-sends-one-confirmed-inpaint-with-origin-and-source-pixel-bounds');
    setStage('review-repair-recover-read-only');
    const journal='deepflare:image-tool-pending:'+JSON.stringify([fixture.userId,workspaceId,projectId]);
    const pending=()=>page.evaluate(key=>JSON.parse(localStorage.getItem(key)),journal);
    await button('关闭蒙版工具').click();
    await enter();
    await page.getByTestId('owned-notice').getByText(/只查原请求/).waitFor();
    await button('任务记录').click();
    const recover=button('检查上次图片编辑');
    await recover.waitFor();
    assert.deepEqual(await pending(),input);
    assert.deepEqual(posts,[base+'/studio-image-tools']);
    assert.equal(saved,canvas);
    const missing=page.waitForResponse(exact);
    await recover.click();
    assert.equal((await missing).status(),404);
    await page.getByText(/修正请求尚未确认/).first().waitFor();
    assert.deepEqual(await pending(),input);
    receiptAvailable=true;
    const read=page.waitForResponse(exact);
    await recover.click();
    await read;
    await recover.waitFor({state:'hidden'});
    assert.equal(await pending(),null);
    assert.deepEqual(posts,[base+'/studio-image-tools']);
    check('review-repair-unknown-result-survives-reload-and-recovers-with-only-a-read');
    setStage('review-repair-request-review');
    await button('复审修订图').waitFor();
    await page.locator('[data-testid=owned-editor][data-save-state=saved]').waitFor();
    const after=await contracts.decodeOwnedCanvas(saved);
    assert.equal(after.items.length,3);
    for (const item of doc.items) assert.equal(after.items.find(x=>x.id===item.id)?.assetSha256,item.assetSha256);
    const copy=after.items.find(x=>x.assetId===revised.assetId);
    assert.equal(copy.versionId,'repair-version');assert.equal(copy.assetSha256,revised.assetSha256);
    await button('复审修订图').click();
    await page.getByRole('region',{name:'确认照片审阅'}).getByText(/只看所选照片/).waitFor();
    await page.getByRole('button',{name:'确认审阅这张照片',disabled:false}).waitFor();
    await page.locator('[data-owned-id="'+copy.id+'"][data-selected=true]').waitFor();
    await button('返回画布').click();
    await button('复审修订图').waitFor();
    assert.deepEqual(posts,[base+'/studio-image-tools']);
    check('review-repair-recheck-opens-approval-without-sending-a-new-vision-request');
    assert.deepEqual(errors,[]);
  } finally { await page.close(); }
};
