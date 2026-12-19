/* Actual InspirationClient and product CSS; isolated synthetic API only.
 * Tests receipt interaction, never real publication, auth, DB, or model quality.
 */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const {spawnSync} = require('node:child_process');
const {chromium} = require('playwright-core');
const repo = path.resolve(__dirname, '..');
const root = path.join(repo, '.novart-build/temporary'); fs.mkdirSync(root,{recursive:true});
const directory = fs.mkdtempSync(path.join(root,'inspiration-receive-'));
const reportPath = process.env.NOVART_INSPIRATION_RECEIVE_REPORT || path.join(repo,'.novart-build/reports/inspiration-receive-'+Date.now()+'.json');
fs.mkdirSync(path.dirname(reportPath),{recursive:true});
const report = {isolated:true,realBackend:false,realAuthentication:false,realProvider:false,providerCalls:0,checks:[],errors:[],externalRequests:[],unexpectedRequests:[],passed:false};
const scenarios = new Map(); let server,browser;
const check = name => report.checks.push(name);
const json=(res,data,status=200)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(data));};
const fresh=()=>({libraryKind:'SHARED',task:null,allowed:true,configured:true,reason:null,posts:0,count:1,mode:'manual',getFailure:false,loseResponse:false,
 needsSetup:false,ownerCanInitialize:false,setupPosts:0,loseSetupResponse:false});
const task=(status,id='isolated-receipt')=>({id,status,error:status==='FAILED'?'知识包校验未通过，请检查发布端。':null,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),expiresAt:new Date(Date.now()+360000).toISOString()});
function state(ws){if(!scenarios.has(ws))scenarios.set(ws,fresh());return scenarios.get(ws);}

async function openLibrary(page) {
  const button = page.locator('button[aria-controls="inspiration-library"]');
  await button.waitFor();
  if (await button.getAttribute('aria-expanded') !== 'true') await button.click();
  await page.getByRole('region', { name: '库动态', exact: true }).waitFor();
}

async function start(){
 const pkg=fs.readdirSync(path.join(repo,'node_modules/.pnpm')).find(name=>/^esbuild@/.test(name));assert.ok(pkg);
 const esbuild=require(path.join(repo,'node_modules/.pnpm',pkg,'node_modules/esbuild'));
 const nav=path.join(directory,'navigation.ts'),entry=path.join(directory,'entry.tsx');
 fs.writeFileSync(nav,"export function useSearchParams(){return new URLSearchParams(location.search);}");
 fs.writeFileSync(entry,`import React,{useState} from 'react';import {createRoot} from 'react-dom/client';import {QueryClient,QueryClientProvider} from '@tanstack/react-query';import InspirationClient from ${JSON.stringify(path.join(repo,'apps/web/src/app/inspiration/inspiration-client').replaceAll('\\','/'))};const cache=new QueryClient({defaultOptions:{queries:{retry:false,refetchOnWindowFocus:false}}});function App(){const [ws,setWs]=useState('receive-a');return <QueryClientProvider client={cache}><button data-testid="switch-workspace" onClick={()=>setWs('receive-b')}>隔离测试切换品牌</button><main className="mx-auto max-w-7xl px-5 py-6 sm:px-8"><InspirationClient wsId={ws} userId="fixture-user"/></main></QueryClientProvider>}createRoot(document.getElementById('root')!).render(<App/>);`);
 await esbuild.build({entryPoints:[entry],outfile:path.join(directory,'app.js'),bundle:true,platform:'browser',format:'iife',jsx:'automatic',tsconfig:path.join(repo,'apps/web/tsconfig.json'),nodePaths:[path.join(repo,'apps/web/node_modules')],define:{'process.env.NODE_ENV':'"development"','process.env':'{}'},logLevel:'silent',plugins:[{name:'local-nav',setup(build){build.onResolve({filter:/^next\/navigation$/},()=>({path:nav}));}}]});
 const css=spawnSync(process.execPath,[path.join(repo,'apps/web/node_modules/tailwindcss/lib/cli.js'),'-i',path.join(repo,'packages/ui/src/styles.css'),'-o',path.join(directory,'tokens.css'),'-c',path.join(repo,'apps/web/tailwind.config.ts'),'--content',['apps/web/src/app/inspiration/*.tsx','apps/web/src/app/(brandai)/_ui.tsx','packages/ui/src/**/*.{ts,tsx}'].map(value=>path.join(repo,value)).join(',')],{cwd:repo,encoding:'utf8',timeout:60000});assert.equal(css.status,0,css.stderr);
 server=http.createServer((req,res)=>{
  const url=new URL(req.url,'http://127.0.0.1');
  if(url.pathname==='/inspiration'){res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});return res.end('<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/tokens.css"></head><body><div id="root"></div><script src="/app.js"></script></body></html>');}
  if(url.pathname==='/favicon.ico'){res.writeHead(204);return res.end();}
  if(['/app.js','/tokens.css'].includes(url.pathname)){res.setHeader('Content-Type',url.pathname.endsWith('.js')?'application/javascript':'text/css');return res.end(fs.readFileSync(path.join(directory,url.pathname.slice(1))));}
  if(/^\/fonts\/inter-latin-(400|500|600)\.woff2$/.test(url.pathname)){res.setHeader('Content-Type','font/woff2');return res.end(fs.readFileSync(path.join(repo,'apps/web/public',url.pathname)));}
  const match=url.pathname.match(/^\/api\/workspaces\/(receive-[ab])\/inspiration(.*)$/);
  if(!match){report.unexpectedRequests.push(url.pathname);return json(res,{error:'Unknown isolated route'},404);}
  const s=state(match[1]),suffix=match[2];
  if(['/sync','/library/setup'].includes(suffix)&&req.headers['x-novart-user']!=='fixture-user'){
   report.unexpectedRequests.push('missing page identity');return json(res,{error:'missing page identity'},409);
  }
  if(s.switched&&suffix==='/sync')return json(res,{error:'登录账号已变化或页面已过期，请刷新页面后再操作。'},409);
  if(suffix==='/library/setup'&&req.method==='POST'){
   s.setupPosts++;
   if(!s.ownerCanInitialize)return json(res,{error:'Outside test owner scope'},403);
   let body='';
   req.on('data',chunk=>{body+=chunk;});
   req.on('end',()=>{
    if(body!=='{}')return json(res,{error:'Initialization requires an empty object'},422);
    s.needsSetup=false;
    return json(res,s.loseSetupResponse?{error:'Isolated lost setup response'}:{created:true,sourceLibrary:{id:'shared-fixture',kind:'SHARED'}},s.loseSetupResponse?502:201);
   });
   return;
  }
  if(suffix==='/sync'){
   if(req.method==='POST'){s.posts++;s.task=task('PENDING',match[1]+'-'+s.posts);return setTimeout(()=>json(res,s.loseResponse?{error:'Isolated lost response'}:{id:s.task.id,status:s.task.status},s.loseResponse?502:202),200);}
   if(s.getFailure)return json(res,{error:'Isolated status unavailable'},503);
   if(s.needsSetup)return s.ownerCanInitialize
    ? json(res,{enabled:true,configured:true,mode:s.mode,canReceive:false,canInitializeSharedLibrary:true,sourceLibrary:null,task:null})
    : json(res,{error:'Company library needs initialization'},503);
   return json(res,{enabled:true,configured:s.configured,mode:s.mode,source:s.source,canReceive:s.allowed&&s.configured,canReceiveReason:s.reason,sourceLibrary:{id:'shared-fixture',kind:s.libraryKind},task:s.task});
  }
  if(req.method!=='GET'){report.unexpectedRequests.push(req.method+':'+url.pathname);return json(res,{error:'Forbidden isolated write'},405);}
  if(suffix==='/bookmarks')return json(res,{items:[]});
  if(suffix==='/facets')return json(res,{kind:{},industry:{},medium:{},task:{},methodsReady:false,searchMode:'keyword-tags'});
  if(suffix===''&&s.needsSetup)return json(res,{error:'Company library needs initialization'},503);
  if(suffix==='')return json(res,{enabled:true,sourceLibrary:{id:'shared-fixture',kind:s.libraryKind},syncConfigured:true,activeRelease:{id:'isolated-'+s.count,sequence:s.count,createdAt:new Date().toISOString()},caseCount:s.count,withdrawalSequence:0,lastSyncAt:null,error:null,searchMode:'keyword-tags',cases:Array.from({length:s.count},(_,i)=>({caseId:match[1]+'-case-'+i,revision:1,title:'隔离案例 '+i,summary:'只验证交互的合成记录',brandOrTeam:'测试',analysisAllowed:false,tags:{},images:[],sources:[],claims:[]}))});
  report.unexpectedRequests.push(url.pathname);return json(res,{error:'Unknown isolated route'},404);
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));return 'http://127.0.0.1:'+server.address().port;
}
async function refresh(page){await page.getByRole('button',{name:'刷新状态',exact:true}).click();}
async function disabled(locator){assert.equal(await locator.isDisabled(),true);}
async function enabled(locator){await locator.waitFor();await locator.page().waitForFunction(button=>!button.disabled,await locator.elementHandle());assert.equal(await locator.isEnabled(),true);}
(async()=>{
 const origin=await start();browser=await chromium.launch({executablePath:process.env.NOVART_CHROMIUM_EXECUTABLE||(process.platform==='win32'?'C:/Program Files/Google/Chrome/Application/chrome.exe':undefined),headless:true,args:['--disable-background-networking','--no-proxy-server']});
 for(const spec of [{name:'desktop',width:1440,height:960},{name:'mobile',width:390,height:844}]){
  scenarios.clear();const s=state('receive-a'),b=state('receive-b');
  const context=await browser.newContext({viewport:spec,locale:'zh-CN',serviceWorkers:'block',reducedMotion:'reduce'});
  await context.route('**/*',route=>{if(new URL(route.request().url()).origin!==origin){report.externalRequests.push(route.request().url());return route.abort();}return route.continue();});
  const page=await context.newPage();page.setDefaultTimeout(10000);page.on('pageerror',error=>report.errors.push(error.message));
  await page.goto(origin+'/inspiration?workspaceId=receive-a');
  const receive=()=>page.getByRole('button',{name:'接收最新灵感',exact:true});
  await openLibrary(page);await enabled(receive());await page.getByTestId('inspiration-library-scope').filter({hasText:'当前为公司共享灵感库'}).waitFor();
  s.libraryKind='WORKSPACE';await refresh(page);await page.getByTestId('inspiration-library-scope').filter({hasText:'当前为品牌私有灵感库'}).waitFor();await page.getByText('接收与当前品牌匹配的已发布案例，仅更新当前品牌私有库；公司共享库需由管理员另行接入。',{exact:true}).waitFor();assert.equal(await page.getByText(/公司灵感库自动更新|最新案例进入公司灵感库/).count(),0);check(spec.name+': private library never promises company-wide sharing');
  s.libraryKind='SHARED';await refresh(page);await page.getByTestId('inspiration-library-scope').filter({hasText:'当前为公司共享灵感库'}).waitFor();assert.equal(s.posts,0);check(spec.name+': refresh is read-only');
  await receive().evaluate(button=>{button.click();button.click();});
  await page.getByRole('button',{name:'接收排队中…'}).waitFor();assert.equal(s.posts,1);check(spec.name+': rapid double click submits once');
  await page.reload();await openLibrary(page);await page.getByRole('button',{name:'接收排队中…'}).waitFor();assert.equal(s.posts,1);check(spec.name+': refresh restores durable pending task');
  s.task={...s.task,status:'RUNNING'};await refresh(page);await page.getByRole('button',{name:'正在接收…'}).waitFor();check(spec.name+': running is server state');
  s.task={...s.task,status:'SUCCEEDED'};s.count=2;await refresh(page);await page.getByText('库内 2 个案例',{exact:true}).waitFor();await enabled(receive());check(spec.name+': completion refreshes catalog');
  await page.getByText(/本次没有可核实的变更统计/).waitFor();
  s.source='archive';s.task.receipt={source:'archive',fromReleaseId:'fixture-a',toReleaseId:'fixture-a',added:0,updated:0,removed:0,unchanged:2,newImages:0,initializedImages:0};
  await refresh(page);await enabled(page.getByRole('button',{name:'核对固定归档',exact:true}));
  await page.getByText(/重复核对不会拉取 Omni 的新案例/).waitFor();await page.getByText(/可见案例没有变化/).waitFor();
  assert.equal(await receive().count(),0);assert.equal(s.posts,1);check(spec.name+': fixed archive clearly labeled, replay and legacy unknown are distinct');
  s.source='publisher';s.task.receipt={...s.task.receipt,source:'publisher',toReleaseId:'fixture-b',added:1,updated:1,removed:1,unchanged:0,newImages:2};
  await refresh(page);await enabled(receive());await page.getByText('新增 1 个 · 更新 1 个 · 移除 1 个 · 未变 0 个',{exact:true}).waitFor();
  await page.getByText(/首次计入日额度的图片 2 张/).waitFor();check(spec.name+': case changes and image receipts are displayed independently');
  s.switched=true;await receive().click();await page.getByText(/登录账号已变化/).waitFor();await page.getByRole('button',{name:'重新读取接收状态'}).waitFor();
  await disabled(receive());assert.equal(s.posts,1);s.switched=false;check(spec.name+': switched account blocks stale receipt without retry');
  s.task=task('FAILED');await refresh(page);await page.getByRole('alert').filter({hasText:'知识包校验未通过'}).waitFor();await enabled(receive());assert.equal(await page.getByTestId('inspiration-case').count(),2);assert.equal(await page.getByText(/已提交接收请求|接收请求暂未确认/).count(),0);check(spec.name+': failed receipt preserves prior cases and has no stale submit notice');
  s.allowed=false;await refresh(page);await page.getByText('当前账号不能接收新灵感，请联系公司灵感库管理员；已有案例仍可浏览。',{exact:true}).waitFor();await disabled(receive());check(spec.name+': member cannot receive');
  s.reason='此账号不在公司灵感库接收范围内。';await refresh(page);await page.getByText(s.reason,{exact:true}).waitFor();await disabled(receive());assert.equal(s.posts,1);check(spec.name+': receive scope is explained before any submission');s.reason=null;s.allowed=true;s.configured=false;await refresh(page);await page.getByText('接收连接尚未配置，请联系管理员。',{exact:true}).waitFor();await disabled(receive());check(spec.name+': unconfigured receive disabled');
  s.configured=true;s.getFailure=true;await refresh(page);await page.getByRole('button',{name:'重新读取接收状态'}).waitFor();await disabled(receive());check(spec.name+': stale cached permission cannot enable after GET error');
  s.getFailure=false;s.task=null;await page.getByRole('button',{name:'重新读取接收状态'}).click();await enabled(receive());
  s.loseResponse=true;await receive().click();await page.getByRole('button',{name:'接收排队中…'}).waitFor();assert.equal(s.posts,2);await page.waitForFunction(()=>!document.body.textContent.includes('接收请求暂未确认'));check(spec.name+': lost POST response recovers authoritative task and clears uncertain notice without retry');
  s.task={...s.task,expiresAt:new Date(Date.now()-1000).toISOString()};await refresh(page);await page.getByRole('alert').filter({hasText:'已超时'}).waitFor();await enabled(receive());check(spec.name+': expired server task has bounded exit');
  s.task=task('RUNNING','old-brand-running');b.allowed=false;await refresh(page);await page.getByRole('button',{name:'正在接收…'}).waitFor();await page.getByTestId('switch-workspace').click();await openLibrary(page);await page.getByText('当前账号不能接收新灵感，请联系公司灵感库管理员；已有案例仍可浏览。',{exact:true}).waitFor();assert.equal(await page.getByRole('button',{name:'正在接收…'}).count(),0);assert.equal(b.posts,0);check(spec.name+': workspace switch clears old receipt state');
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);check(spec.name+': no horizontal overflow');
  assert.equal(s.posts,2);await context.close();
 }
 scenarios.clear();
 const owner=state('receive-a'),other=state('receive-b');
 Object.assign(owner,{needsSetup:true,ownerCanInitialize:true,loseSetupResponse:true,count:0});
 other.needsSetup=true;
 const setupContext=await browser.newContext({locale:'zh-CN',serviceWorkers:'block'});
 await setupContext.route('**/*',route=>{if(new URL(route.request().url()).origin!==origin){
   report.externalRequests.push(route.request().url());return route.abort();
 }return route.continue();});
 const setupPage=await setupContext.newPage();setupPage.setDefaultTimeout(10000);
 setupPage.on('pageerror',error=>report.errors.push(error.message));
 await setupPage.goto(origin+'/inspiration?workspaceId=receive-a');
 const init=setupPage.getByRole('button',{name:'初始化公司灵感库',exact:true});
 await enabled(init);
 assert.equal(await setupPage.getByText('服务暂时不可用，请稍后重试。',{exact:true}).count(),0);
 assert.equal(await setupPage.getByRole('button',{name:'接收最新灵感',exact:true}).count(),0);
 await init.evaluate(button=>{button.click();button.click();});
 await openLibrary(setupPage);await enabled(setupPage.getByRole('button',{name:'接收最新灵感',exact:true}));
 await setupPage.getByText('库内 0 个案例',{exact:true}).waitFor();
 assert.equal(owner.setupPosts,1);
 assert.equal(owner.posts,0);
 check('first initialization confirms a lost reply from the authoritative status and leaves reception to the next click');
 await setupPage.getByTestId('switch-workspace').click();
 await setupPage.getByRole('alert').filter({hasText:'服务暂时不可用'}).waitFor();
 assert.equal(await init.count(),0);
 assert.equal(other.setupPosts,0);
 check('an ordinary user with an uninitialized-company error never sees the owner action');
 await setupContext.close();
 assert.deepEqual(report.errors,[]);assert.deepEqual(report.externalRequests,[]);assert.deepEqual(report.unexpectedRequests,[]);report.passed=true;
})().catch(error=>{report.errors.push(error.stack);process.exitCode=1;}).finally(async()=>{await browser?.close();await new Promise(resolve=>server?server.close(resolve):resolve());fs.writeFileSync(reportPath,JSON.stringify(report,null,2));console.log(JSON.stringify({passed:report.passed,checks:report.checks.length,errors:report.errors,reportPath}));});
