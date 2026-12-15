'use strict';
// Real homepage handoff JavaScript, DOM events and IndexedDB in local Chromium.
// The editor and HTTP receipts are synthetic: no auth, SQL or provider evidence.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const {chromium} = require('playwright-core');
const root = path.resolve(__dirname,'..');
const reportPath = process.env.NOVART_HOME_CREATION_REPORT || path.join(root,'.novart-build/reports/home-creation-browser.json');
const homeSource = process.env.NOVART_HOME_SOURCE || path.join(root,'deploy/novart/studio/novart-owned-home-start.js');
const report = {scope:'Actual homepage handoff module with real DOM/IndexedDB; synthetic host/editor/HTTP receipts',realBackend:false,realOwnedEditor:false,providerCalls:0,checks:[],errors:[],externalRequests:[],passed:false};
let server,browser,page,stage='setup',dropCreationAck=false,rejectSave=false,uploadMode='success',delayUploadGet=0;
let checkMode='normal', refuseStart=false,unconfigured=false,loseCreate=false;
const releases=new Set();
const creates=new Map(),accepts=new Map(),uploads=new Map(),events=[];
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9YoAAAAASUVORK5CYII=','base64');
const json=(res,value)=>{res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(value));};
async function body(req){const chunks=[];for await(const chunk of req)chunks.push(chunk);return Buffer.concat(chunks).toString('utf8');}
function shell(){
  const html=fs.readFileSync(path.join(root,'apps/web/studio-shell/studio.html'),'utf8');
  const form=html.match(/<form id="ns-composer"[\s\S]*?<\/form>/)?.[0];assert(form);
  return `<!doctype html><html><meta charset="utf-8"><style>[hidden]{display:none!important}#hs-handoff{background:white;padding:20px}iframe{width:600px;height:180px}</style><body><div id="ns-home-mode-status"></div>${form}<button id="ns-create-blank">打开空白画布</button><p id="ns-create-status"></p><p id="hs-draft-note"></p><div id="hs-recovery" hidden></div><div id="hs-handoff" hidden></div><div id="ns-frames"><iframe id="editor" hidden></iframe></div><p id="notices"></p><script>window.__NOVART_PRODUCT__={workspaceId:'browser-workspace',imageNotice:${unconfigured?"'生图服务尚未配置。'":"null"}};</script><script src="/home-start-attachments.js"></script><script>
    let active=false,entry=null;const $=id=>document.getElementById(id);
    const node=(tag,classes,text)=>{const n=document.createElement(tag);n.className=classes||'';n.textContent=text||'';return n;};
    const host={node,button:(text,classes,action)=>{const n=node('button',classes,text);n.type='button';n.onclick=action;return n;},notify:text=>{$('notices').textContent=text;},legacyBlocked:()=>false,composing:()=>false,
      async api(url,value){const r=await fetch(url==='/compare/api/create'?'/fixture/create':url,value?{method:'POST',body:JSON.stringify(value)}:{});if(!r.ok)throw Error('unavailable');return r.json();},reloadProjects:async()=>{},project:id=>({projectId:id}),
      openProject(id){active=true;location.hash='/workspace/'+id;entry={id,ready:false,frame:$('editor')};entry.frame.hidden=false;entry.frame.src='/fixture/editor?projectId='+encodeURIComponent(id);},current:value=>active&&entry===value,goProjects(){active=false;},invalidateAssets(){},showRequirements(){},refreshImportedFrame(value){value.frame.src=value.frame.src;}};
    const home=window.testHome=createHomeStart(host);
    $('ns-composer').addEventListener('submit',event=>{event.preventDefault();void home.create();});
    $('ns-create-blank').onclick=()=>{$('notices').textContent='空白画布已打开';};
    addEventListener('message',event=>{if(event.source===entry?.frame.contentWindow&&event.origin===location.origin&&event.data.action==='ready'&&event.data.projectId===entry.id){entry.ready=true;void home.resume(entry);}});
  </script></body></html>`;
}
async function handle(req,res){
  const url=new URL(req.url,'http://127.0.0.1');
  if(url.pathname==='/'){res.setHeader('Content-Type','text/html; charset=utf-8');return res.end(shell());}
  if(url.pathname==='/home-start-attachments.js'){res.setHeader('Content-Type','application/javascript');return res.end(fs.readFileSync(homeSource));}
  if(url.pathname==='/fixture/create'){const input=JSON.parse(await body(req));events.push({action:'create',...input});if(!creates.has(input.requestId))creates.set(input.requestId,{projectId:'p-'+input.requestId});if(loseCreate){loseCreate=false;res.writeHead(502);return res.end('{}');}return json(res,creates.get(input.requestId));}
  if(url.pathname==='/studio/home-receipt'||url.pathname==='/studio/home-release'){
    const release=url.pathname==='/studio/home-release';
    assert.equal(req.method,release?'POST':'GET');
    const payload=release?JSON.parse(await body(req)):null;
    const id=payload?.requestId||url.searchParams.get('requestId'),create=events.find(e=>e.action==='create'&&e.requestId===id);
    events.push({action:release?'release':'check',id});
    if(!create||checkMode==='offline'){res.writeHead(503);return res.end('{}');}
    const checksum=require('node:crypto').createHash('sha256').update(JSON.stringify([create.projectName,create.brief])).digest('hex');
    const projectId=creates.get(id).projectId;
    if(release){
      assert.deepEqual(payload,{projectId,requestId:id,checksum});
      if(checkMode==='race') accepts.set(id,{requestId:id});
      if(!accepts.has(id))releases.add(id);
    }
    return json(res,{projectId,requestId:id,checksum:checkMode==='mismatch'?'0'.repeat(64):checksum,
      status:checkMode==='unknown'?'UNKNOWN':accepts.has(id)?'RUNNING':releases.has(id)?'RELEASED':'NOT_ACCEPTED'});
  }
  if(url.pathname==='/studio/material-upload'){
    if(req.method==='GET'&&delayUploadGet)await new Promise(resolve=>setTimeout(resolve,delayUploadGet));
    const raw=await body(req), mutationId=req.method==='POST'?raw.match(/name="mutationId"\r?\n\r?\n([^\r\n]+)/)?.[1]:url.searchParams.get('taskId')?.slice(5);
    assert(mutationId);const projectId=url.searchParams.get('projectId');const taskId='task-'+mutationId;
    const material={id:'material-'+mutationId,assetId:'asset-'+mutationId,assetSha256:'a'.repeat(64),kind:'image',mimeType:'image/png',fileName:'fixture.png',sizeBytes:png.length,width:1,height:1,url:'/api/workspaces/browser-workspace/assets/asset-'+mutationId+'/raw'};
    const receipt=uploads.get(mutationId)||{taskId,projectId,mutationId,status:uploadMode==='failed'?'FAILED':'SUCCEEDED',progress:uploadMode==='failed'?0:100,expiresAt:new Date(Date.now()+360000).toISOString(),...(uploadMode==='failed'?{error:'合成图片解码失败'}:{material})};
    assert.equal(receipt.projectId,projectId);uploads.set(mutationId,receipt);events.push({action:'upload',mutationId,method:req.method});
    if(uploadMode==='unknown'&&req.method==='POST')return json(res,{unreadable:'Synthetic accepted upload with missing receipt'});
    return json(res,receipt);
  }
  if(url.pathname==='/fixture/message'){
    const input=JSON.parse(await body(req));events.push(input);
    if(input.action==='start-creation'&&refuseStart)return json(res,{status:'failed',error:'对话还未就绪'});
    if(input.action==='start-creation'){if(!accepts.has(input.requestId))accepts.set(input.requestId,input);else assert.deepEqual(accepts.get(input.requestId),input);return json(res,{drop:dropCreationAck,status:'accepted'});}
    return json(res,{status:rejectSave?'failed':'saved',revision:1,error:rejectSave?'合成保存尚未确认':''});
  }
  if(url.pathname==='/fixture/editor'){
    const projectId=url.searchParams.get('projectId');res.setHeader('Content-Type','text/html; charset=utf-8');
    return res.end(`<!doctype html><meta charset="utf-8"><p>合成编辑器回执测试件</p><script>const projectId=${JSON.stringify(projectId)};parent.postMessage({type:'nv-studio',action:'ready',projectId},location.origin);addEventListener('message',async event=>{const d=event.data;if(event.source!==parent||event.origin!==location.origin||d.projectId!==projectId||!['insert-material','start-creation'].includes(d.action))return;const r=await(await fetch('/fixture/message',{method:'POST',body:JSON.stringify(d)})).json();if(!r.drop)parent.postMessage({type:'nv-studio',action:d.action+'-result',projectId,requestId:d.requestId,status:r.status,revision:r.revision,error:r.error},location.origin);});</script>`);
  }
  if(url.pathname==='/favicon.ico'){res.writeHead(204);return res.end();}res.writeHead(404);res.end();
}
function check(name){report.checks.push(name);console.log('PASS '+name);}
async function fresh(base){if(page)await page.context().close();const context=await browser.newContext();await context.route('**/*',route=>{const u=new URL(route.request().url());if(['http:','https:'].includes(u.protocol)&&u.origin!==base){report.externalRequests.push(u.hostname);return route.abort();}return route.continue();});page=await context.newPage();page.on('pageerror',error=>report.errors.push(error.message));await page.goto(base);await page.waitForFunction(()=>window.testHome?.snapshot().loaded);}
async function finished(){await page.waitForFunction(()=>!testHome.snapshot().submittedRequestId&&!testHome.snapshot().running.length);}
async function failedUpload(base,name='failed.png',brief='失败图片原需求必须保留'){
  await fresh(base);uploadMode='failed';await page.locator('#ns-home-brief').fill(brief);await page.locator('#hs-file-input').setInputFiles({name,mimeType:'image/png',buffer:png});await page.waitForFunction(()=>testHome.snapshot().attachmentCount===1&&!testHome.snapshot().recoveryPending);await page.locator('#ns-create').click();await page.locator('#hs-handoff[data-state="error"]').waitFor();await page.waitForFunction(()=>!testHome.snapshot().running.length);
}
async function recoveryRecord(){return page.evaluate(()=>new Promise((resolve,reject)=>{const request=indexedDB.open('novart-owned-home-start',1);request.onsuccess=()=>{const db=request.result,tx=db.transaction('draft','readonly'),value=tx.objectStore('draft').get('owned-home-start-v1:'+window.__NOVART_PRODUCT__.workspaceId);tx.oncomplete=()=>{db.close();resolve(value.result);};tx.onerror=()=>reject(new Error('Fixture could not read recovery'));};}));}
(async()=>{
  server=http.createServer((req,res)=>void handle(req,res).catch(error=>{report.errors.push(error.stack);res.writeHead(500);res.end();}));await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const base='http://127.0.0.1:'+server.address().port;
  browser=await chromium.launch({headless:true,...(process.env.NOVART_CHROMIUM_EXECUTABLE?{executablePath:process.env.NOVART_CHROMIUM_EXECUTABLE}:{}),args:['--disable-dev-shm-usage']});
  stage='empty-and-long-input';await fresh(base);await page.getByRole('button',{name:'生成图片',exact:true}).click();assert.equal(creates.size,0);await page.getByRole('button',{name:'打开空白画布'}).click();assert.equal(accepts.size,0);check('empty-and-blank-actions-do-not-generate');
  const long='😀'.repeat(2001);await page.locator('#ns-home-brief').fill(long);await page.getByRole('button',{name:'生成图片',exact:true}).click();assert.equal(await page.locator('#ns-home-brief').inputValue(),long);assert.equal(creates.size,0);await page.getByText('创作需求最多 4000 个字符，完整草稿仍保留。请缩短后再开始。',{exact:true}).waitFor();check('over-limit-input-is-kept-whole-with-readable-error');
  stage='text-only';await page.locator('#ns-home-brief').fill('日落时分的海边场景');await page.locator('#ns-create').click();await finished();assert.equal(creates.size,1);assert.equal(accepts.size,1);assert.equal(uploads.size,0);assert.equal([...accepts.values()][0].text,'日落时分的海边场景');assert.equal(await page.locator('#ns-home-brief').inputValue(),'');check('explicit-text-start-gets-one-accepted-conversation');
  stage='images-save-before-creation';await fresh(base);const before=events.length;await page.locator('#ns-home-brief').fill('参考图片做海边海报');await page.locator('#hs-file-input').setInputFiles({name:'fixture.png',mimeType:'image/png',buffer:png});await page.waitForFunction(()=>testHome.snapshot().attachmentCount===1&&!testHome.snapshot().recoveryPending);await page.locator('#ns-create').click();await finished();const trail=events.slice(before);assert.deepEqual(trail.map(item=>item.action),['create','upload','insert-material','start-creation']);assert.deepEqual(trail[3].referenceShapeIds,['shape:home-'+trail[2].requestId]);check('real-file-input-upload-and-save-ack-precede-first-creation');
  stage='image-only';await fresh(base);const count=accepts.size;await page.locator('#hs-file-input').setInputFiles({name:'reference.png',mimeType:'image/png',buffer:png});await page.getByRole('button',{name:'放入画布',exact:true}).waitFor();await page.locator('#ns-create').click();await finished();assert.equal(accepts.size,count);check('image-only-start-does-not-invent-a-paid-prompt');
  stage='save-failure';await fresh(base);rejectSave=true;await page.locator('#ns-home-brief').fill('保存确认后才生成');await page.locator('#hs-file-input').setInputFiles({name:'recover.png',mimeType:'image/png',buffer:png});await page.locator('#ns-create').click();await page.locator('#hs-handoff[data-state="error"]').waitFor();const acceptedBefore=accepts.size;assert.equal(await page.evaluate(()=>testHome.snapshot().attachmentCount),1);assert(await page.evaluate(()=>Boolean(testHome.snapshot().submittedRequestId)));rejectSave=false;await page.getByRole('button',{name:'继续确认',exact:true}).click();await finished();assert.equal(accepts.size,acceptedBefore+1);check('rejected-save-keeps-input-and-reference-until-explicit-recovery');
  stage='lost-receipt-refresh';await fresh(base);dropCreationAck=true;await page.locator('#ns-home-brief').fill('丢回执之后还是同一次创作');const acceptedCount=accepts.size;await page.locator('#ns-create').click();await page.waitForFunction(()=>document.querySelector('#hs-handoff strong')?.textContent==='正在开始创作');await new Promise(resolve=>setTimeout(resolve,80));assert.equal(accepts.size,acceptedCount+1);const requestId=await page.evaluate(()=>testHome.snapshot().submittedRequestId);await page.reload();await page.waitForFunction(()=>testHome.snapshot().loaded);dropCreationAck=false;
  await finished();assert.equal(accepts.size,acceptedCount+1);
  assert.equal(events.filter(event=>event.action==='start-creation'&&event.requestId===requestId).length,1);
  assert.match(await page.locator('#hs-recovery').textContent(),/已受理/);
  check('lost-ack-refresh-reads-server-without-replaying-editor-or-payment');
  async function refused(withImage=false){
    await fresh(base);refuseStart=true;
    await page.locator('#ns-home-brief').fill('保留茶壶和原包装，做一张主图');
    if(withImage){
      await page.locator('#hs-file-input').setInputFiles({name:'retain.png',mimeType:'image/png',buffer:png});
      await page.waitForFunction(()=>testHome.snapshot().attachmentCount===1&&!testHome.snapshot().recoveryPending);
    }
    await page.locator('#ns-create').click();
    await page.locator('#hs-handoff').getByRole('button',{name:'编辑需求'}).waitFor();
    refuseStart=false;
    return (await recoveryRecord()).submitted.requestId;
  }
  stage='restore-draft';const rejected=await refused(true),atReject=events.length;
  await page.reload();await page.locator('#ns-home-mode-status').getByRole('button',{name:'编辑需求'}).click();
  await finished();
  assert(releases.has(rejected));assert(!accepts.has(rejected));
  assert.deepEqual(events.slice(atReject).map(e=>e.action),['check','release']);
  assert.equal(await page.locator('#ns-home-brief').inputValue(),'保留茶壶和原包装，做一张主图');
  assert(await page.locator('#ns-home-brief').isEditable());
  const originalBytes=await page.evaluate(async()=>{
    const db=await new Promise(resolve=>{const r=indexedDB.open('novart-owned-home-start',1);r.onsuccess=()=>resolve(r.result);});
    const item=await new Promise(resolve=>{const r=db.transaction('draft').objectStore('draft').get('owned-home-start-v1:browser-workspace');r.onsuccess=()=>resolve(r.result.items[0]);});
    db.close();return Array.from(new Uint8Array(await item.file.arrayBuffer()));
  });
  assert.deepEqual(Buffer.from(originalBytes),png);
  assert.equal(await page.evaluate(()=>localStorage.getItem('novart-m24-home-brief')),'保留茶壶和原包装，做一张主图');
  check('refused-before-acceptance-can-release-and-keep-draft-and-source-file');
  stage='unknown-blocks-replay';const pendingId=await refused(),atPending=events.length;
  for(const state of ['offline','mismatch','unknown']){
    checkMode=state;
    await page.reload();await page.waitForFunction(()=>testHome.snapshot().loaded&&!testHome.snapshot().busy);
    assert.equal(await page.locator('#ns-create').textContent(),'核对状态');
    assert.equal(await page.getByText('编辑需求',{exact:true}).count(),0);
    await page.locator('#ns-create').click();await page.waitForFunction(()=>!testHome.snapshot().busy);
    assert.equal((await recoveryRecord()).submitted.requestId,pendingId);
    assert(!await page.locator('#ns-home-brief').isEditable());
  }
  assert(events.slice(atPending).every(e=>e.action==='check'));
  check('network-error-identity-mismatch-and-unknown-remain-read-only');
  checkMode='normal';await page.locator('#ns-create').click();await page.getByText('继续创作',{exact:true}).click();
  await finished();assert(accepts.has(pendingId));assert.equal(events.filter(e=>e.action==='create'&&e.requestId===pendingId).length,1);
  check('explicit-continue-reuses-original-project-and-request');
  stage='release-race';const late=await refused();checkMode='race';
  await page.locator('#hs-handoff').getByRole('button',{name:'编辑需求'}).click();
  await finished();assert(!releases.has(late));assert(accepts.has(late));
  assert.match(await page.locator('#hs-recovery').textContent(),/已受理/);
  check('late-acceptance-wins-over-draft-release');checkMode='normal';
  stage='unconfigured-resume';const neverSent=await refused(),beforeResume=events.length;
  unconfigured=true;await page.reload();
  await page.locator('#ns-home-mode-status').getByRole('button',{name:'编辑需求'}).waitFor();
  assert.equal(await page.getByRole('button',{name:'核对状态'}).count(),1);
  assert.equal(await page.getByRole('button',{name:'继续创作'}).count(),0);
  await page.locator('#ns-home-mode-status').getByRole('button',{name:'编辑需求'}).click();await finished();
  assert.deepEqual(events.slice(beforeResume).map(e=>e.action),['check','release']);
  assert(!accepts.has(neverSent));
  check('service-disabled-after-handoff-keeps-only-check-and-edit-with-no-resubmission');
  stage='missing-configuration';unconfigured=true;await fresh(base);
  await page.locator('#ns-home-brief').fill('未开通服务时保留原设计要求');
  const beforeSave=events.length;
  assert.match(await page.locator('#ns-home-mode-status').textContent(),/生图服务尚未配置/);
  await page.getByRole('button',{name:'保存到项目'}).click();await finished();
  assert.deepEqual(events.slice(beforeSave).map(e=>e.action),['create']);
  assert.equal(events.at(-1).brief,'未开通服务时保留原设计要求');
  check('missing-image-service-saves-the-brief-without-posting-to-a-model');
  unconfigured=false;stage='create-ack-lost';await fresh(base);loseCreate=true;
  const beforeLost=events.length;await page.locator('#ns-home-brief').fill('找回已建项目');
  await page.locator('#ns-create').click();
  await page.waitForFunction(()=>!testHome.snapshot().busy&&testHome.snapshot().canEndHandoff);
  assert.deepEqual(events.slice(beforeLost).map(e=>e.action),['create','check']);
  assert.equal((await recoveryRecord()).submitted.projectId,creates.get(events[beforeLost].requestId).projectId);
  check('a-lost-project-response-is-recovered-by-id-without-resubmitting');
  stage='failed-upload-visible-and-removable';await failedUpload(base);const failureDraft=await recoveryRecord(),failedProject=failureDraft.submitted.projectId,failedUploadId=failureDraft.items[0].id;const failureAccepted=accepts.size,failCreated=creates.size;
  report.failureReproduction={cardText:await page.locator('.hs-file-state').innerText(),cardState:await page.locator('.hs-attachment').getAttribute('data-state'),removeDisabled:await page.getByRole('button',{name:'移除 failed.png',exact:true}).isDisabled(),blankDisabled:await page.locator('#ns-create-blank').isDisabled(),overlay:await page.locator('#hs-handoff').innerText(),submissionRetained:Boolean(failureDraft.submitted),originalFileRetained:await page.evaluate(()=>new Promise(resolve=>{const q=indexedDB.open('novart-owned-home-start',1);q.onsuccess=()=>{const db=q.result,tx=db.transaction('draft','readonly'),r=tx.objectStore('draft').get('owned-home-start-v1:'+window.__NOVART_PRODUCT__.workspaceId);tx.oncomplete=()=>{db.close();resolve(r.result.items[0].file instanceof Blob&&r.result.items[0].file.size>0);};};}))};
  if(process.env.NOVART_HOME_FAILURE_SCREENSHOT)await page.screenshot({path:process.env.NOVART_HOME_FAILURE_SCREENSHOT});
  assert.equal(report.failureReproduction.cardState,'error');assert.match(report.failureReproduction.cardText,/失败/);assert.equal(report.failureReproduction.removeDisabled,false);assert.equal(accepts.size,failureAccepted);assert.equal((report.failureReproduction.overlay.match(/原图仍保留/g)||[]).length<=1,true);check('terminal-upload-failure-is-visible-and-removable-without-duplicate-retention-text');
  stage='failed-upload-remove-unblocks-home';await page.getByRole('button',{name:'移除 failed.png',exact:true}).click();await page.waitForFunction(()=>!testHome.snapshot().submittedRequestId&&!testHome.snapshot().recoveryPending);assert.equal(await page.locator('.hs-attachment').count(),0);assert.equal(await page.locator('#ns-create-blank').isEnabled(),true);assert.equal(await page.locator('#ns-home-brief').inputValue(),'失败图片原需求必须保留');assert.equal(creates.size,failCreated);assert.equal(accepts.size,failureAccepted);assert([...creates.values()].some(p=>p.projectId===failedProject));assert.equal(uploads.get(failedUploadId).status,'FAILED');await page.locator('#ns-create-blank').click();await page.getByText('空白画布已打开',{exact:true}).waitFor();await page.reload();await page.waitForFunction(()=>testHome.snapshot().loaded);assert.equal(await page.locator('#ns-create-blank').isEnabled(),true);assert.equal(await page.evaluate(()=>testHome.snapshot().submittedRequestId),null);check('remove-last-failed-reference-releases-home-without-deleting-project-or-starting-generation');
  stage='failed-upload-refresh-rechecks-server';await failedUpload(base,'refresh-failed.png');const beforeRefresh=events.length;delayUploadGet=500;await page.reload();await page.waitForFunction(()=>testHome.snapshot().loaded);assert.equal(await page.getByRole('button',{name:'移除 refresh-failed.png',exact:true}).isDisabled(),true);await page.waitForFunction(()=>!testHome.snapshot().checkingRecovery);delayUploadGet=0;await page.locator('#ns-create').click();await page.locator('#hs-handoff[data-state="error"]').waitFor();await page.waitForFunction(()=>!testHome.snapshot().running.length);assert.equal(await page.getByRole('button',{name:'移除 refresh-failed.png',exact:true}).isEnabled(),true);const refreshedReads=events.slice(beforeRefresh).filter(e=>e.action==='upload');assert(refreshedReads.length>0);assert(refreshedReads.every(e=>e.method==='GET'));check('refreshed-failed-upload-is-read-before-removal-without-reposting-file');
  stage='failed-upload-end-retains-original-and-project';const beforeEnd=await recoveryRecord(),endAccepted=accepts.size,endCreated=creates.size;await page.getByRole('button',{name:'结束交接并进入项目',exact:true}).click();await page.waitForFunction(()=>!testHome.snapshot().submittedRequestId&&!testHome.snapshot().recoveryPending);const afterEnd=await recoveryRecord();assert.equal(afterEnd.items.length,1);assert.notEqual(afterEnd.items[0].id,beforeEnd.items[0].id);assert.equal(await page.locator('#ns-home-brief').inputValue(),beforeEnd.submitted.brief);assert.equal(await page.locator('#editor').evaluate(frame=>frame.inert),false);assert.equal(await page.locator('#hs-handoff').isVisible(),false);assert.equal(accepts.size,endAccepted);assert.equal(creates.size,endCreated);assert([...creates.values()].some(p=>p.projectId===beforeEnd.submitted.projectId));assert.equal(await page.locator('#ns-create-blank').isEnabled(),true);await page.reload();await page.waitForFunction(()=>testHome.snapshot().loaded);assert.equal(await page.locator('.hs-attachment').count(),1);assert.equal(await page.evaluate(()=>testHome.snapshot().submittedRequestId),null);check('ending-confirmed-failed-handoff-retains-original-file-and-project-and-releases-frame');
  stage='failed-upload-retry-new-upload-same-creation';await failedUpload(base,'retry-failed.png');const beforeRetry=await recoveryRecord(),retryAccepted=accepts.size,retryCreated=creates.size,uploadEvents=events.length;uploadMode='success';await page.getByRole('button',{name:'重新上传失败图片',exact:true}).click();await finished();const retryPosts=events.slice(uploadEvents).filter(e=>e.action==='upload'&&e.method==='POST');assert.equal(retryPosts.length,1);assert.notEqual(retryPosts[0].mutationId,beforeRetry.items[0].id);assert.equal(accepts.size,retryAccepted+1);assert(accepts.has(beforeRetry.submitted.requestId));assert.equal(creates.size,retryCreated);await page.reload();await page.waitForFunction(()=>testHome.snapshot().loaded);assert.equal(accepts.size,retryAccepted+1);assert.equal(events.slice(uploadEvents).filter(e=>e.action==='upload'&&e.method==='POST').length,1);check('explicit-failed-upload-retry-uses-new-upload-identity-and-original-single-creation');
  stage='failed-upload-idb-rejection';await failedUpload(base,'quota-failed.png');const beforeQuota=await recoveryRecord();await page.evaluate(()=>{window.__originalRecoveryPut=IDBObjectStore.prototype.put;IDBObjectStore.prototype.put=function(){throw new DOMException('Synthetic quota failure','QuotaExceededError');};});await page.getByRole('button',{name:'移除 quota-failed.png',exact:true}).click();await page.waitForFunction(()=>Boolean(testHome.snapshot().recoveryError));assert.equal(await page.locator('.hs-attachment').count(),1);assert.equal((await recoveryRecord()).submitted.requestId,beforeQuota.submitted.requestId);assert.equal((await recoveryRecord()).items[0].id,beforeQuota.items[0].id);assert.equal(await page.evaluate(()=>testHome.snapshot().submittedRequestId),beforeQuota.submitted.requestId);await page.evaluate(()=>{IDBObjectStore.prototype.put=window.__originalRecoveryPut;});await page.getByRole('button',{name:'移除 quota-failed.png',exact:true}).click();await page.waitForFunction(()=>!testHome.snapshot().submittedRequestId&&!testHome.snapshot().recoveryPending);check('failed-removal-persistence-keeps-file-and-submission-until-storage-recovers');
  stage='unknown-upload-not-removable';await fresh(base);uploadMode='unknown';await page.locator('#ns-home-brief').fill('未知上传确认前不得重复生图');await page.locator('#hs-file-input').setInputFiles({name:'unknown.png',mimeType:'image/png',buffer:png});await page.locator('#ns-create').click();await page.locator('#hs-handoff[data-state="error"]').waitFor();await page.waitForFunction(()=>!testHome.snapshot().running.length);const unknown=await recoveryRecord(),unknownAccepted=accepts.size,unknownCreates=creates.size,unknownUploads=uploads.size;assert.equal(await page.getByRole('button',{name:'移除 unknown.png',exact:true}).isDisabled(),true);const finishUnknown=page.getByRole('button',{name:'结束交接并进入项目',exact:true});assert.equal(Boolean(await finishUnknown.count()&&await finishUnknown.isEnabled()),false);await page.reload();await page.waitForFunction(()=>testHome.snapshot().loaded);assert.equal(await page.getByRole('button',{name:'移除 unknown.png',exact:true}).isDisabled(),true);const pendingEnd=page.getByRole('button',{name:'结束交接，保留项目',exact:true});assert.equal(Boolean(await pendingEnd.count()&&await pendingEnd.isEnabled()),false);uploadMode='success';await page.locator('#ns-create').click();await finished();assert.equal(uploads.size,unknownUploads);assert.equal(creates.size,unknownCreates);assert.equal(accepts.size,unknownAccepted+1);assert(accepts.has(unknown.submitted.requestId));const unknownPosts=events.filter(e=>e.action==='upload'&&e.mutationId===unknown.items[0].id&&e.method==='POST');assert.equal(unknownPosts.length,2);check('unknown-upload-remains-frozen-through-refresh-and-reconciles-the-same-identity');
  // Real IndexedDB migration, with existing project membership supplied by the fixture server.
  const legacyProject=[...creates.values()][0].projectId;
  async function seedLegacy(projectId){await page.evaluate(async projectId=>{
    const db=await new Promise(resolve=>{const r=indexedDB.open('novart-owned-home-start',1);r.onsuccess=()=>resolve(r.result);});
    await new Promise((resolve,reject)=>{const tx=db.transaction('draft','readwrite'),store=tx.objectStore('draft');store.delete('owned-home-start-v1:browser-workspace');
      store.put({version:1,items:[],submitted:{requestId:crypto.randomUUID(),projectId,brief:'legacy migration fixture',projectName:'legacy'}},'owned-home-start-v1');
      tx.oncomplete=resolve;tx.onabort=()=>reject(new Error('seed aborted'));});db.close();
  },projectId);}
  async function allDrafts(){return page.evaluate(()=>new Promise(resolve=>{const r=indexedDB.open('novart-owned-home-start',1);r.onsuccess=()=>{const db=r.result,tx=db.transaction('draft','readonly'),s=tx.objectStore('draft'),keys=s.getAllKeys(),values=s.getAll();tx.oncomplete=()=>{db.close();resolve(Object.fromEntries(keys.result.map((k,i)=>[k,values.result[i]])));};};}));}
  stage='legacy-unknown-brand';await fresh(base);await seedLegacy(null);await page.reload();await page.waitForFunction(()=>testHome.snapshot().loaded);
  let drafts=await allDrafts();assert(drafts['owned-home-start-v1']);assert.equal(drafts['owned-home-start-v1:browser-workspace'],undefined);assert.equal(await page.evaluate(()=>testHome.hasDraft()),false);check('unscoped-legacy-recovery-is-preserved-without-claiming-current-brand');
  stage='legacy-cross-tab-migration';await seedLegacy(legacyProject);const sibling=await page.context().newPage();await Promise.all([page.reload(),sibling.goto(base)]);
  await Promise.all([page.waitForFunction(()=>testHome.snapshot().loaded),sibling.waitForFunction(()=>testHome.snapshot().loaded)]);
  drafts=await allDrafts();assert.equal(drafts['owned-home-start-v1'],undefined);assert.equal(drafts['owned-home-start-v1:browser-workspace'].submitted.projectId,legacyProject);
  assert.equal(await page.evaluate(()=>testHome.snapshot().submittedRequestId),await sibling.evaluate(()=>testHome.snapshot().submittedRequestId));await sibling.close();check('two-tabs-migrate-one-confirmed-project-with-one-atomic-record');
  stage='legacy-abort-rolls-back';await seedLegacy(legacyProject);await page.addInitScript(()=>{const put=IDBObjectStore.prototype.put;IDBObjectStore.prototype.put=function(value,key){const r=put.call(this,value,key);if(key==='owned-home-start-v1:browser-workspace'&&value?.submitted?.brief==='legacy migration fixture')r.addEventListener('success',()=>this.transaction.abort());return r;};});
  await page.reload();await page.waitForFunction(()=>testHome.snapshot().loaded);drafts=await allDrafts();assert(drafts['owned-home-start-v1']);assert.equal(drafts['owned-home-start-v1:browser-workspace'],undefined);assert.equal(await page.evaluate(()=>testHome.snapshot().recoveryBlocked),true);check('aborted-migration-preserves-original-and-rolls-back-destination');
  assert.deepEqual(report.errors,[]);assert.deepEqual(report.externalRequests,[]);report.passed=true;
})().catch(error=>{report.fatal={stage,message:error.message,stack:error.stack};process.exitCode=1;}).finally(async()=>{await browser?.close();if(server)await new Promise(resolve=>server.close(resolve));fs.mkdirSync(path.dirname(reportPath),{recursive:true});fs.writeFileSync(reportPath,JSON.stringify(report,null,2));console.log(JSON.stringify({passed:report.passed,checks:report.checks.length,reportPath,fatal:report.fatal,errors:report.errors}));});
