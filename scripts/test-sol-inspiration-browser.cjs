/* Local integration of the real inspiration handoff and native Sol desk.
 * node scripts/test-sol-inspiration-browser.cjs
 * No listening server, real account, provider, Worker, or network access.
 * Only the navigation trigger, session identity, API and receipts are fixtures. */
'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const path = require('node:path');
const {createRequire} = require('node:module');
const {spawnSync} = require('node:child_process');
const {chromium} = require('playwright-core');

const web = path.resolve(__dirname, '../apps/web');
const fromWeb = createRequire(path.join(web, 'package.json'));
const fromVite = createRequire(createRequire(fromWeb.resolve('vitest/package.json')).resolve('vite/package.json'));
const origin = 'http://127.0.0.1:26492';
const scope = {workspaceId:'studio', projectId:'journey', userId:'owner'};
const {workspaceId,projectId,userId} = scope;
const workspace = '/api/workspaces/'+workspaceId;
const project = workspace+'/projects/'+projectId;
const endpoint = project+'/sol-poster-brief';
const question = '深色产品放在黑底上，怎样用边光勾出轮廓又不抢主体？';
const source = {libraryId:'team-library',caseId:'night-light',revision:3};
const slot = 'deepflare:sol-inspiration:v1:';
const draftKey = 'deepflare:sol-draft:v1:plan:'+JSON.stringify([workspaceId,projectId,userId]);
const hash = bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
const material = {id:'product',assetId:'product',assetSha256:hash(png),fileName:'speaker.png',mimeType:'image/png',sizeBytes:png.length,
  width:1,height:1,url:workspace+'/assets/product/raw',kind:'image'};
const target = {shapeId:'shape:speaker',assetSha256:material.assetSha256};
const alternate = 'shape:another-speaker';
const receipt = {
  id:'brief-method',mutationId:crypto.randomUUID(),status:'SUCCEEDED',methodAccess:'check',
  target,documentRevision:7,contextRevision:0,product:'扬声器',brand:'测试品牌',createdAt:new Date().toISOString(),
  conversation:{message:'给三色音箱做一组系列图',audience:'',question:null,resumed:false,reusedDirection:false},
  result:null,error:null,
};
const method = {methodId:'em_'+'c'.repeat(32),version:4,validation:'hypothesis',
  application:'让三张图的产品轮廓落在同一条线上。',check:'缩到列表图确认同系列仍可辨认。'};
const review = {recommendation:'保留相同的视角，用侧光区分材质。',methodUses:[method],
  editInstruction:null,evidence:[],versionId:null,checkedHash:null};

// The generic panel harness cannot pass an inspiration pointer or reproduce
// selection changes. Build the complete client and click real canvas objects.
async function bundle() {
  const entry = [
    'import React from "react"; import {createRoot} from "react-dom/client";',
    'import {OwnedEditorClient} from "./src/components/owned-canvas/OwnedEditorClient";',
    'import {openSolInspiration} from "./src/lib/sol-inspiration-handoff";',
    'import {emptyOwnedDocument,assignOwnedImageNames} from "./src/lib/owned-canvas-model";',
    'import {encodeOwnedCanvas} from "./src/lib/owned-canvas-codec";',
    'if(location.pathname==="/inspiration"){',
    '  window.prepareDocument=async ({material,ids})=>{const doc=emptyOwnedDocument();',
    '    ids.forEach((id,i)=>doc.items.push({id,parentId:doc.pageId,kind:"image",x:i*270,y:0,w:220,h:220,',
    '      rotation:0,opacity:1,assetId:material.assetId,assetSha256:material.assetSha256,url:material.url}));',
    '    return encodeOwnedCanvas(assignOwnedImageNames(doc));};',
    '  window.go=openSolInspiration;',
    '}else{',
    '  const params=new URLSearchParams(location.search);',
    '  createRoot(document.getElementById("root")).render(<OwnedEditorClient {...window.identity}',
    '    inspirationId={params.get("inspiration")??undefined} initialSurface="canvas" solBriefEnabled projectName="灵感实验"/>);',
    '}',
  ].join('\n');
  const build = await fromVite('esbuild').build({stdin:{contents:entry,resolveDir:web,loader:'tsx'},bundle:true,
    write:false,outfile:'app.js',jsx:'automatic',tsconfig:path.join(web,'tsconfig.json'),platform:'browser',
    define:{'process.env.NODE_ENV':'"production"','process.env':'{}'},logLevel:'silent'});
  const tokens = spawnSync(process.execPath,[path.join(web,'node_modules/tailwindcss/lib/cli.js'),
    '-i','packages/ui/src/styles.css','-c','apps/web/tailwind.config.ts','--content',
    'apps/web/src/components/owned-canvas/*.{ts,tsx},apps/web/src/components/writing-workbench/*.{ts,tsx},packages/ui/src/**/*.{ts,tsx}'],
    {cwd:path.resolve(web,'../..'),encoding:'utf8',timeout:60000});
  assert.equal(tokens.status,0,tokens.stderr);
  return {js:build.outputFiles.find(f=>f.path.endsWith('.js')).text,
    css:tokens.stdout+'\n'+build.outputFiles.find(f=>f.path.endsWith('.css')).text};
}

async function run(browser,assets) {
  const ctx = await browser.newContext({viewport:{width:1440,height:940},serviceWorkers:'block'});
  const errors = [], checks = [], caseReads = [], methodCalls = [];
  const sent=[];
  const references=[{...source,imageId:'cover',aspect:'光线',note:'保留暗部',avoid:'照搬标志'},
    {...source,imageId:'detail',aspect:'材质'},{...source,libraryId:'other-library',aspect:'构图'}];
  const page = await ctx.newPage();
  const check = name=>checks.push(name);
  page.setDefaultTimeout(7500);
  page.on('pageerror',error=>errors.push(error.message));
  let canvas, owner=userId, methods=true, cardMode='live', caseGate, methodMode='live', ticket, rows=[];
  const headers = {'X-Sol-Conversation':'1','X-Sol-Agent':'1','X-Sol-Pilot':'1',
    'X-Sol-Pilot-Budget':JSON.stringify(Object.fromEntries(['text','generate','edit','vision'].map(k=>[k,{limit:8,used:0,state:'available'}])))};
  const fixtures = {
    '/studio/materials':[material],'/studio/material-upload':{tasks:[]},
    '/studio/generation':{requests:[]},'/studio/decomposition':{requests:[]},
    '/studio/draft':{projectId,revision:0,inputForm:null,updatedAt:null,referenceIssues:[]},
    '/workflow':{projectId,revision:0,mode:'generate',target:null,references:[],updatedAt:null,issues:[]},
    '/workflow/assets':{projectId,assets:[target.shapeId,alternate].map(shapeId=>({...target,shapeId,name:material.fileName,
      width:220,height:220,valid:true,mime:material.mimeType})),issues:[]},
    [project+'/studio-conversation']:{messages:[],nextCursor:null,draft:null},
    [project+'/studio-project-context']:{projectId,revision:0,facts:{goal:'',audience:'',approvedCopy:'',visualRequirements:''},
      materials:[],master:null,updatedAt:null,issues:[]},
    [project+'/studio-image-tools']:{revision:'studio-image-tools-r1',removeBackground:{available:false,reason:'Fixture'},
      inpaint:{available:false,reason:'Fixture'},maskConvention:'white-edit-black-preserve',maxMaskBytes:1048576,maxPixels:16777216},
    '/api/studio/brand-knowledge/status':{workspaceId,brandName:'测试品牌',applicationEnabled:true,confirmedCount:0,draftCount:0,savedDraftAvailable:false},
  };
  async function intercept(route) {
    const req=route.request(), url=new URL(req.url()), key=url.pathname;
    assert.equal(url.origin,origin,'External request blocked');
    if(key===endpoint && req.method()==='POST' && url.search==='?methodCheck=1') {
      assert.equal(req.headers()['x-novart-user'],owner);
      const body=req.postDataJSON();
      methodCalls.push(body);
      if(!Object.hasOwn(body,'ticket')){
        assert.deepEqual(body,{briefId:receipt.id});
        ticket=crypto.randomUUID();
        return route.fulfill({status:202,json:{ticket}});
      }
      assert.deepEqual(body,{briefId:receipt.id,ticket});
      if(methodMode==='revoked')return route.fulfill({status:403,json:{error:'已撤回'}});
      if(methodMode==='different-ticket')return route.fulfill({status:202,json:{ticket:crypto.randomUUID()}});
      return route.fulfill({json:{...receipt,methodAccess:'verified',review,
        ...(methodMode==='mismatch' && {documentRevision:receipt.documentRevision+1})}});
    }
    if(key===endpoint && req.method()==='POST' && !url.search){
      assert.equal(req.headers()['x-novart-user'],owner);
      assert.equal(req.headers()['x-sol-inspiration'],'1');
      sent.push(req.postDataJSON());
      return route.fulfill({status:409,json:{error:'参考案例已撤回，请重新选择。'}});
    }
    assert.equal(req.method(),'GET','Unexpected write to '+key);
    if(key==='/app.js')return route.fulfill({contentType:'application/javascript',body:assets.js});
    if(key==='/app.css')return route.fulfill({contentType:'text/css',body:assets.css});
    if(key==='/inspiration'||key==='/studio-editor')return route.fulfill({contentType:'text/html',
      body:'<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body style="margin:0"><div id="root"></div>'+
        '<script>window.identity='+JSON.stringify({...scope,userId:owner})+'</script><script src="/app.js"></script>'});
    if(key===endpoint){
      assert.equal(req.headers()['x-novart-user'],owner);
      return route.fulfill({headers:{...headers,'X-Sol-Omni-Methods':methods?'1':'0'},json:rows});
    }
    if(key===workspace+'/inspiration/cases/'+source.caseId){
      assert.equal(req.headers()['x-novart-user'],owner);
      const libraryId=url.searchParams.get('libraryId');
      assert.ok(libraryId===source.libraryId || libraryId==='other-library');
      assert.deepEqual(Object.fromEntries(url.searchParams),{libraryId,revision:String(source.revision)});
      caseReads.push(cardMode);
      if(caseGate)await caseGate;
      if(cardMode==='denied')return route.fulfill({status:403,json:{error:'权限已撤回'}});
      return route.fulfill({json:{...source,libraryId,title:'黑夜中的音箱',summary:'测试资料',brandOrTeam:'测试品牌',
        analysisAllowed:cardMode!=='revoked',tags:{},images:(cardMode==='missing'?['cover']:['cover','detail']).map(imageId=>({imageId,url:'/fixture/'+imageId})),sources:[],claims:[],
        ...(cardMode==='changed' && {revision:4})}});
    }
    if(key===material.url)return route.fulfill({contentType:'image/png',body:png});
    if(key===project+'/editor-document')return route.fulfill({json:{workspaceId,projectId,canvas,format:'novart-native-v1',
      revision:7,checksum:hash(canvas),updatedAt:new Date().toISOString(),readOnly:false}});
    if(Object.hasOwn(fixtures,key))return route.fulfill({json:fixtures[key]});
    if(/^\/(brand|fonts)\//.test(key)||key==='/favicon.ico')return route.fulfill({status:204});
    throw new Error('Missing local fixture '+key);
  }
  await ctx.route('**/*',async route=>{
    try {await intercept(route);}
    catch(error){errors.push(error.message);await route.abort().catch(()=>{});}
  });
  const draft=page.getByRole('region',{name:'来自灵感页的草稿'});
  const editor=page.getByRole('textbox',{name:'设计需求',exact:true});
  const button=draft.getByRole('button',{name:'填入设计方案'});
  const item=id=>page.locator('[data-owned-id="'+id+'"]');
  const pick=async(id=target.shapeId)=>{
    await item(id).click();
    await page.locator('[data-owned-id="'+id+'"][data-selected=true]').waitFor();
  };
  const notes=page.getByRole('region',{name:'Omni 方法研究'});
  const valid=()=>assert.deepEqual(errors,[]);
  async function enter({useCase=false,board=false,researchId,expired=false,identity=userId,preserve=false}={}) {
    await page.goto(origin+'/inspiration');
    owner=identity;
    if(!canvas)canvas=await page.evaluate(input=>window.prepareDocument(input),{material,ids:[target.shapeId,alternate]});
    await page.evaluate(({input,expired,preserve})=>{
      if(!preserve){sessionStorage.clear();localStorage.clear();}
      if(expired){const now=Date.now();Date.now=()=>now-31*60000;}
      window.go(input);
    },{input:{...scope,question,...(useCase&&{source}),...(board&&{references}),
      ...(researchId&&{researchId,references:[{...source,aspect:'整体'}]})},expired,preserve});
    await page.waitForURL(origin+'/studio-editor?**');
    const url=new URL(page.url()),id=url.searchParams.get('inspiration');
    assert.match(id,/^[0-9a-f-]{36}$/);
    assert.deepEqual(Object.fromEntries(url.searchParams),{workspaceId,projectId,surface:'canvas',inspiration:id});
    await page.getByTestId('owned-canvas').waitFor();
    await draft.waitFor();
    await editor.waitFor();
    valid();
    return id;
  }
  try {
    const id=await enter();
    await draft.getByText(question,{exact:true}).waitFor();
    await draft.getByText(/请先在画布上选择一张商品图/).waitFor();
    assert.equal(await editor.inputValue(),'');
    assert.ok(await button.isDisabled());
    assert.equal(caseReads.length+methodCalls.length,0);
    await pick();
    await button.click();
    await draft.waitFor({state:'detached'});
    assert.equal(new URL(page.url()).searchParams.has('inspiration'),false);
    assert.equal(await page.evaluate(key=>sessionStorage.getItem(key),slot+id),null);
    const text=await editor.inputValue();
    assert.ok(text.startsWith(question+'\n'));
    assert.match(text,/Omni.*只给文字建议/);
    const saved=await page.evaluate(key=>JSON.parse(sessionStorage.getItem(key)),draftKey);
    assert.deepEqual(saved.current,{text,pin:{ids:[target.shapeId],revision:7},research:'deep'});
    assert.equal(caseReads.length+methodCalls.length,0);
    check('同一标签页打开真实画布，选定商品后保留当前版本、文字和深度研究模式，不发送');
    const previous='先保留原来的副标题';
    await editor.fill(previous);
    const ignored=await enter({preserve:true});
    await pick();
    await draft.getByText(/已保留原草稿/).waitFor();
    assert.ok(await button.isDisabled());
    await draft.getByRole('button',{name:'忽略'}).click();
    await draft.waitFor({state:'detached'});
    assert.equal(await editor.inputValue(),previous);
    assert.equal(await page.evaluate(key=>sessionStorage.getItem(key),slot+ignored),null);
    check('保留当前项目未发送的文字，忽略只移除灵感指针');
    methods=false;
    await enter();
    await draft.getByText(/暂未开放 Omni 方法检索/).waitFor();
    assert.equal(await editor.inputValue(),'');
    await pick();
    await draft.getByRole('button',{name:'仅填入问题'}).click();
    await draft.waitFor({state:'detached'});
    assert.equal(await editor.inputValue(),question);
    assert.equal(methodCalls.length,0);
    methods=true;
    check('方法检索关闭时明确告知，未调用方法或发送请求');
    for(const options of [{identity:'another-owner'},{expired:true}]){
      await enter({useCase:true,...options});
      await draft.getByRole('alert').filter({hasText:/已过期或账号、项目已切换/}).waitFor();
      assert.equal(await button.count(),0);
      assert.equal(await page.getByText(question,{exact:true}).count(),0);
      assert.equal(await editor.inputValue(),'');
      assert.equal(caseReads.length,0);
      check(options.expired?'过期草稿不泄露问题或读取案例':'切换账号后不泄露问题或读取案例');
    }
    await enter({useCase:true});
    await pick();
    for(const mode of ['denied','revoked','changed']){
      cardMode=mode;
      const response=page.waitForResponse(res=>res.url().includes('/inspiration/cases/'));
      await button.click();
      await response;
      await draft.getByRole('alert').waitFor();
      assert.equal(caseReads.at(-1),mode);
      assert.equal(await editor.inputValue(),'');
    }
    check('案例权限撤回、禁用分析、版本变化均不填入');
    cardMode='live';
    let release;
    caseGate=new Promise(resolve=>{release=resolve;});
    await button.click();
    await draft.getByText('核对中…').waitFor();
    await pick(alternate);
    release();caseGate=null;
    await draft.getByText(/选区或草稿已变化/).waitFor();
    assert.equal(await editor.inputValue(),'');
    check('核对途中切换画布选区，不串到另一张图');
    caseGate=new Promise(resolve=>{release=resolve;});
    await button.click();
    await draft.getByText('核对中…').waitFor();
    const manual='保留我刚刚输入的内容';
    await editor.fill(manual);
    release();caseGate=null;
    await draft.getByText(/选区或草稿已变化/).waitFor();
    assert.equal(await editor.inputValue(),manual);
    assert.ok(await button.isDisabled());
    await editor.fill('');
    check('案例请求途中开始输入，用户文字优先');
    await button.click();
    await draft.waitFor({state:'detached'});
    assert.equal(await editor.inputValue(),question);
    assert.deepEqual(caseReads,['denied','revoked','changed','live','live','live']);
    assert.equal(methodCalls.length,0);
    assert.equal((await page.evaluate(key=>JSON.parse(sessionStorage.getItem(key)).current,draftKey)).inspiration[0].caseId,source.caseId);
    check('旧版单案例草稿升级为精确引用，保留原库、案例和版本');
    await enter({board:true});
    await pick();
    cardMode='missing';
    await button.click();
    await draft.getByRole('alert').waitFor();
    assert.equal(await editor.inputValue(),'');
    cardMode='live';
    const reads=caseReads.length;
    await button.click();
    await draft.waitFor({state:'detached'});
    assert.equal(caseReads.length,reads+2);
    assert.equal(await editor.inputValue(),question);
    const edited=question+'\n再比较侧光与逆光。';
    await editor.fill(edited);
    const readDraft=()=>page.evaluate(key=>JSON.parse(sessionStorage.getItem(key)).current,draftKey);
    assert.deepEqual((await readDraft()).inspiration,references);
    await page.reload();
    await editor.waitFor();
    await pick();
    await page.getByText(/保留暗部/).waitFor();
    assert.equal(await editor.inputValue(),edited);
    assert.equal(sent.length,0);
    await page.locator('.sd-send:visible').click();
    await page.getByText(/参考案例已撤回/).waitFor();
    assert.equal(sent.length,1);
    assert.deepEqual(sent[0].conversation,{message:edited,access:'suggest',inspiration:references});
    assert.deepEqual(sent[0].target,target);
    assert.deepEqual((await readDraft()).inspiration,references);
    assert.ok(!await page.evaluate(()=>JSON.stringify(Object.entries(localStorage)).includes('保留暗部')));
    await page.getByRole('button',{name:'移除本次参考，保留文字'}).click();
    assert.equal((await readDraft()).inspiration,undefined);
    assert.equal(await editor.inputValue(),edited);
    check('同名案例、不同库与逐图要求经刷新仍保持顺序，手动发送仅限文字，撤权不重发并能移除引用');
    const researchId='cma1234567890123456789012';
    await enter({researchId});
    await pick();
    await button.click();
    await draft.waitFor({state:'detached'});
    await editor.fill('');
    assert.equal((await readDraft()).researchId,researchId);
    assert.ok(await page.locator('.sd-send:visible').isDisabled());
    await page.reload();
    await editor.waitFor();
    await pick();
    await page.getByText(/附带已选择的研究摘要/).waitFor();
    assert.equal(await editor.inputValue(),'');
    await editor.fill(edited);
    assert.equal((await readDraft()).researchId,researchId);
    assert.equal(sent.length,1);
    await page.locator('.sd-send:visible').click();
    await page.getByText(/参考案例已撤回/).waitFor();
    assert.deepEqual(sent[1].conversation,{message:edited,access:'suggest',inspiration:[{...source,aspect:'整体'}],researchId});
    await page.getByRole('button',{name:'移除参考和摘要，保留问题'}).click();
    assert.equal((await readDraft()).inspiration,undefined);
    assert.equal((await readDraft()).researchId,undefined);
    assert.equal(await editor.inputValue(),edited);
    assert.equal(sent.length,2);
    check('研究摘要只保留回答编号，清空问题后刷新再重写，手动发送被拒后能一起移除参考与摘要并保留文字');
    await enter({researchId});
    await pick();
    await button.click();
    await draft.waitFor({state:'detached'});
    await editor.fill('');
    await page.getByRole('button',{name:'新对话',exact:true}).click();
    assert.equal(await page.getByText(/附带已选择的研究摘要/).count(),0);
    assert.ok(!await page.evaluate(key=>sessionStorage.getItem(key),draftKey));
    assert.equal(sent.length,2);
    check('只剩灵感附件时开始新对话，清除当前附件，不发送旧需求');
    valid();

    rows=[receipt];
    await enter();
    await notes.getByText(review.recommendation,{exact:true}).waitFor();
    await notes.getByText('待试验 · 方法 v4',{exact:true}).waitFor();
    await notes.getByText('仅引用方法，未指定具体观察。',{exact:true}).waitFor();
    assert.equal(await notes.getByText(/依据\s*观察/u).count(),0);
    for(const value of [method.application,method.check])assert.ok((await notes.innerText()).includes(value));
    assert.equal(methodCalls.length,2);
    assert.equal(await notes.locator('a,img,video,canvas').count(),0);
    assert.equal(await page.locator('[data-brief-id="'+receipt.id+'"]').getByRole('button',{name:/出图|生成|改图|应用/}).count(),0);
    const storage=()=>page.evaluate(()=>JSON.stringify([Object.entries(localStorage),Object.entries(sessionStorage)]));
    for(const value of [review.recommendation,method.methodId,method.application])assert.ok(!(await storage()).includes(value));
    check('真实面板按票据核对版本，方法和验证建议只读，未写入本地存储');
    // Headless Chromium keeps tabs focused. Exercise the actual window listeners.
    const focusEvent=type=>page.evaluate(type=>window.dispatchEvent(new Event(type)),type);
    await focusEvent('blur');
    await notes.getByText(review.recommendation).waitFor({state:'detached'});
    assert.ok(!(await page.content()).includes(method.application));
    const firstTicket=methodCalls[1].ticket;
    await focusEvent('focus');
    await notes.getByText(review.recommendation).waitFor();
    assert.equal(methodCalls.length,4);
    assert.notEqual(methodCalls[3].ticket,firstTicket);
    check('失焦立即清除方法正文，聚焦后重新取票核对');
    await focusEvent('blur');
    await notes.getByText(review.recommendation).waitFor({state:'detached'});
    methodMode='revoked';
    await focusEvent('focus');
    await notes.getByText(/已隐藏相关建议/).waitFor();
    assert.equal(methodCalls.length,6);
    assert.equal(await notes.getByText(review.recommendation).count(),0);
    methodMode='mismatch';
    await notes.getByRole('button',{name:'重新核对'}).click();
    await notes.getByText(/已隐藏相关建议/).waitFor();
    assert.equal(methodCalls.length,8);
    assert.equal(await notes.getByText(review.recommendation).count(),0);
    check('重验撤权或文档版本不符时均关闭建议，不沿用旧内容');
    methodMode='different-ticket';
    await notes.getByRole('button',{name:'重新核对'}).click();
    await notes.getByText(/已隐藏相关建议/).waitFor();
    assert.equal(methodCalls.length,10);
    assert.equal(await notes.getByText(review.recommendation).count(),0);
    methodMode='live';
    await notes.getByRole('button',{name:'重新核对'}).click();
    await notes.getByText(review.recommendation).waitFor();
    assert.equal(methodCalls.length,12);
    await notes.getByRole('button',{name:'收起'}).click();
    await notes.getByText(review.recommendation).waitFor({state:'detached'});
    assert.ok(!(await page.content()).includes(method.application));
    check('轮询票据被替换时拒绝接续，可主动重新核对，收起清除内容');
    valid();
    assert.ok(new Set(checks).size >= 15, 'Missing Sol inspiration handoff coverage');
    assert.ok(checks.some(name => name.startsWith('同名案例、不同库与逐图要求')));
    assert.ok(checks.some(name => name.startsWith('研究摘要只保留回答编号')));
    console.log(JSON.stringify({isolated:true,realBackend:false,providerCalls:0,checks,passed:checks.length},null,2));
  } catch(error) {
    console.error({checks,errors,caseReads,methodCalls,screen:(await page.locator('body').innerText({timeout:1500}).catch(()=>'' )).slice(-1200)});
    throw error;
  } finally {await ctx.close();}
}

(async()=>{
  const assets=await bundle();
  const executablePath=process.env.NOVART_CHROMIUM_EXECUTABLE || process.env.TEST_CHROME ||
    (process.platform==='win32'?'C:/Program Files/Google/Chrome/Application/chrome.exe':undefined);
  const browser=await chromium.launch({headless:true,executablePath,args:['--disable-background-networking']});
  try {await run(browser,assets);} finally {await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
