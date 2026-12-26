// Run the real Studio panel in Chromium, serving requests through the Next route handler.
const path=require("node:path");
const assert=require("node:assert/strict");
const {createRequire}=require("node:module");
const {chromium}=require("playwright");
const web=path.resolve(__dirname,"..");
const fromWeb=createRequire(path.join(web,"package.json"));
const fromVite=createRequire(createRequire(fromWeb.resolve("vitest/package.json")).resolve("vite/package.json"));
module.exports=async function check({workspaceId,projectId,userId,scope,endpoint,handler,detail=false,handoff=false,briefDesk=false,adminCenter=false,objectPanel=false,objectDesk=false,savedDocument,memoryHandler,researchHandler,editTargets={},generations=[],styleOptions=[],readOnly=false,maskSource,exercise}){
  const deskImport='import {DEFAULT_SOL_PREFERENCES} from "./src/components/owned-canvas/SolPersonalization";';
  const deskFixture=`
    const [draft,setDraft]=React.useState(""),[mode,switchMode]=React.useState("${objectPanel?"objects":"plan"}"),[reset,setReset]=React.useState(0);
    const noop=()=>{};
    window.changeDesk=switchMode;window.setDraft=setDraft;
    window.resetDesk=window.resetFixture=()=>{setDraft("");setReset(n=>n+1);};
    const desk={active:true,draft,setDraft,mode,switchMode,reset,readOnly:config.readOnly,stale:false,prefs:DEFAULT_SOL_PREFERENCES,
      ${objectPanel ? 'items:config.savedDocument?.items??[],ids:selection.selectedIds,' : 'items:[{id:selected.shapeId,kind:"image",name:"测试作品",url:"/product"}],ids:[selected.shapeId],'}
      ${objectDesk==="image-recovery" ? 'selected:selection.selectedIds,stageImageEdit:(text,shapeId)=>{window.stagedImage={text,shapeId};},switchWithDraft:(mode,text,ids)=>{window.textTransfer={mode,text,ids};},' : ''}
      bind:${objectDesk==="candidate" ? "selectedIds=>setSelection({...selection,selectedIds})" : "noop"},personalize:noop,plus:noop,notice:noop,highlight:noop,locate:noop,
      ${briefDesk==="persist" ? '...useSolDraft("omni-test","plan",[selected.shapeId],config.scope.documentRevision)' : ''}};`;
  const entry=(adminCenter ? [
    'import {createRoot} from "react-dom/client";',
    'import {OmniCenterPanel} from "./src/app/(admin)/admin/inspiration/OmniCenterPanel";',
    'createRoot(document.getElementById("root")).render(<OmniCenterPanel '+(adminCenter==="setup"?'setupLibraryId="synthetic-setup"':'')+'/>);',
  ] : objectPanel ? [
    'import React from "react"; import {createRoot} from "react-dom/client";',
    'import {SolObjectPanel} from "./src/components/owned-canvas/SolObjectPanel";',
    objectDesk ? deskImport : '',
    'const config='+JSON.stringify({workspaceId,projectId,userId,scope,readOnly,savedDocument})+';',
    'function Fixture(){',
    '  const [revision,setRevision]=React.useState(config.scope.revision); window.reviseFixture=setRevision;',
    '  const [selection,setSelection]=React.useState(config.scope); window.selectFixture=setSelection;',
    objectDesk ? deskFixture : '',
    '  return <SolObjectPanel {...config} revision={revision} selectedIds={selection.selectedIds} frameId={selection.frameId}',
    objectDesk ? ' desk={desk}' : '',
    '    prepare={async()=>({...selection,revision:window.savedRevision??revision})} refresh={async saved=>{window.refreshedFixture=saved;setRevision(saved);}}/>;',
    '}',
    'createRoot(document.getElementById("root")).render(<Fixture/>);',
  ] : [
    'import React from "react"; import {createRoot} from "react-dom/client";',
    'import {SolPosterBriefPanel} from "./src/components/owned-canvas/SolPosterBriefPanel";',
    briefDesk ? deskImport : '',
    briefDesk==="persist" ? 'import {useSolDraft} from "./src/components/owned-canvas/sol-desk-draft";' : '',
    handoff ? 'import {SolObjectPanel} from "./src/components/owned-canvas/SolObjectPanel";' : '',
    detail ? 'import {OwnedCanvas} from "./src/components/owned-canvas/OwnedCanvas";' : '',
    'import {OwnedImageMask} from "./src/components/owned-canvas/OwnedImageMask";',
    'import {checkSolDetailPage,placeSolDesign} from "./src/components/owned-canvas/sol-design-placement";',
    'import {emptyOwnedDocument,parseOwnedDocument,serializeOwnedDocument} from "./src/lib/owned-canvas-model";',
    'const config='+JSON.stringify({workspaceId,projectId,userId,scope,editTargets,generations,styleOptions,readOnly,maskSource})+';',
    'config.onOpenProjectMaterials=()=>{window.openedProjectMaterials=true;};',
    'function readCanvas(){return localStorage.detail?parseOwnedDocument(JSON.parse(localStorage.detail)):emptyOwnedDocument();}',
    'async function applyCanvas(row,command){const doc=readCanvas();if(!doc.items.length)doc.items.push({id:row.target.shapeId,assetSha256:row.target.assetSha256,kind:"image",url:"/source",parentId:doc.pageId,x:0,y:0,w:100,h:100,rotation:0,opacity:1});localStorage.detail=JSON.stringify(serializeOwnedDocument(placeSolDesign(doc,config.workspaceId,row,command)));window.headings=parseOwnedDocument(JSON.parse(localStorage.detail)).items.filter(i=>i.kind==="text").map(i=>i.text);}',
    'function Fixture(){',
    'const [selected,setSelected]=React.useState(config.scope.target);',
    'const [paint,setPaint]=React.useState(null);',
    'const [heading,setHeading]=React.useState(null);',
    briefDesk ? deskFixture : '',
    handoff ? 'const [show,setShow]=React.useState(false),[source,setSource]=React.useState(),[focusBrief,setFocus]=React.useState();' : '',
    handoff ? 'return <><div hidden={show}><SolPosterBriefPanel {...config} activePanel={!show} focusBrief={focusBrief} onContinueCanvas={(briefId,goal,revision)=>{setSource({briefId,goal,revision});setShow(true);}}' : 'return <><SolPosterBriefPanel {...config}',
    briefDesk ? ' desk={desk}' : '',
    ' name="测试作品" selectionId={selected.shapeId} selectionAssetId={selected.assetId} selectionHash={selected.assetSha256}',
    'maskOpen={!!paint} onPaintEdit={config.maskSource && (async (row,instruction,submit)=>setPaint({row,instruction,submit}))}',
    'prepare={async archiveTarget=>{await window.beforeSolPrepare?.();return {...config.scope,target:archiveTarget??{shapeId:selected.shapeId,assetSha256:selected.assetSha256}};}}',
    'onReadTasks={async ids=>{window.readTasks=ids;}} onEditTask={async (id,version)=>{const target=config.editTargets[id]??{...config.scope.target,assetId:"archived",versionId:"v1",requestId:id};window.editTarget=id;window.attemptedVersion=version;setSelected(target);return target;}}',
    'checkDetailPage={(id,count)=>checkSolDetailPage(readCanvas(),id,count)} onEditDetailTitle={(id,i)=>setHeading("shape:sol_detail_"+id+"_title_"+i)} canDownloadDetailPage={true} onDownloadDetailPage={async id=>{window.downloadedBriefId=id;}}',
    'onApplyCanvas={applyCanvas} onGeneration={t=>window.accepted=t.requestId} onOpenTask={id=>window.opened=id}/>',
    handoff ? '</div><div hidden={!show}><SolObjectPanel {...config} activePanel={show} source={source} onOpenBrief={briefId=>{setFocus({briefId});setShow(false);}} selectedIds={[selected.shapeId]} revision={config.scope.documentRevision} prepare={async()=>({revision:config.scope.documentRevision,selectedIds:[selected.shapeId]})}/></div>' : '',
    detail ? '{heading && <div style={{height:500,width:700}}><OwnedCanvas document={readCanvas()} focusImageId={heading} editFocusedTitle onChange={doc=>{localStorage.detail=JSON.stringify(serializeOwnedDocument(doc));window.headings=doc.items.filter(i=>i.kind==="text").map(i=>i.text);}} /></div>}' : '',
    '{paint && <OwnedImageMask source={config.maskSource} name="测试作品" readOnly={config.readOnly} title="涂抹要修改的区域" initialInstruction={paint.instruction} fixedInstruction confirmLabel="确认局部改图一次" onSubmit={paint.submit} onClose={()=>setPaint(null)} />}</>;',
    '}',
    'createRoot(document.getElementById("root")).render(<Fixture/>);'
  ]).join("\n");
  const bundle=await fromVite("esbuild").build({stdin:{contents:entry,resolveDir:web,loader:"tsx"},bundle:true,write:false,outfile:"bundle.js",jsx:"automatic",
    define:{"process.env.NODE_ENV":JSON.stringify("production")},logLevel:"silent",platform:"browser"});
  const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_CHROME});
  const pageErrors=[];
  try{
    const page=await browser.newPage();
    page.on("pageerror",error=>pageErrors.push(error));
    page.setDefaultTimeout(8000);
    const base=adminCenter==="setup"?"http://127.0.0.1:26493":"http://127.0.0.1:26490";
    const requests=[];
    await page.route(base+"/**",async route=>{
      const req=route.request(),pathname=new URL(req.url()).pathname;
      if(pathname==="/")return route.fulfill({contentType:"text/html",body:'<meta charset="utf-8"><link rel="stylesheet" href="/bundle.css"><div id="root"></div><script src="/bundle.js"></script>'});
      if(pathname==="/bundle.js")return route.fulfill({contentType:"application/javascript",body:Buffer.from(bundle.outputFiles.find(f=>f.path.endsWith(".js")).contents)});
      if(pathname==="/bundle.css")return route.fulfill({contentType:"text/css",body:bundle.outputFiles.find(f=>f.path.endsWith(".css"))?.text??""});
      const dispatch=pathname===endpoint?handler:pathname===endpoint.replace(/sol-poster-brief$/,"sol-design-memory")?memoryHandler:pathname===endpoint.replace(/sol-poster-brief$/,"sol-case-research")?researchHandler:null;
      if(!dispatch)return route.fulfill({status:404});
      const isPost=req.method()==="POST" || req.method()==="PUT";
      if(isPost)requests.push(req.postDataJSON());
      const response=await dispatch(new Request(req.url(),{method:req.method(),headers:{...await req.allHeaders(),origin:base},body:isPost?req.postData():undefined}));
      await route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:await response.text()});
    });
    await page.goto(base);
    if(!adminCenter && !objectPanel && !briefDesk)await page.locator("summary").first().click();
    if(exercise)return await exercise(page,requests);
    if(memoryHandler){
      const note="留白让包装成为视觉中心";
      const revised="包装顶部留白，保留产品轮廓";
      await page.getByText("设计记忆",{exact:true}).click();
      await page.getByLabel("经验内容").fill(note);
      await page.getByRole("button",{name:"确认保存经验"}).click();
      await page.getByText("已确认保存。",{exact:true}).waitFor();
      await page.reload();
      await page.locator("summary").first().click();
      await page.getByText("设计记忆",{exact:true}).click();
      await page.getByRole("button",{name:"修订经验"}).click();
      assert.ok(await page.getByLabel("保存范围").isDisabled());
      await page.getByLabel("经验内容").fill(revised);
      await page.getByRole("button",{name:"确认修订"}).click();
      await page.getByText("已确认修订，后续检索使用新版。",{exact:true}).waitFor();
      await page.reload();
      await page.locator("summary").first().click();
      await page.getByText("设计记忆",{exact:true}).click();
      await page.getByText(/第 2 版/).waitFor();
      assert.equal(await page.getByText(note,{exact:false}).count(),0);
      await page.getByRole("button",{name:"引用到本次需求"}).click();
      await page.getByText("已放入本次需求，可继续编辑。",{exact:true}).waitFor();
      const quoted=await page.getByLabel("设计需求",{exact:true}).inputValue();
      assert.ok(quoted.includes(revised) && quoted.includes("第 2 版"));
      await page.getByRole("button",{name:"撤回经验"}).click();
      await page.getByText("已撤回，以前写入需求的文字保留。",{exact:true}).waitFor();
      assert.equal(await page.getByRole("button",{name:"引用到本次需求"}).count(),0);
      assert.deepEqual(requests.map(r=>r.action),["confirm","revise","withdraw"]);
      return;
    }
    if(detail){
      const place=()=>page.getByRole("button",{name:"将已归档模块排成可编辑详情页"}).click();
      const briefs=await handler(new Request(base+endpoint,{headers:{"X-Novart-User":userId}}));
      const {id:briefId,deliveries}= (await briefs.json()).find(row=>row.design && row.deliveries);
      const download=page.getByRole("button",{name:"导出这份详情页 PNG",exact:true});
      assert.equal(await download.count(),0);
      await page.getByRole("button",{name:"修改这张图",exact:true}).first().click();
      assert.equal(await page.evaluate(()=>window.editTarget),deliveries[0]);
      await page.reload();await page.locator("summary").first().click();
      await place();
      await page.waitForFunction(()=>window.headings?.length===2);
      assert.deepEqual(await page.evaluate(()=>window.headings),["第一项","第二项"]);
      await page.reload();await page.locator("summary").first().click();
      assert.equal(await page.getByRole("button",{name:"将已归档模块排成可编辑详情页"}).count(),0);
      await page.getByRole("button",{name:"编辑第 2 屏标题"}).click();
      const heading=page.getByLabel("编辑画布文字");
      assert.equal(await heading.inputValue(),"第二项");
      await heading.fill("通勤收纳");
      await heading.press("Tab");
      await page.waitForFunction(()=>window.headings?.[1]==="通勤收纳");
      assert.deepEqual(await page.evaluate(()=>window.headings),["第一项","通勤收纳"]);
      await page.reload();await page.locator("summary").first().click();
      await page.getByRole("button",{name:"编辑第 2 屏标题"}).click();
      assert.equal(await page.getByLabel("编辑画布文字").inputValue(),"通勤收纳");
      await download.click();
      assert.equal(await page.evaluate(()=>window.downloadedBriefId),briefId);
      assert.deepEqual(requests.map(r=>r.action),["prepare-canvas"]);
      const instruction="只改横版，把标题颜色调暖";
      await page.getByRole("textbox",{name:"设计需求",exact:true}).fill(instruction);
      await page.getByRole("button",{name:"准备修改这张图",exact:true}).click();
      await page.waitForFunction(id=>window.editTarget===id,deliveries[1]);
      assert.equal(await page.getByLabel("设计需求",{exact:true}).inputValue(),instruction);
      assert.equal(await page.getByLabel("这次要 Sol 做什么").inputValue(),"prepare-edit");
      assert.equal(requests.length,1);
      return;
    }
    await page.getByRole("button",{name:"确认对所选作品改图一次"}).click();
    await page.waitForFunction(()=>!!window.accepted);
    const accepted=await page.evaluate(()=>window.accepted);
    assert.equal(requests.length,1);
    assert.deepEqual(requests[0].target,scope.target);
    await page.reload();await page.locator("summary").first().click();
    await page.getByRole("button",{name:"打开改稿任务"}).click();
    assert.equal(await page.evaluate(()=>window.opened),accepted);
    assert.equal(requests.length,1);
    return accepted;
  }finally{
    await browser.close();
    assert.deepEqual(pageErrors.map(error=>error.message),[],"The Sol panel raised a browser error");
  }
};
