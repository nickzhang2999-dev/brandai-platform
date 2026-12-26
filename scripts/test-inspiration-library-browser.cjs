/* Real React components and CSS, isolated synthetic transport only.
 * Checks library identity / brand destination interactions, not auth, DB or model quality.
 */
'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const {spawnSync}=require('node:child_process'),{chromium}=require('playwright-core');
const repo=path.resolve(__dirname,'..'),temporary=path.join(repo,'.novart-build/temporary');fs.mkdirSync(temporary,{recursive:true});
const directory=fs.mkdtempSync(path.join(temporary,'inspiration-library-'));
const reportPath=process.env.NOVART_INSPIRATION_LIBRARY_REPORT||path.join(repo,'.novart-build/reports/inspiration-library-'+Date.now()+'.json');fs.mkdirSync(path.dirname(reportPath),{recursive:true});
const report={isolated:true,realBackend:false,realAuthentication:false,realProvider:false,providerCalls:0,checks:[],errors:[],unexpectedRequests:[],externalRequests:[],passed:false};
const library={id:'synthetic-company-library',kind:'SHARED'},legacy={id:'synthetic-legacy-library',kind:'WORKSPACE'};
const brands=[{id:'brand-a',name:'测试品牌甲',role:'OWNER'},{id:'brand-b',name:'测试品牌乙',role:'EDITOR'},{id:'brand-c',name:'只读品牌',role:'VIEWER'}];
const uuid='c78bfd95-d837-47de-a13c-aae41b32ea3f';
let mode='normal';
let browser,server,receipt=null,denied=false,posts=[],details=[],saved=[],chats=[];
const check=name=>report.checks.push(name);
const json=(res,data,status=200)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(data));};
function card(ws,source=library){return{libraryId:source.id,caseId:'same-case',revision:1,title:source.id===library.id?'公司共享案例':'旧品牌案例',summary:'只用于交互自测的合成记录',brandOrTeam:'合成来源',analysisAllowed:mode!=='no-analysis',tags:{},images:[{imageId:'image-1',url:`/api/workspaces/${ws}/inspiration/cases/same-case/images/image-1?libraryId=${source.id}&revision=1`}],sources:[],claims:[]};}
async function openLibrary(page) {
  const button = page.locator('button[aria-controls="inspiration-library"]');
  await button.waitFor();
  if (await button.getAttribute('aria-expanded') !== 'true') await button.click();
  await page.getByRole('region', { name: '库动态', exact: true }).waitFor();
}

async function exerciseReception(page,origin,width) {
 const now=new Date().toISOString(), url=origin+'/inspiration?workspaceId=brand-a';
 const receipt={source:'publisher',fromReleaseId:'batch-3',toReleaseId:'batch-4',added:8,updated:2,removed:1,unchanged:190,newImages:0,initializedImages:0};
 const previous={id:'test-4',status:'SUCCEEDED',updatedAt:now,error:null,receipt};
 const policy={revision:3,receiveEnabled:true,autoSync:true,intervalMinutes:30,automaticAllowed:true,canManage:true,
   lastSyncAt:now,lastReceipt:receipt,history:[previous]};
 let task={...previous,createdAt:now,expiresAt:null},conflict=false,source='publisher',lost=false,holdStatus,saveLoss;
 const settings=[],syncs=[];
 const intercept=origin+'/api/workspaces/*/inspiration/sync*';
 await page.route(intercept,async route=>{
   const request=route.request(),path=new URL(request.url());
   const manage=path.pathname.startsWith('/api/workspaces/brand-a/');
   if(request.headers()['x-novart-user']!=='fixture-user')return route.fulfill({status:409,json:{error:'账号已变化'}});
   if(request.method()==='PUT'){
     const update=request.postDataJSON();
     settings.push(update);
     if(saveLoss==='before')return route.fulfill({status:502,json:{error:'lost before commit'}});
     if(conflict){policy.intervalMinutes=60;policy.revision++;conflict=false;}
     if(!manage||update.revision!==policy.revision||update.libraryId!==library.id)
       return route.fulfill({status:409,json:{error:'接收设置已更新'}});
     const {receiveEnabled,autoSync,intervalMinutes}=update;
     Object.assign(policy,{receiveEnabled,autoSync,intervalMinutes,revision:policy.revision+1});
     if(saveLoss==='after')return route.fulfill({status:502,json:{error:'lost after commit'}});
     return route.fulfill({json:{revision:policy.revision}});
   }
   if(request.method()==='POST'){
     syncs.push(path.searchParams.get('libraryId'));
     if(lost)return route.fulfill({status:502,json:{error:'未取得回执'}});
     task={id:'test-5',status:'RUNNING',createdAt:now,updatedAt:now,expiresAt:new Date(Date.now()+60000).toISOString(),error:null,receipt:null};
     return route.fulfill({status:202,json:{id:task.id,status:task.status}});
   }
   if(holdStatus){await holdStatus;return route.fulfill({status:503,json:{error:'temporary'}});}
   return route.fulfill({json:{enabled:true,configured:true,source,sourceLibrary:library,task,
     mode:policy.autoSync&&policy.receiveEnabled&&policy.automaticAllowed?'automatic':'manual',
     canReceive:manage&&policy.receiveEnabled,reception:{...policy,canManage:manage&&source==='publisher'}}});
 });
 const trigger=page.getByRole('button',{name:'接收设置',exact:true});
 const panel=page.getByRole('dialog',{name:'Omni 灵感接收'});
 const button=name=>panel.getByRole('button',{name,exact:true});
 const toggle=panel.getByRole('switch',{name:'接收最新灵感'});
 const interval=panel.getByLabel('同步周期',{exact:true});
 const enter=async(address=url)=>{await page.goto(address);await trigger.click();await panel.waitFor();};
 const save=async()=>{await button('保存设置').click();await panel.getByText('接收设置已保存。').waitFor();};
 const capture=async name=>{
   if(process.env.NOVART_RECEPTION_PREVIEW_DIR)await page.screenshot({path:path.join(process.env.NOVART_RECEPTION_PREVIEW_DIR,`rcv-${name}-${width}.png`)});
 };
 await enter();
 assert.equal(await interval.inputValue(),'30');
 await panel.getByText('8 个案例',{exact:true}).waitFor();
 assert.ok(await panel.evaluate(el=>{const r=el.getBoundingClientRect();return r.left>=0&&r.top>=0&&r.right<=innerWidth&&r.bottom<=innerHeight&&el.scrollWidth<=el.clientWidth;}));
 await capture('auto');
 await button('查看接收记录').click();
 await panel.getByText(/新增 8 · 更新 2 · 移除 1 · 未变 190/).waitFor();
 await button('返回接收设置').click();
 await page.keyboard.press('Escape');await panel.waitFor({state:'hidden'});
 assert.ok(await trigger.evaluate(el=>document.activeElement===el));
 assert.equal(settings.length+syncs.length,0);
 check(width+': reception status, history and keyboard dismissal are read only');
 let releaseStatus;
 holdStatus=new Promise(resolve=>{releaseStatus=resolve;});
 const read=page.waitForRequest(req=>req.method()==='GET'&&req.url().endsWith('/inspiration/sync'));
 await trigger.click();await read;await interval.selectOption('120');
 releaseStatus();
 await panel.getByText(/保留你的修改/).waitFor({timeout:3000});
 assert.equal(await interval.inputValue(),'120');
 assert.ok(await button('保存设置').isDisabled());
 assert.equal(settings.length+syncs.length,0);
 holdStatus=undefined;
 await button('重新读取设置').click();await page.waitForFunction(()=>[...document.querySelectorAll('dialog button')].some(el=>el.textContent==='保存设置'&&!el.disabled));
 assert.equal(await interval.inputValue(),'120');
 check(width+': temporary status failure retains unsaved preferences, blocks writes and recovers on read');
 await button('保存设置').evaluate(el=>{el.click();el.click();});
 await panel.getByText('接收设置已保存。').waitFor();
 assert.deepEqual(settings,[{libraryId:library.id,revision:3,receiveEnabled:true,autoSync:true,intervalMinutes:120}]);
 await panel.getByRole('radio',{name:'手动接收'}).check();await save();
 assert.equal(policy.autoSync,false);
 await toggle.click();await save();await capture('paused');
 assert.equal(policy.receiveEnabled,false);
 assert.equal(await button('立即接收').isDisabled(),true);
 await page.keyboard.press('Escape');await openLibrary(page);
 assert.equal(await page.getByRole('button',{name:'接收最新灵感',exact:true}).isDisabled(),true);
 assert.equal(await page.getByTestId('inspiration-case').count(),1);
 const stopped={...previous,id:'paused-task',status:'FAILED',stopReason:'paused',receipt:null,error:'已暂停接收新灵感，已有案例保留。'};
 task={...stopped,createdAt:now,expiresAt:null};policy.history=[stopped,previous];
 await enter();
 await button('查看接收记录').click();
 await panel.getByText('已停止',{exact:true}).waitFor();
 assert.equal(await page.getByText('更新需检查',{exact:true}).count(),0);
 await button('返回接收设置').click();
 assert.equal(await toggle.isChecked(),false);await toggle.click();
 assert.ok(await panel.getByRole('radio',{name:'手动接收'}).isChecked());
 await panel.getByRole('radio',{name:'自动接收'}).check();assert.equal(await interval.inputValue(),'120');
 await save();assert.equal(syncs.length,0);assert.equal(settings.length,4);
 check(width+': changes include only the shared-library scope and schedule, pause persists and blocks both manual buttons');
 conflict=true;await interval.selectOption('15');await button('保存设置').click();
 await panel.getByText(/未确认保存/).waitFor();
 assert.equal(await interval.inputValue(),'60');assert.equal(settings.length,5);
 check(width+': concurrent change is reread without replaying a stale draft');
 task={...previous,createdAt:now,expiresAt:null};policy.history=[previous];
 await enter();
 lost=true;await button('立即接收').click();await panel.getByText(/接收请求暂未确认/).waitFor();
 await button('刷新接收状态').click();await page.keyboard.press('Escape');await openLibrary(page);
 assert.equal(await page.getByRole('button',{name:'接收最新灵感',exact:true}).isDisabled(),true);
 assert.deepEqual(syncs,[library.id]);
 lost=false;task=null;
 await enter();await button('立即接收').evaluate(el=>{el.click();el.click();});
 await button('接收中…').waitFor();await page.keyboard.press('Escape');await openLibrary(page);
 await page.getByRole('button',{name:'正在接收…',exact:true}).waitFor();
 assert.deepEqual(syncs,[library.id,library.id]);
 check(width+': historical success cannot confirm a lost POST, rapid double click and activity panel share one scoped task');
 task={...task,progress:{stage:'images',completed:125,total:3730},progressMessage:'已核对 125 / 3730 张图片，整批核验通过后更新灵感库。'};
 await page.getByRole('button',{name:'刷新状态',exact:true}).click();
 const meter=page.getByRole('progressbar',{name:'图片核对进度',exact:true});
 await meter.waitFor({timeout:3000});
 assert.equal(await meter.getAttribute('aria-valuenow'),'125');
 assert.equal(await meter.getAttribute('aria-valuemax'),'3730');
 await page.locator('button[aria-controls="inspiration-library"]').click();
 await meter.waitFor();
 const position=await meter.evaluate(el=>{
   const box=el.getBoundingClientRect(),fill=el.firstElementChild.getBoundingClientRect();
   return {offset:Math.abs(box.left-fill.left),ratio:fill.width/box.width,height:box.height};
 });
 assert.ok(position.offset<1&&Math.abs(position.ratio-125/3730)<0.002&&position.height>=4);
 assert.ok(await page.getByTestId('inspiration-case').first().isVisible());
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 await capture('progress');
 assert.equal(syncs.length,2);
 check(width+': verified progress survives closing the drawer and leaves the library usable');
 task=null;policy.automaticAllowed=false;await enter();
 assert.equal(await panel.getByRole('radio',{name:'自动接收'}).isDisabled(),true);
 await panel.getByText('当前服务只允许手动接收。').waitFor();
 policy.lastReceipt=null;policy.lastSyncAt=null;policy.history=[];
 await enter();
 await panel.getByText('待接收',{exact:true}).waitFor();
 assert.equal(await panel.getByText('8 个案例',{exact:true}).count(),0);
 await enter(origin+'/inspiration?workspaceId=brand-c');
 assert.equal(await toggle.count(),0);assert.equal(await button('立即接收').count(),0);
 await panel.getByText(/公司共享库采用手动接收/).waitFor();
 source='archive';policy.lastReceipt={...receipt,source};policy.lastSyncAt=now;
 await enter();
 await panel.getByText(/当前仅核对固定归档/).waitFor();
 assert.equal(await toggle.count(),0);assert.equal(await button('立即接收').count(),0);
 await button('核对固定归档').waitFor();
 await capture('archive');
 assert.equal(settings.length,5);assert.equal(syncs.length,2);
 check(width+': deployment ceilings, viewers and fixed archives cannot grant automatic reception');
 source='publisher';policy.automaticAllowed=true;
 await enter();
 await interval.selectOption('15');
 saveLoss='before';await button('保存设置').click();
 await panel.getByText(/保存结果暂时无法确认/).waitFor();
 assert.equal(await interval.inputValue(),'15');assert.equal(policy.intervalMinutes,60);
 assert.equal(settings.length,6);
 saveLoss='after';await button('保存设置').click();
 await panel.getByText(/当前设置与你的修改一致/).waitFor();
 assert.equal(policy.intervalMinutes,15);assert.equal(settings.length,7);
 check(width+': missing PUT acknowledgement preserves edits or confirms current settings without automatic replay');
 await page.unroute(intercept);
}

async function exerciseLostQuestion(page,origin,width){
 const entry=origin+'/inspiration?workspaceId=brand-a';
 const pattern=origin+'/api/workspaces/brand-a/inspiration/chat*';
 const follow='请比较构图和光线',next='我的下一条问题';
 const ask=page.getByRole('textbox',{name:'向灵感助手提问'});
 const send=page.getByRole('button',{name:'发送',exact:true});
 let writes=0,lookups=0,ready=false,id,round=0;
 await page.route(pattern,async route=>{
  const r=route.request(),url=new URL(r.url());
  assert.equal(r.headers()['x-novart-user'],'fixture-user');
  if(r.method()==='POST'){
   writes++;id=r.postDataJSON().requestId;
   if(writes===2)return route.fulfill({status:202,json:{id:'unrelated-task',requestId:uuid,conversationId:'22222222-2222-4222-8222-222222222222'}});
   return route.fulfill({status:502,json:{error:'no acknowledgement'}});
  }
  if(url.searchParams.has('requestId')){
   lookups++;assert.equal(url.searchParams.get('requestId'),id);
   assert.equal(url.searchParams.size,1);
   if(!ready)return route.fulfill({status:404,json:{error:'not visible yet'}});
   return route.fulfill({json:{requestId:ready==='mismatch'?uuid:id,id:'question-1',conversationId:uuid}});
  }
  assert.equal(url.searchParams.get('conversationId'),uuid);
  const item={id:'question-1',conversationId:uuid,status:'SUCCEEDED',question:follow,answer:'本次提问已找回',citations:[],error:null,createdAt:new Date().toISOString()};
  const earlier=Array.from({length:24},(_,i)=>({...item,id:'history-'+i,question:'前一轮的设计问题 '+i,answer:'参考要点 '+i}));
 Object.assign(earlier[0],{status:'FAILED',answer:null,error:'用户取消了本轮回答。'});
 Object.assign(earlier[1],{status:'FAILED',answer:null,error:'任务已超时，请重试。'});
  return route.fulfill({json:{items:[...earlier,item,...(round?[{...item,id:'latest',question:'后来的一条',answer:'新答复'}]:[])]}});
 });
 await page.goto(entry);await page.getByRole('button',{name:'灵感助手',exact:true}).click();
 const firstRead=page.waitForResponse(r=>r.request().method()==='GET'&&r.url().includes('/chat?requestId='));
 await ask.fill(follow);await send.evaluate(b=>{b.click();b.click();});
 await page.waitForURL(url=>url.searchParams.has('questionRequest'),{timeout:3000});
 await page.getByText(/正在核对刚才的提问/).waitFor();
 await ask.fill(next);
 assert.ok(!decodeURI(page.url()).includes(follow));
 await firstRead;
 ready=true;
 await page.getByText('本次提问已找回',{exact:true}).waitFor();
 assert.equal(await ask.inputValue(),next);
 assert.equal(writes,1);assert.ok(lookups>=2);
 assert.equal(new URL(page.url()).searchParams.has('questionRequest'),false);
 // Repeat only a read after refreshing a tab which had not received the acknowledgement.
 await page.goto(entry+'&questionRequest='+id);
 await page.getByText('本次提问已找回',{exact:true}).waitFor();
 assert.equal(new URL(page.url()).searchParams.get('conversationId'),uuid);
 assert.equal(writes,1);
 check(width+': missing chat acknowledgement resolves by request after reload, one send and next draft intact');
 const log=page.getByRole('log',{name:'灵感对话记录'});
 assert.equal(await log.getByRole('status').filter({hasText:'已取消这次回答'}).count(),1);
 assert.equal(await log.getByRole('alert').count(),1);
 assert.equal(await log.getByRole('alert').innerText(),'任务已超时，请重试。');
 const stuck=()=>log.evaluate(e=>e.scrollHeight>e.clientHeight&&e.scrollHeight-e.scrollTop-e.clientHeight<3);
 assert.ok(await stuck());
 await log.evaluate(el=>{el.scrollTop=0;});
 const jump=page.getByRole('button',{name:'回到最新'});
 await jump.waitFor();
 round=1;await page.getByRole('button',{name:'刷新状态',exact:true}).click();
 await page.getByText('新答复',{exact:true}).waitFor({state:'attached'});
 assert.equal(await log.evaluate(el=>el.scrollTop),0);
 await jump.click();assert.ok(await stuck());
 check(width+': long history opens at the latest answer and respects reading older citations');
 ready='mismatch';
 await page.goto(entry+'&questionRequest='+id);
 const recheck=page.getByRole('button',{name:'查找刚才的提问'});
 await recheck.waitFor();
 assert.equal(await page.getByText('本次提问已找回',{exact:true}).count(),0);
 assert.equal(new URL(page.url()).searchParams.get('questionRequest'),id);
 await ask.fill('不要自动发送草稿');
 assert.ok(await page.getByRole('button',{name:'待核对',exact:true}).isDisabled());
 ready=true;
 await recheck.click();
 await page.getByText('本次提问已找回',{exact:true}).waitFor();
 assert.equal(await ask.inputValue(),'不要自动发送草稿');
 assert.equal(writes,1);
 check(width+': unrelated receipt never clears unknown submission and manual recheck is read only');
 await page.getByRole('button',{name:'新对话',exact:true}).click();
 const readsBefore=lookups;
 await ask.fill(follow);await send.click();
 await page.getByText('本次提问已找回',{exact:true}).waitFor();
 assert.equal(new URL(page.url()).searchParams.get('conversationId'),uuid);
 assert.equal(lookups,readsBefore+1);assert.equal(writes,2);
 check(width+': mismatched submission acknowledgement is resolved by original request id without replay');
 await page.unroute(pattern);
}
async function start(){
 const pkg=fs.readdirSync(path.join(repo,'node_modules/.pnpm')).find(n=>/^esbuild@/.test(n)),esbuild=require(path.join(repo,'node_modules/.pnpm',pkg,'node_modules/esbuild'));
 const entry=path.join(directory,'entry.tsx'),nav=path.join(directory,'navigation.ts');
 fs.writeFileSync(nav,"export function useSearchParams(){return new URLSearchParams(location.search);}");
 fs.writeFileSync(entry,`import React from 'react';import{createRoot}from'react-dom/client';import{QueryClient,QueryClientProvider}from'@tanstack/react-query';import Client from ${JSON.stringify(path.join(repo,'apps/web/src/app/inspiration/inspiration-client').replaceAll('\\','/'))};import BrandContext from ${JSON.stringify(path.join(repo,'apps/web/src/app/inspiration/inspiration-brand-context').replaceAll('\\','/'))};import {readSolInspiration} from '${path.join(repo,'apps/web/src/lib/sol-inspiration-handoff').replaceAll('\\','/')}';
const params=new URLSearchParams(location.search);
const brands=${JSON.stringify(brands)},brand=brands.find(b=>b.id===new URLSearchParams(location.search).get('workspaceId'))||brands[0];const cache=new QueryClient({defaultOptions:{queries:{retry:false,refetchOnWindowFocus:false}}});const root=createRoot(document.getElementById('root')!);
if(location.pathname==='/studio-editor'){
 const scope={workspaceId:brand.id,projectId:params.get('projectId')!,userId:'fixture-user'};
 readSolInspiration(params.get('inspiration')!,scope,new AbortController().signal,true).then(result=>root.render(<p>{result}</p>),error=>root.render(<p role="alert">{error.message}</p>));
} else root.render(<QueryClientProvider client={cache}><main className="mx-auto max-w-7xl px-5 py-6 sm:px-8"><BrandContext workspaceId={brand.id} workspaceName={brand.name} workspaces={brands} query={location.search}/><Client wsId={brand.id} userId="fixture-user" workspaceName={brand.name} canEdit={brand.role!=='VIEWER'}/></main></QueryClientProvider>);`);
 await esbuild.build({entryPoints:[entry],outfile:path.join(directory,'app.js'),bundle:true,platform:'browser',format:'iife',jsx:'automatic',tsconfig:path.join(repo,'apps/web/tsconfig.json'),nodePaths:[path.join(repo,'apps/web/node_modules')],define:{'process.env.NODE_ENV':'"development"','process.env':'{}'},logLevel:'silent',plugins:[{name:'local-nav',setup(build){build.onResolve({filter:/^next\/navigation$/},()=>({path:nav}));}}]});
 const css=spawnSync(process.execPath,[path.join(repo,'apps/web/node_modules/tailwindcss/lib/cli.js'),'-i',path.join(repo,'packages/ui/src/styles.css'),'-o',path.join(directory,'tokens.css'),'-c',path.join(repo,'apps/web/tailwind.config.ts'),'--content',['apps/web/src/app/inspiration/*.tsx','apps/web/src/components/OmniReceptionControls.tsx','apps/web/src/components/OmniTransferMeter.tsx','apps/web/src/app/(brandai)/_ui.tsx','packages/ui/src/**/*.{ts,tsx}'].map(v=>path.join(repo,v)).join(',')],{cwd:repo,encoding:'utf8',timeout:60000});assert.equal(css.status,0,css.stderr);
 server=http.createServer(async(req,res)=>{
  const url=new URL(req.url,'http://127.0.0.1');
  if(url.pathname==='/inspiration'||url.pathname==='/studio-editor'){res.writeHead(200,{'Content-Type':'text/html'});return res.end('<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/tokens.css"></head><body><div id="root"></div><script src="/app.js"></script></body></html>');}
  if(url.pathname==='/favicon.ico'){res.writeHead(204);return res.end();}
  if(['/app.js','/tokens.css'].includes(url.pathname)){res.setHeader('Content-Type',url.pathname.endsWith('.js')?'application/javascript':'text/css');return res.end(fs.readFileSync(path.join(directory,url.pathname.slice(1))));}
  if(/^\/fonts\/inter-latin-(400|500|600)\.woff2$/.test(url.pathname)){res.setHeader('Content-Type','font/woff2');return res.end(fs.readFileSync(path.join(repo,'apps/web/public',url.pathname)));}
  const match=url.pathname.match(/^\/api\/workspaces\/(brand-[abc])\/(.*)$/);
  if(!match){report.unexpectedRequests.push(url.pathname);return json(res,{error:'Unknown isolated route'},404);}
  const ws=match[1],route=match[2];let body=null;
  if((route==='inspiration/sync'||route==='inspiration/chat'||route.startsWith('inspiration/chat/'))&&req.headers['x-novart-user']!=='fixture-user'){
   report.unexpectedRequests.push('missing page identity');return json(res,{error:'missing page identity'},409);
  }
  if(req.method==='POST'){let raw='';for await(const chunk of req)raw+=chunk;body=raw?JSON.parse(raw):{};posts.push({ws,route,body});}
  if(route==='projects'&&mode==='no-projects')return json(res,[]);
  if(route==='projects')return json(res,[{id:'project-'+ws,name:'项目 '+ws}]);
  if(route==='inspiration/facets'&&req.headers['x-novart-user']==='fixture-user')return json(res,{
   kind:{reference:1},industry:{},medium:{},task:{},methodsReady:url.searchParams.get('projectId')==='project-'+ws&&mode!=='methods-disabled',searchMode:'keyword-tags',
  });
  if(route==='inspiration'&&denied)return json(res,{error:'当前账号不再具有此品牌灵感库读取权限。'},403);
  if(route==='inspiration')return json(res,{enabled:true,syncConfigured:true,sourceLibrary:library,activeRelease:{id:'shared-release',sequence:1,createdAt:new Date().toISOString()},caseCount:mode==='empty'?0:1,withdrawalSequence:0,lastSyncAt:null,error:null,searchMode:'keyword-tags',cases:mode==='empty'?[]:[card(ws)]});
  if(route==='inspiration/sync'){
   if(req.method==='POST'){receipt={id:'shared-task',status:'RUNNING',error:null,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),expiresAt:new Date(Date.now()+360000).toISOString()};return json(res,{id:receipt.id,status:receipt.status},202);}
   return json(res,{enabled:true,configured:true,mode:'manual',canReceive:ws==='brand-a',canReceiveReason:ws==='brand-a'?null:'请由公司灵感库管理员接收；当前品牌仍可引用共享案例。',sourceLibrary:library,task:receipt});
  }
  if(route==='inspiration/cases/same-case'){
   if(mode==='revoked')return json(res,{error:'案例已撤回、版本已更新或不可访问。'},404);
   const id=url.searchParams.get('libraryId'),revision=url.searchParams.get('revision');details.push({ws,libraryId:id,...(revision!==null&&{revision})});
   if(revision!==null&&revision!=='1')return json(res,{error:'案例已撤回、版本已更新或不可访问。'},404);
   if(![library.id,legacy.id].includes(id))return json(res,{error:'Missing source identity'},400);
   const current=card(ws,id===legacy.id?legacy:library);
   current.imageResearchAllowed=current.analysisAllowed && mode!=='images-disabled';
   if(mode==='multi'){
    current.images.push(...['image-2','image-3'].map(imageId=>({...current.images[0],imageId})));
    current.claims.push({claimId:'claim',text:'图三的视觉观察',kind:'visual_observation',sourceIds:[],imageIds:['image-3']});
   }
   return json(res,current);
  }
  if(route==='inspiration/cases/same-case/images/image-1'){
   if(![library.id,legacy.id].includes(url.searchParams.get('libraryId')))return json(res,{error:'Missing image source'},400);
   res.setHeader('Content-Type','image/png');return res.end(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64'));
  }
  if(route==='inspiration/bookmarks'){
   if(req.method==='POST'){saved.push({ws,...body});return json(res,{id:'saved-'+saved.length});}
   const rows=saved.filter(r=>r.ws===ws).map((r,i)=>({id:'saved-'+i,...r,projectId:r.projectId||null,case:card(ws,r.libraryId===legacy.id?legacy:library),unavailable:false}));
   if(ws==='brand-a')rows.push({id:'old-private-bookmark',libraryId:legacy.id,caseId:'same-case',revision:1,projectId:null,note:'旧品牌私有笔记',case:card(ws,legacy),unavailable:false});
   return json(res,{items:rows});
  }
  if(route==='inspiration/feedback'){
   if(req.method==='POST')return json(res,{id:'feedback'});
   const items=ws==='brand-a'?[{id:'old-feedback',libraryId:legacy.id,caseId:'same-case',revision:1,caseTitle:'旧版反馈引用',kind:'ANALYSIS_ERROR',status:'OPEN',unavailable:false}]:[];
   return json(res,{items,scope:'mine',canReview:false});
  }
  if(route==='inspiration/chat'){
   if(req.method==='POST'){chats.push({ws,...body});return json(res,{id:'chat-new',conversationId:uuid,status:'SUCCEEDED'},202);}
   const old=url.searchParams.get('conversationId')==='old-conversation',current=chats.filter(c=>c.ws===ws).at(-1);
   return json(res,{items:old?[{id:'old-chat',conversationId:'old-conversation',status:'SUCCEEDED',question:'历史问题',answer:'旧库回答',citations:[card(ws,legacy)],sourceLibrary:legacy,error:null,createdAt:new Date().toISOString()}]:current?[{id:'chat-new',conversationId:uuid,status:'SUCCEEDED',question:current.question,answer:'合成回答',citations:[card(ws)],sourceLibrary:library,error:null,createdAt:new Date().toISOString()}]:[]});
  }
  report.unexpectedRequests.push(req.method+':'+url.pathname);return json(res,{error:'Unknown isolated route'},404);
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));return 'http://127.0.0.1:'+server.address().port;
}
async function openCase(page,title='公司共享案例'){await page.getByTestId('inspiration-case').filter({hasText:title}).click();const dialog=page.getByRole('dialog',{name:'案例详情'});await dialog.getByRole('heading',{name:title,exact:true}).waitFor();return dialog;}
async function closeCase(dialog){await dialog.getByRole('button',{name:'关闭详情',exact:true}).click();}
async function exerciseDraftHandoff(page,origin,width){
 const enter=()=>page.goto(origin+'/inspiration?workspaceId=brand-a');
 const find=page.getByRole('button',{name:'找设计方法',exact:true});
 const project=page.getByRole('combobox',{name:'目标项目'});
 const go=page.getByRole('button',{name:'打开项目，带到 Sol'});
 const before=posts.length;
 assert.equal(await find.count(),0,'revoking library access also closes the transfer controls');
 mode='empty';
 await enter();
 await page.getByRole('heading',{name:'从设计问题开始'}).waitFor();
 await page.getByRole('button',{name:/系列感/}).click();
 const method=page.getByRole('dialog',{name:'找设计方法'});
 await method.waitFor();
 const question=method.getByRole('textbox',{name:'设计问题'});
 assert.match(await question.inputValue(),/三种颜色/);
 assert.equal(await go.isDisabled(),true);
 await project.selectOption('project-brand-a');
 await method.getByText(/此项目已开放 Omni 方法检索/).waitFor();
 await question.fill('   ');assert.equal(await go.isDisabled(),true);
 await question.fill('如何统一系列的字体层级？');
 await go.click();
 await page.getByText(/如何统一系列的字体层级？/).waitFor();
 const dest=new URL(page.url());
 assert.equal(dest.pathname,'/studio-editor');
 assert.deepEqual([...dest.searchParams.keys()].sort(),['inspiration','projectId','surface','workspaceId']);
 assert.equal(dest.searchParams.get('projectId'),'project-brand-a');
 assert.equal(dest.searchParams.get('workspaceId'),'brand-a');
 assert.match(dest.searchParams.get('inspiration'),/^[0-9a-f-]{36}$/);
 assert.match(await page.locator('body').innerText(),/只给文字建议/);
 assert.equal(posts.length,before);
 check(width+': empty library templates lead to an editable scoped draft with no query in URL or automatic task');
 mode='no-projects';await enter();await find.click();
 await page.getByRole('link',{name:'回工作台创建项目'}).waitFor();
 assert.equal(await go.isDisabled(),true);
 await page.keyboard.press('Escape');await method.waitFor({state:'hidden'});
 await find.waitFor();
 mode='methods-disabled';await enter();await find.click();await project.selectOption('project-brand-a');
 await method.getByText(/此项目暂不支持 Omni 方法检索/).waitFor();
 await page.keyboard.press('Escape');
 check(width+': checks methods per selected project without suggesting an external search already ran');
 mode='no-analysis';await enter();
 let dialog=await openCase(page);
 await dialog.getByText(/尚未授权模型分析/).waitFor();
 assert.equal(await dialog.getByRole('button',{name:'带到 Sol'}).count(),0);
 assert.equal(await dialog.getByRole('checkbox').count(),0);
 await closeCase(dialog);
 mode='images-disabled';await enter();
 dialog=await openCase(page);
 await dialog.getByText(/管理员已关闭原图研究/).waitFor();
 assert.equal(await dialog.getByRole('checkbox').count(),0);
 const preview=dialog.getByRole('group',{name:'查看案例图片'}).locator('img');
 await preview.waitFor();
 assert.equal(await preview.evaluate(async image=>{await image.decode();return image.naturalWidth>0;}),true);
 assert.equal(await dialog.getByRole('button',{name:'带到 Sol'}).count(),1);
 await closeCase(dialog);
 assert.equal(posts.length,before);
 check(width+': missing projects have an exit, browse-only cases never offer analysis and image restrictions preserve browsing');
 mode='multi';await enter();
 dialog=await openCase(page);
 const viewer=dialog.getByRole('group',{name:'查看案例图片'});
 await viewer.press('ArrowRight');
 await dialog.getByText('2 / 3',{exact:true}).waitFor();
 await dialog.getByRole('button',{name:'图 3',exact:true}).click();
 await dialog.getByText('3 / 3',{exact:true}).waitFor();
 assert.equal(await dialog.getByRole('button',{name:'下一张图片'}).isDisabled(),true);
 await dialog.getByRole('checkbox',{name:'image-1'}).check();
 await dialog.getByRole('checkbox',{name:'image-2'}).check();
 assert.equal(await dialog.getByRole('checkbox',{name:'image-3'}).isDisabled(),true);
 await closeCase(dialog);
 await page.getByRole('textbox',{name:'向灵感助手提问'}).waitFor();
 assert.equal(posts.length,before);
 check(width+': keyboard carousel, evidence links and image limits work without auto-submitting');
 mode='normal';await enter();
 dialog=await openCase(page);
 const handoff=page.getByRole('dialog',{name:'带到 Sol',exact:true});
 await dialog.getByRole('button',{name:'带到 Sol'}).click();
 await handoff.getByText(/引用第 1 版/).waitFor();
 assert.equal(await handoff.evaluate(element=>element.scrollWidth>element.clientWidth),false);
 await page.keyboard.press('Escape');await handoff.waitFor({state:'hidden'});
 await dialog.getByRole('button',{name:'带到 Sol'}).click();
 await project.selectOption('project-brand-a');
 const oldDetails=details.length;
 await go.click();
 await page.getByText(/参考案例《公司共享案例》/).waitFor();
 assert.equal(details.length,oldDetails+1);
 assert.deepEqual(details.at(-1),{ws:'brand-a',libraryId:library.id,revision:'1'});
 assert.equal(new URL(page.url()).searchParams.has('caseId'),false);
 assert.equal(posts.length,before);
 mode='revoked';await page.reload();await page.getByRole('alert').filter({hasText:'案例已撤回'}).waitFor();
 assert.doesNotMatch(await page.locator('body').innerText(),/公司共享案例/);
 assert.equal(posts.length,before);
 mode='normal';check(width+': opening Sol re-reads the exact case version, drops revoked details, never auto-submits');
 await exerciseBoardsAndResearch(page,origin,width);
}

async function exerciseBoardsAndResearch(page,origin,width) {
 const ws='brand-a',url=origin+'/inspiration?workspaceId='+ws;
 const button=(name,scope=page)=>scope.getByRole('button',{name,exact:true});
 const boardDialog=page.getByRole('dialog',{name:/灵感板/});
 const boardName=boardDialog.getByRole('textbox',{name:'灵感板名称'});
 const save=()=>button('保存灵感板',boardDialog).click();
 const target=boardDialog.getByRole('combobox',{name:'选择灵感板'});
 const records=new Map(), writes=[];
 let conflict=false,withdrawn=false;
 const hydrate=row=>({...row,items:row.items.map((ref,i)=>{
  const current=card(ws);current.images.push({...current.images[0],imageId:'image-2'});
  return {...ref,card:withdrawn&&!i?null:current};
 })});
 await page.route('**/inspiration/boards**',async route=>{
  const request=route.request(),method=request.method(),path=new URL(request.url());
  if(request.headers()['x-novart-user']!=='fixture-user')return route.fulfill({status:409,json:{error:'账号已切换'}});
  if(method==='GET')return route.fulfill({json:{items:[...records.values()].map(hydrate)}});
  const id=method==='POST'?'board-'+(records.size+1):path.pathname.split('/').at(-1);
  const body=method==='DELETE'?{revision:Number(path.searchParams.get('revision'))}:request.postDataJSON();
  writes.push({method,id,body});
  if(conflict||body.revision!==records.get(id)?.revision)return route.fulfill({status:409,json:{error:'灵感板已在别处更新'}});
  if(method==='DELETE'){records.delete(id);return route.fulfill({json:{ok:true}});}
  const result={...body,id,revision:(body.revision??0)+1};
  records.set(id,result);return route.fulfill({json:{board:hydrate(result)}});
 });
 mode='multi';
 await page.goto(url);
 await button('加入灵感板 · 公司共享案例').click();
 assert.equal(await page.getByRole('combobox',{name:'案例类型'}).count(),0);
 await boardName.fill('用色方案');
 await boardDialog.getByRole('combobox',{name:'关联项目'}).selectOption('project-brand-a');
 await boardDialog.getByRole('combobox',{name:'参考方向'}).fill('构图');
 await boardDialog.getByRole('textbox',{name:'借鉴要点'}).fill('保留斜线');
 await boardDialog.getByRole('textbox',{name:'需要避开'}).fill('不复制商标');
 assert.ok(await boardDialog.evaluate(el=>el.scrollWidth<=el.clientWidth));
 await save();await button('继续浏览').click();
 assert.deepEqual(writes[0].body,{name:'用色方案',projectId:'project-brand-a',items:[
  {libraryId:library.id,caseId:'same-case',imageId:'image-1',revision:1,aspect:'构图',note:'保留斜线',avoid:'不复制商标'},
 ]});
 await button('加入灵感板 · 公司共享案例').click();
 const duplicate=target.locator('option[value="board-1"]');
 assert.match(await duplicate.textContent(),/已加入/);
 assert.equal(await duplicate.evaluate(option=>option.disabled),true);
 await page.keyboard.press('Escape');
 const detail=await openCase(page);
 await button('下一张图片',detail).click();
 await button('图 2 · 加入灵感板',detail).click();
 await target.selectOption('board-1');
 await boardDialog.getByRole('combobox',{name:'参考方向'}).fill('色彩');
 await save();await button('查看灵感板').click();
 await page.getByRole('heading',{name:'用色方案'}).waitFor();
 await page.reload();await button('编辑').click();
 assert.equal(await boardName.inputValue(),'用色方案');
 await boardName.fill('秋季上新');
 await button('上移',boardDialog.getByRole('region',{name:'参考 2'})).click();
 await save();
 await page.getByRole('heading',{name:'秋季上新'}).waitFor();
 assert.deepEqual(writes[2].body.items.map(i=>i.imageId),['image-2','image-1']);
 assert.deepEqual(writes[2].body.items[1],writes[0].body.items[0]);
 await page.getByRole('button',{name:/1\. 公司共享案例 · 图 2/}).click();
 await detail.getByText('2 / 3',{exact:true}).waitFor();
 assert.equal(new URL(page.url()).searchParams.get('imageId'),'image-2');
 await page.reload();await detail.getByText('2 / 3',{exact:true}).waitFor();
 await closeCase(detail);
 assert.equal(new URL(page.url()).searchParams.has('imageId'),false);
 check(width+': board opens the pinned image and preserves it through reload');
 check(width+': creates personal board, rejects duplicates, adds exact gallery image, reopens, renames, preserves annotations and order');
 await button('复制').click();await boardName.fill('副本');
 await button('移除参考',boardDialog.getByRole('region',{name:'参考 1'})).click();
 await save();
 const copy=page.getByRole('article').filter({has:page.getByRole('heading',{name:'副本',exact:true})});
 await button('删除',copy).click();await button('取消',boardDialog).click();
 assert.equal(records.size,2);
 await button('删除',copy).click();await button('确认删除').click();
 await copy.waitFor({state:'detached'});
 assert.equal(records.size,1);
 conflict=true;
 await button('编辑').click();await boardName.fill('过期修改');await save();
 await boardDialog.getByText(/灵感板已在别处更新/).waitFor();
 await button('关闭并重新读取').click();
 conflict=false;assert.equal(records.get('board-1').name,'秋季上新');
 check(width+': copies and removes a reference, cancel preserves board, revision checked on delete and stale writes rejected');
 await button('带到 Sol').click();
 const draft=page.getByRole('dialog',{name:'带到 Sol',exact:true});
 assert.equal(await draft.getByRole('combobox',{name:'目标项目'}).inputValue(),'project-brand-a');
 await draft.getByText(/不复制商标/).waitFor();
 await button('打开项目，带到 Sol').click();
 await page.getByText(/请按顺序比较这些参考/).waitFor();
 const transfer=await page.evaluate(()=>JSON.parse(sessionStorage.getItem('deepflare:sol-inspiration:v1:'+new URL(location.href).searchParams.get('inspiration'))));
 assert.deepEqual(transfer.references,records.get('board-1').items);
 assert.ok(!JSON.stringify(transfer).includes('公司共享案例'));
 withdrawn=true;
 await page.goto(url+'&view=boards');
 await page.getByText(/引用已失效/).waitFor();
 assert.equal(await button('带到 Sol').isDisabled(),true);
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
 check(width+': transfers only references to linked project, no stale handoff or horizontal overflow after withdrawal');
 records.clear();withdrawn=false;
 await page.goto(origin+'/inspiration?workspaceId=brand-c&view=boards');
 await button('新建灵感板').click();
 await boardName.fill('个人参考');
 await save();
 await page.getByRole('heading',{name:'个人参考'}).waitFor();
 assert.deepEqual(writes.at(-1).body,{name:'个人参考',items:[],projectId:null});
 assert.equal(await button('带到 Sol').count(),0);
 check(width+': viewer can create an empty private board but has no project task entry');
 mode='normal';
 let outcome='answered',quota=1;
 await page.route('**/inspiration/sync',route=>route.fulfill({json:{enabled:true,configured:true,mode:'manual',canReceive:false,task:null,
   chatQuota:{userLimit:3,tenantLimit:9,userRemaining:quota,tenantRemaining:4,resetAt:new Date(Date.now()+3600000).toISOString()}}}));
 await page.route('**/inspiration/chat?**',route=>route.fulfill({json:{items:[{id:'sample',conversationId:uuid,status:'SUCCEEDED',outcome,
  question:'主图如何突出？',answer:outcome==='answered'?'增强明暗对比。':'未找到可用证据。',citations:[card(ws)]}]}}));
 await page.goto(url+'&conversationId='+uuid);
 await page.getByText(/个人 1 \/ 3/).waitFor();
 const research=button('把研究摘要带到项目');
 await research.click();
 const editor=draft.getByRole('textbox',{name:'设计问题'});
 assert.equal(await editor.inputValue(),'主图如何突出？');
 await draft.getByText('增强明暗对比。',{exact:true}).waitFor();
 await editor.fill('请核实明暗对比并保留品牌色。');
 await draft.getByRole('combobox',{name:'目标项目'}).selectOption('project-brand-a');
 assert.equal(await button('打开项目，带到 Sol').isDisabled(),true);
 await draft.getByRole('checkbox',{name:/确认附上这份摘要/}).check();
 await button('打开项目，带到 Sol').click();
 await page.getByText(/请核实明暗对比/).waitFor();
 const researchTransfer=await page.evaluate(()=>JSON.parse(sessionStorage.getItem('deepflare:sol-inspiration:v1:'+new URL(location.href).searchParams.get('inspiration'))));
 assert.equal(researchTransfer.researchId,'sample');
 assert.equal(researchTransfer.question,'请核实明暗对比并保留品牌色。');
 assert.equal(JSON.stringify(researchTransfer).includes('增强明暗对比。'),false);
 assert.equal(researchTransfer.references[0].caseId,'same-case');
 quota=0;
 for(outcome of ['no_match','unavailable','unknown']){
  await page.goto(url+'&conversationId='+uuid);
  await page.getByText('未找到可用证据。').waitFor();
  if(outcome==='no_match')await page.getByText('暂无匹配案例',{exact:true}).waitFor();
  await page.getByText(/今日额度已用完/).waitFor();
  assert.equal(await research.count(),0);
  await page.getByRole('textbox',{name:'向灵感助手提问'}).fill('额度用完');
  assert.equal(await button('发送').isDisabled(),true);
 }
 check(width+': editable cited research handoff, no-match/unknown/unavailable excluded, exhausted quota disables send');
}
(async()=>{
 const origin=await start();browser=await chromium.launch({executablePath:process.env.NOVART_CHROMIUM_EXECUTABLE||(process.platform==='win32'?'C:/Program Files/Google/Chrome/Application/chrome.exe':undefined),headless:true,args:['--disable-background-networking','--no-proxy-server']});
 for(const viewport of [{width:1440,height:1000},{width:390,height:844}]){
  posts=[];details=[];saved=[];chats=[];receipt=null;denied=false;
  const context=await browser.newContext({viewport,locale:'zh-CN',reducedMotion:'reduce',serviceWorkers:'block'});
  await context.route('**/*',route=>{if(new URL(route.request().url()).origin!==origin){report.externalRequests.push(route.request().url());return route.abort();}return route.continue();});
  const page=await context.newPage();page.setDefaultTimeout(10000);page.on('pageerror',e=>report.errors.push(e.message));
  await exerciseLostQuestion(page,origin,viewport.width);
  await exerciseReception(page,origin,viewport.width);
  await page.goto(origin+'/inspiration?workspaceId=brand-a&caseId=same-case&libraryId='+library.id+'&revision=2');
  await page.getByRole('dialog',{name:'案例详情'}).getByRole('alert').getByText(/案例已撤回、版本已更新或不可访问/).waitFor();
  assert.equal(details.at(-1).revision,'2');check(viewport.width+': pinned citation cannot open another revision');
  await page.goto(origin+'/inspiration?workspaceId=brand-a&q=字体');await page.getByRole('heading',{name:'统一灵感库',exact:true}).waitFor();
  let dialog=await openCase(page);assert.deepEqual(details.at(-1),{ws:'brand-a',libraryId:library.id,revision:'1'});
  assert.equal(new URL(page.url()).searchParams.get('revision'),'1');
  await page.reload();dialog=page.getByRole('dialog',{name:'案例详情'});await dialog.getByRole('heading',{name:'公司共享案例',exact:true}).waitFor();
  assert.deepEqual(details.at(-1),{ws:'brand-a',libraryId:library.id,revision:'1'});
  check(viewport.width+': card pins the exact revision through a reload');
  await dialog.getByRole('combobox',{name:'收藏项目',exact:true}).selectOption('project-brand-a');await dialog.getByRole('textbox',{name:'案例借鉴点'}).fill('品牌甲项目笔记');await dialog.getByRole('button',{name:'保存案例',exact:true}).click();await dialog.getByText(/已保存到测试品牌甲的项目收藏/).waitFor();
  assert.equal(saved.at(-1).libraryId,library.id);assert.equal(saved.at(-1).projectId,'project-brand-a');assert.equal(saved.at(-1).ws,'brand-a');assert.ok(await dialog.getByText(/不会自动加入画布/).isVisible());check(viewport.width+': shared source saved only to the selected brand project with honest reference wording');
  await dialog.getByText('反馈案例问题',{exact:true}).click();await dialog.getByRole('button',{name:'提交反馈',exact:true}).click();await dialog.getByText('反馈已进入工作区审核队列。',{exact:true}).waitFor();assert.equal(posts.filter(p=>p.route==='inspiration/feedback').at(-1).body.libraryId,library.id);
  await dialog.getByRole('checkbox',{name:'image-1',exact:true}).check();await closeCase(dialog);await page.getByRole('textbox',{name:'向灵感助手提问'}).fill('请比较这个案例');await page.getByRole('button',{name:'发送',exact:true}).click();await page.getByText('合成回答',{exact:true}).waitFor();assert.equal(chats.at(-1).libraryId,library.id);assert.equal(chats.at(-1).selectedImages[0].libraryId,library.id);check(viewport.width+': feedback chat and selected image keep source library identity');
  const followUp='再说说商品和画面留白的关系';
  let releasePost, receivedPost;
  const hold=new Promise(resolve=>{releasePost=resolve;});
  const received=new Promise(resolve=>{receivedPost=resolve;});
  const holdPost=async route=>{
    if(route.request().method()!=='POST')return route.continue();
    const response=await route.fetch();receivedPost();await hold;await route.fulfill({response});
  };
  await page.route('**/inspiration/chat',holdPost);
  const ask=page.getByRole('textbox',{name:'向灵感助手提问'});
  await ask.fill(followUp);
  await page.getByRole('button',{name:'发送',exact:true}).click();
  let stopWaiting;
  try { await Promise.race([received,new Promise((_,reject)=>{stopWaiting=setTimeout(()=>reject(Error('No follow-up receipt')),8000);})]); }
  finally { clearTimeout(stopWaiting); }
  await ask.fill('下一条问题还在写');
  releasePost();
  await page.getByText(followUp,{exact:true}).waitFor({timeout:4500});
  assert.equal(await ask.inputValue(),'下一条问题还在写');
  assert.equal(chats.at(-1).conversationId,uuid);
  await page.unroute('**/inspiration/chat',holdPost);
  check(viewport.width+': a follow-up refreshes the same conversation and preserves the next draft');
  await page.getByRole('button',{name:'我的收藏',exact:true}).click();await page.getByRole('button',{name:'旧品牌案例',exact:true}).click();dialog=page.getByRole('dialog',{name:'案例详情'});await dialog.getByRole('heading',{name:'旧品牌案例',exact:true}).waitFor();assert.deepEqual(details.at(-1),{ws:'brand-a',libraryId:legacy.id,revision:'1'});await closeCase(dialog);check(viewport.width+': identical case id in legacy bookmark resolves its original library');
  await page.getByRole('button',{name:'案例反馈',exact:true}).click();await page.getByRole('button',{name:'旧版反馈引用',exact:true}).click();dialog=page.getByRole('dialog',{name:'案例详情'});await dialog.getByRole('heading',{name:'旧品牌案例',exact:true}).waitFor();assert.deepEqual(details.at(-1),{ws:'brand-a',libraryId:legacy.id,revision:'1'});await closeCase(dialog);check(viewport.width+': feedback opens its saved revision and library');
  await openLibrary(page);await page.getByRole('button',{name:'接收最新灵感',exact:true}).click();await page.getByRole('button',{name:'正在接收…',exact:true}).waitFor();
  await page.locator('summary').filter({hasText:'当前品牌：测试品牌甲'}).click();await page.getByRole('link',{name:'测试品牌乙',exact:true}).click();await openLibrary(page);await page.getByRole('button',{name:'正在接收…',exact:true}).waitFor();
  assert.equal(new URL(page.url()).searchParams.get('workspaceId'),'brand-b');assert.equal(new URL(page.url()).searchParams.get('q'),'字体');assert.equal(new URL(page.url()).searchParams.has('conversationId'),false);assert.equal(posts.filter(p=>p.route==='inspiration/sync').length,1);await page.getByText('请由公司灵感库管理员接收；当前品牌仍可引用共享案例。',{exact:true}).waitFor();await page.getByRole('button',{name:'我的收藏',exact:true}).click();await page.getByText(/尚未收藏案例/).waitFor();assert.equal(await page.getByText('旧品牌私有笔记',{exact:true}).count(),0);check(viewport.width+': navigation shares one receipt but resets private brand conversation and bookmarks');
  receipt=null;await page.goto(origin+'/inspiration?workspaceId=brand-a&conversationId=old-conversation');await page.getByText('旧库回答',{exact:true}).waitFor();await page.getByRole('button',{name:'[1] 旧品牌案例',exact:true}).click();dialog=page.getByRole('dialog',{name:'案例详情'});await dialog.getByRole('heading',{name:'旧品牌案例',exact:true}).waitFor();assert.deepEqual(details.at(-1),{ws:'brand-a',libraryId:legacy.id,revision:'1'});await closeCase(dialog);dialog=await openCase(page);await dialog.getByRole('checkbox',{name:'image-1',exact:true}).check();await closeCase(dialog);await page.getByRole('textbox',{name:'向灵感助手提问'}).fill('继续比较');const before=chats.length;await page.getByRole('button',{name:'发送',exact:true}).click();await page.getByText(/所选图片与当前对话来自不同灵感库/).waitFor();assert.equal(chats.length,before);check(viewport.width+': old-library conversation cannot silently submit a different library image');
  await page.goto(origin+'/inspiration?workspaceId=brand-c');await page.getByRole('heading',{name:'统一灵感库',exact:true}).waitFor();await page.getByText(/你在此品牌具有只读权限；收藏与问答需要编辑权限/).waitFor();assert.equal(await page.getByRole('button',{name:'找设计方法'}).count(),0);await openLibrary(page);assert.equal(await page.getByRole('button',{name:'接收最新灵感',exact:true}).isDisabled(),true);dialog=await openCase(page);assert.equal(await dialog.getByRole('button',{name:'保存案例',exact:true}).isDisabled(),true);assert.equal(await dialog.getByRole('checkbox',{name:'image-1',exact:true}).isDisabled(),true);await closeCase(dialog);await page.getByRole('button',{name:'灵感助手',exact:true}).click();await page.getByRole('textbox',{name:'向灵感助手提问'}).fill('无权提交');assert.equal(await page.getByRole('button',{name:'发送',exact:true}).isDisabled(),true);check(viewport.width+': read-only brand can browse but cannot mutate references or chat');
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);check(viewport.width+': actual shared library UI fits viewport');denied=true;await page.getByRole('button',{name:'刷新状态',exact:true}).click();await page.getByText('当前账号不再具有此品牌灵感库读取权限。',{exact:true}).waitFor();assert.equal(await page.getByTestId('inspiration-case').count(),0);assert.equal(await page.getByRole('button',{name:'接收最新灵感',exact:true}).count(),0);check(viewport.width+': revoked read permission immediately hides cached cases and actions');denied=false;await exerciseDraftHandoff(page,origin,viewport.width);await context.close();
 }
 assert.deepEqual(report.errors,[]);assert.deepEqual(report.unexpectedRequests,[]);assert.deepEqual(report.externalRequests,[]);report.passed=true;
})().catch(error=>{report.errors.push(error.stack);process.exitCode=1;}).finally(async()=>{await browser?.close();if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}fs.writeFileSync(reportPath,JSON.stringify(report,null,2));console.log(JSON.stringify({passed:report.passed,checks:report.checks.length,errors:report.errors,reportPath}));});
