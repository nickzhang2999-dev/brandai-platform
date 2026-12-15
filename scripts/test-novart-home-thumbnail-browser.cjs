/* Actual Studio HTML/CSS/bootstrap with isolated HTTP fixtures. Synthetic image
 * geometry is only for loading/contain regression, never promotional evidence. */
'use strict';
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict');
const {chromium}=require('playwright-core');const sharp=require('../apps/web/node_modules/sharp');
const repo=path.resolve(__dirname,'..'), exported=path.join(repo,'.novart-build/studio'), out=path.join(repo,'.novart-build/home-thumbnail-logo-1020');fs.mkdirSync(out,{recursive:true});
const actor={id:'layout-user',name:'本地布局回归 · 合成图片',email:''},ws='layout-brand',brands=[{id:ws,name:'交互测试品牌',role:'OWNER'}];
const names=['横版完整边界','竖版完整边界','慢加载预览','失败重试预览'],digests=names.map((_,i)=>String(i+1).repeat(64));
const projects=names.map((name,i)=>({projectId:'layout-'+i,projectName:name,hasCanvas:true,updatedAt:'2026-10-20T08:00:0'+(4-i)+'Z',archiveRevision:0,archivedAt:null}));
const report={realProductCode:true,realBackend:false,realAI:false,providerCalls:0,checks:[],errors:[]};let b,s,origin,broken=true,slowRelease,slowBody,requests=[];const buffers=[],notifications=[];
const json=(r,v,status=200)=>{r.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});r.end(JSON.stringify(v));};
async function handle(q,r){const u=new URL(q.url,origin);requests.push(u.pathname+u.search);if(q.method!=='GET')return json(r,{error:'No mutations in layout regression'},405);
if(u.pathname==='/studio'){let html=fs.readFileSync(path.join(exported,'studio.html'),'utf8').replace(/<script\b([^>]*)>/g,(_a,attrs)=>`<script type="application/x-novart"${attrs.replace(/\s+type=["'][^"']*["']/g,'')}>`);html=html.replace('</head>',`<script id="novart-product-context" type="application/json">${JSON.stringify({workspaceId:ws,workspaces:brands,user:actor})}</script><script defer src="/novart-product-bootstrap.js"></script></head>`);r.setHeader('Content-Type','text/html; charset=utf-8');return r.end(html)}
if(u.pathname==='/api/workbench/session')return json(r,{user:actor,workspaces:brands,activeWorkspaceId:ws});
if(u.pathname==='/api/workspaces')return json(r,brands);
if(u.pathname==='/studio/state')return json(r,{revision:0,profile:{nickname:actor.name,density:'comfortable',motion:'reduce'},brand:{name:'交互测试品牌',colors:['#7C5CFF','#202028','#F6F4FC'],font:'sans',notes:''},favorites:[]});
if(u.pathname==='/studio/project-library')return json(r,{projects});
if(u.pathname==='/workflow/assets'){let i=Number(u.searchParams.get('projectId').split('-')[1]);return json(r,{assets:[{assetSha256:digests[i],shapeId:'shape-'+i,name:names[i],valid:true,width:i===1?200:400,height:i===1?400:200,mime:'image/png'}]})}
if(u.pathname.startsWith('/workflow/image/')){const i=digests.indexOf(u.pathname.split('/').pop());if(i===3&&broken)return json(r,{error:'isolated failed asset'},503);if(i===1&&u.searchParams.get('preview')==='1')return json(r,{status:'PENDING'},202);r.writeHead(200,{'Content-Type':'image/png','Cache-Control':'no-store','Content-Length':buffers[i].length});if(i===2&&!slowRelease){r.write(buffers[i].subarray(0,40));slowRelease=()=>r.end(buffers[i].subarray(40));slowBody=r;return}return r.end(buffers[i]);}
if(u.pathname.endsWith('/inspiration/activity'))return json(r,{enabled:false,items:[]});
if(u.pathname.endsWith('/notifications'))return json(r,{items:notifications});if(u.pathname.endsWith('/studio-layer-activity'))return json(r,{requests:[]});
if(u.pathname==='/favicon.ico'){r.writeHead(204);return r.end()}
let file=path.join(repo,'apps/web/studio-shell',u.pathname.slice(1));if(u.pathname==='/home-start-attachments.js')file=path.join(repo,'deploy/novart/studio/novart-owned-home-start.js');if(u.pathname.startsWith('/novart-product-'))file=path.join(repo,'deploy/novart/studio',path.basename(u.pathname));if(!fs.existsSync(file))file=path.join(exported,u.pathname.slice(1));if(!file.startsWith(repo+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile())return json(r,{error:'No fixture route'},404);r.writeHead(200,{'Content-Type':{'.css':'text/css','.js':'application/javascript','.svg':'image/svg+xml','.html':'text/html'}[path.extname(file)]||'application/octet-stream'});r.end(fs.readFileSync(file));}
(async()=>{for(let i=0;i<4;i++)buffers.push(await sharp({create:{width:i===1?200:400,height:i===1?400:200,channels:3,background:i===1?'#7c5cff':'#00a0cc'}}).png().toBuffer());s=http.createServer((q,r)=>handle(q,r).catch(e=>{report.errors.push(e.message);json(r,{error:'fixture failed'},500)}));await new Promise(r=>s.listen(0,'127.0.0.1',r));origin='http://127.0.0.1:'+s.address().port;b=await chromium.launch({headless:true,executablePath:process.env.NOVART_CHROMIUM_EXECUTABLE||'C:/Program Files/Google/Chrome/Application/chrome.exe',args:['--no-proxy-server']});const c=await b.newContext({viewport:{width:1440,height:1000}});await c.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());const p=await c.newPage();p.on('pageerror',e=>report.errors.push(e.message));await p.goto(origin+'/studio?workspaceId='+ws+'#/home');await p.waitForFunction(()=>document.querySelector('#ns-recent-projects [data-project-id="layout-0"] .ns-project-preview')?.dataset.previewState==='ready');
const card=i=>p.locator('#ns-recent-projects [data-project-id="layout-'+i+'"]');await card(2).scrollIntoViewIfNeeded();await card(2).locator('img').waitFor();assert.equal(await card(2).locator('img').evaluate(e=>e.complete),false);assert.equal(await card(2).locator('img').evaluate(e=>getComputedStyle(e).opacity),'0');assert.equal(await card(2).locator('.ns-preview-placeholder').isVisible(),true);report.checks.push('partial image bytes never paint over placeholder');
await p.waitForFunction(()=>document.querySelector('#ns-recent-projects [data-project-id="layout-2"] .ns-project-preview')?.dataset.previewState==='slow',{},{timeout:25000});await card(2).getByRole('button',{name:'重试预览',exact:true}).waitFor();report.checks.push('slow download has bounded 20 second notice and retry');slowRelease();await card(2).locator('[data-preview-state="ready"]').waitFor();assert.equal(await card(2).getByRole('button',{name:'重试预览',exact:true}).count(),0);
await card(3).locator('[data-preview-state="error"]').waitFor();broken=false;await card(3).getByRole('button',{name:'重试预览',exact:true}).click();await card(3).locator('[data-preview-state="ready"]').waitFor();assert.equal(new URL(p.url()).hash,'#/home');report.checks.push('failed preview retries without navigating or AI work');
await card(1).locator('[data-preview-state="ready"]').waitFor();assert(requests.some(u=>u.startsWith('/workflow/image/'+digests[1])&&!u.includes('preview=1')));report.checks.push('pending preview falls back once to original, no endless polling');
for(const width of [1440,1024,768,390]){await p.setViewportSize({width,height:1000});await card(0).scrollIntoViewIfNeeded();const geometry=await p.locator('#ns-recent-projects .ns-project-preview img').evaluateAll(es=>es.map(e=>{let c=getComputedStyle(e),r=e.getBoundingClientRect();return{fit:c.objectFit,opacity:c.opacity,w:r.width,h:r.height,nw:e.naturalWidth,nh:e.naturalHeight}}));assert(geometry.every(v=>v.fit==='contain'&&v.opacity==='1'&&v.w>0&&v.h>0&&v.nw>0&&v.nh>0));assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await p.screenshot({path:path.join(out,'local-fixture-home-'+width+'.png')});report.checks.push('portrait and landscape complete contain, no horizontal overflow at '+width)}
// Before the editor's first save, successful and failed generations are
// both projects without a document. Only an archived result may supply a preview.
await p.setViewportSize({width:1363,height:936});
requests.length=0;
projects[0].hasCanvas=false; projects[0].generation={state:'READY',previewSha256:digests[0]};
projects[1].hasCanvas=false; projects[1].generation={state:'FAILED'};
projects[2].hasCanvas=false; projects[2].generation={state:'PENDING'};
projects[3].generation={state:'READY',previewSha256:digests[0]};
await p.reload();
await card(0).locator('[data-preview-state="ready"]').waitFor();
assert.match(await card(0).innerText(),/已生成，待入画布/);
assert.match(await card(1).innerText(),/生成未完成/);
assert.match(await card(2).innerText(),/排队中/);
assert.match(await card(3).innerText(),/已保存画布/);
assert.equal(await card(1).locator('img').count(),0);
assert.equal(await card(2).locator('img').count(),0);
assert((await card(3).locator('img').getAttribute('src')).includes(digests[3]));
assert(!requests.some(url=>url.startsWith('/workflow/assets?')&&/projectId=layout-[012]/.test(url)));
assert(requests.some(url=>url.startsWith('/workflow/image/'+digests[0])&&url.includes('workspaceId='+ws)&&url.includes('projectId=layout-0')));
report.checks.push('archived image preview, failed and pending cards, saved canvas priority, no extra per-project lookups');
const listCount=()=>requests.filter(url=>url.startsWith('/studio/project-library')).length;
const prior=listCount();
projects[2].updatedAt='2026-10-20T08:01:00Z';projects[2].generation={state:'READY',previewSha256:digests[2]};
notifications.push({id:'studio-generation:request-2',kind:'STUDIO_GENERATION',status:'SUCCEEDED',title:'生成图片已保存',createdAt:projects[2].updatedAt,
  href:'/canvas?workspaceId='+ws+'&projectId=layout-2&requestId=request-2'});
await p.getByTestId('product-task-inbox-trigger').click();
await card(2).locator('[data-preview-state="ready"]').waitFor();
assert.equal(listCount(),prior+1);
await p.getByTestId('product-task-inbox').getByText(names[2],{exact:true}).waitFor();
const refresh=p.getByTestId('product-task-inbox').getByRole('button',{name:'刷新',exact:true});
await refresh.click();
await p.waitForFunction(()=>!document.querySelector('#np-task-inbox [data-action="refresh"]').disabled);
assert.equal(listCount(),prior+1,'repeated inbox snapshots must not poll the project list');
await p.getByTestId('product-task-inbox').getByRole('button',{name:'关闭',exact:true}).click();
report.checks.push('new generation receipt refreshes pending card once, duplicate inbox response is ignored');
projects[0].hasCanvas=true;projects[1].generation={state:'ARCHIVE_FAILED'};projects[2].generation={state:'SAVING'};
await p.getByRole('link',{name:'项目库',exact:true}).click();
const library=i=>p.locator('#ns-project-library [data-project-id="layout-'+i+'"]');
await library(2).getByText('图片保存中',{exact:true}).waitFor();
await library(0).locator('[data-preview-state="ready"]').waitFor();
assert.match(await library(0).innerText(),/已保存画布/);
assert.match(await library(1).innerText(),/图片保存未完成/);
assert.equal(await library(2).locator('img').count(),0);
assert(!requests.some(url=>url.includes('/studio/generation')||url.includes('/compare/api/create')));
report.checks.push('library navigation rereads saved canvas and archive status without sending another job');
assert.deepEqual(report.errors,[]);report.passed=true;
})().catch(e=>{report.passed=false;report.fatal=e.stack;process.exitCode=1}).finally(async()=>{slowBody?.end();await b?.close();if(s)await new Promise(r=>s.close(r));fs.writeFileSync(path.join(out,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));});

