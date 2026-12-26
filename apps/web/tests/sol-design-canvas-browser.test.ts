import { randomUUID } from "node:crypto";
import { it, expect } from "vitest";
import type { Page } from "playwright";
import { SolPosterReceipt } from "@brandai/contracts";
import sharp from "sharp";
import { locateArchivedWork } from "../src/components/owned-canvas/sol-poster-work";

const project="project-a",ws="brand-a",owner="designer";
const endpoint="/api/workspaces/"+ws+"/projects/"+project+"/sol-poster-brief";
const target={shapeId:"shape:product",assetSha256:"a".repeat(64)};
const scope={target,documentRevision:2,contextRevision:1};
const now="2026-12-02T00:00:00.000Z";
const first="spb_"+"1".repeat(64),old="spb_"+"2".repeat(64), archived="sgr_"+"3".repeat(32);
const choices={appearance:"斜向透视和大片留白",scene:"柔和侧光下的窗台",detail:"以轮廓线标注真实尺寸"};
const allowance={text:{limit:8,used:2,state:"available"},generate:{limit:3,used:0,state:"available"},edit:{limit:1,used:0,state:"available"},vision:{limit:1,used:0,state:"available"}};
it("locates the exact archived asset on the real editor's canvas, including pre-version canvas records",()=>{
  const image={assetId:"asset-2",versionId:"v2",assetSha256:"b".repeat(64),width:1024,height:1024,mimeType:"image/png" as const,url:"/raw"};
  const task={requestId:archived,results:[{...image,assetId:"product",versionId:"v1"},image]};
  const product={id:"shape:product",kind:"image" as const,assetId:"product",assetSha256:image.assetSha256,versionId:"v1"};
  const wrongVersion={...product,assetId:image.assetId,versionId:"old-v2"};
  const legacy={...wrongVersion,id:"shape:second",versionId:undefined};
  expect(()=>locateArchivedWork(task,{requestId:archived},[product,legacy])).toThrow("多个归档版本");
  expect(()=>locateArchivedWork(task,{requestId:archived,versionId:"v2"},[product,wrongVersion])).toThrow("放入画布");
  expect(()=>locateArchivedWork(task,{requestId:"foreign",versionId:"v2"},[legacy])).toThrow("请求已变化");
  expect(locateArchivedWork(task,{requestId:archived,versionId:"v2"},[product,wrongVersion,legacy])).toEqual({shapeId:legacy.id,asset:image});
});
function receipt(fields:Partial<SolPosterReceipt>={}):SolPosterReceipt{
  return {id:first,mutationId:randomUUID(),product:"试验商品",brand:"试验品牌",createdAt:now,
    status:"SUCCEEDED",goalStatus:"delivered",target,documentRevision:2,contextRevision:1,error:null,
    result:{choices,approvedCopy:"",visualRequirements:"",rules:[]},conversation:{message:"给我一张主图",audience:"",question:null,resumed:false,reusedDirection:false},...fields};
}
const submittedId="spb_"+"f".repeat(64);
async function waitForSubmittedMessage(page:Page,message:string){
  // While the POST is pending, the composer itself also matches getByText.
  await page.locator('article[data-brief-id="'+submittedId+'"]').getByText(message,{exact:true}).waitFor();
}
async function panel(initial:SolPosterReceipt[],exercise:(page:Page,requests:any[],view:{rows:SolPosterReceipt[];budget:string|null;appearance:boolean;pilot:boolean;reads:number})=>Promise<void>,
  options:{briefDesk?:boolean;generations?:object[];styleOptions?:{assetId:string;name:string}[];readOnly?:boolean;onStop?:(briefId:string)=>Promise<SolPosterReceipt>;
    inputAudit?:(mode:string)=>Response;memoryHandler?:(req:Request)=>Promise<Response>;selectionAssetId?:string;maskSource?:{url:string;width:number;height:number}}={}) {
  const view={rows:initial,budget:JSON.stringify(allowance) as string|null,appearance:true,pilot:true,reads:0};
  const handler=async(req:Request)=>{
    const headers=new Headers({"X-Sol-Pilot":view.pilot?"1":"0","X-Sol-Agent":view.pilot?"1":"0","X-Sol-Conversation":"1","X-Sol-Appearance":view.pilot && view.appearance?"1":"0"});
    if(options.maskSource)headers.set("X-Sol-Masked-Edit","1");
    if(view.budget!==null) headers.set("X-Sol-Pilot-Budget",view.budget);
    if(req.method==="GET"){view.reads++;return Response.json(view.rows,{headers});}
    const body=await req.json();
    if(body.action==="audit-generation-inputs" && options.inputAudit)return options.inputAudit(body.mode);
    if(body.action==="stop-session" && options.onStop){
      const updated=await options.onStop(body.briefId);
      view.rows=view.rows.map(row=>row.id===updated.id?updated:row);
      return Response.json(updated,{headers});
    }
    if(body.action==="confirm-appearance" || (body.action==="confirm-edit" && options.maskSource && req.headers.get("X-Sol-Masked-Edit")==="1")){
      if(body.action==="confirm-edit")view.rows=view.rows.map(row=>row.id===body.briefId?{...row,editRequestId:archived}:row);
      return Response.json({requestId:archived,mutationId:randomUUID(),projectId:project,generationId:"gen",status:"PENDING",progress:null,
        expiresAt:now,archiveExpiresAt:null,archiveProcessingExpiresAt:null,displayText:"等待出图",resultState:"PENDING",results:[],error:null,archiveError:null,canRetryArchive:false},{headers});
    }
    if(body.action)return Response.json({error:"本场景没有授权这项操作"},{status:422});
    const submitted=receipt({id:submittedId,mutationId:body.mutationId,target:body.target,
      conversation:{...initial[0]!.conversation!,message:body.conversation.message,question:null}});
    view.rows=[submitted,...view.rows];return Response.json(submitted,{headers});
  };
  const initialScope=options.selectionAssetId ? {...scope,target:{...scope.target,assetId:options.selectionAssetId}} : scope;
  return require("./sol-panel-browser.cjs")({workspaceId:ws,projectId:project,userId:owner,scope:initialScope,endpoint,handler,...options,
    editTargets:{[archived]:{requestId:archived,shapeId:"shape:second",assetId:"asset-second",assetSha256:"b".repeat(64),versionId:"version-second"}},
    exercise:(page:Page,requests:any[])=>exercise(page,requests,view)});
}
const withBrowser=it.skipIf(!process.env.TEST_CHROME);

withBrowser("opens and saves just the selected detail heading from its delivery record", async () => {
  const outputs = [1,2].map(n => ({
    assetId:"module"+n, assetSha256:String(n).repeat(64), versionId:"v"+n,
    url:"/api/workspaces/"+ws+"/assets/module"+n+"/raw", height:256, width:256, mimeType:"image/png",
  }));
  const titles=["主视觉","使用场景"];
  const row=receipt({ result:null, design:{items:titles.map(title=>({title,direction:title,ratio:"1:1" as const}))},
    deliveries:[archived,"sgr_"+"4".repeat(32)], planningRecord:{skill:"product-detail/v1",planner:"dsh",parentId:null,lastSequence:1,toolReads:[]} });
  const headers={"X-Sol-Pilot":"1","X-Sol-Agent":"1","X-Sol-Conversation":"1","X-Sol-Detail-Layout":"1","X-Sol-Pilot-Budget":JSON.stringify(allowance)};
  await require("./sol-panel-browser.cjs")({workspaceId:ws,projectId:project,userId:owner,scope,endpoint,detail:true,
    handler:async(req:Request)=>req.method==="GET"?Response.json([row],{headers}):Response.json({kind:"detail",modules:outputs.map((image,i)=>({title:titles[i],image}))}),
    exercise:async(page:Page,requests:unknown[])=>{
      const place=page.getByRole("button",{name:"将已归档模块排成可编辑详情页"});
      await place.click();
      await page.waitForFunction(()=>(window as any).headings?.length===2);
      await page.reload();await page.locator("summary").first().click();
      await page.getByRole("button",{name:"编辑第 2 屏标题"}).click();
      const heading=page.getByLabel("编辑画布文字");expect(await heading.inputValue()).toBe("使用场景");
      await heading.fill("出门通勤");await heading.press("Tab");
      await page.waitForFunction(()=> (window as any).headings?.[1]==="出门通勤");
      expect(await page.evaluate(()=>(window as any).headings)).toEqual(["主视觉","出门通勤"]);
      await page.reload();await page.locator("summary").first().click();
      await page.getByRole("button",{name:"编辑第 2 屏标题"}).click();
      expect(await heading.inputValue()).toBe("出门通勤");
      expect(await place.count()).toBe(0);
      expect(requests).toHaveLength(1);
    }});
},30_000);

withBrowser("shows exact Sol draft pixels and stops a conflicting size before confirmation, including on reopen",async()=>{
  const design={items:[
    {title:"方稿",direction:"近景居中",ratio:"1:1" as const},
    {title:"横幅",direction:"远观展台",ratio:"16:9" as const},
  ]};
  const brief=receipt({result:null,design});
  await panel([brief],async(page,requests,view)=>{
    const confirm=page.getByRole("button",{name:"确认生成这 2 张图"});
    await confirm.waitFor();
    expect(await confirm.isEnabled()).toBe(true);
    expect(await page.getByText("预计归档 1024 × 1024 像素 · 1K",{exact:true}).count()).toBe(1);
    expect(await page.getByText("预计归档 1280 × 720 像素 · 1K",{exact:true}).count()).toBe(1);
    view.rows=[{...brief,design:{...design,rationale:"方稿 2048 × 2048，横稿 2560 × 1440"}}];
    await page.reload();await page.locator("summary").first().click();
    await confirm.waitFor();
    expect(await confirm.isDisabled()).toBe(true);
    expect(await page.getByText(/方案.*尺寸.*不一致/).count()).toBe(1);
    expect(requests).toEqual([]);
  });
});

withBrowser("reads each planned input and its archived receipt without dispatching a generation",async()=>{
  const brief=receipt(), hash="b".repeat(64), instruction="标题留白，风扇保留底座";
  await panel([brief],async(page,requests,view)=>{
    await page.getByText("预览逐稿生成输入（不调用模型）",{exact:true}).click();
    await page.getByText("待确认生成输入全文",{exact:true}).click();
    expect(await page.getByText(instruction,{exact:true}).isVisible()).toBe(true);
    expect(await page.getByText("预计归档 1280 × 720 像素 · 1K",{exact:true}).isVisible()).toBe(true);
    view.rows=[{...brief,imageRequestId:archived}];
    view.pilot=false;
    await page.reload();
    await page.locator("summary").first().click();
    await page.getByText("核对归档稿生成输入",{exact:true}).click();
    await page.getByText("当前权限仅能核对历史请求、摘要和归档。",{exact:true}).waitFor();
    expect(await page.getByText(instruction,{exact:true}).count()).toBe(0);
    expect(await page.getByText("生成请求 · "+archived,{exact:true}).isVisible()).toBe(true);
    expect(await page.getByText(/实际归档 1279 × 720 像素/).isVisible()).toBe(true);
    expect(await page.getByText("受理档位 2K · 16:9",{exact:true}).isVisible()).toBe(true);
    expect(requests).toEqual(["planned","accepted"].map(mode=>({
      action:"audit-generation-inputs",mode,briefId:first,...scope,
    })));
  },{inputAudit:mode=>Response.json(mode==="planned"
    ? {drafts:[{title:"场景",prompt:instruction,promptSha256:hash,consulted:[],techniques:[],optionalGrounding:"no-research",
      requestedSize:{width:1280,height:720},size:{resolutionTier:"1K",ratioKey:"16:9"}}]}
    : {accepted:[{requestId:archived,audit:null,acceptedPrompt:null,acceptedPromptSha256:hash,size:{resolutionTier:"2K",ratioKey:"16:9"},
      archives:[{versionId:"v1",width:1279,height:720}]}]})});
});

withBrowser.each([false,true])("paints and submits one frozen Sol mask after a separate confirmation (soft=%s)",async soft=>{
  const image=await sharp({create:{width:100,height:100,channels:3,background:"navy"}}).png().toBuffer();
  const maskSource={url:"data:image/png;base64,"+image.toString("base64"),width:100,height:100};
  const suggestion="把墙面改暖，保留桌面。";
  const edit=receipt({result:null,review:{recommendation:suggestion,editInstruction:suggestion,versionId:null,checkedHash:null,evidence:[],
    ...(soft && {maskEdge:"soft" as const})}});
  await panel([edit],async(page,requests)=>{
    const start=page.getByRole("button",{name:"手动标记修改区域",exact:true});
    const dialog=page.getByRole("dialog",{name:"涂抹要修改的区域"});
    await start.click();
    await dialog.getByRole("button",{name:"关闭蒙版工具"}).click();
    expect(requests).toHaveLength(0);
    await start.click();
    const confirm=dialog.getByRole("button",{name:"确认局部改图一次"});
    const paint=dialog.getByTestId("owned-inpaint-mask");
    expect(await confirm.isDisabled()).toBe(true);
    const wholeImage=page.getByRole("button",{name:"确认对所选作品改图一次",exact:true});
    if(soft){
      expect(await wholeImage.count()).toBe(0);
      expect(await page.getByText("只在选区内部柔化边缘，保留区保持原样。").count()).toBe(1);
    }else expect(await wholeImage.isDisabled()).toBe(true);
    expect(await dialog.getByLabel("蒙版修改说明").inputValue()).toBe(suggestion);
    expect(await dialog.getByLabel("蒙版修改说明").getAttribute("readonly")).not.toBeNull();
    await dialog.locator("img").evaluate(img=>(img as HTMLImageElement).decode());
    await paint.click({position:{x:30,y:30}});
    await confirm.click();
    await dialog.waitFor({state:"hidden"});
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({action:"confirm-edit",briefId:edit.id,target:edit.target,
      documentRevision:scope.documentRevision,contextRevision:scope.contextRevision});
    const png=sharp(Buffer.from(requests[0].mask.split(",")[1],"base64"));
    const {data,info}=await png.removeAlpha().greyscale().raw().toBuffer({resolveWithObject:true});
    expect(info).toMatchObject({width:100,height:100});
    expect(data[99*100+99]).toBe(0);
    expect(data.includes(255)).toBe(true);
    await page.reload();
    await page.locator("summary").first().click();
    await page.getByRole("button",{name:"打开改稿任务",exact:true}).waitFor();
    expect(requests).toHaveLength(1);
  },{maskSource});
},30_000);

withBrowser("clears a new reference choice without clearing the named follow-up or its session",async()=>{
  const candidate={kind:"campaign" as const,id:"case-a",version:"1".repeat(64),
    title:"旧活动 A",date:"2025-01-01",url:"/case-a",thumbnail:null,style:[]};
  const initial=receipt({references:{search:{kind:"campaign",query:"活动案例",year:null},
    candidates:[candidate],selected:null,stale:false,currentOnly:false}});
  await panel([initial],async(page,requests)=>{
    const need=page.getByRole("textbox",{name:"设计需求",exact:true});
    const draft="请参考历史项目《新品活动 B》，给我构图建议。";
    const reference=page.getByRole("group",{name:"参考来源",exact:true});
    const clear=reference.getByRole("button",{name:"清除本次参考选择",exact:true});
    await reference.waitFor();
    expect(await clear.count()).toBe(0);
    await need.fill(draft);
    for(const choice of [reference.getByRole("radio",{name:/旧活动 A/}),reference.getByRole("radio",{name:"仅用当前项目资料",exact:true})]){
      await choice.check();
      await clear.click();
      await clear.waitFor({state:"detached"});
      expect(await choice.isChecked()).toBe(false);
      expect(await need.inputValue()).toBe(draft);
    }
    await page.getByRole("status").filter({hasText:"可在设计需求里点名案例，继续当前会话。"}).waitFor();
    expect(requests).toHaveLength(0);
    expect(await page.getByLabel("从新需求开始").isChecked()).toBe(false);
    await page.getByRole("button",{name:"发送给 Sol",exact:true}).click();
    await waitForSubmittedMessage(page,draft);
    expect(requests).toHaveLength(1);
    expect(requests[0].conversation).toMatchObject({parentId:initial.id,message:draft});
    expect(requests[0].conversation).not.toHaveProperty("reference");
  });
},30_000);

withBrowser("guides explicit stop requests to confirmation without submitting a new planning turn",async()=>{
  const queued=receipt({imageSet:{appearance:archived,scene:"sgr_"+"a".repeat(32),detail:"sgr_"+"b".repeat(32)}});
  await panel([queued],async(page,requests)=>{
    const need=page.getByLabel("设计需求",{exact:true});
    const guide=page.getByRole("button",{name:"选择要取消的任务",exact:true});
    const confirm=page.getByRole("button",{name:"终止这项设计任务",exact:true});
    await page.getByRole("button",{name:"取消排队",exact:true}).waitFor();
    const guidance=page.getByText(/请在当前会话旁点「终止这项设计任务」/);
    for(const prompt of ["终止这项设计任务","请先停止这项设计任务。","取消这一轮","取消本次改稿"]){
      await need.fill(prompt);
      // A recognized command must never display the paid planning action.
      expect(await page.getByRole("button",{name:"发送给 Sol",exact:true}).count()).toBe(0);
      await guide.click();
      await guidance.waitFor();
      expect(requests).toHaveLength(0);
    }
    for(const prompt of ["取消海报背景上的阴影","做一张海报，标题用「终止这项设计任务」"]){
      await need.fill(prompt);
      expect(await guide.count()).toBe(0);
      expect(await page.getByRole("button",{name:"发送给 Sol",exact:true}).isEnabled()).toBe(true);
      expect(requests).toHaveLength(0);
    }
    await need.fill("终止这项设计任务");
    await guide.click();
    await confirm.click();
    await page.getByText("设计任务已终止；历史作品仍可查看。",{exact:true}).waitFor();
    expect(requests).toEqual([{action:"stop-session",briefId:queued.id}]);
  },{generations:[{requestId:archived,status:"PENDING",resultState:"PENDING",results:[]}],
    onStop:async briefId=>{
      expect(briefId).toBe(queued.id);
      return {...queued,sessionStopped:true,withdrawnAt:now};
    }});
},30_000);

withBrowser("keeps the latest owned session stoppable after the model binding closes or the project reopens",async()=>{
  const running=receipt({status:"RUNNING",goalStatus:undefined,result:null});
  const earlier=receipt({id:old,conversation:{...running.conversation!,message:"前一个会话"}});
  const updated={...running,status:"FAILED" as const,sessionStopped:true,withdrawnAt:now};
  let finishStop!:()=>void;
  const stopping=new Promise<void>(resolve=>{finishStop=resolve;});
  await panel([running,earlier],async(page,requests,view)=>{
    const button=(name:string)=>page.getByRole("button",{name,exact:true});
    const stop=button("终止这项设计任务");
    const closed=page.getByText("文字规划尚未启用，可以查看已有方案。",{exact:true});
    await stop.waitFor();
    expect(await stop.count()).toBe(1);
    view.pilot=false;
    view.budget=null;
    await button("刷新记录").click();
    await closed.waitFor();
    expect(await stop.count()).toBe(1);
    expect(await stop.isEnabled()).toBe(true);
    await page.getByLabel("设计需求",{exact:true}).fill("另做一张新品海报");
    expect(await button("生成海报简报").isDisabled()).toBe(true);
    await page.getByLabel("设计需求",{exact:true}).fill("取消任务");
    await button("选择要取消的任务").click();
    await page.getByText(/请在当前会话旁点「终止这项设计任务」/).waitFor();
    expect(requests).toHaveLength(0);

    view.rows=[{...running,memoryStale:true},earlier];
    await page.reload();
    await page.locator("summary").first().click();
    await closed.waitFor();
    await page.getByText(/本轮可用的设计经验或对应品牌规范已更新/).waitFor();
    expect(await stop.count()).toBe(1);
    await stop.dblclick();
    expect(await stop.isDisabled()).toBe(true);
    finishStop();
    await page.getByText("设计任务已终止；历史作品仍可查看。",{exact:true}).waitFor();
    expect(requests).toEqual([{action:"stop-session",briefId:running.id}]);
    expect(await stop.count()).toBe(0);

    await page.reload();
    await page.locator("summary").first().click();
    await closed.waitFor();
    expect(await stop.count()).toBe(0);
    expect(await page.getByText("前一个会话",{exact:true}).count()).toBe(1);
    expect(requests).toHaveLength(1);
  },{onStop:async briefId=>{
    expect(briefId).toBe(running.id);
    await stopping;
    return updated;
  }});
},30_000);

withBrowser("does not offer session termination in a read-only project or in a brief without a session",async()=>{
  const stop="终止这项设计任务";
  await panel([receipt()],async(page,requests)=>{
    await page.getByText(choices.appearance,{exact:false}).waitFor();
    expect(await page.getByRole("button",{name:stop,exact:true}).count()).toBe(0);
    expect(requests).toHaveLength(0);
  },{readOnly:true});
  await panel([receipt({conversation:undefined})],async(page,requests)=>{
    await page.getByText(choices.appearance,{exact:false}).waitFor();
    expect(await page.getByRole("button",{name:stop,exact:true}).count()).toBe(0);
    expect(requests).toHaveLength(0);
  });
},30_000);

withBrowser("shows the effective media permissions without blocking text or native layer changes",async()=>{
  const review=receipt({result:null,review:{versionId:null,checkedHash:null,evidence:[],recommendation:"可调整图层",editInstruction:"调整背景",
    layerChange:{kind:"opacity",value:0.5}}});
  await panel([review],async(page,requests,view)=>{
    const inspect=page.getByLabel("缺少视觉报告时，允许模型检查本次选中的图片一次");
    const edit=page.getByRole("button",{name:"确认对所选作品改图一次"});
    const native=page.getByRole("button",{name:"确认设置不透明度 50%"});
    const refresh=page.getByRole("button",{name:"刷新记录"});
    const closed={limit:0,used:0,state:"unconfigured"};
    await inspect.check();
    view.appearance=false;
    view.budget=JSON.stringify({...allowance,generate:closed,edit:closed,vision:closed});
    await refresh.click();
    await page.getByText("查看试点额度",{exact:true}).click();
    await page.getByText("未配置",{exact:true}).first().waitFor();
    expect(await inspect.isChecked()).toBe(true);
    expect(await page.getByRole("button",{name:"发送给 Sol"}).isDisabled()).toBe(true);
    await inspect.uncheck();
    expect(await inspect.isDisabled()).toBe(true);
    expect(await edit.count()).toBe(0);
    expect(await native.isEnabled()).toBe(true);
    await page.getByLabel("设计需求",{exact:true}).fill("只给建议");
    expect(await page.getByRole("button",{name:"发送给 Sol"}).isEnabled()).toBe(true);
    await page.getByLabel("设计需求",{exact:true}).fill("");
    view.budget=JSON.stringify({...allowance,generate:closed,vision:{limit:1,used:1,state:"exhausted"}});
    await refresh.click();
    await edit.waitFor();
    expect(await edit.isEnabled()).toBe(true);
    expect(await inspect.isDisabled()).toBe(true);
    view.budget=JSON.stringify({...allowance,text:{limit:8,used:8,state:"exhausted"},edit:{limit:1,used:0,state:"requires_text"}});
    await refresh.click();
    await page.getByText("需可用文字额度",{exact:true}).waitFor();
    expect(await native.isEnabled()).toBe(true);
    expect(await edit.count()).toBe(0);
    expect(await page.getByRole("button",{name:"发送给 Sol"}).isDisabled()).toBe(true);
    // An older Web reports numbers but supplies no per-route proof for editing or vision.
    view.budget=JSON.stringify(Object.fromEntries(Object.entries(allowance).map(([key,{limit,used}])=>[key,{limit,used}])));
    await refresh.click();
    await page.getByText("已占用 2 / 8 · 可用状态未知",{exact:true}).waitFor();
    expect(await inspect.isDisabled()).toBe(true);
    expect(await edit.count()).toBe(0);
    expect(await page.getByRole("button",{name:"发送给 Sol"}).isEnabled()).toBe(true);
    expect(requests).toHaveLength(0);
  });
},30_000);

withBrowser("shows unavailable whole-image editing before all preparation paths and rechecks it after saving",async()=>{
  const initial=receipt({imageSet:{appearance:"sgr_"+"a".repeat(32),scene:archived,detail:"sgr_"+"b".repeat(32)}});
  type PrepareGate = Window & {beforeSolPrepare?:()=>Promise<void>; releaseSolPrepare?:()=>void; opened?:string};
  await panel([initial],async(page,requests,view)=>{
    const need=page.getByLabel("设计需求",{exact:true});
    const mode=page.getByLabel("这次要 Sol 做什么");
    const option=mode.locator('option[value="prepare-edit"]');
    const refresh=page.getByRole("button",{name:"刷新记录",exact:true});
    const card=page.locator('[data-brief-id="'+first+'"]');
    const scene=card.locator("li").filter({hasText:"场景图 · 已归档"});
    const edit=scene.getByRole("button",{name:"修改这张图",exact:true});
    const send=page.getByRole("button",{name:"发送给 Sol",exact:true});
    const brief="只改第二张，把背景调暖";
    await edit.waitFor();
    view.budget=JSON.stringify({...allowance,edit:{limit:0,used:0,state:"unconfigured"}});
    await refresh.click();
    await scene.getByText("改图暂不可用 · 未配置",{exact:true}).waitFor();
    expect(await edit.count()).toBe(0);
    expect(await option.evaluate(element=>(element as HTMLOptionElement).disabled)).toBe(true);
    await scene.getByRole("button",{name:"查看任务",exact:true}).click();
    expect(await page.evaluate(()=>(window as PrepareGate).opened)).toBe(archived);
    await need.fill(brief);
    expect(await page.getByRole("button",{name:"准备修改这张图",exact:true}).isDisabled()).toBe(true);
    expect(requests).toHaveLength(0);

    // Older servers may expose text access without declaring edit availability.
    view.budget=null;
    await refresh.click();
    await edit.waitFor();
    expect(await option.evaluate(element=>(element as HTMLOptionElement).disabled)).toBe(false);
    view.budget=JSON.stringify(allowance);
    await refresh.click();
    await edit.click();
    await page.getByText(/本次改稿对象 · 场景图 · 归档版本 version-second/).waitFor();
    expect(await mode.inputValue()).toBe("prepare-edit");
    await page.evaluate(()=>{
      const controls=window as PrepareGate;
      controls.beforeSolPrepare=()=>new Promise<void>(resolve=>{controls.releaseSolPrepare=resolve;});
    });
    await send.click();
    await page.waitForFunction(()=>!!(window as PrepareGate).releaseSolPrepare);
    view.budget=JSON.stringify({...allowance,edit:{limit:1,used:1,state:"exhausted"}});
    await refresh.click();
    await scene.getByText("改图暂不可用 · 已用完",{exact:true}).waitFor();
    await page.evaluate(()=>{
      const controls=window as PrepareGate;
      controls.beforeSolPrepare=undefined;
      controls.releaseSolPrepare?.();
    });
    await page.getByRole("alert").filter({hasText:"整图改图暂不可用 · 已用完"}).waitFor();
    expect(requests).toHaveLength(0);
    expect(await need.inputValue()).toBe(brief);
    await mode.selectOption("review");
    await send.click();
    await waitForSubmittedMessage(page,brief);
    expect(requests).toHaveLength(1);
    expect(requests[0].conversation).toMatchObject({access:"review",message:brief});
  },{generations:[{requestId:archived,status:"SUCCEEDED",results:[{assetId:"asset-second",assetSha256:"b".repeat(64),versionId:"version-second"}]}]});
},30_000);

withBrowser("submits native layout on text-only quota and preserves the request when viewing history",async()=>{
  await panel([receipt()],async(page,requests,view)=>{
    view.budget=JSON.stringify({...allowance,edit:{limit:0,used:0,remaining:0,state:"exhausted"},
      vision:{limit:0,used:0,remaining:0,state:"exhausted"}});
    await page.getByRole("button",{name:"刷新记录",exact:true}).click();
    const mode=page.getByLabel("这次要 Sol 做什么");
    await mode.selectOption("canvas");
    const need=page.getByLabel("设计需求",{exact:true});
    const message="把当前模块标题右对齐，配图宽度调到画框的四成";
    await need.fill(message);
    await page.getByRole("button",{name:"收起需求，查看工作记录"}).click();
    expect(await need.isVisible()).toBe(false);
    await page.getByRole("button",{name:"展开需求，继续设计"}).click();
    expect(await need.inputValue()).toBe(message);
    await page.getByRole("button",{name:"发送给 Sol",exact:true}).click();
    await expect.poll(()=>requests.length).toBe(1);
    expect(requests[0].conversation).toMatchObject({access:"prepare-edit",nativeCanvasOnly:true,message});
    expect(requests[0].conversation.inspectImage).toBeUndefined();
    expect(requests[0].action).toBeUndefined();
  });
},30_000);

withBrowser("retains only an explicit project-scoped composition pointer and removes recalled memory on reopen",async()=>{
  const memory={id:"9".repeat(64),version:2,source:"成员在本项目确认",scope:"项目经验" as const,category:"构图" as const,confirmedAt:now};
  const initial=receipt({memoryEvidence:[memory]});
  await panel([initial],async(page,requests,view)=>{
    await page.getByText("本轮查到的设计经验",{exact:true}).click();
    await page.getByText(/成员在本项目确认 · 第 2 版/).waitFor();
    const remember=page.getByRole("button",{name:"记住这组构图",exact:true});
    await remember.click();
    const saved=await page.evaluate(()=>Object.entries(sessionStorage).filter(([key])=>key.startsWith("sol-composition/")));
    expect(saved).toEqual([["sol-composition/v2/"+JSON.stringify([owner,ws,project]),first]]);
    expect(await page.getByLabel("沿用本项目已记住的构图").isChecked()).toBe(false);
    await page.getByLabel("沿用本项目已记住的构图").check();
    await page.getByLabel("设计需求",{exact:true}).fill("按我选中的构图再拟文案");
    await page.getByRole("button",{name:"发送给 Sol"}).click();
    await waitForSubmittedMessage(page,"按我选中的构图再拟文案");
    expect(requests[0].conversation.direction).toEqual(choices);
    view.rows=[{...initial,memoryStale:true}];
    await page.reload();await page.locator("summary").first().click();
    await page.getByText("本轮可用的设计经验或对应品牌规范已更新。请重新查找后继续。").waitFor();
    expect(await page.getByText("本轮查到的设计经验",{exact:true}).count()).toBe(0);
    expect(await page.getByText(choices.appearance,{exact:false}).count()).toBe(0);
    expect(await page.getByRole("checkbox",{name:/沿用.*构图/}).count()).toBe(0);
    expect(requests).toHaveLength(1);
  });
},30_000);

withBrowser("resolves same-label memory sources by scoped ID and version, including changed and withdrawn sources",async()=>{
  const base={version:1,scope:"个人偏好" as const,category:"构图" as const,source:"你在当前品牌确认的个人偏好",confirmedAt:now};
  const left={...base,id:"a".repeat(64)},right={...base,id:"b".repeat(64)};
  const firstSource={...left,note:"封面使用窄边框",mine:true,previousId:null};
  const secondSource={...right,note:"副图使用细分隔线",mine:true,previousId:null};
  const revised={...secondSource,id:"c".repeat(64),previousId:right.id,version:2,note:"修订版内容"};
  let reads=0,response=()=>Response.json([secondSource,firstSource]);
  await panel([receipt({memoryEvidence:[left,right]})],async(page,requests)=>{
    const history=page.locator("article").filter({hasText:"本轮查到的设计经验"});
    await history.getByText("本轮查到的设计经验",{exact:true}).click();
    const button=(index:number,close=false)=>history.getByRole("button",{name:(close?"收起":"查看")+"第 "+index+" 条经验原文",exact:true});
    expect(reads).toBe(0);
    await button(1).click();
    await history.getByText(firstSource.note,{exact:true}).waitFor();
    await button(2).click();
    await history.getByText(secondSource.note,{exact:true}).waitFor();
    expect(await history.getByText(firstSource.note,{exact:true}).count()).toBe(0);
    await button(2,true).click();
    response=()=>Response.json([firstSource,revised]);
    await button(2).click();
    await history.getByText("这条经验已有其他版本，本轮查到的版本已无法查看。").waitFor();
    expect(await history.getByText(revised.note,{exact:true}).count()).toBe(0);
    await button(2,true).click();
    response=()=>Response.json([]);
    await button(2).click();
    await history.getByText("这版经验已撤回或在当前项目不可见。").waitFor();
    await button(2,true).click();
    response=()=>new Response(null,{status:403});
    await button(1).click();
    await history.getByText("当前账号无权查看这条经验。").waitFor();
    expect(await history.getByText(firstSource.note,{exact:true}).count()).toBe(0);
    expect(reads).toBe(5);
    expect(requests).toHaveLength(0);
  },{readOnly:true,memoryHandler:async req=>{
    expect(req.method).toBe("GET");
    expect(new URL(req.url).pathname).toBe("/api/workspaces/brand-a/projects/project-a/sol-design-memory");
    expect(req.headers.get("X-Novart-User")).toBe(owner);
    reads++;return response();
  }});
},30_000);

withBrowser("clears an open memory source when the designer withdraws it in the same Studio",async()=>{
  const entry={id:"a".repeat(64),version:1,source:"你在本项目确认",scope:"项目经验" as const,category:"构图" as const,confirmedAt:now};
  const source={...entry,note:"图块沿中心线排列",mine:true,previousId:null};
  let withdrawn=false;
  await panel([receipt({memoryEvidence:[entry]})],async(page,requests)=>{
    const article=page.locator("article").filter({hasText:"本轮查到的设计经验"});
    await article.getByText("本轮查到的设计经验",{exact:true}).click();
    await article.getByRole("button",{name:"查看第 1 条经验原文"}).click();
    await article.getByText(source.note,{exact:true}).waitFor();
    await page.getByText("设计记忆",{exact:true}).click();
    await page.getByRole("button",{name:"撤回经验",exact:true}).click();
    await page.getByText("已撤回，以前写入需求的文字保留。",{exact:true}).waitFor();
    expect(await article.getByText(source.note,{exact:true}).count()).toBe(0);
    expect(requests).toEqual([{action:"withdraw",id:entry.id}]);
  },{memoryHandler:async req=>{
    if(req.method==="POST")withdrawn=true;
    return Response.json(withdrawn?[]:[source]);
  }});
},30_000);

withBrowser("confirms an experience for the selected product and reopens it without inserting it into the composer",async()=>{
  const assetId="product-a";
  const entry={id:"a".repeat(64),version:1,source:"你为这张商品图确认",scope:"商品经验" as const,category:"构图" as const,confirmedAt:now};
  const source={...entry,note:choices.appearance,mine:true,previousId:null};
  let saved=false;
  await panel([receipt()],async(page,requests,view)=>{
    await page.getByText("设计记忆",{exact:true}).click();
    await page.getByRole("button",{name:"从本轮建议起草"}).click();
    expect(await page.getByLabel("保存范围").inputValue()).toBe("product");
    await page.getByRole("button",{name:"确认保存经验"}).click();
    await page.getByText("已确认保存。",{exact:true}).waitFor();
    expect(requests).toMatchObject([{action:"confirm",scope:"product",note:source.note}]);
    view.rows=[receipt({memoryEvidence:[entry],memoryProduct:{assetId,assetSha256:target.assetSha256}})];
    await page.reload();
    await page.locator("summary").first().click();
    await page.getByText("设计记忆",{exact:true}).click();
    await page.getByText(entry.source,{exact:false}).first().waitFor();
    expect(await page.getByRole("button",{name:"引用到本次需求"}).count()).toBe(0);
    await page.getByText("本轮查到的设计经验",{exact:true}).click();
    await page.getByRole("button",{name:"查看第 1 条经验原文"}).click();
    await page.locator("article").getByRole("status").filter({hasText:source.note}).waitFor();
    expect(await page.getByLabel("设计需求",{exact:true}).inputValue()).toBe("");
    expect(requests).toHaveLength(1);
  },{selectionAssetId:assetId,memoryHandler:async req=>{
    const params=new URL(req.url).searchParams;
    expect(params.get("assetId")).toBe(assetId);
    expect(params.get("assetSha256")).toBe(target.assetSha256);
    if(req.method==="POST")saved=true;
    return Response.json(saved?[source]:[]);
  }});
},30_000);

withBrowser("answers a general question in the composer, preserving the separate legacy audience field",async()=>{
  const question=receipt({goalStatus:"waiting_user",conversation:{message:"做一张产品图",audience:"",question:"本次希望突出哪个卖点？",questionKind:"brief",resumed:false,reusedDirection:false}});
  await panel([question],async(page,requests,view)=>{
    await page.getByText("本次希望突出哪个卖点？",{exact:true}).waitFor();
    expect(await page.getByRole("button",{name:/确认简报，生成/}).count()).toBe(0);
    expect(await page.getByRole("button",{name:"发送给 Sol"}).isDisabled()).toBe(true);
    await page.getByLabel("设计需求",{exact:true}).fill("这次突出防水收纳");
    await page.getByRole("button",{name:"发送给 Sol"}).click();
    await waitForSubmittedMessage(page,"这次突出防水收纳");
    expect(requests[0]?.conversation).toMatchObject({message:"这次突出防水收纳",parentId:first});
    expect(requests[0]?.conversation).not.toHaveProperty("audience");
    view.rows=[receipt({goalStatus:"waiting_user",conversation:{...question.conversation!,question:"这张海报主要给谁看？",questionKind:"audience"}})];
    await page.getByRole("button",{name:"刷新记录"}).click();
    await page.getByLabel("这张海报主要给谁看？").fill("户外运动用户");
    await page.getByRole("button",{name:"发送给 Sol"}).click();
    await page.waitForFunction(()=>document.querySelectorAll("article").length===2);
    expect(requests[1]?.conversation.audience).toBe("户外运动用户");
  });
},30_000);

withBrowser("compares individually sourced images and discards stale derived research on foreground recovery",async()=>{
  const key={kind:"inspiration" as const,id:"case-a",libraryId:"library",version:"c".repeat(64)};
  const research={key,title:"跨行业案例",url:"/case",summary:"借用几何结构",industries:["包装"],imageCount:2,nextOffset:null,statements:[],
    sources:[{sourceId:"author",url:"/source"},...["a","b"].map(id=>({sourceId:id,url:"/source/"+id}))],
    images:["a","b"].map((id,i)=>({imageId:id,sourceId:id,title:"原图 "+(i+1),url:"/picture/"+id,
      evidence:i?[{claimId:id,kind:"visual_observation" as const,text:"分块铺陈",sourceIds:["author"]}]:[]}))};
  const initial=receipt({references:{search:{kind:"inspiration",query:"构图",year:null},selected:null,candidates:[],currentOnly:false,stale:false,research:[research]}});
  await panel([initial],async(page,requests,view)=>{
    await page.getByLabel("对比 跨行业案例 原图 1").check();
    await page.getByLabel("对比 跨行业案例 原图 2").check();
    const compare=page.getByRole("region",{name:"两张参考图对比"});
    await compare.waitFor();
    expect(await compare.getByRole("link",{name:"跨行业案例 · 原图 2 · 打开原图"}).getAttribute("href")).toBe("/picture/b");
    for(const [index,id] of ["a","b"].entries()){
      const source=compare.getByRole("link",{name:"跨行业案例 · 原图 "+(index+1)+" · 图片出处"});
      expect(await source.count()).toBe(1);
      expect(await source.getAttribute("href")).toBe("/source/"+id);
    }
    expect(await compare.getByRole("link",{name:"出处",exact:true}).getAttribute("href")).toBe("/source");
    expect(await compare.getByText("分块铺陈",{exact:false}).count()).toBe(1);
    const missingImageSource={...research,sources:research.sources.filter(source=>source.sourceId!=="b")};
    view.rows=[{...initial,references:{...initial.references!,research:[missingImageSource]}}];
    await page.getByRole("button",{name:"刷新记录"}).click();
    await compare.getByRole("link",{name:"跨行业案例 · 原图 2 · 图片出处"}).waitFor({state:"detached"});
    expect(await compare.getByRole("link",{name:"出处",exact:true}).getAttribute("href")).toBe("/source");
    const reads=view.reads;
    view.rows=[{...initial,references:{...initial.references!,stale:true}}];
    await page.evaluate(()=>window.dispatchEvent(new Event("focus")));
    await page.getByText("本轮参考资料已更新或撤回。请重新查找后继续。").waitFor();
    expect(view.reads).toBeGreaterThan(reads);
    expect(await page.getByText("分块铺陈",{exact:false}).count()).toBe(0);
    expect(await page.getByText(choices.appearance,{exact:false}).count()).toBe(0);
    expect(await page.getByRole("button",{name:/确认简报，生成/}).count()).toBe(0);
    expect(requests).toHaveLength(0);
  });
},30_000);

withBrowser("keeps old groups isolated while a current archived edit resumes its own parent and pins the actual version",async()=>{
  const style={assetId:"approved-style",name:"品牌风格图"};
  const initial=receipt({styleReference:style,imageSet:{appearance:"sgr_"+"a".repeat(32),scene:archived,detail:"sgr_"+"c".repeat(32)}});
  const oldRow=receipt({id:old,imageRequestId:archived,imageSet:initial.imageSet,conversation:{...initial.conversation!,message:"老活动"}});
  await panel([initial,oldRow],async(page,requests,view)=>{
    const current=page.locator('[data-brief-id="'+first+'"]');
    await current.getByRole("button",{name:"修改这张图",exact:true}).nth(1).click();
    await page.getByText(/本次改稿对象 · 场景图 · 归档版本 version-second/).waitFor();
    expect(await page.getByLabel("从新需求开始").isChecked()).toBe(false);
    await page.getByLabel("设计需求",{exact:true}).fill("只改第二张的背景");
    await page.getByRole("button",{name:"发送给 Sol"}).click();
    await waitForSubmittedMessage(page,"只改第二张的背景");
    expect(requests[0]).toMatchObject({target:{shapeId:"shape:second",assetSha256:"b".repeat(64)},styleAssetId:style.assetId,conversation:{parentId:first,access:"prepare-edit"}});
    view.rows=[initial,oldRow];
    await page.reload();await page.locator("summary").first().click();
    await page.locator('[data-brief-id="'+old+'"]').getByRole("button",{name:"修改这张图",exact:true}).nth(1).click();
    expect(await page.getByLabel("从新需求开始").isChecked()).toBe(true);
    await page.getByLabel("设计需求",{exact:true}).fill("改这份旧活动");
    await page.getByRole("button",{name:"发送给 Sol"}).click();
    await waitForSubmittedMessage(page,"改这份旧活动");
    expect(requests[1].conversation).not.toHaveProperty("parentId");
    expect(requests).toHaveLength(2);
  },{styleOptions:[style]});
},30_000);

withBrowser("shows only known account budgets and sends an optional scoped iteration only after explicit confirmation",async()=>{
  await panel([receipt()],async(page,requests,view)=>{
    await page.getByText("查看试点额度",{exact:true}).click();
    await page.getByText("剩余 6 · 已占用 2 / 8",{exact:true}).waitFor();
    const generate=page.getByRole("button",{name:"确认简报，生成一张外观图（1:1）"});
    await generate.waitFor();
    expect(await generate.isEnabled()).toBe(true);
    const check=page.getByLabel("授权 Sol 审阅一张归档初稿，必要时修改一次");
    expect(await check.isChecked()).toBe(false);
    await check.check();expect(await generate.isDisabled()).toBe(true);
    expect(await page.getByLabel(/改完后自动对照原稿/).count()).toBe(0);
    view.budget=JSON.stringify({...allowance,vision:{limit:2,used:0,state:"available"}});
    await page.getByRole("button",{name:"刷新记录"}).click();
    const reviewAfter=page.getByLabel(/改完后自动对照原稿/);
    await reviewAfter.waitFor();expect(await reviewAfter.isChecked()).toBe(false);
    await page.getByLabel("允许修改的内容").fill("只调墙色");await page.getByLabel("必须保留的内容").fill("商品与标题");
    await page.getByLabel("授权作品").selectOption("1");expect(await generate.isDisabled()).toBe(true);
    await page.getByLabel("授权作品").selectOption("0");await reviewAfter.check();await generate.click();
    await page.waitForFunction(()=>!!(window as any).accepted);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({action:"confirm-appearance",iteration:{index:0,change:"只调墙色",preserve:"商品与标题",maxVision:2,maxEdits:1}});
    view.budget="invalid";
    await page.getByRole("button",{name:"刷新记录"}).click();
    await page.getByText("额度暂时无法读取。",{exact:true}).waitFor();
    expect(await page.getByText("剩余 6 · 已占用 2 / 8",{exact:true}).count()).toBe(0);
    expect(requests).toHaveLength(1);
  },{maskSource:{url:"/fixture-mask-source.png",width:100,height:100}});
},30_000);

withBrowser("keeps cumulative-unlimited trial usage readable and requires the selected image operation to be available",async()=>{
  await panel([receipt()],async(page,requests,view)=>{
    const open={limit:null,used:35,remaining:null,state:"available"};
    const routes={text:open,generate:{...open,used:7},edit:{limit:0,used:1,remaining:0,state:"unconfigured"},vision:open};
    view.budget=JSON.stringify(routes);
    const refresh=page.getByRole("button",{name:"刷新记录"});
    await refresh.click();
    await page.getByText("查看试点额度",{exact:true}).click();
    await page.getByText("累计不限 · 已占用 7",{exact:true}).waitFor();
    await page.getByText("未配置 · 已占用 1",{exact:true}).waitFor();
    const single=page.getByRole("button",{name:"确认简报，生成一张外观图（1:1）"});
    const group=page.getByRole("button",{name:"确认生成一组三张（外观、场景、卖点）"});
    expect(await group.isEnabled()).toBe(true);
    const review=page.getByLabel("确认出图时，让 Sol 在结果返回后再审阅一轮",{exact:false});
    expect(await review.isChecked()).toBe(false);
    await review.check();
    expect(await single.isEnabled()).toBe(true);
    view.budget=JSON.stringify({...routes,generate:{...routes.generate,remaining:0,state:"requires_storage"}});
    await refresh.click();
    await page.getByText("需配置图片存储 · 已占用 7",{exact:true}).waitFor();
    expect(await group.count()).toBe(0);
    expect(requests).toHaveLength(0);
    view.budget=JSON.stringify(routes);
    await refresh.click();
    await single.click();
    await page.waitForFunction(()=>!!(window as any).accepted);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({action:"confirm-appearance",returnResult:true});
    expect(requests[0].iteration).toBeUndefined();
  });
},30_000);

withBrowser("generates without an iteration grant by default and locates both resulting archived versions on reopen",async()=>{
  const revised="sgr_"+"d".repeat(32);
  await panel([receipt()],async(page,requests,view)=>{
    await page.getByRole("button",{name:"确认简报，生成一张外观图（1:1）"}).click();
    await page.waitForFunction(()=>!!(window as any).accepted);
    expect(requests[0].iteration).toBeUndefined();expect(requests[0].returnResult).toBe(false);
    view.rows=[receipt({imageRequestId:archived,returnState:"complete",returnNote:"已按指定范围保存一版新图。",
      iteration:{index:0,change:"墙色改暖",preserve:"保留商品文字",maxVision:1,maxEdits:1,
        targetRequestId:archived,versionId:"初稿-v1",editRequestId:revised,editedVersionId:"修改-v2"}})];
    await page.reload();await page.locator("summary").first().click();
    await page.getByText(/可改 墙色改暖 · 保留 保留商品文字 · 归档版本 初稿-v1/).waitFor();
    await page.getByText(/修改完成的归档版本 · 修改-v2/).waitFor();
    await page.getByText("对照原稿和改稿",{exact:true}).click();
    expect(await page.getByRole("link",{name:"查看原稿原图"}).getAttribute("href")).toBe("/api/workspaces/brand-a/assets/original/raw");
    expect(await page.getByRole("link",{name:"查看改稿原图"}).getAttribute("href")).toBe("/api/workspaces/brand-a/assets/revision/raw");
    await page.getByRole("button",{name:"查看定向修改结果"}).click();
    expect(await page.evaluate(()=>(window as any).opened)).toBe(revised);
    expect(requests).toHaveLength(1);
  },{generations:[
    {requestId:archived,status:"SUCCEEDED",results:[{versionId:"初稿-v1",url:"/api/workspaces/brand-a/assets/original/raw"}]},
    {requestId:revised,status:"SUCCEEDED",results:[{versionId:"其他版本",url:"/unused"},{versionId:"修改-v2",url:"/api/workspaces/brand-a/assets/revision/raw"}]},
  ]});
},30_000);

withBrowser("reopens square and landscape drafts and targets only the requested landscape version",async()=>{
  const square="sgr_"+"a".repeat(32);
  const row=receipt({planningRecord:{skill:"brand-poster/v1",planner:"dsh",parentId:null,lastSequence:1,toolReads:[],omittedDesignFields:2},
    design:{rationale:"共同的设计说明",items:[{title:"方稿",direction:"商品正面",ratio:"1:1"},
    {title:"横稿",direction:"沿用桌面场景",ratio:"16:9"}]},deliveries:[square,archived]});
  await panel([row],async(page,requests)=>{
    await page.reload();await page.locator("summary").first().click();
    await page.getByText("有 2 项额外文字未纳入出图参数，请核对下方各稿。",{exact:true}).waitFor();
    expect(await page.getByText("共同的设计说明",{exact:true}).isVisible()).toBe(true);
    expect(requests).toHaveLength(0);
    const message="只改横稿墙色，桌面、植物、风扇和标题保持原样。";
    await page.getByLabel("设计需求",{exact:true}).fill(message);
    await page.getByRole("button",{name:"准备修改这张图",exact:true}).click();
    await page.waitForFunction(id=>(window as any).editTarget===id,archived);
    expect(requests).toHaveLength(0);
    expect(await page.getByLabel("设计需求",{exact:true}).inputValue()).toBe(message);
    await page.getByRole("button",{name:"发送给 Sol",exact:true}).click();
    await waitForSubmittedMessage(page,message);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({target:{shapeId:"shape:second",assetSha256:"b".repeat(64)},
      conversation:{access:"prepare-edit",parentId:first,message}});
  },{generations:[{requestId:square,status:"SUCCEEDED",results:[{versionId:"square-version"}]},
    {requestId:archived,status:"SUCCEEDED",results:[{versionId:"version-second"}]}]});
},30_000);

withBrowser("reviews the pinned iteration revision from its parent only after separate visual approval",async()=>{
  const sourceRequest="sgr_"+"4".repeat(32);
  const editedVersion="version-second";
  const grant={index:0,change:"修改墙色",preserve:"保留桌面",maxVision:1,maxEdits:1,
    targetRequestId:sourceRequest,versionId:"source-version",reviewBriefId:old,
    editRequestId:archived,editedVersionId:editedVersion} as const;
  const parent=receipt({imageRequestId:sourceRequest,iteration:grant,returnState:"attention"});
  await panel([parent],async(page,requests,view)=>{
    const prepare=page.getByRole("button",{name:"准备复核这张改稿",exact:true});
    const confirm=page.getByRole("button",{name:"确认使用 1 次视觉检查",exact:true});
    await prepare.click();
    await confirm.waitFor();
    expect(await page.evaluate(()=>(window as any).attemptedVersion)).toBe(editedVersion);
    expect(requests).toHaveLength(0);
    await page.getByRole("button",{name:"取消视觉对照",exact:true}).click();
    expect(requests).toHaveLength(0);
    await prepare.click();
    await confirm.click();
    await page.waitForFunction(()=>!document.querySelector('[aria-label="确认视觉对照"]'));
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({target:{shapeId:"shape:second",assetSha256:"b".repeat(64)},
      conversation:{access:"review",inspectImage:true,compareEditFor:parent.id}});
    view.rows=[{...parent,editAssessment:{status:"fail",comparisonBriefId:old},returnNote:"保护区域有变化，待返工。"}];
    await page.reload();
    await page.locator("summary").first().click();
    await page.getByText("保护区域有变化，待返工。",{exact:true}).waitFor();
    expect(await prepare.count()).toBe(0);
    expect(requests).toHaveLength(1);
  },{generations:[{requestId:sourceRequest,status:"SUCCEEDED",results:[{versionId:grant.versionId}]},
    {requestId:archived,status:"SUCCEEDED",results:[{versionId:"unrelated-version"},{versionId:editedVersion}]}]});
},30_000);

withBrowser("rejects a changed archived version and never submits the prior product as the edit target",async()=>{
  await panel([receipt({imageRequestId:archived})],async(page,requests)=>{
    await page.getByRole("button",{name:"修改版本 1 · archive-before"}).click();
    await page.getByRole("alert").filter({hasText:"无法确认所选作品的归档版本"}).waitFor();
    expect(await page.evaluate(()=>(window as any).attemptedVersion)).toBe("archive-before");
    await page.getByLabel("设计需求",{exact:true}).fill("请调整包装颜色");
    expect(await page.getByRole("button",{name:"发送给 Sol",exact:true}).isDisabled()).toBe(true);
    expect(requests).toHaveLength(0);
    await page.getByRole("button",{name:"修改版本 2 · version-second"}).click();
    await page.getByText(/本次改稿对象.*归档版本 version-second/).waitFor();
    expect(await page.getByRole("button",{name:"发送给 Sol",exact:true}).isEnabled()).toBe(true);
  },{generations:[{requestId:archived,status:"SUCCEEDED",results:[{versionId:"archive-before"},{versionId:"version-second"}]}]});
},30_000);

withBrowser("revoking return review during preparation cancels the generation confirmation",async()=>{
  await panel([receipt()],async(page,requests)=>{
    const grant=page.getByRole("checkbox",{name:/在结果返回后再审阅一轮/});
    await grant.check();
    await page.evaluate("window.beforeSolPrepare=()=>new Promise(resolve=>window.finishPrepare=resolve)");
    await page.getByRole("button",{name:/确认简报，生成一张外观图/}).click();
    await page.waitForFunction("!!window.finishPrepare");
    await grant.uncheck();
    expect(requests).toHaveLength(0);
    await page.evaluate("window.finishPrepare()");
    await page.getByText(/请重新确认出图/).waitFor({timeout:3500});
    expect(requests).toHaveLength(0);
  },{briefDesk:true});
});

withBrowser("a mask opened under a previous grant cannot be submitted from discussion",async()=>{
  const image=await sharp({create:{width:100,height:100,channels:3,background:"navy"}}).png().toBuffer();
  const maskSource={url:"data:image/png;base64,"+image.toString("base64"),width:100,height:100};
  const edit=receipt({result:null,review:{recommendation:"局部改色",editInstruction:"保留桌面，墙改暖色。",versionId:null,checkedHash:null,evidence:[]}});
  await panel([edit],async(page,requests)=>{
    await page.getByRole("checkbox",{name:/在结果返回后再审阅一轮/}).check();
    await page.getByRole("button",{name:"手动标记修改区域",exact:true}).click();
    const dialog=page.getByRole("dialog",{name:"涂抹要修改的区域"});
    await dialog.locator("img").evaluate(img=>(img as HTMLImageElement).decode());
    await page.getByRole("button",{name:"工作方式 · 设计方案"}).click();
    await page.getByRole("button",{name:/^仅讨论/}).click();
    await dialog.getByTestId("owned-inpaint-mask").click({position:{x:30,y:30}});
    await dialog.getByRole("button",{name:"确认局部改图一次"}).click();
    await dialog.getByText(/重新打开蒙版/).waitFor({timeout:3500});
    expect(requests).toHaveLength(0);
  },{briefDesk:true,maskSource});
});
