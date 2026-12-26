import { SOL_CONTEXT_RESUME_MESSAGE } from "../src/lib/sol-execution-evidence";
import { solDeskOnOpen } from "../src/lib/sol-desk-resume";
import { readEditorDocument } from "../src/lib/editor-documents";
import { detailMarkers, verifyDetailExport } from "./sol-archive-export";
import { bindTestPilot } from "./sol-pilot-fixture";
import { createHash,randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { Readable } from "node:stream";
import sharp from "sharp";
import { mkdir, mkdtemp, readdir, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { gzipSync,gunzipSync } from "node:zlib";
import { prisma } from "@brandai/db";
import { studioComplianceTaskId } from "../src/lib/studio-generation-compliance";
import { designMemories, searchConfirmedDesignMemories } from "../src/lib/sol-memory";
import { SOL_QUEUED_IMAGE_CANCELLED } from "@brandai/contracts";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { listPosterBriefs, stopPosterWork, createPosterBrief, runPosterBrief, returnSolResults, confirmSolEdit, confirmPosterSet, prepareSolCanvas } from "../src/lib/sol-poster-brief";

// The service entry receives an authenticated user ID. Membership and all writes use PostgreSQL.
vi.mock("@/lib/api", async () => ({
  requireUser:async()=>({id:owner}),
  ApiException: (await import("../src/lib/api-exception")).ApiException,
}));
// External generation stays disconnected. The original PostgreSQL intake and quota run in full.
vi.mock("../src/lib/studio-generation-policy",async load=>({...await load<object>(),requireStudioGenerationServices:vi.fn()}));
vi.mock("../src/lib/studio-generation-queue",()=>({enqueueStudioGeneration:vi.fn()}));
vi.mock("../src/lib/studio-generation-artifacts-queue",()=>({enqueueStudioArtifact:vi.fn(async()=>true)}));
// Drive actual worker handlers directly. Queue construction would otherwise start unrelated Redis consumers.
vi.mock("@/lib/queue",()=>({connection:{},queuePrefix:"sol-fixture",enqueueImagePreview:vi.fn()}));

const url=process.env.SOL_AGENT_TEST_DB;
const id=()=>randomUUID().replaceAll("-","");
const owner=id(), ws=id(), project=id(), other=id();
const roles=["appearance","scene","detail"] as const;
const expiresAt=new Date(Date.now()+300000);

function currentDesignerTurn(messages:{role:string;content:unknown}[]) {
  // DSH may append the skill catalog as another user-role message after the designer's request.
  const start=messages.findLastIndex(m=>m.role==="user" && JSON.stringify(m.content).includes("本轮设计需求（仅作设计参考）"));
  const toolReceipts=messages.slice(start+1).filter(m=>m.role==="tool").map(m=>JSON.stringify(m.content));
  return {prompt:JSON.stringify(messages[start]?.content??""),tools:toolReceipts.length,toolReceipts};
}

(url ? describe : describe.skip)("Sol project withdrawal on PostgreSQL",()=>{
  beforeAll(async()=>{
    if (url!==process.env.DATABASE_URL || new URL(url!).hostname!=="127.0.0.1" || new URL(url!).pathname!=="/sol_agent_test")
      throw new Error("Requires dedicated loopback database");
    bindTestPilot(owner,undefined,owner);
    vi.stubEnv("SETTINGS_ENC_KEY","sol-session-postgres-fixture-only");
    vi.stubEnv("DEEPFLARE_V2_ENABLED","1"); vi.stubEnv("DEEPFLARE_V2_WORKSPACE_IDS",ws);
    await prisma.user.createMany({data:[owner,other].map(id=>({id,email:id+"@example.invalid"}))});
    await prisma.brandWorkspace.create({data:{id:ws,ownerId:owner,name:"试点"}});
    await prisma.project.create({data:{id:project,workspaceId:ws,name:"试点项目"}});
  });
  afterAll(async()=>{await prisma.$executeRaw`DELETE FROM "SolPilotUsage" WHERE "bindingId"=${owner}`;vi.unstubAllEnvs();});
  afterEach(async()=>{
    if (url===process.env.DATABASE_URL && new URL(url!).hostname==="127.0.0.1" && new URL(url!).pathname==="/sol_agent_test") {
      await prisma.$executeRaw`DELETE FROM "SolPilotUsage" WHERE "bindingId"=${owner}`;
      await prisma.generation.deleteMany({where:{workspaceId:ws}});
      await prisma.solSessionCheckpoint.deleteMany({where:{workspaceId:ws}});
      await prisma.solCaseResearch.deleteMany({where:{workspaceId:ws,authorId:owner}});
      await prisma.asyncTask.deleteMany({where:{workspaceId:ws,kind:{in:["SOL_POSTER_BRIEF_V1","SOL_CANVAS_OBJECTS_V1"]}}});
    }
  });

  async function designProject(source?:{sha256:string;png:Buffer}){
      const p=await prisma.project.create({data:{workspaceId:ws,name:"DSH简报联调"}});
      const assetId=id(), assetSha256=source?.sha256??"a".repeat(64), shapeId="shape:fan", raw="/api/workspaces/"+ws+"/assets/"+assetId+"/raw";
      await prisma.asset.create({data:{id:assetId,workspaceId:ws,category:"PRODUCT",fileName:"办公风扇.png",url:raw,
        mimeType:"image/png",storageKey:assetId,sizeBytes:source?.png.length??100,projectLinks:{create:{projectId:p.id}}}});
      const upload=await prisma.asyncTask.create({data:{workspaceId:ws,kind:"STUDIO_UPLOAD",status:"SUCCEEDED"}});
      await prisma.studioMaterialUpload.create({data:{workspaceId:ws,projectId:p.id,userId:owner,taskId:upload.id,mutationId:randomUUID(),
        assetId,sha256:assetSha256,width:100,height:100,fileName:"办公风扇.png",mimeType:"image/png",sizeBytes:source?.png.length??100,objectKey:assetId,expiresAt}});
      const store={"page:main":{id:"page:main",typeName:"page"},[shapeId]:{id:shapeId,parentId:"page:main",index:"a1",x:0,y:0,rotation:0,type:"c-image",typeName:"shape",props:{url:raw,w:100,h:100}}};
      const canvas="SHAKKERDATA://"+gzipSync(JSON.stringify({tldrawSnapshot:{document:{schema:{},store}}})).toString("base64");
      await prisma.editorDocument.create({data:{workspaceId:ws,projectId:p.id,canvas,checksum:createHash("sha256").update(canvas).digest("hex"),mutationId:randomUUID(),updatedById:owner}});
      const scope={target:{shapeId,assetSha256},documentRevision:1,contextRevision:0};
    return {p,scope,assetId,assetSha256,shapeId};
  }
  it.each(["project","task","unknown","sent"] as const)("inspection text hold protects the %s path",async mode=>{
    const {p,scope}=await designProject();
    const {bindTestMediaWindow}=await import("./sol-pilot-fixture");
    const {reservePilotPost}=await import("../src/lib/sol-pilot-budget");
    const previous={...process.env};
    const plan=JSON.stringify([{projectId:p.id,text:4,generate:0,edit:0,vision:1,reviewText:2}]);
    const bindingId="sol-product-20261212-media-alloc-"+createHash("sha256").update(plan).digest("hex").slice(0,32);
    const ledger=bindingId+":"+p.id;
    const {scope:pilot}=bindTestMediaWindow({bindingId,userId:owner,workspaceId:ws,textLimit:4,generateLimit:0,editLimit:0,visionLimit:1});
    vi.stubEnv("SOL_PILOT_PROJECT_ALLOWANCES",plan);
    const account={...pilot,projectId:p.id};
    const inspector=vi.spyOn(await import("../src/lib/sol-agent-work"),"inspectSelectedImage");
    const text=vi.spyOn(await import("../src/lib/sol-brief-session"),"planSessionBrief").mockRejectedValue(new Error("unknown text response"));
    let blocked=false;
    inspector.mockImplementation(async(_ws,_project,_asset,sha,_signal,beforeSend,_pilot,_grant,_pair,_layer,_question,execution)=>{
      try{await reservePilotPost(account,"text");}
      catch(error){blocked=(error as {status:number}).status===429;}
      await beforeSend?.();
      await reservePilotPost(account,"vision");
      await execution!.record({serviceDispatch:"attempted",state:"unknown"});
      if(mode==="unknown")throw new Error("no visual response");
      await execution!.record({state:"valid"});
      return {versionId:null,checkedHash:sha,evidence:["已核对素材"]};
    });
    try{
      if(mode==="project")await reservePilotPost(account,"text");
      const issue=await createPosterBrief(ws,p.id,owner,{...scope,mutationId:randomUUID(),conversation:{
        message:"检查所选风扇图片的文字对比度",access:"review",inspectImage:true}});
      expect(await solDeskOnOpen(await readEditorDocument(ws,p.id,owner),owner)).toBe("discuss");
      if(mode==="task")await prisma.$executeRaw`UPDATE "AsyncTask" SET "inputJson"=jsonb_set("inputJson",'{modelSteps}','7') WHERE id=${issue.id}`;
      await runPosterBrief(issue.id);
      await runPosterBrief(issue.id);
      const row=await prisma.asyncTask.findUniqueOrThrow({where:{id:issue.id}});
      const counts=await prisma.solPilotUsage.findMany({where:{bindingId:{in:[bindingId,ledger,ledger+":general"]}}});
      const spent=(op:string,key=ledger)=>counts.find(r=>r.bindingId===key&&r.operation===op)?.used??0;
      expect(row.status).toBe("FAILED");
      if(mode==="project" || mode==="task"){
        expect(row.error).toMatch(/额度|预算/);
        expect(inspector).not.toHaveBeenCalled();
        expect(text).not.toHaveBeenCalled();
        expect(spent("vision")).toBe(0);
        expect(spent("text")).toBe(mode==="project"?1:0);
        return;
      }
      expect(blocked).toBe(true);
      expect(inspector).toHaveBeenCalledTimes(1);
      expect(spent("vision")).toBe(1);
      const sent=mode==="sent";
      expect(text).toHaveBeenCalledTimes(sent?1:0);
      if(sent)expect(text.mock.calls[0]![5]).toBe(2);
      expect(row.inputJson).toMatchObject({modelSteps:sent?2:0,visualExecution:{state:sent?"valid":"unknown"}});
      for(const key of [bindingId,ledger,ledger+":general"])expect(spent("text",key)).toBe(sent?2:0);
    }finally{
      inspector.mockRestore();text.mockRestore();
      for(const key of Object.keys(process.env))if(/^SOL_PILOT_|^SOL_DSH_ENABLED$|^DEEPFLARE_V2_|^DF_WORKER_ROLE$/.test(key))
        vi.stubEnv(key,previous[key]);
      await prisma.solPilotUsage.deleteMany({where:{bindingId:{in:[bindingId,ledger,ledger+":general"]}}});
    }
  });

  it("returns the original pilot's effective route allowances to the Studio panel without a model submission",async()=>{
    const {GET}=await import("../src/app/api/workspaces/[wsId]/projects/[projectId]/sol-poster-brief/route");
    const {reservePilotPost}=await import("../src/lib/sol-pilot-budget");
    const {p,scope}=await designProject();
    const endpoint="/api/workspaces/"+ws+"/projects/"+p.id+"/sol-poster-brief";
    const current={workspaceId:ws,userId:owner,bindingId:owner};
    const handler=(request:Request)=>GET(request,{params:Promise.resolve({wsId:ws,projectId:p.id})});
    const read=async()=>{const res=await handler(new Request("http://127.0.0.1:26490"+endpoint,{headers:{"X-Novart-User":owner}}));
      expect(res.status).toBe(200);
      return {budget:JSON.parse(res.headers.get("X-Sol-Pilot-Budget")!),appearance:res.headers.get("X-Sol-Appearance")};};
    const priorNative=process.env.DEEPFLARE_V2_NATIVE_DISPATCH,priorDsh=process.env.SOL_DSH_ENABLED;
    try {
      vi.stubEnv("DEEPFLARE_V2_NATIVE_DISPATCH","1");vi.stubEnv("SOL_DSH_ENABLED","1");
      await reservePilotPost(current,"edit");
      for(const op of ["GENERATE","EDIT","VISION"])vi.stubEnv("SOL_PILOT_"+op+"_BINDING","");
      expect(await read()).toMatchObject({appearance:"0",budget:{text:{state:"available",remaining:32},
        generate:{state:"unconfigured",remaining:0,limit:0},edit:{state:"unconfigured",remaining:0,used:1},vision:{state:"unconfigured",remaining:0}}});
      if(process.env.TEST_CHROME)await require("./sol-panel-browser.cjs")({workspaceId:ws,projectId:p.id,userId:owner,scope,endpoint,handler,
        exercise:async(page:import("playwright").Page,requests:unknown[])=>{
          await page.getByText("查看试点额度",{exact:true}).click();
          await page.getByText("未配置 · 已占用 1",{exact:true}).waitFor();
          expect(await page.getByLabel("缺少视觉报告时，允许模型检查本次选中的图片一次").isDisabled()).toBe(true);
          await page.getByLabel("设计需求",{exact:true}).fill("只给文字建议");
          expect(await page.getByRole("button",{name:"发送给 Sol"}).isEnabled()).toBe(true);
          const refresh = page.getByRole("button", {name:"刷新记录", exact:true});
          const outage = page.getByText(/试点模型绑定暂不可用/);
          vi.stubEnv("SOL_PILOT_BINDING_ID", "");
          await refresh.click();
          await outage.waitFor();
          expect(await page.getByText("查看试点额度", {exact:true}).count()).toBe(0);
          vi.stubEnv("SOL_PILOT_USER_ID", other);
          await refresh.click();
          await page.getByText("文字规划尚未启用，可以查看已有方案。", {exact:true}).waitFor();
          expect(await outage.count()).toBe(0);
          vi.stubEnv("SOL_PILOT_USER_ID", owner);
          vi.stubEnv("SOL_PILOT_BINDING_ID", owner);
          await refresh.click();
          await page.getByText("查看试点额度", {exact:true}).click();
          await page.getByText("未配置 · 已占用 1", {exact:true}).waitFor();
          expect(await page.getByRole("button",{name:"发送给 Sol"}).isEnabled()).toBe(true);
          expect(requests).toHaveLength(0);
        }});
      vi.stubEnv("SOL_PILOT_BINDING_ID", "");
      const status = () => handler(new Request("http://127.0.0.1"+endpoint, {headers:{"X-Novart-User":owner}}));
      const closed = await status();
      expect(closed.status).toBe(200);
      expect(closed.headers.get("X-Sol-Pilot-Binding")).toBe("unavailable");
      expect(closed.headers.has("X-Sol-Pilot-Budget")).toBe(false);
      vi.stubEnv("SOL_PILOT_USER_ID", other);
      const ordinary = await status();
      expect(ordinary.status).toBe(200);
      expect(ordinary.headers.has("X-Sol-Pilot-Binding")).toBe(false);
      expect(ordinary.headers.has("X-Sol-Pilot-Budget")).toBe(false);
      bindTestPilot(owner,undefined,owner);
      expect((await read()).budget.edit).toMatchObject({state:"exhausted",used:1,remaining:0});
      const settings=await import("../src/lib/settings");
      const config=await settings.getEffectiveStorage();
      const missingStore=vi.spyOn(settings,"getEffectiveStorage").mockResolvedValue({...config,configured:false});
      try {
        expect((await read()).budget).toMatchObject({generate:{state:"requires_storage",remaining:0},vision:{state:"available",remaining:1}});
      } finally { missingStore.mockRestore(); }
      vi.stubEnv("SOL_PILOT_TEXT_BINDING","");
      expect((await read()).budget).toMatchObject({generate:{state:"requires_text"},vision:{state:"requires_text"},text:{state:"unconfigured"}});
    } finally {
      bindTestPilot(owner,undefined,owner);
      vi.stubEnv("DEEPFLARE_V2_NATIVE_DISPATCH",priorNative);
      vi.stubEnv("SOL_DSH_ENABLED",priorDsh);
    }
  },30_000);
  async function fixture() {
    const briefId="spb_"+id()+id(), ids={appearance:"sgr_"+id(),scene:"sgr_"+id(),detail:"sgr_"+id()};
    const genIds:string[]=[];
    for(const [index,role] of roles.entries()){
      const status=(["PENDING","RUNNING","SUCCEEDED"] as const)[index]!;
      const g=await prisma.generation.create({data:{workspaceId:ws,projectId:project,status,sceneType:"SCENE",scene:role,sellingPoint:"fixture"}});
      genIds.push(g.id);
      await prisma.studioGenerationRequest.create({data:{id:ids[role],workspaceId:ws,projectId:project,userId:owner,
        generationId:g.id,prompt:role,payloadHash:id(),mutationId:randomUUID(),contextHash:id(),documentRevision:1,workflowRevision:0,
        status,jobData:{},sizeSelection:{},expiresAt,providerStartedAt:index===0?null:new Date()}});
    }
    await prisma.asyncTask.create({data:{id:briefId,workspaceId:ws,refId:project,kind:"SOL_POSTER_BRIEF_V1",status:"SUCCEEDED",expiresAt,
      inputJson:{userId:owner,assetId:id(),skill:"brand-poster/v1",planner:"company",input:{mutationId:randomUUID(),target:{shapeId:"shape:product",assetSha256:"a".repeat(64)},documentRevision:1,contextRevision:1},
        facts:{product:"风扇",brand:"试点",audience:"办公人群",goal:"推广",approvedCopy:"",visualRequirements:"",rules:[]}},
      resultJson:{imageRequestId:ids.appearance,imageSet:ids,model:"fixture",choices:{appearance:"正面主视",scene:"陈列台",detail:"局部放大"}}}});
    return {briefId,ids,genIds};
  }
  it("scopes the initial Sol desk to visible work and prefers pending receipts to newer completed cards",async()=>{
    const document=await readEditorDocument(ws,project,owner);
    const open=()=>solDeskOnOpen(document,owner);
    expect(process.env.SOL_PILOT_USER_ID).toBe(owner);
    await expect(readEditorDocument(ws,project,other)).rejects.toThrow();
    expect(await open()).toBeUndefined();
    const {briefId,ids}=await fixture();
    const base=Date.now();
    const at=(n:number)=>new Date(base+n*1000);
    await prisma.asyncTask.update({where:{id:briefId},data:{createdAt:at(1)}});
    const author={workspaceId:ws,refId:project,kind:"SOL_CANVAS_OBJECTS_V1",inputJson:{userId:owner}};
    await prisma.asyncTask.createMany({data:[
      {...author,status:"RUNNING",createdAt:at(2),expiresAt,inputJson:{userId:other}},
      {...author,status:"RUNNING",createdAt:at(2),expiresAt,refId:id()},
    ]});
    await prisma.studioGenerationRequest.updateMany({where:{projectId:project},data:{createdAt:at(0),status:"SUCCEEDED",jobData:{solKnowledgeBriefId:briefId}}});
    expect(await open()).toBe("plan");
    const canvas=await prisma.asyncTask.create({data:{...author,status:"RUNNING",createdAt:at(3),expiresAt}});
    const conversation=await prisma.studioConversation.create({data:{workspaceId:ws,userId:owner,projectId:project}});
    try {
      const posted=await prisma.studioConversationMessage.create({data:{
        conversationId:conversation.id,mutationId:randomUUID(),payloadHash:"a".repeat(64),text:"打样",
        references:[],input:{},acceptedCanvas:"",createdAt:at(4),status:"SUCCEEDED",expiresAt,
      }});
      expect(await open()).toBe("objects");
      vi.stubEnv("SOL_PILOT_USER_ID",other);
      try { expect(await open()).toBe("image"); } finally { vi.stubEnv("SOL_PILOT_USER_ID",owner); }
      await prisma.asyncTask.update({where:{id:canvas.id},data:{expiresAt:new Date(0)}});
      expect(await open()).toBe("image");
      await prisma.studioGenerationRequest.update({where:{id:ids.detail},data:{createdAt:at(5),jobData:{studioImageTool:{operation:"inpaint"}}}});
      expect(await open()).toBe("tasks");
      await prisma.studioGenerationRequest.update({where:{id:ids.scene},data:{status:"RUNNING"}});
      expect(await open()).toBe("plan");
      await prisma.studioGenerationRequest.update({where:{id:ids.scene},data:{status:"SUCCEEDED"}});
      await prisma.studioConversationMessage.update({where:{id:posted.id},data:{status:"RUNNING",generationRequestId:ids.detail}});
      expect(await open()).toBe("image");
      await prisma.studioGenerationRequest.update({where:{id:ids.scene},data:{createdAt:at(6)}});
      expect(await open()).toBe("plan");
      await prisma.asyncTask.create({data:{...author,kind:"SOL_POSTER_BRIEF_V1",status:"RUNNING",expiresAt,createdAt:at(7),
        inputJson:{userId:owner,input:{conversation:{access:"review"}}}}});
      await prisma.asyncTask.create({data:{...author,kind:"SOL_POSTER_BRIEF_V1",status:"SUCCEEDED",expiresAt,createdAt:at(8)}});
      expect(await open()).toBe("discuss");
    } finally {
      await prisma.studioConversation.delete({where:{id:conversation.id}});
    }
  });
  it("reads per-draft delivery receipts in confirmation order with measured archive dimensions",async()=>{
    const {observeSolWork}=await import("../src/lib/sol-agent-work");
    const {briefId,ids,genIds}=await fixture();
    const sessionId=id(), missing="sgr_"+id();
    // The original requests' creation order is the reverse of the approved plan.
    await prisma.asyncTask.update({where:{id:briefId},data:{inputJson:{userId:owner,session:{id:sessionId}},
      resultJson:{deliveries:[ids.scene,ids.appearance,missing],editRequestId:ids.detail}}});
    await prisma.studioGenerationRequest.update({where:{id:ids.scene},data:{status:"FAILED",sizeSelection:{ratioKey:"1:1",resolutionTier:"1K"}}});
    await prisma.studioGenerationRequest.update({where:{id:ids.appearance},data:{status:"SUCCEEDED",sizeSelection:{ratioKey:"16:9",resolutionTier:"1K"}}});
    const outputId=id(), versionId=id(), sha256="6".repeat(64);
    await prisma.generationVersion.create({data:{id:versionId,generationId:genIds[0]!,imageUrl:"/test-file"}});
    const material=await prisma.asset.create({data:{workspaceId:ws,category:"PRODUCT",fileName:"wide.png",url:"/test-file",
      storageKey:outputId,mimeType:"image/png",sizeBytes:100,generationVersionId:versionId,projectLinks:{create:{projectId:project}}}});
    await prisma.studioGenerationOutput.create({data:{id:outputId,requestId:ids.appearance,workspaceId:ws,projectId:project,
      index:0,widthHint:1920,heightHint:1080,params:{},expiresAt}});
    await prisma.studioGeneratedMaterial.create({data:{outputId,requestId:ids.appearance,workspaceId:ws,projectId:project,userId:owner,
      status:"SUCCEEDED",objectKey:outputId,assetId:material.id,versionId,sha256,width:1280,height:720,mimeType:"image/png",expiresAt}});
    const selected={shapeId:"shape:product",assetSha256:"a".repeat(64),name:"商品",revision:1};
    const read=(userId:string,only?:string[])=>observeSolWork(ws,project,userId,sessionId,"selected",selected,only);
    const {work}=await read(owner);
    expect(work).toMatchObject([
      {briefId,requestId:ids.scene,draftNumber:1,kind:"initial",requestedRatio:"1:1",status:"FAILED",files:[]},
      {briefId,requestId:ids.appearance,draftNumber:2,kind:"initial",requestedRatio:"16:9",status:"SUCCEEDED",
        versions:[versionId],files:[{versionId,sha256,width:1280,height:720}]},
      {briefId,requestId:missing,draftNumber:3,kind:"initial",requestedRatio:null,status:"UNAVAILABLE",files:[]},
      {briefId,requestId:ids.detail,draftNumber:null,kind:"revision",requestedRatio:null,files:[]},
    ]);
    expect((await read(owner,[ids.appearance])).work).toEqual([work[1]]);
    expect((await read(other,[ids.appearance])).work).toEqual([]);
    await prisma.asset.update({where:{id:material.id},data:{deprecatedAt:new Date()}});
    expect((await read(owner,[ids.appearance])).work).toMatchObject([
      {requestId:ids.appearance,draftNumber:2,status:"SUCCEEDED",archiveState:"FAILED",versions:[versionId],files:[]},
    ]);
  });
  async function mountArchive(projectId:string,requestId:string,shapeId:string){
    const artifact=await prisma.studioGeneratedMaterial.findFirstOrThrow({where:{requestId,status:"SUCCEEDED"},include:{asset:true}});
    const doc=await prisma.editorDocument.findUniqueOrThrow({where:{projectId}});
    const prefix="SHAKKERDATA://";
    const canvas=JSON.parse(gunzipSync(Buffer.from(doc.canvas.slice(prefix.length),"base64")).toString("utf8"));
    canvas.tldrawSnapshot.document.store[shapeId]={id:shapeId,parentId:"page:main",index:"a2",x:40,y:20,rotation:0,type:"c-image",typeName:"shape",
      props:{url:artifact.asset!.url,w:100,h:100}};
    const updated=await prisma.editorDocument.update({where:{projectId},data:{
      canvas:prefix+gzipSync(JSON.stringify(canvas)).toString("base64"),revision:{increment:1}}});
    return {target:{shapeId,assetSha256:artifact.sha256!},documentRevision:updated.revision,contextRevision:0};
  }
  it("cancels only pending work, releases its reservation, recovers after reopen and fences other users",async()=>{
    const {briefId,ids,genIds}=await fixture();
    const command={action:"withdraw-brief",briefId};
    await expect(stopPosterWork(ws,project,other,command)).rejects.toThrow();
    const outcomes=await Promise.all([stopPosterWork(ws,project,owner,command),stopPosterWork(ws,project,owner,command)]);
    expect(outcomes[0].withdrawnAt).toBeTruthy();
    expect(outcomes[1].withdrawnAt).toEqual(outcomes[0].withdrawnAt);
    const rows=await listPosterBriefs(ws,project,owner);
    expect(rows.find(r=>r.id===briefId)).toMatchObject({imageSet:ids,withdrawnAt:outcomes[0].withdrawnAt});
    for(const [i,role] of roles.entries()){
      const request=await prisma.studioGenerationRequest.findUniqueOrThrow({where:{id:ids[role]}});
      expect(request.status).toBe(["FAILED","RUNNING","SUCCEEDED"][i]);
      if(i===0) expect(request.error).toBe(SOL_QUEUED_IMAGE_CANCELLED);
      expect((await prisma.generation.findUniqueOrThrow({where:{id:genIds[i]}})).status).toBe(request.status);
    }
  });
  it("shows frozen product copy evidence for poster, design and creative directions in Studio",async()=>{
    const {saveStudioProjectContext}=await import("../src/lib/studio-project-context");
    const {GET}=await import("../src/app/api/workspaces/[wsId]/projects/[projectId]/sol-poster-brief/route");
    const {p,scope,assetId,assetSha256}=await designProject();
    const sibling=await designProject();
    await prisma.projectAsset.create({data:{projectId:p.id,assetId:sibling.assetId,kind:"MEMBER",usageMode:"REFERENCE"}});
    const endpoint="/api/workspaces/"+ws+"/projects/"+p.id+"/sol-poster-brief";
    const handler=(request:Request)=>GET(request,{params:Promise.resolve({wsId:ws,projectId:p.id})});
    const poster={choices:{appearance:"商品正面",scene:"窗边陈列",detail:"展示提手"},model:"fixture"};
    const design={design:{items:[{title:"日常陈列",direction:"保留商品轮廓",ratio:"1:1"}]},model:"fixture"};
    const review={review:{directions:{items:["方向一","方向二","方向三"].map(title=>({title,idea:"画面构想"}))},
      recommendation:"核对构图",evidence:[],editInstruction:null,versionId:null,checkedHash:null},model:"fixture",audit:{skill:"product-imagery/v1"}};
    let revision=0;
    const save=async(product:string,approvedCopy:string)=>{
      await saveStudioProjectContext(ws,owner,p.id,{mutationId:randomUUID(),expectedRevision:revision,master:null,
        facts:{goal:"",audience:"",visualRequirements:"画面采用暖色",approvedCopy},materials:[{role:"PRODUCT",assetId:product,assetSha256}]});
      revision++;
    };
    const write=async(resultJson:typeof poster|typeof design|typeof review,message?:string)=>{
      const row=await createPosterBrief(ws,p.id,owner,{...scope,contextRevision:revision,mutationId:randomUUID(),...(message&&{conversation:{message}})});
      await prisma.asyncTask.update({where:{id:row.id},data:{status:"SUCCEEDED",resultJson}});
      return row.id;
    };
    const native=process.env.DEEPFLARE_V2_NATIVE_DISPATCH;
    vi.stubEnv("DEEPFLARE_V2_NATIVE_DISPATCH","1");
    try {
      await save(assetId,"陶瓷提手\n旧口号");
      const confirmed=await write(poster,"不要写「旧口号」");
      const filtered=await write(design,"不要写「陶瓷提手」，不要写「旧口号」");
      await save(assetId,"");
      const missing=await write(review);
      await save(sibling.assetId,"仅限另一商品的卖点");
      const otherProduct=await write(design);
      const before=await prisma.asyncTask.findUniqueOrThrow({where:{id:confirmed}});
      const old=JSON.parse(JSON.stringify(before.inputJson));
      delete old.productCopyMatched;
      await prisma.asyncTask.update({where:{id:confirmed},data:{inputJson:old}});
      const read=async()=>listPosterBriefs(ws,p.id,owner);
      const rows=await read();
      const byId=(id:string)=>rows.find(row=>row.id===id);
      expect(byId(confirmed)).toMatchObject({productCopyEvidence:{state:"confirmed",copy:"陶瓷提手"},contextRevision:1});
      expect(byId(filtered)).toMatchObject({productCopyEvidence:{state:"excluded"}});
      expect(byId(missing)).toMatchObject({productCopyEvidence:{state:"empty"}});
      expect(byId(otherProduct)).toMatchObject({productCopyEvidence:{state:"unmatched"}});
      expect(JSON.stringify(rows)).not.toContain("仅限另一商品的卖点");
      if(process.env.TEST_CHROME)await require("./sol-panel-browser.cjs")({workspaceId:ws,projectId:p.id,userId:owner,scope,endpoint,handler,
        exercise:async(page:import("playwright").Page,requests:unknown[])=>{
          const card=(id:string)=>page.locator('[data-brief-id="'+id+'"]');
          for(let pass=0;pass<2;pass++){
            await card(confirmed).getByText("陶瓷提手",{exact:true}).waitFor();
            await card(confirmed).getByText("商品文案依据 · 项目资料第 1 版",{exact:true}).waitFor();
            await card(filtered).getByText("本轮已排除这份商品资料中的全部确认文案。",{exact:true}).waitFor();
            await card(missing).getByText("本商品尚未填写已确认文案，方案中的卖点需核对。",{exact:true}).waitFor();
            await card(otherProduct).getByText("项目资料未单独关联本次选中的商品，卖点需核对。",{exact:true}).waitFor();
            expect(await card(missing).getByText("方向三",{exact:true}).count()).toBe(1);
            expect(await card(otherProduct).getByText(/仅限另一商品的卖点/).count()).toBe(0);
            await card(confirmed).getByRole("button",{name:"查看当前项目资料"}).click();
            expect(await page.evaluate(()=>Reflect.get(window,"openedProjectMaterials"))).toBe(true);
            if(!pass){await page.reload();await page.locator("summary").first().click();}
          }
          expect(requests).toHaveLength(0);
        }});
      await expect(listPosterBriefs(ws,p.id,other)).rejects.toThrow();
      await prisma.asyncTask.update({where:{id:confirmed},data:{inputJson:{...old,seenReferences:[{kind:"campaign",id:"unavailable",version:"b".repeat(64)}]}}});
      const stale=(await read()).find(row=>row.id===confirmed);
      expect(stale?.result).toBeNull();
      expect(stale?.productCopyEvidence).toBeUndefined();
      await prisma.asyncTask.update({where:{id:confirmed},data:{inputJson:old}});
      const oldEmpty=await prisma.asyncTask.findUniqueOrThrow({where:{id:missing}});
      const legacy=JSON.parse(JSON.stringify(oldEmpty.inputJson));
      delete legacy.productCopyMatched;
      await prisma.asyncTask.update({where:{id:missing},data:{inputJson:legacy}});
      await stopPosterWork(ws,p.id,owner,{action:"withdraw-brief",briefId:confirmed});
      const after=await read();
      expect(after.find(row=>row.id===missing)).toMatchObject({productCopyEvidence:{state:"unknown"}});
      const withdrawn=after.find(row=>row.id===confirmed);
      expect(withdrawn?.withdrawnAt).toBeTruthy();
      expect(withdrawn?.productCopyEvidence).toBeUndefined();
      expect(withdrawn?.result?.approvedCopy).toBe("");
    } finally {vi.stubEnv("DEEPFLARE_V2_NATIVE_DISPATCH",native);}
  });
  it("uses the saved user quantity when reading a completed model run",async()=>{
    const {briefId}=await fixture();
    const row=await prisma.asyncTask.findUniqueOrThrow({where:{id:briefId}});
    const stored=JSON.parse(JSON.stringify(row.inputJson));
    stored.input.conversation={message:"给我三个新品主图的创意方向"};
    const result={model:"local-fixture",audit:{skill:"design-research/v1"},review:{recommendation:"设计方向",
      editInstruction:null,versionId:null,checkedHash:null,evidence:[],directions:{requested:2,
        items:[{title:"柔光",idea:"用散射光表现材质"},{title:"细节",idea:"特写呈现表面纹理"}]}}};
    await prisma.asyncTask.update({where:{id:briefId},data:{inputJson:stored,resultJson:result}});
    const read=async()=>(await listPosterBriefs(ws,project,owner)).find(r=>r.id===briefId);
    expect(await read()).toMatchObject({status:"SUCCEEDED",goalStatus:"partial",deliveryCount:{requested:3,provided:2}});
    result.review.directions.items.push({title:"日常",idea:"在书桌上呈现产品尺度"});
    await prisma.asyncTask.update({where:{id:briefId},data:{resultJson:result}});
    expect(await read()).toMatchObject({goalStatus:"delivered",deliveryCount:{requested:3,provided:3}});
  });
  it("replays a single cancellation and refuses to cancel a claimed sibling",async()=>{
    const {briefId}=await fixture();
    const cancel=(role:string)=>stopPosterWork(ws,project,owner,{action:"cancel-queued-image",briefId,role});
    expect((await cancel("appearance")).withdrawnAt).toBeUndefined();
    await expect(cancel("appearance")).resolves.toHaveProperty("id",briefId);
    await expect(cancel("scene")).rejects.toMatchObject({status:409});
  });
  it.skipIf(!process.env.SOL_DSH_EXECUTABLE).each([
    "connection interruption","context limit","compacted checkpoint","invalid answer",
    "continued work","repeated continuation","color detail","legacy color detail","cancel revision","cancel named revision","conditional detail",
  ])(
    "keeps a clarification and selective text revision in the same authorized session after %s without image jobs",async(failureMode)=>{
    const {p,scope}=await designProject();
    const ruleId=id();
    const compacting=failureMode==="compacted checkpoint";
    const colorDetail=failureMode==="color detail" || failureMode==="legacy color detail";
    const followUp=colorDetail ? "红绸换成蓝绸，其余要求不变。" : failureMode==="repeated continuation" ? "继续" : undefined;
    const cancelRevision=failureMode==="cancel revision" || failureMode==="cancel named revision";
    const conditional=failureMode==="conditional detail";
    const invalid=failureMode==="invalid answer" || cancelRevision || conditional || failureMode==="continued work" || !!followUp;
    const resumeMessage=failureMode==="continued work" ? "继续刚才的工作" : "继续";
    // Force a fresh skill read on two paths so the old worker can actually return all three wrong edits.
    const reloadSkill=conditional || failureMode==="continued work" || failureMode==="color detail";
    let failingFollowUp=false;
    const revision=conditional ? "只改第二个方向。如果可以，把风换成断续的红绸。" :
      "只改第二个方向，把风换成断续的红绸。其他两个方向不要改。";
    const unfinished=invalid ? revision : "补充一个橱窗光线方向。";
    const testRoot=await mkdtemp(join(tmpdir(),"sol-text-directions-"));
    const home=join(testRoot,"worker-home");
    await mkdir(home);
    async function replaceWorkerHome(previous:string){
      await rename(home,join(testRoot,previous));
      await mkdir(home);
      expect(await readdir(home)).toEqual([]);
    }
    const original=[
      {title:"背光轮廓",idea:"以窗框分割侧面光线，完整保留商品的轮廓"},
      {title:"气流路径",idea:"让一条弧形纸带表现空气的流动"},
      {title:"时间切片",idea:"用不同时间的窗影串联同一商品"},
    ];
    const updated=colorDetail ? {title:"蓝绸间奏",idea:"用三段悬空蓝绸和留白表现缓急"}
      : {title:"红绸间奏",idea:"用三段悬空红绸和留白表现缓急"};
    const retitled={...updated,title:"风中红绸"};
    const historicalAnswer="旧助手答复里的独立标记 "+id().slice(0,8);
    const incoming:string[]=[];
    function expectRevisionPrompt(item:typeof updated){
      // Check the current request rather than trusting the persisted selection,
      // the preceding assistant response or a successful canned reply.
      const prompt=incoming.at(-1);
      expect(prompt).toContain("本轮文字改稿范围：");
      expect(prompt).toContain(item.idea);
      expect(prompt).toContain(JSON.stringify('"preserve":[1,3]').slice(1,-1));
      expect(prompt).not.toContain(original[0]!.idea);
      expect(prompt).not.toContain(original[2]!.idea);
      expect(prompt).not.toContain("意外重写一");
    }
    const restoredHistory:boolean[]=[];
    const checkpointMarker="COMPACTED_AUTHORIZED_REFERENCE_V1";
    let overflowSent=false;
    let summarySeenByColdWorker=false;
    const server=createServer(async(req,res)=>{
      const chunks:Buffer[]=[];for await(const chunk of req)chunks.push(Buffer.from(chunk));
      const messages=JSON.parse(Buffer.concat(chunks).toString()).messages as {role:string;content:unknown}[];
      const {prompt,tools}=currentDesignerTurn(messages);
      incoming.push(prompt);
      const summary=compacting && JSON.stringify(messages.at(-1)?.content).includes("acting as a compaction engine");
      const cached=JSON.stringify(messages).includes(checkpointMarker);
      if(compacting && prompt.includes("本轮设计需求（仅作设计参考）：只改第二个方向") && !overflowSent){
        overflowSent=true;
        res.writeHead(400,{"content-type":"application/json"}).end(JSON.stringify({error:{code:"context_length_exceeded",message:"maximum context length exceeded"}}));
        return;
      }
      if(compacting && prompt.includes("重开画布继续核对标题"))summarySeenByColdWorker=cached;
      const failedTurn=failingFollowUp || prompt.includes("本轮设计需求（仅作设计参考）："+unfinished);
      if(failedTurn && !invalid){
        if(failureMode==="context limit"){
          res.writeHead(400,{"Content-Type":"application/json"}).end(JSON.stringify({
            error:{code:"context_length_exceeded",message:"Invalid parameters"},
          }));
        }else res.destroy();
        return;
      }
      const revising=invalid ? !failedTurn && prompt.includes("本轮设计需求（仅作设计参考）："+resumeMessage) :
        prompt.includes("本轮设计需求（仅作设计参考）：只改第二个方向");
      if(revising && !tools)restoredHistory.push(messages.some(m=>m.role==="assistant" && JSON.stringify(m.content).includes(historicalAnswer)));
      const needsSkill=tools===0 && (!revising || reloadSkill);
      const question="橱窗和商品列表哪一个是主场景？";
      const result=failedTurn ? [] : prompt.includes("本轮设计需求（仅作设计参考）：先判断")
        ? {primarySkill:"product-imagery",question}
        : {primarySkill:"product-imagery",recommendation:revising?"按场景给出方向。":historicalAnswer,directions:{
          items:revising
            ? [{title:"意外重写一",idea:"不应代替第一稿"},prompt.includes("重开画布继续核对标题")?retitled:updated,{title:"意外重写三",idea:"不应代替第三稿"}] : original}};
      const skillCall=needsSkill && !summary;
      const delta=skillCall?{role:"assistant",tool_calls:[{index:0,id:"tool_skill",type:"function",function:{name:"skill",arguments:JSON.stringify({name:"product-imagery"})}}]}:
        {role:"assistant",content:summary?checkpointMarker:JSON.stringify(result)};
      res.writeHead(200,{"Content-Type":"text/event-stream"});
      for(const choice of [{delta,finish_reason:null},{delta:{},finish_reason:skillCall?"tool_calls":"stop"}])
        res.write("data: "+JSON.stringify({id:"fixture",model:"protocol",object:"chat.completion.chunk",created:1,choices:[{index:0,...choice}]})+"\n\n");
      res.end("data: [DONE]\n\n");
    });
    await new Promise<void>(done=>server.listen(0,"127.0.0.1",done));
    const solWork=await import("../src/lib/sol-agent-work");
    const inspect=vi.spyOn(solWork,"inspectSelectedImage").mockRejectedValue(new Error("本用例不得提交视觉检查"));
    try {
      const address=server.address();
      if(!address || typeof address==="string")throw new Error("missing test port");
      const gateway="http://127.0.0.1:"+address.port+"/v1";
      vi.stubEnv("SOL_DSH_HOME",home);vi.stubEnv("SOL_DSH_ENABLED","1");vi.stubEnv("DEEPFLARE_V2_NATIVE_DISPATCH","1");
      const bindOwner=()=>{
        bindTestPilot(owner,gateway,owner);
        if(compacting){
          const binding=JSON.parse(process.env.SOL_PILOT_TEXT_BINDING!);
          vi.stubEnv("SOL_PILOT_TEXT_BINDING",JSON.stringify({...binding,model:"deepseek-v4.1-flash"}));
        }
      };
      bindOwner();vi.stubEnv("SOL_DSH_MODEL_URL",gateway);vi.stubEnv("SOL_DSH_MODEL","protocol");
      await prisma.brandRule.create({data:{id:ruleId,workspaceId:ws,type:"color",status:"CONFIRMED",strength:"WEAK",summary:"背景偏好暖灰",value:{}}});
      const submit=async(message:string,parentId?:string)=>{
        const brief=await createPosterBrief(ws,p.id,owner,{...scope,mutationId:randomUUID(),conversation:{message,parentId}});
        await runPosterBrief(brief.id);
        return (await listPosterBriefs(ws,p.id,owner)).find(r=>r.id===brief.id)!;
      };
      const ledger=()=>prisma.solPilotUsage.findMany({where:{bindingId:owner},
        orderBy:{operation:"asc"},select:{operation:true,used:true}});
      const activeCheckpoint={workspaceId:ws,projectId:p.id,userId:owner,bindingId:owner};
      const first=await submit("先判断设计时需要我补充哪项资料。");
      expect(incoming.at(-1),first.error??"first turn").toContain("先判断设计时需要我补充哪项资料");
      expect(incoming.at(-1)).toContain("背景偏好暖灰");
      expect(incoming.at(-1)).toContain("WEAK 是可权衡的品牌偏好");
      expect(first.error).toBeNull();
      expect(first).toMatchObject({goalStatus:"waiting_user",conversation:{questionKind:"brief",audience:""}});
      const second=await submit("主场景是橱窗，请给三个主图创意方向。",first.id);
      expect(second).toMatchObject({goalStatus:"delivered",review:{recommendation:historicalAnswer,directions:{items:original}},
        conversation:{resumed:true,audience:"",question:null}});
      const previous=await prisma.solSessionCheckpoint.findFirstOrThrow({where:{...activeCheckpoint,taskId:second.id}});
      expect(previous.ciphertext.length).toBeGreaterThan(0);
      expect(Buffer.from(previous.ciphertext).includes(Buffer.from(historicalAnswer))).toBe(false);
      const priorPosts=incoming.length;
      expect(await ledger()).toEqual([{operation:"text",used:priorPosts}]);
      const otherBinding=owner+"-other";
      bindTestPilot(owner,gateway,otherBinding);
      try {
        await expect(createPosterBrief(ws,p.id,owner,{...scope,mutationId:randomUUID(),conversation:{
          message:"继续刚才的工作",parentId:second.id}})).rejects.toMatchObject({status:409});
        expect(await prisma.solPilotUsage.count({where:{bindingId:otherBinding}})).toBe(0);
      } finally {
        bindOwner();
      }
      expect(incoming).toHaveLength(priorPosts);
      expect(await prisma.asyncTask.count({where:{workspaceId:ws,refId:p.id,kind:"SOL_POSTER_BRIEF_V1"}})).toBe(2);
      if(compacting){
        const revised=await submit("只改第二个方向，把风换成断续的红绸。其他两个方向不要改。",second.id);
        expect(revised,revised.error??"compacted turn").toMatchObject({goalStatus:"delivered",conversation:{resumed:true},
          review:{directions:{items:[original[0],updated,original[2]]}}});
        expect(overflowSent).toBe(true);
        expectRevisionPrompt(original[1]!);
        expect(incoming).toHaveLength(priorPosts+3);
        expect(await ledger()).toEqual([{operation:"text",used:priorPosts+3}]);
        const journal=await prisma.asyncTask.findUniqueOrThrow({where:{id:revised.id}});
        expect(journal.inputJson).toMatchObject({executionEvidence:expect.arrayContaining([
          expect.objectContaining({event:expect.objectContaining({kind:"model_response",status:400})}),
          expect.objectContaining({event:expect.objectContaining({kind:"model_dispatch",purpose:"compaction"})}),
          expect.objectContaining({event:expect.objectContaining({kind:"context_compaction",phase:"summarized"})})])});
        const sealed=await prisma.solSessionCheckpoint.findUniqueOrThrow({where:{sessionId:previous.sessionId}});
        expect(sealed.taskId).toBe(revised.id);
        expect(Buffer.from(sealed.ciphertext).includes(Buffer.from(checkpointMarker))).toBe(false);
        await replaceWorkerHome("before-compacted-restore");
        const cold=await submit("只改第二个方向，重开画布继续核对标题。其他方向保留。",revised.id);
        expect(cold,cold.error??"cold worker restored compacted parent").toMatchObject({goalStatus:"delivered",
          conversation:{resumed:true},review:{directions:{items:[original[0],retitled,original[2]]}}});
        expect(summarySeenByColdWorker).toBe(true);
        expectRevisionPrompt(updated);
        expect(incoming.at(-1)).not.toContain(original[1]!.idea);
        expect(incoming).toHaveLength(priorPosts+4);
        const intact=await prisma.solSessionCheckpoint.findUniqueOrThrow({where:{sessionId:previous.sessionId}});
        expect(intact.taskId).toBe(cold.id);
        const damaged=Uint8Array.from(intact.ciphertext);
        damaged[damaged.length-1]=damaged[damaged.length-1]!^1;
        await prisma.solSessionCheckpoint.update({where:{sessionId:previous.sessionId},data:{ciphertext:damaged}});
        await replaceWorkerHome("before-damaged-compacted-restore");
        const rejected=await submit("继续核对刚才的设计。",cold.id);
        expect(rejected.status).toBe("FAILED");
        expect(incoming).toHaveLength(priorPosts+4);
        expect(await ledger()).toEqual([{operation:"text",used:priorPosts+4}]);
        expect(await prisma.studioGenerationRequest.count({where:{projectId:p.id}})).toBe(0);
        return;
      }
      const interrupted={...scope,mutationId:randomUUID(),conversation:{message:unfinished,parentId:second.id}};
      const failure=await createPosterBrief(ws,p.id,owner,interrupted);
      await runPosterBrief(failure.id);
      const failedTurn=(await listPosterBriefs(ws,p.id,owner))[0]!;
      expect(failedTurn).toMatchObject({id:failure.id,status:"FAILED",conversation:{resumed:true}});
      if(failureMode==="context limit"){
        expect(failedTurn.error).toContain(SOL_CONTEXT_RESUME_MESSAGE);
        const failedRecord=await prisma.asyncTask.findUniqueOrThrow({where:{id:failure.id}});
        expect(failedRecord.inputJson).toMatchObject({executionEvidence:expect.arrayContaining([
          expect.objectContaining({event:expect.objectContaining({kind:"model_response",status:400})}),
        ])});
      }
      // A normal answer and its tool-free repair both failed validation. Keep
      // the failed turn but release only unused slots. Interruptions stay held.
      let posts=invalid?3:1, charged=invalid?3:8;
      if(invalid){
        const stored=await prisma.asyncTask.findUniqueOrThrow({where:{id:failure.id}});
        expect(stored.inputJson,stored.error??"failed turn").toMatchObject({modelSteps:3,textReservations:[{state:"settled",reserved:8,released:5}],
          executionEvidence:expect.arrayContaining([expect.objectContaining({repair:true,
            event:{kind:"repair_outcome",result:"invalid",dispatchRecorded:true}})])});
      }
      expect(incoming).toHaveLength(priorPosts+posts);
      const held=await ledger();
      expect(held).toEqual([{operation:"text",used:priorPosts+charged}]);
      expect(await prisma.solSessionCheckpoint.findUnique({where:{sessionId:previous.sessionId}}))
        .toMatchObject({taskId:second.id,ciphertext:previous.ciphertext});
      await expect(createPosterBrief(ws,p.id,owner,interrupted)).resolves.toMatchObject({id:failure.id,status:"FAILED"});
      await runPosterBrief(failure.id);
      await expect(createPosterBrief(ws,p.id,owner,{...interrupted,mutationId:randomUUID()})).rejects.toMatchObject({status:409});
      expect(incoming).toHaveLength(priorPosts+posts);
      expect(await ledger()).toEqual(held);
      await replaceWorkerHome("before-resume");

      if(cancelRevision){
        const cancelled=await submit(failureMode==="cancel named revision" ? "取消对第二个方向的修改。" : "取消这次修改。",failure.id);
        expect(cancelled).toMatchObject({status:"SUCCEEDED",review:{recommendation:expect.stringContaining("已取消")}});
        expect(cancelled.review?.directions).toBeUndefined();
        expect(cancelled.planningRecord).toBeUndefined();
        expect(incoming).toHaveLength(priorPosts+posts);
        expect(await ledger()).toEqual(held);
        await replaceWorkerHome("after-cancellation");
        const next=await submit("再聊聊商品陈列",cancelled.id);
        expect(incoming.at(-1)).not.toContain("本轮文字改稿范围：");
        expect(next, next.error??"checkpoint after cancellation").toMatchObject({status:"SUCCEEDED",conversation:{resumed:true}});
        expect((await prisma.asyncTask.findUniqueOrThrow({where:{id:next.id}})).inputJson).not.toHaveProperty("directionScope");
        expect(await prisma.studioGenerationRequest.count({where:{projectId:p.id}})).toBe(0);
        return;
      }
      let parentId=failure.id;
      if(followUp){
        failingFollowUp=true;
        const extra=await submit(followUp,parentId);
        failingFollowUp=false;
        expect(extra).toMatchObject({status:"FAILED",conversation:{resumed:true}});
        parentId=extra.id;
        posts+=3; charged+=3;
        expect(incoming).toHaveLength(priorPosts+posts);
        expect(await ledger()).toEqual([{operation:"text",used:priorPosts+charged}]);
        if(failureMode==="legacy color detail"){
          // Pre-scope cards retained only the actual parent links and the raw requests.
          await prisma.$executeRaw`UPDATE "AsyncTask" SET "inputJson"="inputJson"-'directionScope'-'resumedDirection'
            WHERE "workspaceId"=${ws} AND id IN (${failure.id},${extra.id})`;
        }
        await replaceWorkerHome("before-second-resume");
      }
      const third=await submit(invalid?resumeMessage:revision,parentId);
      expectRevisionPrompt(original[1]!);
      expect(incoming.at(-1)).toContain(unfinished);
      if(invalid)expect(third.conversation?.designNotes).toContain(revision+"\n"+(colorDetail?followUp+"\n":"")+resumeMessage);
      if(colorDetail)expect(incoming.at(-1)).toContain(followUp);
      expect(third).toMatchObject({goalStatus:"delivered",review:{directions:{items:[original[0],updated,original[2]]}},conversation:{resumed:true}});
      expect(third.planningRecord?.parentId).toBe(second.id);
      expect(restoredHistory).toEqual([true]);
      const replyCost=reloadSkill?2:1;
      expect(incoming).toHaveLength(priorPosts+posts+replyCost);
      expect(third.planningRecord!.lastSequence!).toBeGreaterThan(second.planningRecord!.lastSequence!);
      expect(await ledger()).toEqual([{operation:"text",used:priorPosts+charged+replyCost}]);
      const saved=await prisma.asyncTask.findUniqueOrThrow({where:{id:third.id}});
      if(reloadSkill)expect(saved.resultJson).toMatchObject({audit:{skill:"product-imagery/v1",skills:["product-imagery"]}});
      else expect(saved.resultJson).toMatchObject({audit:{skill:"product-imagery/v1",skills:[],
        historicalSkill:{briefId:second.id,name:"product-imagery"}}});
      expect(saved.inputJson).toMatchObject({session:{id:previous.sessionId,resume:true},sessionParentId:second.id,
        input:{conversation:{parentId}},modelSteps:replyCost});
      if(colorDetail || conditional || failureMode==="continued work")
        expect(saved.inputJson).toMatchObject({directionScope:{briefId:second.id,ordinals:[2]}});
      const restored=await prisma.solSessionCheckpoint.findUniqueOrThrow({where:{sessionId:previous.sessionId}});
      expect(restored).toMatchObject({...activeCheckpoint,taskId:third.id});
      const reopen=await listPosterBriefs(ws,p.id,owner);
      expect(reopen.find(r=>r.id===second.id)?.review?.directions?.items).toEqual(original);
      expect(reopen.find(r=>r.id===third.id)?.review?.directions?.items).toEqual([original[0],updated,original[2]]);
      expect(await prisma.studioGenerationRequest.count({where:{projectId:p.id}})).toBe(0);
      if(followUp)return; // Five submissions have filled this fixture's one-minute window.
      const beforeMissing=await ledger(), requestsBeforeMissing=incoming.length;
      await replaceWorkerHome("before-invalid-checkpoint");
      const ciphertext=Uint8Array.from(restored.ciphertext);
      ciphertext[ciphertext.length-1]=ciphertext[ciphertext.length-1]!^1;
      await prisma.solSessionCheckpoint.update({where:{sessionId:previous.sessionId},data:{ciphertext}});
      const missing=await createPosterBrief(ws,p.id,owner,{...scope,mutationId:randomUUID(),conversation:{
        message:"继续审核刚才的方向和画布图片。",parentId:third.id,access:"review",inspectImage:true}});
      expect(missing.conversation?.resumed).toBe(true);
      await runPosterBrief(missing.id);
      const afterMissing=await listPosterBriefs(ws,p.id,owner);
      const blocked=afterMissing.find(r=>r.id===missing.id)!;
      expect(blocked.status).toBe("FAILED");
      expect(blocked.error).toContain("开始新需求");
      expect(afterMissing.find(r=>r.id===third.id)?.review?.directions?.items).toEqual([original[0],updated,original[2]]);
      const persisted=await prisma.asyncTask.findUniqueOrThrow({where:{id:missing.id}});
      expect(persisted.inputJson).not.toHaveProperty("modelSteps");
      expect(persisted.inputJson).not.toHaveProperty("visualAttempt");
      expect(inspect).not.toHaveBeenCalled();
      expect(await ledger()).toEqual(beforeMissing);
      expect(incoming).toHaveLength(requestsBeforeMissing);
      // Let one earlier submission leave the workspace's one-minute rate window.
      await prisma.asyncTask.update({where:{id:first.id},data:{createdAt:new Date(Date.now()-61_000)}});
      const fresh=await submit("请为当前商品另起一组主图方向。");
      expect(fresh).toMatchObject({status:"SUCCEEDED",conversation:{resumed:false},review:{directions:{items:original}}});
      const freshCheckpoint=await prisma.solSessionCheckpoint.findFirstOrThrow({where:{...activeCheckpoint,taskId:fresh.id}});
      expect(freshCheckpoint.sessionId).not.toBe(previous.sessionId);
      const postsBeforeStop=incoming.length;
      const ledgerBeforeStop=await ledger();

      const withdrawn=await stopPosterWork(ws,p.id,owner,{action:"withdraw-brief",briefId:second.id});
      expect(await prisma.solSessionCheckpoint.findUnique({where:{sessionId:previous.sessionId}})).toBeNull();
      const stop={action:"stop-session",briefId:third.id} as const;
      const stopped=await stopPosterWork(ws,p.id,owner,stop);
      const replay=await stopPosterWork(ws,p.id,owner,stop);
      const history=await listPosterBriefs(ws,p.id,owner);
      expect(stopped.sessionStopped).toBe(true);
      expect(replay.withdrawnAt).toBe(stopped.withdrawnAt);
      expect(history.find(r=>r.id===second.id)).toMatchObject({sessionStopped:true,withdrawnAt:withdrawn.withdrawnAt});
      expect((await stopPosterWork(ws,p.id,owner,{action:"stop-session",briefId:fresh.id})).sessionStopped).toBe(true);
      expect(await prisma.solSessionCheckpoint.findUnique({where:{sessionId:freshCheckpoint.sessionId}})).toBeNull();
      expect(await ledger()).toEqual(ledgerBeforeStop);
      expect(incoming).toHaveLength(postsBeforeStop);
    } finally {
      inspect.mockRestore();
      await new Promise<void>(done=>{server.close(()=>done());server.closeAllConnections();});
      await prisma.brandRule.deleteMany({where:{id:ruleId,workspaceId:ws}});
      if(dirname(resolve(testRoot))===resolve(tmpdir()))await rm(testRoot,{recursive:true,force:true});
    }
  },60_000);
  it("locates old plans past the first page without crossing project or author boundaries",async()=>{
    const {briefId}=await fixture();
    const first=await prisma.asyncTask.findUniqueOrThrow({where:{id:briefId}});
    const olderTime=new Date(first.createdAt.getTime()-10000);
    const ids=Array.from({length:22},()=>"spb_"+id()+id());
    await prisma.asyncTask.createMany({data:ids.map(id=>({id,workspaceId:ws,refId:project,kind:first.kind,
      status:"PENDING",createdAt:olderTime,inputJson:JSON.parse(JSON.stringify(first.inputJson)),expiresAt}))});
    const pages=await listPosterBriefs(ws,project,owner);
    const next=await listPosterBriefs(ws,project,owner,pages.at(-1)!.id);
    expect(pages).toHaveLength(20);
    expect(new Set([...pages,...next].filter(r=>ids.includes(r.id)).map(r=>r.id)).size).toBe(22);
    expect(next.some(r=>pages.some(p=>p.id===r.id))).toBe(false);
    await expect(listPosterBriefs(ws,project,owner,"spb_"+id()+id())).rejects.toMatchObject({status:404});
  });
  it("sends only the remaining approved copy to the company planner across turns",async()=>{
    const {saveStudioProjectContext}=await import("../src/lib/studio-project-context");
    const {ai}=await import("../src/lib/ai");
    const {p,scope,assetId,assetSha256}=await designProject();
    const allowed="陶瓷提手",excluded="停用的试点口号",instruction="不要写「"+excluded+"」";
    await saveStudioProjectContext(ws,owner,p.id,{mutationId:randomUUID(),expectedRevision:0,master:null,
      facts:{goal:"",audience:"日常用户",visualRequirements:"",approvedCopy:allowed+"\n"+excluded},
      materials:[{role:"PRODUCT",assetId,assetSha256}]});
    const native=process.env.DEEPFLARE_V2_NATIVE_DISPATCH,dsh=process.env.SOL_DSH_ENABLED;
    const company=vi.spyOn(ai,"solPosterBrief").mockResolvedValue({model:"fixture",choices:{appearance:"正面柔光",scene:"日常书桌",detail:"提手细节"}});
    try{
      vi.stubEnv("DEEPFLARE_V2_NATIVE_DISPATCH","1");vi.stubEnv("SOL_DSH_ENABLED","0");
      const submit=async(message:string,parentId?:string)=>{
        const brief=await createPosterBrief(ws,p.id,owner,{...scope,contextRevision:1,mutationId:randomUUID(),
          conversation:{message,parentId}});
        await runPosterBrief(brief.id);
        const saved=(await listPosterBriefs(ws,p.id,owner)).find(row=>row.id===brief.id)!;
        expect(saved.status,saved.error??"company brief").toBe("SUCCEEDED");
        return brief.id;
      };
      const first=await submit(instruction);
      await submit("沿用上面的要求，改成暖光",first);
      expect(company.mock.calls.map(([body])=>body.approvedCopy)).toEqual([allowed,allowed]);
      expect(company.mock.calls.map(([body])=>body.designNotes)).toEqual([instruction,instruction+"\n沿用上面的要求，改成暖光"]);
    }finally{
      company.mockRestore();vi.stubEnv("DEEPFLARE_V2_NATIVE_DISPATCH",native);vi.stubEnv("SOL_DSH_ENABLED",dsh);
    }
  });
  it.skipIf(!process.env.SOL_DSH_EXECUTABLE).each([
    ["product-imagery","main-image"],["product-detail","detail-modules"],["brand-campaign","channel-series"],
    ["brand-guidance","rule-conflicts"],["design-research","campaign-history"],["targeted-revision","layer-edit"],
  ])("runs the native %s skill through the project service",async(skill,scene)=>{
    const produced=["product-imagery","product-detail","brand-campaign"].includes(skill);
    const markers=skill==="product-detail"?await detailMarkers():undefined;
    const moduleHash=(i:number)=>markers?.[i+1]?.sha256??(i?"b":"c").repeat(64);
    const {p,scope,assetId,assetSha256}=await designProject(markers?.[0]);
    const term="样本"+id().slice(0,8);
    const nextTerm="复验案例"+id().slice(0,8);
    const excluded="停用的试点口号",allowed="陶瓷提手",instruction="不要写「"+excluded+"」";
    const userPackets:string[]=[],productResults:string[]=[];
    let namedReferenceReceipts:string[]=[];
    let modelRequests=0;
    let sawLibraryNotReady=false, sawResearchPause=false;
    let canvasTurn=false;
    let archiveTurn:"locate"|"edit"|undefined;
    let titleId="";
    const archiveReads:string[]=[],editObservations:string[]=[];
    const titlePreviews:string[]=[];
    const canvasObservations:string[]=[];
    const operations=[{id:scope.target.shapeId,action:"move",dx:32,dy:0}];
    if(skill==="brand-guidance"){
      const {saveStudioProjectContext}=await import("../src/lib/studio-project-context");
      const {saveEditorDocument}=await import("../src/lib/editor-documents");
      const {emptyOwnedDocument}=await import("../src/lib/owned-canvas-model");
      const {encodeOwnedCanvas}=await import("../src/lib/owned-canvas-codec");
      // A trusted sibling with the very same SHA must not inherit this product's context.
      const sibling=await designProject();
      await prisma.projectAsset.create({data:{projectId:p.id,assetId:sibling.assetId,kind:"MEMBER",usageMode:"REFERENCE"}});
      const doc=emptyOwnedDocument();
      doc.items=[assetId,sibling.assetId].map((assetId,i)=>({
        id:i?"shape:sibling":scope.target.shapeId,kind:"image",assetId,assetSha256,url:"/api/workspaces/"+ws+"/assets/"+assetId+"/raw",
        x:240*i,y:0,w:100,h:100,opacity:1,rotation:0,
      }));
      doc.items.push({id:"shape:copy",kind:"text",text:"保留原文",fontSize:24,x:0,y:130,w:250,h:40,rotation:0,opacity:1});
      const saved=await saveEditorDocument(ws,p.id,owner,{revision:scope.documentRevision,format:"novart-native-v1",
        mutationId:randomUUID(),canvas:await encodeOwnedCanvas(doc)});
      scope.documentRevision=saved.revision;
      await saveStudioProjectContext(ws,owner,p.id,{mutationId:randomUUID(),expectedRevision:scope.contextRevision,master:null,
        facts:{goal:"",audience:"办公人群",visualRequirements:"",approvedCopy:allowed+"\n"+excluded},materials:[{role:"PRODUCT",assetId,assetSha256}]});
      scope.contextRevision++;
    }
    const layoutNotes = ["活动海报 Logo 放在左侧。", "活动海报标题放在右侧。"];
    const layoutAdvice = "沿用两条确认经验，Logo 左置，标题右置。";
    const savedMemories: Awaited<ReturnType<typeof designMemories>> = [];
    const confirmLayoutMemory=async(note:string, memoryScope:"product"|"project"="project")=>{
      const confirmed=await designMemories(ws,p.id,owner,{action:"confirm",scope:memoryScope,category:"构图",mutationId:randomUUID(),note},
        memoryScope==="product" ? {assetId,assetSha256} : undefined);
      const entry=confirmed.find(item=>item.note===note);
      if(!entry) throw new Error("Missing confirmed project experience");
      savedMemories.push(entry);
      return entry;
    };
    if(skill==="design-research")await confirmLayoutMemory(layoutNotes[0]!,"product");
    if(skill==="design-research" || skill==="brand-campaign")await prisma.project.create({data:{workspaceId:ws,name:term,tags:["留白"],startDate:new Date(2025,1)}});
    if(skill==="design-research")await prisma.project.create({data:{workspaceId:ws,name:nextTerm,tags:["留白"],startDate:new Date(2025,2)}});
    const home=await mkdtemp(join(tmpdir(),"sol-library-check-"));
    const originalInspirationEnabled=process.env.INSPIRATION_ENABLED;
    const server=createServer(async(req,res)=>{
      modelRequests++;
      const chunks:Buffer[]=[];for await(const chunk of req)chunks.push(Buffer.from(chunk));
      const messages=JSON.parse(Buffer.concat(chunks).toString()).messages as {role:string;content:unknown}[];
      if(skill==="brand-guidance"){
        userPackets.push(messages.filter(m=>m.role==="user").map(m=>JSON.stringify(m.content)).join("\n"));
        productResults.push(...messages.filter(m=>m.role==="tool").map(m=>JSON.stringify(m.content)).filter(s=>s.includes("approvedCopy")));
      }
      const {prompt,tools:i,toolReceipts}=currentDesignerTurn(messages);
      const isResearchTurn=(message:string)=>skill==="design-research" && prompt.includes("本轮设计需求（仅作设计参考）："+message);
      const onlyOmni=isResearchTurn("仅查本工作区的案例库");
      const namedFollowup=isResearchTurn("请参考历史项目《"+nextTerm+"》");
      const searchOnly=isResearchTurn("查找历史案例 "+term);
      const useCurrent=isResearchTurn("用当前商品资料给建议");
      if(namedFollowup)namedReferenceReceipts=toolReceipts;
      if(onlyOmni && messages.some(m=>m.role==="tool" && JSON.stringify(m.content).includes("library_not_ready")))sawLibraryNotReady=true;
      const reviewing=skill==="brand-campaign" && prompt.includes("本轮设计需求（仅作设计参考）：读取刚才获准执行的任务结果");
      const revising=skill==="brand-campaign" && prompt.includes("本轮设计需求（仅作设计参考）：只改动第二项的墙色");
      const steps:[string,object][]=[];
      if(skill==="brand-campaign")steps.push(["skill",{name:"design-research"}],["skill",{name:"brand-guidance"}]);
      steps.push(["skill",{name:skill}]);
      if(!searchOnly && !useCurrent)steps.push(["read_skill_reference",{skill,scene}]);
      const reads=produced?["get_brand_context","get_selected_product","prepare_generation"]:
        skill==="targeted-revision"?["observe_canvas","read_work_result","inspect_visual","prepare_edit"]:
        skill==="brand-guidance"?["get_brand_context","get_selected_product"]:["get_project_context"];
      steps.push(...reads.map((name):[string,object]=>[name,{}]));
      if(namedFollowup)steps.push(["read_reference",{ref:"selected"}]);
      if((skill==="design-research" && !useCurrent) || skill==="brand-campaign")
        steps.push(["search_references",{kind:onlyOmni?"inspiration":"campaign",query:term}]);
      if(skill==="design-research" && !onlyOmni && !searchOnly && !useCurrent)
        steps.push(["read_reference",{ref:"selected"}],["search_design_memory",{query:"活动海报",category:"构图"}]);
      if(reviewing || revising){
        steps.length=0;
        steps.push(["skill",{name:revising?"targeted-revision":"design-critique"}],["observe_canvas",{}],["read_work_result",{}],["inspect_visual",{}]);
        if(revising)steps.push(["prepare_edit",{}]);
      }
      const layoutTurn=skill==="product-detail" && prompt.includes("本轮设计需求（仅作设计参考）：为勾选模块建议排版");
      if(layoutTurn) {
        steps.length=0;steps.push(["skill",{name:"targeted-revision"}],["observe_canvas",{}]);
      }
      const deepTopic=isResearchTurn("根据光影研究陈列设计");
      if(deepTopic){
        steps.length=0;
        steps.push(["skill",{name:"design-research"}],["search_references",{kind:"inspiration",mode:"fuzzy",query:"光影陈列",researchDepth:"deep"}]);
        if(toolReceipts.some(receipt=>receipt.includes("research_paused") && receipt.includes("queued")))sawResearchPause=true;
      }
      if(canvasTurn){
        steps.length=0;
        steps.push(["skill",{name:"targeted-revision"}],["observe_canvas",{}],["get_selected_product",{}],
          ["preview_objects",{operations:[...operations,{id:"shape:copy",action:"text",value:excluded}]}],
          ["preview_objects",{operations}]);
        if(i>=2 && i<=4)canvasObservations.push(toolReceipts.at(-1)!);
      }
      if(archiveTurn){
        steps.length=0;
        steps.push(["skill",{name:"targeted-revision"}],["observe_canvas",{}],["read_work_result",{}],
          ["query_objects",{mode:"find",kind:"text",text:"活动标题"}]);
        if(archiveTurn==="locate"){
          // A later frame lookup must not replace the two real matches. The
          // model cannot supply candidates, even on a text-only correction.
          steps.push(["query_objects",{mode:"read",id:titleId}],["query_objects",{mode:"find",kind:"frame"}]);
        }else{
          const title={id:titleId,action:"text",value:"午后清风"};
          steps.push(["preview_objects",{operations:[{...title,value:"自行发挥的标题"}]}],
            ["preview_objects",{operations:[title,{id:titleId,action:"move",dx:12,dy:0}]}],
            ["preview_objects",{operations:[title]}]);
          if(i>=5)titlePreviews.push(toolReceipts.at(-1)!);
        }
        if(i===2 && archiveTurn==="edit")editObservations.push(toolReceipts.at(-1)!);
        if(i===3)archiveReads.push(toolReceipts.at(-1)!);
      }
      const step=steps[i];
      const appliedBothNotes = skill === "design-research" && !onlyOmni &&
        toolReceipts.some(receipt => layoutNotes.every(note => receipt.includes(note)));
      const items=[{title:"第一项",direction:"商品正面，保留标志",scene,ratio:"4:5"},{title:"第二项",direction:"细节特写",scene,ratio:"16:9"}];
      const layoutFact=toolReceipts.some(receipt=>receipt.includes("members") && receipt.includes("align-center") && receipt.includes("frame"));
      const result=archiveTurn==="locate" ? {primarySkill:"targeted-revision",question:"模型列出的对象",candidates:[{id:"shape:invented"}]} :
        archiveTurn==="edit" ? {primarySkill:"targeted-revision",recommendation:"只改第二稿标题。",
          previewId:toolReceipts.at(-1)?.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/)?.[0]} :
        canvasTurn ? {primarySkill:"targeted-revision",recommendation:"只移动原商品。",
        previewId:toolReceipts.at(-1)?.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/)?.[0]}:
        layoutTurn ? (layoutFact ? {primarySkill:"targeted-revision",recommendation:"模块轮廓适合居中。",detailLayoutMode:"align-center"} : {question:"缺少模块尺寸。"}):
        reviewing?{recommendation:"两份已归档，尚未视觉核验",editInstruction:null}:
        revising?{recommendation:"核对墙色与主体",editInstruction:"只改动第二项的墙色，保留商品"}:
        produced?{primarySkill:skill,design:{items},...(skill==="brand-campaign" && {search:{kind:"campaign",query:term,year:null}})}:{primarySkill:skill,recommendation:appliedBothNotes?layoutAdvice:"检查留白与主体关系",editInstruction:null,
        ...(skill==="targeted-revision" && {layerChange:{kind:"opacity",value:0.6}}),
        ...(skill==="design-research" && !useCurrent && {search:{kind:onlyOmni?"inspiration":"campaign",query:term,year:null}})};
      const batch=step ? steps.slice(i,i+(produced && step[0]==="get_brand_context"?2:1)) : [];
      const delta=step?{role:"assistant",tool_calls:batch.map(([name,args],index)=>({index,id:"tool_"+(i+index),type:"function",function:{name,arguments:JSON.stringify(args)}}))}:
        {role:"assistant",content:JSON.stringify(result)};
      res.writeHead(200,{"Content-Type":"text/event-stream"});
      for(const choice of [{delta,finish_reason:null},{delta:{},finish_reason:step?"tool_calls":"stop"}])
        res.write("data: "+JSON.stringify({id:"fixture",model:"protocol",object:"chat.completion.chunk",created:1,choices:[{index:0,...choice}]})+"\n\n");
      res.end("data: [DONE]\n\n");
    });
    await new Promise<void>(done=>server.listen(0,"127.0.0.1",done));
    try{
      const address=server.address();if(!address || typeof address==="string")throw new Error("missing port");
      vi.stubEnv("SOL_DSH_HOME",home);vi.stubEnv("SOL_DSH_ENABLED","1");vi.stubEnv("DEEPFLARE_V2_NATIVE_DISPATCH","1");
      bindTestPilot(owner,"http://127.0.0.1:"+address.port+"/v1",owner);vi.stubEnv("SOL_DSH_MODEL_URL","http://127.0.0.1:"+address.port+"/v1");vi.stubEnv("SOL_DSH_MODEL","protocol");
      const access=skill==="targeted-revision"?"prepare-edit":produced?"suggest":"review";
      const start=await createPosterBrief(ws,p.id,owner,{...scope,mutationId:randomUUID(),conversation:{
        message:"审阅本项目设计需求 "+term+(skill==="brand-guidance"?"，"+instruction:""),audience:"办公人群",access}});
      if(skill==="design-research"){
        const whileQueued=await confirmLayoutMemory(layoutNotes[1]!);
        expect(Date.parse(whileQueued.confirmedAt)).toBeGreaterThan(Date.parse(start.createdAt));
      }
      await runPosterBrief(start.id);
      const row=(await listPosterBriefs(ws,p.id,owner))[0]!;
      expect(row.status,row.error??skill).toBe("SUCCEEDED");
      expect(row.planningRecord?.skill).toBe(skill+"/v1");
      expect(row.planningRecord?.toolReads).toContain("read_skill_reference");
      if(skill==="brand-guidance"){
        const snapshot=userPackets[0]!.split("本轮设计需求")[0]!;
        expect(snapshot).toContain("get_selected_product");expect(snapshot).toContain(allowed);expect(snapshot).not.toContain(excluded);
        expect(userPackets[0]).toContain(instruction);
        expect(productResults.length).toBeGreaterThan(0);
        for(const read of productResults){expect(read).toContain(allowed);expect(read).not.toContain(excluded);}

        const {submitSolObjects,readSolObjects,runSolObjects,approveSolObjects}=await import("../src/lib/sol-object-task");
        const {readCanvasBrief}=await import("../src/lib/sol-poster-brief");
        expect((await readCanvasBrief(ws,p.id,owner,row.id)).id).toBe(row.id);
        await expect(readCanvasBrief(ws,p.id,owner,"spb_"+"a".repeat(64))).rejects.toMatchObject({status:404});
        const request={action:"plan-objects",mutationId:randomUUID(),parentTaskId:row.id,revision:scope.documentRevision,
          selectedIds:[scope.target.shapeId],message:"沿用简报，把商品向右移动 32 像素"};
        const ledger=()=>prisma.solPilotUsage.findMany({where:{bindingId:owner},orderBy:{operation:"asc"}});
        const before=await ledger(),issued=modelRequests;
        for(const selectedIds of [["shape:sibling"],[scope.target.shapeId,"shape:sibling"]])
          await expect(submitSolObjects(ws,p.id,owner,{...request,selectedIds})).rejects.toMatchObject({status:409});
        expect(await readSolObjects(ws,p.id,owner)).toBeNull();
        const queued=await submitSolObjects(ws,p.id,owner,request);
        await expect(submitSolObjects(ws,p.id,owner,{...request,message:"移动另一张图"})).rejects.toMatchObject({status:409});
        expect(await ledger()).toEqual(before);
        expect(modelRequests).toBe(issued);

        canvasTurn=true;
        await runSolObjects(queued.id);
        const preview=await readSolObjects(ws,p.id,owner,queued.id);
        expect(preview,preview?.error??"brief to canvas").toMatchObject({status:"SUCCEEDED",parentTaskId:row.id,
          sourceBriefId:row.id,goal:expect.stringContaining(term),preview:{operations}});
        expect(preview?.execution).toBeUndefined();
        expect(preview?.visualReceipt).toBeUndefined();
        expect((await readSolObjects(ws,p.id,owner,undefined,row.id))?.id).toBe(queued.id);
        expect(canvasObservations).toHaveLength(3);
        for(const value of ["continuation",row.id,term,instruction])expect(canvasObservations[0]).toContain(value);
        expect(canvasObservations[0]).not.toMatch(/lastExecution|previewId|visualReceipt/);
        // The negative instruction belongs to the goal. It must never be promoted to approved copy.
        expect(canvasObservations[1]).toContain("approvedCopy");
        expect(canvasObservations[1]).toContain(allowed);
        expect(canvasObservations[1]).not.toContain(excluded);
        expect(canvasObservations[2]).toContain("excluded_copy");
        expect(canvasObservations[2]).not.toContain("previewId");

        // Withdrawal must invalidate an existing preview and both paths back to this brief.
        const spent=await ledger(),sent=modelRequests;
        expect(spent).toEqual([{bindingId:owner,operation:"text",used:sent}]);
        await stopPosterWork(ws,p.id,owner,{action:"withdraw-brief",briefId:row.id});
        await expect(approveSolObjects(ws,p.id,owner,{action:"approve-objects",id:queued.id,previewId:preview!.preview!.previewId}))
          .rejects.toMatchObject({status:409});
        for(const parentTaskId of [row.id,queued.id])
          await expect(submitSolObjects(ws,p.id,owner,{...request,parentTaskId,mutationId:randomUUID()})).rejects.toMatchObject({status:409});
        expect(await prisma.editorDocument.findUniqueOrThrow({where:{projectId:p.id}})).toMatchObject({revision:scope.documentRevision});
        expect(await ledger()).toEqual(spent);
        expect(modelRequests).toBe(sent);
      }
      if(skill==="design-research"){
        expect(row.references?.selected?.title).toBe(term);
        expect(row.references?.research?.[0]?.title).toBe(term);
        expect(row.planningRecord?.toolReads).toEqual(expect.arrayContaining(["search_references","read_reference","search_design_memory"]));
        expect(row.review?.recommendation).toBe(layoutAdvice);
        expect(row.memoryProduct).toEqual({assetId,assetSha256});
        expect(row.memoryEvidence).toHaveLength(2);
        expect(row.memoryEvidence).toEqual(expect.arrayContaining(savedMemories.map(entry =>
          expect.objectContaining({id:entry.id,version:1,scope:entry.scope}))));
        for (const reference of row.memoryEvidence!) expect(reference).not.toHaveProperty("note");
        const message="请参考历史项目《"+nextTerm+"》，给我构图建议。";
        const {kind:sourceKind,id:sourceId,version}=row.references!.selected!;
        const requestsBeforeConflict=modelRequests;
        for(const reference of [{kind:sourceKind,id:sourceId,version},"current-only"]){
          await expect(createPosterBrief(ws,p.id,owner,{...scope,mutationId:randomUUID(),conversation:{
            message,parentId:start.id,audience:"办公人群",access:"review",reference}})).rejects.toMatchObject({status:422});
        }
        expect((await listPosterBriefs(ws,p.id,owner)).map(item=>item.id)).toEqual([start.id]);
        expect(modelRequests).toBe(requestsBeforeConflict);
        const local=await createPosterBrief(ws,p.id,owner,{...scope,mutationId:randomUUID(),conversation:{
          message:"用当前商品资料给建议",parentId:start.id,audience:"办公人群",access:"review",reference:"current-only"}});
        await runPosterBrief(local.id);
        const localRow=(await listPosterBriefs(ws,p.id,owner))[0]!;
        expect(localRow,localRow.error??"current project only").toMatchObject({id:local.id,status:"SUCCEEDED",references:{currentOnly:true}});
        const named=await createPosterBrief(ws,p.id,owner,{...scope,mutationId:randomUUID(),conversation:{
          message,parentId:local.id,audience:"办公人群",access:"review"}});
        expect(named.conversation?.resumed).toBe(true);
        await runPosterBrief(named.id);
        const namedRow=(await listPosterBriefs(ws,p.id,owner)).find(item=>item.id===named.id)!;
        expect(namedRow.status,namedRow.error??"named reference").toBe("SUCCEEDED");
        expect(namedRow.references?.selected?.title).toBe(nextTerm);
        expect(namedRow.references?.research?.map(item=>item.title)).toEqual([nextTerm]);
        expect(namedRow.memoryProduct).toEqual(row.memoryProduct);
        const [beforeLookup,lookup,read]=namedReferenceReceipts.slice(3,6);
        expect(beforeLookup).toContain("search_required");
        expect(beforeLookup).toContain(nextTerm);
        expect(beforeLookup).not.toContain(term);
        expect(lookup).toContain(nextTerm);
        expect(read).toContain(nextTerm);
        // A later personal preference changes the execution scope. It cannot erase an already delivered design.
        await designMemories(ws,p.id,owner,{action:"confirm",scope:"personal",category:"审稿经验",
          mutationId:randomUUID(),note:"海报副标题使用短句。"});
        const historical=(await listPosterBriefs(ws,p.id,owner)).find(item=>item.id===row.id)!;
        expect(historical).toMatchObject({memoryStale:true,memoryHistory:[row.review!.recommendation],result:null});
        expect(historical.review).toBeUndefined();
        const {GET}=await import("../src/app/api/workspaces/[wsId]/projects/[projectId]/sol-poster-brief/route");
        const endpoint="/api/workspaces/"+ws+"/projects/"+p.id+"/sol-poster-brief";
        const handler=(request:Request)=>GET(request,{params:Promise.resolve({wsId:ws,projectId:p.id})});
        const historyResponse=()=>handler(new Request("http://127.0.0.1:26490"+endpoint,{headers:{"X-Novart-User":owner}}));
        const historicalCard=async()=>{
          const response=await historyResponse();
          expect(response.status).toBe(200);
          const rows:Awaited<ReturnType<typeof listPosterBriefs>>=await response.json();
          return rows.find(item=>item.id===row.id);
        };
        const addedNote="出口画面的注释建议用短句。";
        const memories=await designMemories(ws,p.id,owner,{action:"confirm",scope:"project",category:"审稿经验",
          mutationId:randomUUID(),note:addedNote});
        const added=memories.find(entry=>entry.note===addedNote)!;
        const historicalView={memoryStale:true,goalStatus:"waiting_user",memoryHistory:[row.review!.recommendation],result:null};
        expect(await historicalCard()).toMatchObject(historicalView);
        // One original record and one later confirmation can share a PostgreSQL millisecond.
        await prisma.solDesignMemory.update({where:{id:added.id},data:{createdAt:new Date(savedMemories[1]!.confirmedAt)}});
        expect(await historicalCard()).toMatchObject(historicalView);
        const stored=await prisma.asyncTask.findUniqueOrThrow({where:{id:row.id},select:{inputJson:true}});
        const {requireBriefMemoryScope}=await import("../src/lib/sol-memory");
        await expect(requireBriefMemoryScope(prisma,ws,p.id,owner,stored.inputJson)).rejects.toMatchObject({status:409});
        await prisma.brandWorkspace.update({where:{id:ws},data:{ownerId:other}});
        try {
          const denied=await historyResponse();
          expect([403,404]).toContain(denied.status);
          expect(await denied.text()).not.toContain(row.review!.recommendation);
        } finally {
          await prisma.brandWorkspace.update({where:{id:ws},data:{ownerId:owner}});
        }
        const newRule=await prisma.brandRule.create({data:{workspaceId:ws,type:"color",strength:"FORBIDDEN",
          status:"CONFIRMED",summary:"禁止红色背景",value:{}}});
        expect(await historicalCard()).not.toHaveProperty("memoryHistory");
        await prisma.brandRule.delete({where:{id:newRule.id}});
        await prisma.solDesignMemory.update({where:{id:savedMemories[0]!.id},data:{revision:2}});
        expect(await historicalCard()).not.toHaveProperty("memoryHistory");
        await prisma.solDesignMemory.update({where:{id:savedMemories[0]!.id},data:{revision:1}});
        expect(await historicalCard()).toMatchObject(historicalView);
        const withdrawOriginal=()=>designMemories(ws,p.id,owner,{action:"withdraw",id:savedMemories[0]!.id});
        if(process.env.TEST_CHROME){
          await require("./sol-panel-browser.cjs")({workspaceId:ws,projectId:p.id,userId:owner,scope,endpoint,handler,
            exercise:async(page:import("playwright").Page,requests:unknown[])=>{
              const card=page.locator('[data-brief-id="'+row.id+'"]');
              const advice=card.getByText(row.review!.recommendation,{exact:true});
              const historyNotice=card.getByText("设计经验已更新。可以回看当时的建议，继续设计时请重新确认。",{exact:true});
              const reopen=async()=>{
                await page.reload();
                await page.locator("summary").first().click();
              };
              await advice.waitFor();
              await historyNotice.waitFor();
              await reopen();
              await advice.waitFor();
              // Stale advice stays read-only; the latest turn still offers the session stop.
              expect(await card.getByRole("button").allTextContents()).toEqual([]);
              const latestCard=page.locator('[data-brief-id="'+named.id+'"]');
              await latestCard.getByRole("button",{name:"终止这项设计任务",exact:true}).waitFor();
              await withdrawOriginal();
              await reopen();
              await card.getByText("本轮可用的设计经验或对应品牌规范已更新。请重新查找后继续。",{exact:true}).waitFor();
              expect(await advice.count()).toBe(0);
              expect(await historyNotice.count()).toBe(0);
              expect(requests).toHaveLength(0);
            }});
        } else await withdrawOriginal();
        const remaining = await searchConfirmedDesignMemories(ws, p.id, owner, {query:"活动海报",category:"构图"});
        expect(remaining.matches.map(entry => entry.id)).toEqual([savedMemories[1]!.id]);
        const stale=(await listPosterBriefs(ws,p.id,owner)).find(item=>item.id===row.id)!;
        expect(stale).toMatchObject({memoryStale:true,goalStatus:"waiting_user",result:null});
        expect(stale.review).toBeUndefined();
        expect(stale).not.toHaveProperty("memoryHistory");
        const next=await createPosterBrief(ws,p.id,owner,{...scope,mutationId:randomUUID(),conversation:{message:"沿用当前资料",parentId:named.id}});
        expect(next.conversation?.resumed).toBe(false);
        await stopPosterWork(ws,p.id,owner,{action:"stop-session",briefId:next.id});
        // The independent probes start in a later minute than the opening two turns.
        await prisma.asyncTask.updateMany({where:{id:{in:[start.id,local.id]}},data:{createdAt:new Date(Date.now()-61_000)}});
      }
      if(skill==="brand-campaign"){
        expect(row.planningRecord?.skills).toEqual(["design-research","brand-guidance","brand-campaign"]);
        const persisted=await prisma.asyncTask.findUniqueOrThrow({where:{id:start.id}});
        const {modelSteps,tracePasses}=persisted.inputJson as unknown as {modelSteps:number;tracePasses:{calls:number;tools:string[]}[]};
        expect(tracePasses).toHaveLength(1);
        expect(tracePasses.reduce((sum,pass)=>sum+pass.calls,0)).toBe(modelSteps);
        expect(tracePasses.every(pass=>pass.tools.includes("prepare_generation"))).toBe(true);
      }
      expect(await prisma.studioGenerationRequest.count({where:{projectId:p.id}})).toBe(0);
      if(produced){
        expect(row.design?.items.map(item=>item.ratio)).toEqual(["4:5","16:9"]);
        const inspectInCanvas=async(mode:"planned"|"accepted")=>{
          if(!process.env.TEST_CHROME || skill!=="product-detail")return;
          const {GET,POST}=await import("../src/app/api/workspaces/[wsId]/projects/[projectId]/sol-poster-brief/route");
          const handler=(r:Request)=>(r.method==="POST"?POST:GET)(r,{params:Promise.resolve({wsId:ws,projectId:p.id})});
          await require("./sol-panel-browser.cjs")({workspaceId:ws,projectId:p.id,userId:owner,scope,
            endpoint:"/api/workspaces/"+ws+"/projects/"+p.id+"/sol-poster-brief",handler,
            exercise:async(page:import("playwright").Page,requests:unknown[])=>{
              await page.getByText(mode==="planned"?"预览逐稿生成输入（不调用模型）":"核对归档稿生成输入",{exact:true}).click();
              await page.getByRole("heading",{name:"第 2 稿 · 第二项"}).waitFor();
              const detail=page.locator("section").filter({has:page.getByRole("heading",{name:"第 2 稿 · 第二项"})}).last();
              await detail.getByText(mode==="planned"?"待确认生成输入全文":"当时受理的生成输入全文",{exact:true}).click();
              expect(await detail.locator("pre").textContent()).toContain("细节特写");
              if(mode==="accepted")expect(await detail.textContent()).toContain("图片 SHA-256 "+moduleHash(1));
              expect(requests).toEqual([expect.objectContaining({action:"audit-generation-inputs",mode})]);
            }});
        };
        await inspectInCanvas("planned");
        const cmd={...scope,briefId:row.id,action:"confirm-set",returnResult:skill==="brand-campaign"};
        const first=await confirmPosterSet(ws,p.id,owner,cmd), again=await confirmPosterSet(ws,p.id,owner,cmd);
        expect(first.requests.map(r=>r.requestId)).toEqual(again.requests.map(r=>r.requestId));
        const current=(await listPosterBriefs(ws,p.id,owner))[0]!;
        expect(current.deliveries).toHaveLength(2);
        const jobs=await prisma.studioGenerationRequest.findMany({where:{projectId:p.id}});
        expect(jobs.map(j=>(j.sizeSelection as {ratioKey:string}).ratioKey).sort()).toEqual(["16:9","4:5"]);
        if(skill==="product-detail" || skill==="brand-campaign"){
          const assemble={...scope,briefId:row.id,action:"prepare-canvas"};
          await expect(prepareSolCanvas(ws,p.id,owner,assemble)).rejects.toMatchObject({status:409});
          for(const [index,job] of first.requests.entries()){
            const outputId=id(),assetId=id(),versionId=id(),url="/api/workspaces/"+ws+"/assets/"+assetId+"/raw";
            await prisma.studioGenerationRequest.update({where:{id:job.requestId},data:{status:"SUCCEEDED"}});
            await prisma.generationVersion.create({data:{id:versionId,generationId:job.generationId,imageUrl:url,width:100,height:100,params:{}}});
            await prisma.asset.create({data:{id:assetId,workspaceId:ws,category:"PRODUCT",mimeType:"image/png",fileName:"module.png",sizeBytes:markers?.[index+1]?.png.length??100,url,storageKey:assetId,generationVersionId:versionId,projectLinks:{create:{projectId:p.id}}}});
            await prisma.studioGenerationOutput.create({data:{id:outputId,requestId:job.requestId,workspaceId:ws,projectId:p.id,index:0,widthHint:100,heightHint:100,params:{studioPostprocess:{brandRules:[],watermarkOverlays:[]}},expiresAt}});
            await prisma.studioGeneratedMaterial.create({data:{outputId,requestId:job.requestId,workspaceId:ws,projectId:p.id,userId:owner,status:"SUCCEEDED",objectKey:assetId,assetId,versionId,sha256:moduleHash(index),width:100,height:100,mimeType:"image/png",expiresAt}});
          }
          if(skill==="product-detail"){
            const {GET,POST}=await import("../src/app/api/workspaces/[wsId]/projects/[projectId]/sol-poster-brief/route");
            const post=(body:unknown,projectId=p.id)=>POST(new Request("http://localhost/api/workspaces/"+ws+"/projects/"+projectId+"/sol-poster-brief",{
              method:"POST",headers:{"X-Novart-User":owner,"Content-Type":"application/json"},body:JSON.stringify(body),
            }),{params:Promise.resolve({wsId:ws,projectId})});
            const before=await prepareSolCanvas(ws,p.id,owner,assemble);
            expect(before).toMatchObject({kind:"detail",modules:[{title:"第一项"},{title:"第二项"}]});
            const header=async()=>{const res=await GET(new Request("http://localhost/brief",{headers:{"X-Novart-User":owner}}),
              {params:Promise.resolve({wsId:ws,projectId:p.id})});
              expect(res.status).toBe(200);return res.headers;};
            const issued=modelRequests;
            expect(issued).toBeGreaterThan(0);
            const ledger=()=>prisma.solPilotUsage.findMany({where:{bindingId:owner},orderBy:{operation:"asc"}});
            const usage=await ledger();
            const canvasRequest={action:"plan-objects",mutationId:randomUUID(),selectedIds:[],
              message:"列出标题",revision:scope.documentRevision};
            const canvasStatus=()=>GET(new Request("http://localhost/brief?canvasTask=&canvasMutation="+canvasRequest.mutationId,
              {headers:{"X-Novart-User":owner}}),{params:Promise.resolve({wsId:ws,projectId:p.id})});
            expect((await canvasStatus()).headers.get("X-Sol-Canvas-Submit")).toBe("ready");
            vi.stubEnv("SOL_PILOT_BINDING_ID","");
            try {
              const rejected=await post(canvasRequest);
              expect(rejected.status).toBe(503);
              expect(await rejected.json()).toMatchObject({code:"SOL_CANVAS_NOT_SUBMITTED",mutationId:canvasRequest.mutationId});
              const stillReadable=await canvasStatus();
              expect(stillReadable.headers.get("X-Sol-Canvas-Submit")).toBe("paused");
              expect(await stillReadable.json()).toBeNull();
              expect(await ledger()).toEqual(usage);
              expect(modelRequests).toBe(issued);
              vi.stubEnv("DEEPFLARE_V2_NATIVE_DISPATCH","paused");
              vi.stubEnv("SOL_DSH_ENABLED","0");
              const closed=await post(assemble);
              expect(closed.status).toBe(200);
              expect(await closed.json()).toEqual(before);
              await inspectInCanvas("accepted");
              const caps=await header();
              expect(caps.get("X-Sol-Pilot")).toBe("0");
              expect(caps.get("X-Sol-Detail-Layout")).toBe("1");
              expect((await post({...assemble,documentRevision:scope.documentRevision+1})).status).toBe(409);
              expect((await post(assemble,project)).status).toBe(409);
              await expect(prepareSolCanvas(ws,p.id,other,assemble)).rejects.toMatchObject({status:403});
              const artifact=await prisma.studioGeneratedMaterial.findFirstOrThrow({where:{requestId:first.requests[1]!.requestId}});
              // An older request can have one good image while its second output is still missing.
              const partial=await prisma.studioGenerationOutput.create({data:{id:id(),requestId:artifact.requestId,workspaceId:ws,projectId:p.id,
                index:1,widthHint:100,heightHint:100,params:{},expiresAt}});
              expect((await post(assemble)).status).toBe(409);
              await prisma.studioGenerationOutput.delete({where:{id:partial.id}});
              await prisma.asset.update({where:{id:artifact.assetId!},data:{deprecatedAt:new Date()}});
              expect((await post(assemble)).status).toBe(409);
              await prisma.asset.update({where:{id:artifact.assetId!},data:{deprecatedAt:null}});
              await prisma.project.update({where:{id:p.id},data:{archivedAt:new Date()}});
              expect((await header()).get("X-Sol-Detail-Layout")).toBe("0");
              expect((await post(assemble)).status).toBe(409);
              await prisma.project.update({where:{id:p.id},data:{archivedAt:null}});
              await prisma.brandWorkspace.update({where:{id:ws},data:{ownerId:other}});
              const viewer=await prisma.membership.create({data:{userId:owner,workspaceId:ws,role:"VIEWER"}});
              try {
                expect((await header()).get("X-Sol-Detail-Layout")).toBe("0");
                expect((await post(assemble)).status).toBe(403);
              } finally {
                await prisma.brandWorkspace.update({where:{id:ws},data:{ownerId:owner}});
                await prisma.membership.delete({where:{id:viewer.id}});
              }
              vi.stubEnv("SOL_PILOT_USER_ID",other);
              expect((await header()).get("X-Sol-Detail-Layout")).toBe("0");
              expect((await post(assemble)).status).toBe(403);
              expect(await ledger()).toEqual(usage);
              expect(await prisma.studioGenerationRequest.count({where:{projectId:p.id}})).toBe(2);
              expect(modelRequests).toBe(issued);
            } finally {
              vi.stubEnv("SOL_PILOT_USER_ID",owner);
              vi.stubEnv("SOL_PILOT_BINDING_ID",owner);
              vi.stubEnv("DEEPFLARE_V2_NATIVE_DISPATCH","1");
              vi.stubEnv("SOL_DSH_ENABLED","1");
            }
            await returnSolResults();
            expect((await listPosterBriefs(ws,p.id,owner)).map(entry=>entry.id)).toEqual([row.id]);
            if(process.env.TEST_CHROME){
              const {GET,POST}=await import("../src/app/api/workspaces/[wsId]/projects/[projectId]/sol-poster-brief/route");
              const handler=(r:Request)=>(r.method==="POST"?POST:GET)(r,{params:Promise.resolve({wsId:ws,projectId:p.id})});
              const settings=await import("../src/lib/settings");
              const config=await settings.getEffectiveStorage();
              const storage=vi.spyOn(settings,"getEffectiveStorage");
              const browser={workspaceId:ws,projectId:p.id,userId:owner,scope,
                endpoint:"/api/workspaces/"+ws+"/projects/"+p.id+"/sol-poster-brief",handler};
              try {
                storage.mockResolvedValue({...config,configured:false});
                expect(JSON.parse((await header()).get("X-Sol-Pilot-Budget")!).edit.state).toBe("requires_storage");
                await require("./sol-panel-browser.cjs")({...browser,exercise:async(page:import("playwright").Page,requests:unknown[])=>{
                  await page.getByText(/改图暂不可用/).first().waitFor();
                  expect(await page.getByRole("button",{name:"修改这张图",exact:true}).count()).toBe(0);
                  expect(requests).toHaveLength(0);
                }});
                // These two images are archived fixtures; exercise edit selection with the required storage capability.
                storage.mockResolvedValue({...config,configured:true});
                expect(JSON.parse((await header()).get("X-Sol-Pilot-Budget")!).edit.state).toBe("available");
                await require("./sol-panel-browser.cjs")({...browser,detail:true});
              } finally {
                storage.mockRestore();
              }
            }
            // Exercise the saved document and scoped archives together at the route boundary.
            const {decodeOwnedCanvas,encodeOwnedCanvas}=await import("../src/lib/owned-canvas-codec");
            const {placeSolDesign,solDetailFrameId}=await import("../src/components/owned-canvas/sol-design-placement");
            const currentDocument=await prisma.editorDocument.findUniqueOrThrow({where:{projectId:p.id}});
            const source=await decodeOwnedCanvas(currentDocument.canvas);
            const boundSource={...source,items:source.items.map(item=>item.id===scope.target.shapeId?
              {...item,assetId,assetSha256:scope.target.assetSha256}:item)};
            if (before.kind!=="detail") throw new Error("Expected detail archive");
            const placed=placeSolDesign(boundSource,ws,row,before);
            const saved=await prisma.editorDocument.update({where:{projectId:p.id},data:{
              canvas:await encodeOwnedCanvas(placed),revision:{increment:1}}});
            const command={...assemble,documentRevision:saved.revision,detailLayout:{mode:"align-center",indices:[0,1]}};
            const arranged=await post(command);
            expect(arranged.status).toBe(200);
            expect(await arranged.json()).toMatchObject({kind:"detail-layout",layout:command.detailLayout,
              modules:before.modules.map(({image},index)=>({index,assetId:image.assetId,assetSha256:image.assetSha256,versionId:image.versionId}))});
            expect((await post({...command,documentRevision:saved.revision-1})).status).toBe(409);
            const scopeSelection={briefId:row.id,indices:[0,1]};
            const planInput={...scope,documentRevision:saved.revision,mutationId:randomUUID(),conversation:{message:"为勾选模块建议排版",
              access:"prepare-edit",nativeCanvasOnly:true,detailSelection:scopeSelection}};
            const selectPlan=await createPosterBrief(ws,p.id,owner,planInput);
            await runPosterBrief(selectPlan.id);
            const offered=(await listPosterBriefs(ws,p.id,owner)).find(receipt=>receipt.id===selectPlan.id)!;
            expect(offered.status,offered.error??"missing plan").toBe("SUCCEEDED");
            expect(offered.review).toMatchObject({detailLayoutProposal:{...scopeSelection,mode:"align-center"},editInstruction:null});
            expect(offered.planningRecord?.toolReads).toContain("observe_canvas");
            expect((await post({...command,layoutProposalId:selectPlan.id})).status).toBe(200);
            expect((await post({...command,layoutProposalId:selectPlan.id,detailLayout:{...command.detailLayout,mode:"align-left"}})).status).toBe(409);
            expect((await post({...command,layoutProposalId:selectPlan.id,detailLayout:{...command.detailLayout,indices:[1,0]}})).status).toBe(409);
            expect((await prisma.editorDocument.findUniqueOrThrow({where:{projectId:p.id}})).revision).toBe(saved.revision);
            const lastImage=solDetailFrameId(row.id)+"_image_1";
            const changed={...placed,items:placed.items.map(item=>item.id===lastImage?{...item,versionId:"manually_replaced"}:item)};
            const replaced=await prisma.editorDocument.update({where:{projectId:p.id},data:{
              canvas:await encodeOwnedCanvas(changed),revision:{increment:1}}});
            expect((await post({...command,documentRevision:replaced.revision})).status).toBe(409);
            expect((await post({...command,documentRevision:replaced.revision,layoutProposalId:selectPlan.id})).status).toBe(409);
            await expect(createPosterBrief(ws,p.id,owner,{...planInput,documentRevision:replaced.revision,mutationId:randomUUID()})).rejects.toMatchObject({status:409});

            // Same two archived files. A manual move and ambiguous titles must survive
            // a fresh DSH turn and a single atomic write from the explicitly chosen brief.
            const {readEditorDocument,saveEditorDocument}=await import("../src/lib/editor-documents");
            const {submitSolObjects,readSolObjects,runSolObjects,approveSolObjects}=await import("../src/lib/sol-object-task");
            const left=solDetailFrameId(row.id)+"_title_0";
            titleId=solDetailFrameId(row.id)+"_title_1";
            const manual={...placed,items:placed.items.map(item=>item.id===scope.target.shapeId?{...item,x:72}:
              [left,titleId].includes(item.id)?{...item,text:"活动标题"}:item)};
            const edited=await saveEditorDocument(ws,p.id,owner,{revision:replaced.revision,format:"novart-native-v1",
              mutationId:randomUUID(),canvas:await encodeOwnedCanvas(manual)});
            const commandBase={action:"plan-objects",revision:edited.revision,selectedIds:[scope.target.shapeId]};
            archiveTurn="locate";
            const message="请先列出两处「活动标题」让我选择，指定后只把该处文字改为「午后清风」，其他对象和排版不动。";
            const ask=await submitSolObjects(ws,p.id,owner,{...commandBase,message,
              mutationId:randomUUID(),parentTaskId:row.id,requery:true});
            await runSolObjects(ask.id);
            const answer=await readSolObjects(ws,p.id,owner,ask.id);
            expect(answer,answer?.error??"archive question").toMatchObject({status:"SUCCEEDED",sourceBriefId:row.id,
              editIntent:{message},question:expect.stringContaining("选择"),candidates:[{id:left},{id:titleId}]});
            expect(answer?.preview).toBeUndefined();
            expect(answer?.recoverablePreviewId).toBeUndefined();
            const lookup=await prisma.asyncTask.findUniqueOrThrow({where:{id:ask.id}});
            expect(lookup.inputJson).toMatchObject({modelSteps:7,executionEvidence:expect.arrayContaining([
              expect.objectContaining({event:expect.objectContaining({kind:"invalid_output"})}),
              expect.objectContaining({event:expect.objectContaining({kind:"repair_outcome",result:"local",dispatchRecorded:false})}),
            ])});
            const beforeChoice=modelRequests;
            for(const candidateId of [undefined,scope.target.shapeId,"shape:invented"]){
              await expect(submitSolObjects(ws,p.id,owner,{...commandBase,message:"第二个",
                mutationId:randomUUID(),parentTaskId:ask.id,candidateId})).rejects.toMatchObject({status:409});
            }
            expect(modelRequests).toBe(beforeChoice);
            expect((await readEditorDocument(ws,p.id,owner)).revision).toBe(edited.revision);
            archiveTurn="edit";
            const choose=await submitSolObjects(ws,p.id,owner,{...commandBase,message:"第二个",
              mutationId:randomUUID(),parentTaskId:ask.id,candidateId:titleId});
            await runSolObjects(choose.id);
            const ready=await readSolObjects(ws,p.id,owner,choose.id);
            expect(ready,ready?.error??"archive preview").toMatchObject({status:"SUCCEEDED",sourceBriefId:row.id,
              goal:expect.stringContaining(term),preview:{changes:[{after:{id:titleId,text:"午后清风"}}]}});
            expect(editObservations).toHaveLength(1);
            expect(titlePreviews).toHaveLength(3);
            for(const denied of titlePreviews.slice(0,2)){
              expect(denied).toContain("candidate_mismatch");
              expect(denied).not.toContain("previewId");
            }
            for(const required of [term,"editRequest",message,titleId])
              expect(editObservations[0]).toContain(required);
            expect(archiveReads).toHaveLength(2);
            for(const packet of archiveReads){
              for(const [index,module] of before.modules.entries()){
                expect(packet).toContain(module.image.versionId);
                expect(packet).toContain(solDetailFrameId(row.id)+"_image_"+index);
                expect(packet).toContain(current.deliveries![index]!);
              }
              expect(packet).not.toMatch(/\/api\/workspaces|storageKey|objectKey/);
            }
            const accept=()=>approveSolObjects(ws,p.id,owner,{action:"approve-objects",id:choose.id,previewId:ready!.preview!.previewId});
            // Even a self-consistent checkpoint from an older worker cannot
            // replace the explicit copy or move the selected title as a side effect.
            const savedPlan=await prisma.asyncTask.findUniqueOrThrow({where:{id:choose.id}});
            const input=JSON.parse(JSON.stringify(savedPlan.inputJson)),result=JSON.parse(JSON.stringify(savedPlan.resultJson));
            const drift=structuredClone(result.preview);
            drift.operations.push({id:titleId,action:"move",dx:12,dy:0});
            drift.changes[0].after.x+=12;
            await prisma.asyncTask.update({where:{id:choose.id},data:{inputJson:{...input,canvasCheckpoint:drift},
              resultJson:{...result,preview:drift}}});
            await expect(accept()).rejects.toMatchObject({status:409});
            await prisma.asyncTask.update({where:{id:choose.id},data:{inputJson:input,resultJson:result}});
            const secondAsset=before.modules[1]!.image.assetId;
            await prisma.asset.update({where:{id:secondAsset},data:{deprecatedAt:new Date()}});
            await expect(accept()).rejects.toMatchObject({status:409});
            const preApproval=await readEditorDocument(ws,p.id,owner);
            expect(preApproval.revision).toBe(edited.revision);
            await prisma.asset.update({where:{id:secondAsset},data:{deprecatedAt:null}});
            const receipt=await accept();
            expect((await accept()).execution).toEqual(receipt.execution);
            const reopened=await readEditorDocument(ws,p.id,owner);
            expect(reopened.revision).toBe(edited.revision+1);
            const restored=await decodeOwnedCanvas(reopened.canvas!);
            const baseline=await decodeOwnedCanvas(edited.canvas!);
            expect(restored.items).toEqual(baseline.items.map(item=>item.id===titleId?{...item,text:"午后清风"}:item));
            expect(restored.items.find(i=>i.id===scope.target.shapeId)?.x).toBe(72);
            expect(restored.items.find(i=>i.id===left)?.text).toBe("活动标题");
            expect(restored.items.find(i=>i.id===titleId)?.text).toBe("午后清风");
            expect(restored.items.find(i=>i.id===lastImage)?.versionId).toBe(before.modules[1]!.image.versionId);
            const sentBeforeExport=modelRequests;
            await verifyDetailExport(await decodeOwnedCanvas(preApproval.canvas!),restored,titleId,[
              {id:scope.target.shapeId,marker:markers![0]!},
              ...before.modules.map((_,index)=>({id:solDetailFrameId(row.id)+"_image_"+index,marker:markers![index+1]!})),
            ]);
            expect(modelRequests).toBe(sentBeforeExport);
            expect((await readEditorDocument(ws,p.id,owner)).revision).toBe(reopened.revision);
            archiveTurn=undefined;
          }else{
            expect(row.references?.selected?.title).toBe(term);
            await returnSolResults();
            const readback=await listPosterBriefs(ws,p.id,owner);
            expect(readback.find(receipt=>receipt.id===row.id)?.returnState).toBe("queued");
            const feedback=readback[0]!;
            expect(feedback.conversation?.resumed).toBe(true);
            expect(feedback.target).toEqual(scope.target);
            await runPosterBrief(feedback.id);
            const reviewed=(await listPosterBriefs(ws,p.id,owner))[0]!;
            expect(reviewed.planningRecord?.skill).toBe("design-critique/v1");
            expect(reviewed.review?.checkedHash).toBeNull();
            const shape="shape:second",selected=await mountArchive(p.id,current.deliveries![1]!,shape);
            const suggestion=await createPosterBrief(ws,p.id,owner,{...selected,mutationId:randomUUID(),
              conversation:{message:"只改动第二项的墙色",access:"prepare-edit",parentId:reviewed.id}});
            await runPosterBrief(suggestion.id);
            const revision=(await listPosterBriefs(ws,p.id,owner))[0]!;
            expect(revision.planningRecord?.skill,revision.error??"改稿").toBe("targeted-revision/v1");
            expect(revision.conversation?.resumed).toBe(true);
            const cmd={...selected,action:"confirm-edit",briefId:revision.id};
            const campaign=revision.references?.selected;
            expect(campaign?.title).toBe(term);
            await prisma.project.update({where:{id:campaign!.id},data:{archivedAt:new Date()}});
            await expect(confirmSolEdit(ws,p.id,owner,cmd)).rejects.toMatchObject({status:409});
            expect(await prisma.studioGenerationRequest.count({where:{projectId:p.id}})).toBe(2);
            await prisma.project.update({where:{id:campaign!.id},data:{archivedAt:null}});
            const edited=await confirmSolEdit(ws,p.id,owner,cmd);
            expect(edited).toMatchObject({mode:"modify",sourceShapeId:shape});
            const {claimStudioGeneration,assertStudioGenerationReady}=await import("../src/lib/studio-generation-lifecycle");
            const job=await prisma.studioGenerationRequest.findUniqueOrThrow({where:{id:edited.requestId}});
            const claimed=await claimStudioGeneration(job);
            expect(claimed).toBeTruthy();
            await prisma.project.update({where:{id:campaign!.id},data:{archivedAt:new Date()}});
            await expect(assertStudioGenerationReady(claimed!)).rejects.toThrow("参考来源已更新或撤回");
            await stopPosterWork(ws,p.id,owner,{action:"stop-session",briefId:revision.id});
            expect(await prisma.studioGenerationRequest.count({where:{projectId:p.id}})).toBe(3);
          }
        }
      } else if(skill==="targeted-revision"){
        const cmd={...scope,briefId:row.id,action:"prepare-canvas"};
        const {POST}=await import("../src/app/api/workspaces/[wsId]/projects/[projectId]/sol-poster-brief/route");
        const post=(body:unknown)=>POST(new Request("http://localhost/api/workspaces/"+ws+"/projects/"+p.id+"/sol-poster-brief",{
          method:"POST",headers:{"X-Novart-User":owner,"Content-Type":"application/json"},body:JSON.stringify(body),
        }),{params:Promise.resolve({wsId:ws,projectId:p.id})});
        const open=await post(cmd);
        expect(open.status).toBe(200);
        const approved=await open.json();
        expect(approved).toEqual({kind:"layer",change:{kind:"opacity",value:0.6}});
        const issued=modelRequests;
        expect(issued).toBeGreaterThan(0);
        const ledger=()=>prisma.solPilotUsage.findMany({where:{bindingId:owner},orderBy:{operation:"asc"}});
        const usage=await ledger();
        vi.stubEnv("SOL_PILOT_BINDING_ID","");
        vi.stubEnv("DEEPFLARE_V2_NATIVE_DISPATCH","paused");
        vi.stubEnv("SOL_DSH_ENABLED","0");
        try {
          const closed=await post(cmd);
          expect(closed.status).toBe(200);
          expect(await closed.json()).toEqual(approved);
          expect((await post({...cmd,target:{...cmd.target,assetSha256:"b".repeat(64)}})).status).toBe(409);
          expect((await post({...cmd,documentRevision:cmd.documentRevision+1})).status).toBe(409);
          expect((await post({...cmd,contextRevision:cmd.contextRevision+1})).status).toBe(409);
          expect((await post({...cmd,action:"confirm-edit"})).status).toBe(503);
          await expect(prepareSolCanvas(ws,p.id,other,cmd)).rejects.toMatchObject({status:403});
          await stopPosterWork(ws,p.id,owner,{action:"stop-session",briefId:row.id});
          expect((await post(cmd)).status).toBe(409);
          expect(await ledger()).toEqual(usage);
          expect(await prisma.studioGenerationRequest.count({where:{projectId:p.id}})).toBe(0);
          expect(modelRequests).toBe(issued);
        } finally {
          vi.stubEnv("SOL_PILOT_BINDING_ID",owner);
          vi.stubEnv("DEEPFLARE_V2_NATIVE_DISPATCH","1");
          vi.stubEnv("SOL_DSH_ENABLED","1");
        }
      } else if(skill==="design-research"){
        expect(row.references?.selected?.title).toBe(term);
        await prisma.project.update({where:{id:row.references!.selected!.id},data:{archivedAt:new Date()}});
        for(const count of [0,2]){
          if(count)await prisma.project.createMany({data:[1,2].map(i=>({workspaceId:ws,name:term+i,tags:["留白"],startDate:new Date(2025,1)}))});
          const probe=await createPosterBrief(ws,p.id,owner,{...scope,mutationId:randomUUID(),conversation:{message:"查找历史案例 "+term,access:"review"}});
          await runPosterBrief(probe.id);
          const actual=(await listPosterBriefs(ws,p.id,owner))[0]!;
          expect(actual.id).toBe(probe.id);
          expect(actual.references?.candidates,actual.error ?? "expected a search result for "+count+" candidates").toHaveLength(count);
          expect(actual.review?.recommendation).toContain(count?"请选择要分析的案例":"没有找到可引用的案例");
        }
        vi.stubEnv("INSPIRATION_ENABLED","false");
        const probe=await createPosterBrief(ws,p.id,owner,{...scope,mutationId:randomUUID(),conversation:{message:"仅查本工作区的案例库，参考《"+term+"》",access:"review"}});
        await runPosterBrief(probe.id);
        const actual=(await listPosterBriefs(ws,p.id,owner))[0]!;
        expect(actual,actual.error??"DSH did not return the reference receipt").toMatchObject({id:probe.id,goalStatus:"waiting_user",
          references:{search:{query:term},lookupIssue:"library_not_ready",candidates:[],selected:null}});
        expect(actual.review?.recommendation).toContain("案例库尚未就绪");
        expect(sawLibraryNotReady).toBe(true);
        // Check this turn while it is the selected product’s latest reference.
        if(process.env.TEST_CHROME){
          const {GET}=await import("../src/app/api/workspaces/[wsId]/projects/[projectId]/sol-poster-brief/route");
          const endpoint="/api/workspaces/"+ws+"/projects/"+p.id+"/sol-poster-brief";
          await require("./sol-panel-browser.cjs")({workspaceId:ws,projectId:p.id,userId:owner,scope,endpoint,
            handler:(request:Request)=>GET(request,{params:Promise.resolve({wsId:ws,projectId:p.id})}),
            exercise:async(page:import("playwright").Page)=>{
              const group=page.getByRole("group",{name:"参考来源"});
              await group.getByText(/案例库尚未就绪/).waitFor();
              expect(await group.getByText(/换个线索/).count()).toBe(0);
            }});
        }
        vi.stubEnv("INSPIRATION_ENABLED","true");
        // This separate task starts in the following minute, outside the intake burst.
        await prisma.asyncTask.update({where:{id:probe.id},data:{createdAt:new Date(Date.now()-61_000)}});
        bindTestPilot(owner,"http://127.0.0.1:"+address.port+"/v1",id());
        const deep=await createPosterBrief(ws,p.id,owner,{...scope,mutationId:randomUUID(),conversation:{message:"根据光影研究陈列设计，先研究案例。",access:"review"}});
        await runPosterBrief(deep.id);
        const waiting=(await listPosterBriefs(ws,p.id,owner)).find(r=>r.id===deep.id)!;
        expect(waiting,waiting.error??"queued research receipt").toMatchObject({goalStatus:"partial",review:{recommendation:expect.stringContaining("后台已排队")}});
        expect(sawResearchPause).toBe(true);
        expect(await prisma.solCaseResearch.count({where:{workspaceId:ws,projectId:p.id,authorId:owner,query:"光影陈列",mode:"deep",state:"queued"}})).toBe(1);
        vi.stubEnv("INSPIRATION_ENABLED","false");
        const journal=await prisma.asyncTask.findUniqueOrThrow({where:{id:probe.id},select:{inputJson:true}});
        expect(journal.inputJson).toMatchObject({executionEvidence:expect.arrayContaining([expect.objectContaining({
          event:expect.objectContaining({kind:"tool_result",tool:"search_references",outcome:"library_not_ready"})})])});
      }
    }finally{
      if(originalInspirationEnabled===undefined)delete process.env.INSPIRATION_ENABLED;
      else process.env.INSPIRATION_ENABLED=originalInspirationEnabled;
      server.closeAllConnections();await new Promise<void>(done=>server.close(()=>done()));await rm(home,{recursive:true,force:true});
    }
  },60000);
  it.skipIf(!process.env.SOL_DSH_EXECUTABLE).each(["manual","background-return","unknown","finished","independent-session","verified-pair","inconclusive-pair","lost-pair","same-session-advanced","target-replaced","withdrawn","claimed-withdrawal","satisfied","uncertain-scope","uncertain-location","automatic-recheck","missing-vision-receipt","missing-edit-instruction"] as const)("resumes three posters and edits the correct archive; bounded iteration %s",async(mode)=>{
    const auto=mode!=="manual" && mode!=="background-return";
    const bytes=await sharp({create:{width:100,height:100,channels:3,background:"#769682"}}).png().toBuffer();
    const red=await sharp({create:{width:100,height:44,channels:3,background:"#a34c40"}}).png().toBuffer();
    const outputBytes=await sharp(bytes).composite([{input:red,top:0,left:0}]).png().toBuffer();
    const dataImage=(image:Buffer)=>"data:image/png;base64,"+image.toString("base64");
    const storedObjects=new Map<string,Buffer>();
    const received={vision:0,edits:0};
    const pairOutcome=mode==="finished"?"fail":mode==="inconclusive-pair"?"unknown":"pass";
    const reviewBatch=id();
    const textTurns:string[]=[];
    let saveCanvasDuringVision: (()=>Promise<unknown>)|undefined;
    const server=createServer(async(req,res)=>{
      const buffers:Buffer[]=[];for await(const chunk of req) buffers.push(Buffer.from(chunk));
      const body=JSON.parse(Buffer.concat(buffers).toString()||"{}");
      if(req.url==="/v1/compliance/check"){
        const visual=!!body.imageUrl;
        const requestId=req.headers["x-novart-request-id"];
        if(visual)received.vision++;
        const visualProviderReceipt=visual && typeof requestId==="string" && /^svi_[a-f0-9]{32}$/.test(requestId) ?
          {requestId,dispatch:"attempted",upstreamStatus:200,gatewayRequestId:"fixture-"+received.vision,usage:{totalTokens:24}} : undefined;
        if(visual && body.fidelitySourceImages?.length){
          const original=body.fidelitySourceImages[0],plan=body.visualFidelityPlan;
          if(original.url!==dataImage(bytes) || body.imageUrl!==dataImage(outputBytes)){
            res.writeHead(422).end();return;
          }
          if(mode==="lost-pair"){res.destroy();return;}
          const checks=plan.constraints.map((c:{id:string},index:number)=>({id:c.id,status:index===0?pairOutcome:"pass",
            objectRegion:"上方墙面与桌面边界",observation:"对照两张图片的相同区域",evidence:"原稿与修改稿像素可比较"}));
          res.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify({results:[],visualCheckPerformed:true,visualProviderReceipt,
            report:{overall:"PASS",checkedAt:new Date().toISOString(),visualResults:[]},
            visualFidelityReport:{revision:plan.revision,inputSha256:plan.inputSha256,outputSha256:body.outputSha256,
              checkPerformed:true,overall:pairOutcome,warnings:[],checks}}));
          return;
        }
        if(visual && body.imageUrl!==dataImage(bytes)){res.writeHead(422).end();return;}
        const plan=body.visualFidelityPlan;
        if(visual && (!plan || plan.constraints[0].expected!=="墙面改为砖红色" ||
          plan.constraints[1].expected!=="保留标题、商品、桌面和植物")){res.writeHead(422).end();return;}
        if(visual && mode==="missing-vision-receipt"){res.destroy();return;}
        if(visual)await saveCanvasDuringVision?.();
        const visualFidelityReport=visual && {revision:plan.revision,inputSha256:plan.inputSha256,outputSha256:body.outputSha256,
          checkPerformed:true,overall:"fail",warnings:[],checks:[{id:"change",status:mode==="satisfied"?"pass":"fail",objectRegion:"上方墙面",
            observation:"砖红区域核对",evidence:"墙面像素样本"}, {id:"preserve",status:mode==="uncertain-scope"?"unknown":"pass",
            objectRegion:"标题及桌面",observation:"可辨别的保留内容",evidence:"商品、桌面和植物边界"}]};
        const solEditRegion=visual && body.solEditScope && {outputSha256:body.outputSha256,region:mode==="uncertain-location" ?
          {status:"uncertain",reason:"无法定位商品和墙面的交界"} : {status:"located",description:"上方背景",
            editable:[[[0,0],[1000,0],[1000,440],[0,440]]],protected:[[[0,440],[1000,440],[1000,1000],[0,1000]]]}};
        res.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify({results:[],visualCheckPerformed:visual,visualProviderReceipt,
          ...(visual && {visualFidelityReport}),...(solEditRegion && {solEditRegion}),
          report:{overall:visual?"RISK":"PASS",checkedAt:new Date().toISOString(),visualResults:visual?[{level:"RISK",reason:"墙面需要调整"}]:[]}}));
        return;
      }
      if(req.url==="/v1/studio/edit"){
        received.edits++;
        if(body.imageUrl!==dataImage(bytes) || !JSON.stringify(body.generation).includes("砖红色")){res.writeHead(422).end();return;}
        if(auto && body.imageTool?.operation!=="inpaint"){res.writeHead(422).end();return;}
        const params=auto ? {generationPath:"studio_image_tool",imageTool:"inpaint",providerWidth:100,providerHeight:100,
          actualWidth:100,actualHeight:100,sourceWidth:100,sourceHeight:100,scaleX:1,scaleY:1,
          maskConvention:"white-edit-black-preserve",sourcePixelProtection:"outside-mask",protectedPixelCount:5600,
          editedPixelCount:4400,independentQuality:"not-reviewed",
          maskSha256:createHash("sha256").update("100x100:").update(Buffer.concat([Buffer.alloc(4400,255),Buffer.alloc(5600)])).digest("hex")} : {};
        res.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify({versions:[{
          imageUrl:dataImage(outputBytes),width:100,height:100,params}]}));return;
      }
      if(req.url!=="/v1/chat/completions"){res.writeHead(404).end();return;}
      textTurns.push(JSON.stringify(body.messages));
      const {prompt,tools:completed}=currentDesignerTurn(body.messages);
      const firstBrief=prompt.includes("本轮设计需求（仅作设计参考）：为办公风扇规划三张海报");
      const choices={appearance:"正面主视",scene:"陈列台",detail:"局部放大",nextStep:firstBrief?"ask_audience":"ready"};
      res.writeHead(200,{"Content-Type":"text/event-stream"});
      const review=prompt.includes("仅审阅") || prompt.includes("准备所选作品");
      const steps=review ? [["skill",{name:"design-critique"}],["observe_canvas",{}],["read_work_result",{}],["inspect_visual",{}],["prepare_edit",{}]] as const : [["skill",{name:"brand-poster"}],["read_work_result",{}],["prepare_generation",{}]] as const;
      const step=steps[completed];
      const delta=step ? {role:"assistant",tool_calls:[{index:0,id:"call_"+textTurns.length,type:"function",function:{name:step[0],arguments:JSON.stringify(step[1])}}]} :
        {role:"assistant",content:JSON.stringify(review ? {recommendation:"核对背景与商品的对比度。",editInstruction:mode==="missing-edit-instruction"?null:"仅将背景改为暖黄色，保留商品与标题。"} : choices)};
      for(const choice of [{delta,finish_reason:null},{delta:{},finish_reason:step?"tool_calls":"stop"}])
        res.write("data: "+JSON.stringify({id:"fixture",model:"protocol",object:"chat.completion.chunk",created:1,choices:[{index:0,...choice}]})+"\n\n");
      res.end("data: [DONE]\n\n");
    });
    const home=await mkdtemp(join(tmpdir(),"sol-agent-check-"));
    await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
    try {
      const address=server.address();if(!address || typeof address==="string") throw new Error("missing loopback port");
      const base="http://127.0.0.1:"+address.port;
      const settings=await import("../src/lib/settings");
      vi.spyOn(settings,"getEffectiveStorage").mockResolvedValue({endpoint:base,region:"test",bucket:"test",accessKey:"fixture",
        secretKey:"fixture",publicUrl:base+"/objects",configured:true,forcePathStyle:true});
      if(auto){
        const s3=await import("../src/lib/s3"),aiService=await import("../src/lib/ai-service");
        vi.spyOn(aiService,"resolveAiService").mockResolvedValue({base,source:"configured",imageReceiptsAvailable:true});
        vi.spyOn(s3,"getObjectStream").mockImplementation(async key=>{
          const buffer=storedObjects.get(key);if(!buffer)throw Error("missing local fixture object");
          return {body:Readable.from([buffer]),contentLength:buffer.length,contentType:"image/png"};
        });
        vi.spyOn(s3,"uploadBuffer").mockImplementation(async(buffer,_,prefix,_signal,key)=>{
          if(!key?.startsWith(prefix+"/"))throw Error("unexpected local archive key");
          storedObjects.set(key,Buffer.from(buffer));return {key,url:base+"/objects/"+key};
        });
      }
      vi.stubEnv("SOL_DSH_HOME",home); vi.stubEnv("SOL_DSH_ENABLED","1");vi.stubEnv("DEEPFLARE_V2_NATIVE_DISPATCH","1");
      bindTestPilot(owner,"http://127.0.0.1:"+address.port+"/v1",owner);vi.stubEnv("SOL_DSH_MODEL_URL","http://127.0.0.1:"+address.port+"/v1");vi.stubEnv("SOL_DSH_MODEL","protocol");
      const {p,scope,assetId,assetSha256,shapeId}=await designProject();
      const history=()=>listPosterBriefs(ws,p.id,owner);
      const start=await createPosterBrief(ws,p.id,owner,{...scope,mutationId:randomUUID(),conversation:{message:"为办公风扇规划三张海报"}});
      await runPosterBrief(start.id);
      const first=(await history())[0]!;
      expect(first.status,first.error??"first turn").toBe("SUCCEEDED");
      expect(first.conversation?.question).toBeTruthy();
      const plan=await createPosterBrief(ws,p.id,owner,{...scope,mutationId:randomUUID(),
        conversation:{parentId:first.id,message:"把背景调暖",audience:"办公室人群"}});
      await runPosterBrief(plan.id);
      const next=(await history())[0]!;
      expect(next.status,next.error??"second turn").toBe("SUCCEEDED");
      expect(next.conversation).toMatchObject({resumed:true,question:null,audience:"办公室人群"});
      if(mode==="manual"){
        const {requireCanvasBrief}=await import("../src/lib/sol-poster-brief");
        const parent=await requireCanvasBrief(prisma,ws,p.id,owner,next.id,owner,scope.documentRevision);
        expect(parent.goal).toBe("为办公风扇规划三张海报\n把背景调暖");
      }
      expect(next.planningRecord).toMatchObject({planner:"dsh",parentId:first.id,skill:"brand-poster/v1"});
      expect(next.planningRecord?.lastSequence).toBeGreaterThan(0);
      if(auto){
        vi.stubEnv("STUDIO_INPAINT_ENABLED","1");
        vi.stubEnv("SOL_PILOT_EDIT_BINDING",JSON.stringify({bindingId:owner,baseUrl:base+"/v1",model:"gpt-image-2.6-sunburst",apiKey:"test-only-edit"}));
      }
      if(mode==="automatic-recheck"){
        const bindings=await import("../src/lib/sol-pilot-binding"), limit=bindings.pilotCallLimit;
        vi.spyOn(bindings,"pilotCallLimit").mockImplementation((scope,operation)=>operation==="vision"?2:limit(scope,operation));
      }
      const grant={index:1,change:"墙面改为砖红色",preserve:"保留标题、商品、桌面和植物",maxVision:mode==="automatic-recheck"?2:1,maxEdits:1};
      const command={...scope,briefId:next.id,action:"confirm-set",returnResult:!auto,...(auto && {iteration:grant})};
      const accepted=await confirmPosterSet(ws,p.id,owner,command);
      const replay=await confirmPosterSet(ws,p.id,owner,command);
      await expect(confirmPosterSet(ws,p.id,owner,{...command,iteration:{...grant,index:0}})).rejects.toMatchObject({status:409});
      expect(new Set(accepted.requests.map(r=>r.requestId)).size).toBe(3);
      expect(replay.requests.map(r=>r.requestId)).toEqual(accepted.requests.map(r=>r.requestId));
      expect(textTurns).toHaveLength(8);
      // Terminal failures are real receipts too. Replanning must see them and never replay them.
      const ids=accepted.requests.map(r=>r.requestId);
      await prisma.studioGenerationRequest.updateMany({where:{id:{in:ids}},data:{status:"FAILED",error:"fixture provider unavailable"}});
      // One confirmed output has a version. The other two failed.
      const outputId=id(), versionId=id(), imageAsset=id(), sha=auto?createHash("sha256").update(bytes).digest("hex"):"b".repeat(64), imageUrl="/api/workspaces/"+ws+"/assets/"+imageAsset+"/raw";
      const imageKey=ws+"/fixture/"+imageAsset;
      storedObjects.set(imageKey,bytes);
      await prisma.studioGenerationRequest.update({where:{id:ids[1]},data:{status:"SUCCEEDED",error:null}});
      const visionJob=id(), checkId=studioComplianceTaskId(versionId), rulesHash=createHash("sha256").update("[]").digest("hex");
      await prisma.asyncTask.create({data:{id:checkId,workspaceId:ws,refId:versionId,kind:"STUDIO_COMPLIANCE",jobId:visionJob,status:"SUCCEEDED"}});
      await prisma.generationVersion.create({data:{id:versionId,generationId:accepted.requests[1]!.generationId,imageUrl,width:100,height:100,
        params:{studioCompliance:{taskId:checkId,jobId:visionJob,imageSha256:sha,rulesHash}},
        complianceReport:{overall:"RISK",checkedAt:new Date().toISOString(),visualResults:[{level:"RISK",reason:"标题与背景对比不足"}]}}});
      await prisma.asset.create({data:{id:imageAsset,workspaceId:ws,category:"PRODUCT",fileName:"scene.png",mimeType:"image/png",sizeBytes:bytes.length,url:imageUrl,storageKey:imageKey,
        generationVersionId:versionId,projectLinks:{create:{projectId:p.id}}}});
      await prisma.studioGenerationOutput.create({data:{id:outputId,requestId:ids[1]!,workspaceId:ws,projectId:p.id,index:0,widthHint:100,heightHint:100,params:{studioPostprocess:{brandRules:[],watermarkOverlays:[]}},expiresAt}});
      await prisma.studioGeneratedMaterial.create({data:{outputId,requestId:ids[1]!,workspaceId:ws,projectId:p.id,userId:owner,status:"SUCCEEDED",
        objectKey:imageKey,assetId:imageAsset,versionId,sha256:sha,width:100,height:100,mimeType:"image/png",expiresAt}});
      if(mode==="finished" || mode==="target-replaced" || mode==="missing-edit-instruction"){
        for(const i of [0,2]){
          const request=accepted.requests[i]!,asset=id(),version=id(),output=id();
          const url="/api/workspaces/"+ws+"/assets/"+asset+"/raw";
          const hash=(i===0?"c":"d").repeat(64),key=ws+"/fixture/"+asset;
          await prisma.studioGenerationRequest.update({where:{id:request.requestId},data:{status:"SUCCEEDED",error:null}});
          await prisma.generationVersion.create({data:{id:version,generationId:request.generationId,imageUrl:url,width:100,height:100,params:{}}});
          await prisma.asset.create({data:{id:asset,workspaceId:ws,category:"PRODUCT",mimeType:"image/png",fileName:"sibling.png",url,
            storageKey:key,sizeBytes:100,generationVersionId:version,projectLinks:{create:{projectId:p.id}}}});
          await prisma.studioGenerationOutput.create({data:{id:output,requestId:request.requestId,workspaceId:ws,projectId:p.id,index:0,
            widthHint:100,heightHint:100,params:{studioPostprocess:{brandRules:[],watermarkOverlays:[]}},expiresAt}});
          await prisma.studioGeneratedMaterial.create({data:{outputId:output,requestId:request.requestId,workspaceId:ws,projectId:p.id,userId:owner,
            status:"SUCCEEDED",assetId:asset,versionId:version,sha256:hash,width:100,height:100,mimeType:"image/png",objectKey:key,expiresAt}});
          if(i===2 || mode==="missing-edit-instruction")await mountArchive(p.id,request.requestId,"shape:sibling-"+i);
        }
      }
      const initialVersions=()=>prisma.studioGeneratedMaterial.findMany({where:{projectId:p.id,requestId:{in:ids}},orderBy:{requestId:"asc"},
        select:{requestId:true,versionId:true,sha256:true,assetId:true}});
      const originalVersions=await initialVersions();
      if(mode==="background-return"){
        await Promise.all([returnSolResults(),returnSolResults()]);
        const returned=await history();
        expect(returned).toHaveLength(3);
        const follow=returned[0]!;
        expect(follow.target).toEqual(scope.target);
        expect(follow.conversation?.resumed).toBe(true);
        expect(returned.find(item=>item.id===next.id)?.returnState).toBe("queued");
        expect(textTurns).toHaveLength(8);
        // A late canvas projection advances the document revision while the review is queued.
        await mountArchive(p.id,ids[1]!,"shape:late-return");
        await runPosterBrief(follow.id);
        const review=(await history())[0]!;
        expect(review.status,review.error??"background review").toBe("SUCCEEDED");
        expect(review.review).toMatchObject({checkedHash:null,versionId:null,editInstruction:null});
        expect(textTurns.slice(8).some(body=>ids.every(id=>body.includes(id)) && body.includes(versionId))).toBe(true);
        expect(received).toEqual({vision:0,edits:0});
        expect(await prisma.studioGenerationRequest.count({where:{projectId:p.id}})).toBe(3);
        expect(await initialVersions()).toEqual(originalVersions);
        return;
      }
      if(auto){
        await Promise.all([returnSolResults(),returnSolResults()]);
        expect((await history())[0]).toMatchObject({id:next.id,returnState:"waiting_canvas"});
        expect(textTurns).toHaveLength(8);
      }
      const selected=await mountArchive(p.id,ids[1]!,"shape:second-poster");
      if(mode==="independent-session"){
        const unrelated=await createPosterBrief(ws,p.id,owner,{...scope,documentRevision:selected.documentRevision,mutationId:randomUUID(),
          conversation:{message:"给办公风扇另做一个展示方案"}});
        expect(unrelated.conversation?.resumed).toBe(false);
        await Promise.all([returnSolResults(),returnSolResults()]);
        expect((await history()).find(item=>item.id===next.id)).toMatchObject({returnState:"waiting_canvas"});
        expect((await history()).map(item=>item.id).sort()).toEqual([start.id,next.id,unrelated.id].sort());
        expect(received).toEqual({vision:0,edits:0});
        expect(textTurns).toHaveLength(8);
        await runPosterBrief(unrelated.id);
        expect((await history()).find(item=>item.id===unrelated.id)?.status).toBe("SUCCEEDED");
        await expect(createPosterBrief(ws,p.id,owner,{...selected,mutationId:randomUUID(),
          conversation:{parentId:next.id,message:"继续旧方案"}})).rejects.toMatchObject({status:409,message:"对话已有更新，请刷新记录后继续。"});
      }
      await Promise.all([returnSolResults(),returnSolResults()]);
      const follow=(await history())[0]!;
      expect(follow.id,follow.returnState+" "+follow.returnNote).not.toBe(next.id);
      expect(follow.conversation?.resumed).toBe(true);
      expect(follow.target).toEqual(selected.target);
      if(auto)expect((await history()).find(item=>item.id===next.id)).toMatchObject({returnState:"reviewing",
        iteration:{...grant,versionId,targetRequestId:ids[1],reviewBriefId:follow.id}});
      if(mode==="withdrawn"){
        await stopPosterWork(ws,p.id,owner,{action:"withdraw-brief",briefId:next.id});
        await runPosterBrief(follow.id);await returnSolResults();
        expect(received).toEqual({edits:0,vision:0});
        expect((await history()).find(item=>item.id===next.id)).toMatchObject({returnState:"attention"});
        expect(await prisma.studioGenerationRequest.count({where:{projectId:p.id}})).toBe(3);
        return;
      }
      if(mode==="finished" || mode==="target-replaced"){
        // Save after visual submission and before its receipt. In the success case
        // only the first draft joins the canvas. Replacement reuses the target shape ID.
        const lateShape=mode==="finished" ? "shape:sibling-0" : selected.target.shapeId;
        saveCanvasDuringVision=()=>mountArchive(p.id,ids[0]!,lateShape);
      }
      await runPosterBrief(follow.id);
      const review=(await history())[0]!;
      if(mode==="target-replaced"){
        expect(review.status).toBe("FAILED");
        await returnSolResults();
        expect((await history()).find(item=>item.id===next.id)?.returnState).toBe("attention");
        expect(received).toEqual({vision:1,edits:0});
        expect(await prisma.studioGenerationRequest.count({where:{projectId:p.id}})).toBe(3);
        return;
      }
      if(mode==="missing-vision-receipt"){
        expect(review.status).toBe("FAILED");
        await runPosterBrief(follow.id);await returnSolResults();await returnSolResults();
        expect((await history()).find(item=>item.id===next.id)?.returnState).toBe("attention");
        expect((await prisma.asyncTask.findUniqueOrThrow({where:{id:follow.id}})).inputJson).toMatchObject({visualAttempt:"requested"});
        expect(review.visualReceipts?.[0]).toMatchObject({serviceDispatch:"attempted",settlement:"pending"});
        expect(received).toEqual({vision:1,edits:0});
        expect(await prisma.studioGenerationRequest.count({where:{projectId:p.id}})).toBe(3);
        return;
      }
      expect(review.status,review.error??"review").toBe("SUCCEEDED");
      expect(review.planningRecord?.skill).toBe("design-critique/v1");
      if(mode==="missing-edit-instruction"){
        const {requireCanvasBrief}=await import("../src/lib/sol-poster-brief");
        const batch=await requireCanvasBrief(prisma,ws,p.id,owner,next.id,owner,selected.documentRevision,false,true);
        expect(batch.work.map(item=>item.requestId)).toEqual(ids);
        const only=await requireCanvasBrief(prisma,ws,p.id,owner,follow.id,owner,selected.documentRevision);
        expect(only.work).toMatchObject([{requestId:ids[1],draftNumber:2,versions:[versionId]}]);
      }
      if(auto){
        expect(review.review).toMatchObject({checkedHash:sha,versionId});
        if(mode==="independent-session" || mode==="same-session-advanced"){
          const advanced=await createPosterBrief(ws,p.id,owner,{...selected,mutationId:randomUUID(),conversation:{
            ...(mode==="same-session-advanced" && {parentId:review.id}),message:"新增一份仅含文字的建议",
          }});
          expect(advanced.conversation?.resumed).toBe(mode==="same-session-advanced");
          await expect(confirmSolEdit(ws,p.id,owner,{...selected,action:"confirm-edit",briefId:review.id}))
            .rejects.toMatchObject({status:409,message:"请确认最新版本的建议。"});
          if(mode==="same-session-advanced"){
            await returnSolResults();
            expect((await history()).find(item=>item.id===next.id)).toMatchObject({returnState:"attention",returnNote:"请确认最新版本的建议。"});
            expect(await prisma.studioGenerationRequest.count({where:{projectId:p.id}})).toBe(3);
            expect(received).toEqual({vision:1,edits:0});
            return;
          }
        }
        await Promise.all([returnSolResults(),returnSolResults()]);
        const parent=(await history()).find(item=>item.id===next.id)!;
        if(mode==="missing-edit-instruction"){
          expect((await prisma.asyncTask.findUniqueOrThrow({where:{id:review.id}})).inputJson).toMatchObject({iterationFinding:"needs_change",visualAttempt:"confirmed"});
          expect(review.review?.editInstruction).toBeNull();
          expect(parent.returnState,parent.returnNote).toBe("attention");
          expect(parent.returnNote).toContain("可执行的改图建议");
          await expect(confirmSolEdit(ws,p.id,owner,{...selected,action:"confirm-edit",briefId:review.id})).rejects.toMatchObject({status:409});
          await returnSolResults();
          expect((await history()).find(item=>item.id===next.id)).toMatchObject({returnState:"attention",returnNote:parent.returnNote});
          // Reopen a historical order with the exact receipt emitted by the previous worker.
          await prisma.$executeRaw`UPDATE "AsyncTask" SET "resultJson"="resultJson" || jsonb_build_object(
            'returnState','complete','returnNote','已核对选定初稿，本轮未提出定向改动。') WHERE id=${next.id}`;
          expect((await history()).find(item=>item.id===next.id)).toMatchObject({returnState:"attention",returnNote:parent.returnNote});
          expect(parent.iteration!.editRequestId).toBeUndefined();
          expect(originalVersions).toHaveLength(3);
          expect(await initialVersions()).toEqual(originalVersions);
          expect(await prisma.studioGenerationRequest.count({where:{projectId:p.id}})).toBe(3);
          expect(received).toEqual({vision:1,edits:0});
          const usage=await prisma.$queryRaw<{operation:string;used:number}[]>`SELECT operation,used FROM "SolPilotUsage"
            WHERE "bindingId"=${owner} AND operation IN ('vision','edit') ORDER BY operation`;
          expect(usage).toEqual([{operation:"vision",used:1}]);
          return;
        }
        if(mode==="satisfied" || mode==="uncertain-scope" || mode==="uncertain-location"){
          expect(parent.returnState,parent.returnNote).toBe(mode==="satisfied"?"complete":"attention");
          await expect(confirmSolEdit(ws,p.id,owner,{...selected,action:"confirm-edit",briefId:review.id})).rejects.toMatchObject({status:mode==="uncertain-location"?422:409});
          if(mode==="uncertain-location")expect(textTurns.some(turn=>turn.includes("无法定位商品和墙面的交界"))).toBe(true);
          expect(parent.iteration!.editRequestId).toBeUndefined();
          expect(received).toEqual({vision:1,edits:0});
          return;
        }
        expect(parent.returnState,parent.returnNote).toBe("editing");
        const editId=parent.iteration!.editRequestId!;
        const job=await prisma.studioGenerationRequest.findUniqueOrThrow({where:{id:editId}});
        expect(job.prompt).toContain(grant.change);
        expect(job.prompt).toContain(grant.preserve);
        expect(job.prompt).not.toContain("暖黄色"); // The planner suggested a different colour.
        expect(JSON.stringify(job.jobData)).toContain("shape:second-poster");
        expect(JSON.stringify(job.jobData)).toContain(imageAsset);
        expect(JSON.stringify(job.jobData)).not.toContain(assetId);
        if(mode==="claimed-withdrawal"){
          const {claimStudioGeneration,assertStudioGenerationReady}=await import("../src/lib/studio-generation-lifecycle");
          const claimed=await claimStudioGeneration(job);
          expect(claimed).toBeTruthy();
          await stopPosterWork(ws,p.id,owner,{briefId:next.id,action:"withdraw-brief"});
          await expect(assertStudioGenerationReady(claimed!)).rejects.toMatchObject({status:409});
          expect(received).toEqual({edits:0,vision:1});
          return;
        }
        if(mode==="finished" || mode==="independent-session" || mode==="verified-pair" || mode==="inconclusive-pair" || mode==="lost-pair" || mode==="automatic-recheck"){
          const {runGenerateJob}=await import("../src/lib/workers/generate.worker");
          const {runStudioGenerationArtifactJob}=await import("../src/lib/workers/studio-generation-artifacts.worker");
          const delivery=()=>({data:{generationId:job.generationId},updateProgress:async()=>{}} as Parameters<typeof runGenerateJob>[0]);
          await runGenerateJob(delivery());
          await runGenerateJob(delivery()); // A redelivered generation consumes the existing output.
          const prechecks=await prisma.usageLog.findMany({where:{workspaceId:ws,generationId:job.generationId,
            kind:"COMPLIANCE",provider:"local-lexicon"},select:{status:true,imageCount:true}});
          expect(prechecks).toEqual([{status:"SUCCEEDED",imageCount:0}]);
          const staged=await prisma.studioGenerationRequest.findUniqueOrThrow({where:{id:editId},include:{outputs:true,artifacts:true}});
          expect(staged.status,staged.error??"native edit").toBe("SUCCEEDED");
          expect(staged.outputs).toHaveLength(1);
          expect(staged.artifacts).toHaveLength(1);
          await returnSolResults();
          expect((await history()).find(item=>item.id===next.id)?.returnState).toBe("editing");
          const artifact=staged.artifacts[0]!;
          const archiveJob={data:{outputId:artifact.outputId,epoch:artifact.expiresAt.getTime()},opts:{attempts:1},attemptsMade:0} as Parameters<typeof runStudioGenerationArtifactJob>[0];
          await runStudioGenerationArtifactJob(archiveJob);
          await runStudioGenerationArtifactJob(archiveJob);
          // The original paid binding may close while an accepted edit is archiving.
          if(mode==="verified-pair")bindTestPilot(owner,base+"/v1",reviewBatch);
          await Promise.all([returnSolResults(),returnSolResults()]);
          const finished=(await history()).find(item=>item.id===next.id)!;
          if(mode==="automatic-recheck"){
            expect(finished).toMatchObject({returnState:"complete",editAssessment:{status:"pass",
              automatic:{comparison:{sourceVersionId:versionId,outputVersionId:finished.iteration?.editedVersionId}}}});
            await returnSolResults();
            expect(received).toEqual({vision:2,edits:1});
            expect(await initialVersions()).toEqual(originalVersions);
            return;
          }
          expect(finished).toMatchObject({returnState:"attention",editAssessment:{status:"pending"}});
          // Already deployed archives may carry the old optimistic status.
          await prisma.$executeRaw`UPDATE "AsyncTask" SET "resultJson"=("resultJson"-'editAssessment') ||
            jsonb_build_object('returnState','complete','returnNote','修改稿已归档，可与原版对照核验保留项。') WHERE id=${next.id}`;
          expect((await history()).find(item=>item.id===next.id)).toMatchObject({returnState:"attention",editAssessment:{status:"pending"}});
          const out=await prisma.studioGeneratedMaterial.findUniqueOrThrow({where:{outputId:artifact.outputId}});
          expect(out).toMatchObject({status:"SUCCEEDED",versionId:finished.iteration!.editedVersionId});
          expect(out.versionId).not.toBe(versionId);
          expect(createHash("sha256").update(storedObjects.get(out.objectKey)!).digest("hex")).toBe(out.sha256);
          expect(await prisma.asyncTask.count({where:{id:studioComplianceTaskId(out.versionId!)}})).toBe(0);
          expect(received).toEqual({vision:1,edits:1});
          const paid=await prisma.$queryRaw<{operation:string;used:number}[]>`SELECT operation,used FROM "SolPilotUsage"
            WHERE "bindingId"=${owner} AND operation IN ('vision','edit') ORDER BY operation`;
          expect(paid).toEqual([{operation:"edit",used:1},{operation:"vision",used:1}]);
          expect(await prisma.studioGenerationRequest.count({where:{projectId:p.id}})).toBe(4);
          expect(originalVersions).toHaveLength(mode==="finished"?3:1);
          expect(await initialVersions()).toEqual(originalVersions);
          if(mode==="independent-session")return;

          // The first grant is exhausted. Only an explicitly requested, independently
          // bound paired review may settle this exact archived edit.
          const editedTarget=await mountArchive(p.id,editId,"shape:edited-result");
          const independentApproval={...editedTarget,mutationId:randomUUID(),conversation:{access:"review",inspectImage:true,
            compareEditFor:mode==="verified-pair"?review.id:next.id,message:"对照这两张已归档图片，核对原修改要求。"}};
          bindTestPilot(owner,base+"/v1",reviewBatch);
          const pairTask=await createPosterBrief(ws,p.id,owner,independentApproval);
          await runPosterBrief(pairTask.id);
          await runPosterBrief(pairTask.id);
          const receipts=await history(),pair=receipts.find(item=>item.id===pairTask.id)!;
          if(mode==="lost-pair"){
            expect(pair.status).toBe("FAILED");
            expect(receipts.find(item=>item.id===next.id)).toMatchObject({returnState:"attention",editAssessment:{status:"pending"}});
            await expect(createPosterBrief(ws,p.id,owner,{...independentApproval,mutationId:randomUUID()}))
              .rejects.toMatchObject({status:409});
            expect(received).toEqual({vision:2,edits:1});
            return;
          }
          expect(pair.review?.comparison,pair.error??"paired review").toMatchObject({
            outcome:pairOutcome,sourceVersionId:versionId,outputVersionId:out.versionId,
            sourceSha256:sha,outputSha256:out.sha256});
          expect(receipts.find(item=>item.id===next.id)).toMatchObject({
            returnState:pairOutcome==="pass"?"complete":"attention",editAssessment:{status:pairOutcome,comparisonBriefId:pairTask.id}});
          const batchUsage=()=>prisma.$queryRaw<{operation:string;used:number}[]>`SELECT operation,used FROM "SolPilotUsage" WHERE "bindingId"=${reviewBatch} ORDER BY operation`;
          const usageBeforeReopen=await batchUsage();
          const reopened=await createPosterBrief(ws,p.id,owner,{...independentApproval,mutationId:randomUUID(),
            conversation:{...independentApproval.conversation,compareEditFor:next.id}});
          expect(reopened.id).toBe(pairTask.id);
          await runPosterBrief(reopened.id);
          await returnSolResults();
          expect(received).toEqual({vision:2,edits:1});
          expect(await batchUsage()).toEqual(usageBeforeReopen);
          expect(usageBeforeReopen).toContainEqual({operation:"vision",used:1});
          expect(await initialVersions()).toEqual(originalVersions);
          if(mode==="finished"){
            // A mismatched approved plan cannot determine the parent outcome.
            await prisma.$executeRaw`UPDATE "AsyncTask" SET "inputJson"=jsonb_set("inputJson",'{confirmedComparison,planHash}',to_jsonb(${"f".repeat(64)}::text)) WHERE id=${pairTask.id}`;
          }else{
            await prisma.asset.update({where:{id:imageAsset},data:{availableForGeneration:false}});
          }
          expect((await history()).find(item=>item.id===next.id)).toMatchObject({returnState:"attention",editAssessment:{status:"pending"}});
          expect(received).toEqual({vision:2,edits:1});
          return;
        }
        await prisma.studioGenerationRequest.update({where:{id:editId},data:{status:"FAILED",error:"fixture unknown receipt",providerStartedAt:new Date()}});
        await returnSolResults();await returnSolResults();
        expect((await history()).find(item=>item.id===next.id)).toMatchObject({returnState:"attention",iteration:{editRequestId:editId,versionId}});
        expect(await prisma.studioGenerationRequest.count({where:{projectId:p.id}})).toBe(4);
        expect(await prisma.studioGeneratedMaterial.count({where:{projectId:p.id,versionId,assetId:imageAsset}})).toBe(1);
        return;
      }
      expect(review.review).toMatchObject({editInstruction:null,evidence:["RISK · 标题与背景对比不足"],checkedHash:sha,versionId});
      expect(textTurns.slice(8).some(body=>ids.every(id=>body.includes(id)) && body.includes("FAILED") && body.includes(versionId))).toBe(true);
      await expect(confirmSolEdit(ws,p.id,owner,{...scope,action:"confirm-edit",briefId:review.id})).rejects.toMatchObject({status:409});
      const proposal=await createPosterBrief(ws,p.id,owner,{...selected,mutationId:randomUUID(),
        conversation:{parentId:review.id,access:"prepare-edit",message:"只改这张的背景颜色"}});
      await runPosterBrief(proposal.id);
      const edit=(await history())[0]!;
      expect(edit.status,edit.error??"proposal").toBe("SUCCEEDED");
      expect(edit.review?.editInstruction).toContain("暖黄色");
      const confirm={...selected,action:"confirm-edit",briefId:edit.id};
      await expect(confirmSolEdit(ws,p.id,owner,{...confirm,target:{...scope.target,assetSha256:"c".repeat(64)}})).rejects.toMatchObject({status:409});
      let browserRequest:string|undefined;
      if(process.env.TEST_CHROME){
        const {GET,POST}=await import("../src/app/api/workspaces/[wsId]/projects/[projectId]/sol-poster-brief/route");
        const handler=(request:Request)=>(request.method==="POST"?POST:GET)(request,{params:Promise.resolve({wsId:ws,projectId:p.id})});
        const capabilities=await handler(new Request("http://127.0.0.1:26490/api/sol",{headers:{"X-Novart-User":owner}}));
        expect(JSON.parse(capabilities.headers.get("X-Sol-Pilot-Budget")!).edit.state).toBe("available");
        browserRequest=await require("./sol-panel-browser.cjs")({workspaceId:ws,projectId:p.id,userId:owner,scope:selected,
          endpoint:"/api/workspaces/"+ws+"/projects/"+p.id+"/sol-poster-brief",handler});
      }
      const task=await confirmSolEdit(ws,p.id,owner,confirm);
      const again=await confirmSolEdit(ws,p.id,owner,confirm);
      expect(again.requestId).toBe(task.requestId);
      if(browserRequest)expect(browserRequest).toBe(task.requestId);
      expect(task.mode).toBe("modify");
      expect(task.sourceShapeId).toBe(selected.target.shapeId);
      expect(await prisma.studioGenerationRequest.count({where:{projectId:p.id}})).toBe(4);
      await stopPosterWork(ws,p.id,owner,{action:"stop-session",briefId:edit.id});
      expect((await history())[0]).toMatchObject({sessionStopped:true,editRequestId:task.requestId});
      await expect(createPosterBrief(ws,p.id,owner,{...scope,mutationId:randomUUID(),conversation:{parentId:edit.id,message:"继续"}})).rejects.toMatchObject({status:409});
    } finally {
      await prisma.$executeRaw`DELETE FROM "SolPilotUsage" WHERE "bindingId"=${reviewBatch}`;
      vi.restoreAllMocks();
      server.closeAllConnections(); await new Promise<void>(resolve=>server.close(()=>resolve()));
      if(dirname(resolve(home))===resolve(tmpdir())) await rm(home,{recursive:true,force:true});
    }
  },60000);
});
