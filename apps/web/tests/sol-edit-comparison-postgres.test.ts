import { createServer } from "node:http";
import { createHash, randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { gzipSync } from "node:zlib";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { prisma } from "@brandai/db";
import { expect, it, vi } from "vitest";
import { bindTestPilot } from "./sol-pilot-fixture";

const id=()=>randomUUID().replaceAll("-","");
const hash=(bytes:Buffer)=>createHash("sha256").update(bytes).digest("hex");
const userId=id(), otherUserId=id(), adminId=id(), wsId=id(), projectId=id();
let actor=userId;
vi.mock("../src/auth",()=>({auth:async()=>({user:{id:actor}})}));
vi.mock("../src/lib/studio-generation-policy",async original=>({...await original<object>(),requireStudioGenerationServices:vi.fn()}));
vi.mock("../src/lib/studio-generation-queue",()=>({enqueueStudioGeneration:vi.fn(async()=>false)}));
vi.mock("@/lib/queue",()=>({connection:{},queuePrefix:"sol-comparison-test",enqueueImagePreview:vi.fn()}));

const aiUrl=process.env.SOL_PAIR_AI_TEST_URL;
const db=process.env.SOL_AGENT_TEST_DB;
const expiresAt=new Date(Date.now()+300_000);
const objects=new Map<string,Buffer>();

async function archive(request:{id:string;generationId:string},color:string,status:"APPROVED"|"SUBMITTED") {
  const assetId=id(),versionId=id(),outputId=id(),objectKey=wsId+"/images/"+assetId;
  const bytes=await sharp({create:{width:512,height:512,channels:3,background:color}}).png().toBuffer();
  const url="/api/workspaces/"+wsId+"/assets/"+assetId+"/raw";
  const sha256=hash(bytes);
  objects.set(objectKey,bytes);
  await prisma.generationVersion.create({data:{id:versionId,generationId:request.generationId,imageUrl:url,width:512,height:512,
    reviewStatus:status,reviewNote:"保留设计师原决定",params:{}}});
  await prisma.asset.create({data:{id:assetId,workspaceId:wsId,category:"PRODUCT",mimeType:"image/png",fileName:"设计稿.png",
    sizeBytes:bytes.length,url,storageKey:objectKey,generationVersionId:versionId,projectLinks:{create:{projectId}}}});
  await prisma.studioGenerationOutput.create({data:{id:outputId,requestId:request.id,workspaceId:wsId,projectId,index:0,widthHint:512,heightHint:512,
    params:{studioPostprocess:{brandRules:[],watermarkOverlays:[]}},expiresAt}});
  await prisma.studioGeneratedMaterial.create({data:{outputId,requestId:request.id,workspaceId:wsId,projectId,userId,assetId,versionId,sha256,objectKey,
    status:"SUCCEEDED",width:512,height:512,mimeType:"image/png",expiresAt}});
  await prisma.studioGenerationRequest.update({where:{id:request.id},data:{status:"SUCCEEDED"}});
  return {assetId,versionId,sha256,url,objectKey};
}

it.skipIf(!db)("accepts only one explicitly masked repair for a verified area, even from concurrent tabs", async()=>{
  const url=new URL(db!);
  if(db!==process.env.DATABASE_URL || url.hostname!=="127.0.0.1" || !["/sol_agent_test","/novart_integration_test"].includes(url.pathname))
    throw Error("Requires an isolated loopback database");
  const {bindTestContinuous}=await import("./sol-pilot-fixture");
  const {encodeOwnedCanvas}=await import("../src/lib/owned-canvas-codec");
  const {emptyOwnedDocument}=await import("../src/lib/owned-canvas-model");
  const {newSolVisualExecution}=await import("../src/lib/sol-visual-receipt");
  const {submitStudioImageTool,readStudioToolReceipt}=await import("../src/lib/studio-image-tools");
  const settings=await import("../src/lib/settings");
  const {image,scope}=bindTestContinuous("sol-continuous-test",userId,wsId);
  const taskId="sco_"+id()+id();
  try{
    vi.stubEnv("STUDIO_IMAGE_TOOLS_ENABLED","1"); vi.stubEnv("STUDIO_INPAINT_ENABLED","1");
    vi.spyOn(settings,"getEffectiveStorage").mockResolvedValue({configured:true} as Awaited<ReturnType<typeof settings.getEffectiveStorage>>);
    vi.spyOn(settings,"getEffectiveAiSettings").mockResolvedValue({image:{...image,provider:"openai"}} as Awaited<ReturnType<typeof settings.getEffectiveAiSettings>>);
    await prisma.user.create({data:{id:userId,email:userId+"@example.test"}});
    await prisma.brandWorkspace.create({data:{id:wsId,ownerId:userId,name:"Repair test"}});
    await prisma.project.create({data:{id:projectId,workspaceId:wsId,name:"Local test"}});
    const generation=await prisma.generation.create({data:{workspaceId:wsId,projectId,status:"SUCCEEDED",sceneType:"SCENE",scene:"fixture",sellingPoint:"test"}});
    const original=await prisma.studioGenerationRequest.create({data:{id:"sgr_"+id(),workspaceId:wsId,projectId,userId,generationId:generation.id,
      prompt:"original",mutationId:randomUUID(),payloadHash:id(),documentRevision:1,workflowRevision:0,contextHash:id(),status:"SUCCEEDED",jobData:{},sizeSelection:{},expiresAt}});
    const src=await archive(original,"#222244","APPROVED");
    const target={shapeId:"shape:wide",assetSha256:src.sha256};
    const canvas=await encodeOwnedCanvas({...emptyOwnedDocument(),items:[{kind:"image",id:target.shapeId,x:0,y:0,w:512,h:512,rotation:0,opacity:1,
      url:src.url,assetId:src.assetId,assetSha256:src.sha256,versionId:src.versionId}]});
    await prisma.editorDocument.create({data:{projectId,workspaceId:wsId,canvas,revision:5,checksum:id(),mutationId:randomUUID(),updatedById:userId}});
    const v=newSolVisualExecution(taskId,"canvas"),renderSha256="a".repeat(64);
    await v.record({scope:"rendered_canvas",inputSha256:renderSha256,serviceDispatch:"attempted",state:"valid",serviceHttpStatus:200});
    await v.providerEvidence({requestId:v.current.requestId,dispatch:"attempted",upstreamStatus:200});
    const request={action:"plan-objects",mutationId:randomUUID(),inspect:{scope:"rendered_canvas"},revision:5,selectedIds:[],message:"检查商品"};
    const visual={scope:"rendered_canvas",revision:5,width:1024,height:512,renderSha256,
      evidence:["可见结构有差异 · 图区 2 · 左侧开口结构不一致"],repairTargets:[{area:2,...target}]};
    const inputJson={userId,bindingId:scope.bindingId,request,visualReceipt:v.current};
    await prisma.asyncTask.create({data:{id:taskId,kind:"SOL_CANVAS_OBJECTS_V1",workspaceId:wsId,refId:projectId,status:"SUCCEEDED",inputJson,resultJson:{visual}}});
    const mask=await sharp({create:{width:512,height:512,channels:3,background:"#000"}})
      .composite([{input:{create:{width:40,height:30,channels:3,background:"#fff"}},left:40,top:5}]).png().toBuffer();
    const reviewOrigin={taskId,revision:5,area:2};
    const input={projectId,target,reviewOrigin,mutationId:randomUUID(),documentRevision:5,workflowRevision:0,operation:"inpaint",
      mask:"data:image/png;base64,"+mask.toString("base64"),instruction:"修正开口并保留外形"};
    const submit=(body:typeof input)=>submitStudioImageTool(wsId,userId,body);
    await expect(submit({...input,reviewOrigin:{...reviewOrigin,area:1}})).rejects.toMatchObject({status:409});
    await prisma.asyncTask.update({where:{id:taskId},data:{inputJson:{...inputJson,userId:otherUserId}}});
    await expect(submit(input)).rejects.toMatchObject({status:409});
    await prisma.asyncTask.update({where:{id:taskId},data:{inputJson:{...inputJson,visualReceipt:{...v.current,state:"unknown"}}}});
    await expect(submit(input)).rejects.toMatchObject({status:409});
    await prisma.asyncTask.update({where:{id:taskId},data:{inputJson}});
    const results=await Promise.allSettled([submit(input),submit({...input,mutationId:randomUUID()})]);
    const accepted=results.find(r=>r.status==="fulfilled");
    if(!accepted)throw (results[0] as PromiseRejectedResult).reason;
    expect(results.find(r=>r.status==="rejected")?.reason).toMatchObject({status:409});
    expect(accepted.value).toMatchObject({sourceShapeId:target.shapeId,reviewOrigin,status:"PENDING"});
    expect(await readStudioToolReceipt(wsId,userId,projectId,accepted.value.mutationId)).toMatchObject({requestId:accepted.value.requestId,reviewOrigin});
    await expect(readStudioToolReceipt(wsId,userId,projectId,original.mutationId)).rejects.toMatchObject({status:404});
    expect(await submit({...input,mutationId:accepted.value.mutationId})).toMatchObject({requestId:accepted.value.requestId});
    const jobs=await prisma.studioGenerationRequest.findMany({where:{projectId,documentRevision:5}});
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.jobData).toMatchObject({studioReviewOrigin:reviewOrigin,studioInpaintContext:"review-region",studioImageTool:{operation:"inpaint"}});
    expect((await prisma.editorDocument.findUniqueOrThrow({where:{projectId}})).canvas).toBe(canvas);
  } finally {
    await prisma.asyncTask.deleteMany({where:{workspaceId:wsId,id:taskId}});
    await prisma.brandWorkspace.deleteMany({where:{id:wsId}});
    await prisma.user.deleteMany({where:{id:userId}});
    vi.restoreAllMocks();vi.unstubAllEnvs();
  }
},30_000);

function canvas(images:{url:string;shape:string}[]) {
  const store:Record<string,unknown>=Object.fromEntries(images.map(({url,shape},idx)=>[shape,{id:shape,parentId:"page:main",index:"a"+idx,x:idx*540,y:0,rotation:0,
    type:"c-image",typeName:"shape",props:{url,w:512,h:512}}]));
  store["page:main"]={id:"page:main",typeName:"page"};
  return "SHAKKERDATA://"+gzipSync(JSON.stringify({tldrawSnapshot:{document:{schema:{},store}}})).toString("base64");
}

// The optional native DSH executable exercises the text-provider failure; DB-only DSH setups inject it at the planner boundary.
it.skipIf(!db || !aiUrl)("compares both archived versions in one provider POST and preserves the machine receipt after a text failure",async()=>{
  const database = new URL(db!);
  const allowedDatabases = ["/sol_agent_test", "/novart_integration_test"];
  if(db!==process.env.DATABASE_URL || database.hostname!=="127.0.0.1" || !allowedDatabases.includes(database.pathname) ||
    new URL(aiUrl!).origin!==aiUrl || new URL(aiUrl!).hostname!=="127.0.0.1")throw Error("Requires disposable local PostgreSQL and a local Python AI service");
  const calls:{path:string;images:{sha:string;rgb:number[]}[]}[]=[];
  const textErrors:string[]=[];
  const native=Boolean(process.env.SOL_DSH_EXECUTABLE);
  const home=await mkdtemp(join(tmpdir(),"sol-pair-pg-"));
  const server=createServer(async(req,res)=>{
    const call={path:req.url??"",images:[] as {sha:string;rgb:number[]}[]};
    try {
      const chunks:Buffer[]=[];for await(const c of req)chunks.push(Buffer.from(c));
      const body=JSON.parse(Buffer.concat(chunks).toString());
      if(call.path==="/v1/chat/completions" && body.stream===true){
        textErrors.push(call.path);
        res.writeHead(400,{"content-type":"application/json"}).end(JSON.stringify({error:{message:"Synthetic text gateway failure"}}));
        return;
      }
      calls.push(call);
      if(call.path!=="/v1/chat/completions")throw Error("unexpected model operation");
      type Part={type:string;image_url?:{url:string};text?:string};
      const parts:Part[]=body.messages.at(-1).content;
      for(const part of parts.filter(p=>p.type==="image_url")){
        if(!part.image_url?.url.startsWith("data:image/png;base64,"))throw Error("expected inline PNG");
        const bytes=Buffer.from(part.image_url.url.split(",")[1]!,"base64");
        const rgb=await sharp(bytes).extract({left:100,top:100,width:1,height:1}).removeAlpha().raw().toBuffer();
        call.images.push({sha:hash(bytes),rgb:[...rgb]});
      }
      const bound=parts.find(p=>p.text?.startsWith("Fidelity data ("))?.text;
      if(!bound)throw Error("comparison plan missing");
      const {plan,outputSha256}=JSON.parse(bound.slice(bound.indexOf("{")));
      const checks=plan.constraints.map((constraint:{id:string})=>({id:constraint.id,status:"pass",objectRegion:"画面中央背景",
        observation:"原稿蓝色，修改稿红色",evidence:"同一位置中心像素的两张归档图片"}));
      const content=JSON.stringify({score:100,results:[],visualFidelity:{inputSha256:plan.inputSha256,outputSha256,checks}});
      res.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify({choices:[{message:{content}}]}));
    } catch {res.writeHead(400).end();}
  });
  await new Promise<void>(ok=>server.listen(0,"127.0.0.1",ok));
  try {
    const addr=server.address();if(!addr||typeof addr==="string")throw Error("missing loopback listener");
    bindTestPilot(userId,"http://127.0.0.1:"+addr.port+"/v1",userId);
    vi.stubEnv("SOL_DSH_HOME",home);
    vi.stubEnv("BRANDAI_AI_SERVICE_URL",aiUrl!);vi.stubEnv("DEEPFLARE_V2_ENABLED","1");vi.stubEnv("DEEPFLARE_V2_WORKSPACE_IDS",wsId);
    vi.stubEnv("SOL_DSH_ENABLED","1");vi.stubEnv("DEEPFLARE_V2_NATIVE_DISPATCH","1");
    vi.stubEnv("ADMIN_EMAILS","");
    const s3=await import("../src/lib/s3");
    vi.spyOn(s3,"getObjectStream").mockImplementation(async key=>{
      const bytes=objects.get(key);if(!bytes)throw Error("Unknown test object");
      return {body:Readable.from([bytes]),contentLength:bytes.length,contentType:"image/png"};
    });
    const planner=vi.spyOn(await import("../src/lib/sol-brief-session"),"planSessionBrief");
    if(!native)planner.mockRejectedValue(new Error("Injected DSH planner outage"));
    const route=await import("../src/app/api/workspaces/[wsId]/projects/[projectId]/sol-poster-brief/route");
    const {runPosterBrief}=await import("../src/lib/sol-poster-brief");
    const ctx={params:Promise.resolve({wsId,projectId})};
    const url="http://127.0.0.1/api/workspaces/"+wsId+"/projects/"+projectId+"/sol-poster-brief";
    const headers=()=>({"Content-Type":"application/json","X-Novart-User":actor});
    const post=(data:unknown)=>route.POST(new Request(url,{method:"POST",headers:headers(),body:JSON.stringify(data)}),ctx);
    const get=()=>route.GET(new Request(url,{headers:headers()}),ctx);
    await prisma.user.createMany({data:[userId,otherUserId].map(id=>({id,email:id+"@example.test"}))});
    await prisma.user.create({data:{id:adminId,email:adminId+"@example.test",isAdmin:true}});
    await prisma.brandWorkspace.create({data:{id:wsId,name:"双稿试点",ownerId:userId}});
    await prisma.project.create({data:{id:projectId,workspaceId:wsId,name:"对照审稿"}});
    const gen=await prisma.generation.create({data:{workspaceId:wsId,projectId,status:"SUCCEEDED",sceneType:"SCENE",scene:"档案",sellingPoint:"测试"}});
    const raw=await prisma.studioGenerationRequest.create({data:{id:"sgr_"+id(),workspaceId:wsId,projectId,userId,generationId:gen.id,prompt:"档案",
      mutationId:randomUUID(),payloadHash:id(),documentRevision:1,workflowRevision:0,contextHash:id(),status:"SUCCEEDED",jobData:{},sizeSelection:{},expiresAt}});
    const src=await archive(raw,"#2255cc","APPROVED");
    const sourceShape="shape:source",outputShape="shape:edited";
    const original={shapeId:sourceShape,assetSha256:src.sha256};
    await prisma.editorDocument.create({data:{projectId,workspaceId:wsId,canvas:canvas([{url:src.url,shape:sourceShape}]),checksum:id(),mutationId:randomUUID(),updatedById:userId}});
    const userRequest="仅把蓝色背景改成红色，保留原图画幅和方向。";
    const editInstruction="将背景改为红色。";
    const prepared=await post({mutationId:randomUUID(),target:original,documentRevision:1,contextRevision:0,conversation:{access:"prepare-edit",message:userRequest}});
    const proposal=await prepared.json();expect(prepared.status,JSON.stringify(proposal)).toBe(202);
    // Seed the earlier successful text suggestion; the approval that binds it to the production edit below is real.
    await prisma.asyncTask.update({where:{id:proposal.id},data:{status:"SUCCEEDED",resultJson:{model:"fixture",audit:{skill:"targeted-revision/v1"},
      review:{recommendation:"核对背景",editInstruction,evidence:[],versionId:src.versionId,checkedHash:src.sha256}}}});
    const confirmed=await post({action:"confirm-edit",briefId:proposal.id,target:original,documentRevision:1,contextRevision:0});
    const change=await confirmed.json();expect(confirmed.status,JSON.stringify(change)).toBe(202);
    const modification=await prisma.studioGenerationRequest.findUniqueOrThrow({where:{id:change.requestId}});
    expect(modification.prompt).toContain(userRequest);
    expect(modification.prompt).toContain(editInstruction);
    const genInput=await prisma.generation.findUniqueOrThrow({where:{id:modification.generationId},select:{sellingPoint:true}});
    expect(genInput.sellingPoint).toBe(modification.prompt);
    const dest=await archive(modification,"#cc4422","SUBMITTED");
    const doc=await prisma.editorDocument.update({where:{projectId},data:{revision:{increment:1},canvas:canvas([{url:src.url,shape:sourceShape},{url:dest.url,shape:outputShape}])}});
    const archivedRows=()=>prisma.generationVersion.findMany({where:{id:{in:[src.versionId,dest.versionId]}},orderBy:{id:"asc"},
      select:{id:true,imageUrl:true,reviewStatus:true,reviewedAt:true,reviewedById:true,reviewNote:true,isFinal:true,complianceReport:true}});
    const before=await archivedRows();
    const conversation={access:"review",inspectImage:true,compareEditFor:proposal.id,message:"对照原稿与修改稿，核验背景变色。"};
    const submit=(target:typeof original)=>post({mutationId:randomUUID(),documentRevision:doc.revision,contextRevision:0,target,conversation});
    const modified={shapeId:outputShape,assetSha256:dest.sha256};
    const invalid=await submit(original);
    expect([404,409,422]).toContain(invalid.status);
    expect(calls).toHaveLength(0);
    actor=otherUserId;const denied=await submit(modified);actor=userId;
    expect([403,404,409]).toContain(denied.status);expect(calls).toHaveLength(0);
    const accepted=await submit(modified);const issued=await accepted.json();expect(accepted.status,JSON.stringify(issued)).toBe(202);
    await runPosterBrief(issued.id);await runPosterBrief(issued.id);
    const history=await get();expect(history.status).toBe(200);
    const row=(await history.json()).find((record:{id:string})=>record.id===issued.id);
    expect(calls).toEqual([{path:"/v1/chat/completions",images:[{sha:dest.sha256,rgb:[204,68,34]},{sha:src.sha256,rgb:[34,85,204]}]}]);
    expect(planner).toHaveBeenCalledTimes(1);
    expect(textErrors).toEqual(native?["/v1/chat/completions"]:[]);
    expect(row).toMatchObject({status:"FAILED",review:{comparison:{sourceVersionId:src.versionId,sourceSha256:src.sha256,
      outputVersionId:dest.versionId,outputSha256:dest.sha256,outcome:"pass"}}});
    expect(row.review.evidence.join(" ")).toContain("原稿蓝色");
    const {solTrace}=await import("../src/lib/sol-trace");
    await expect(solTrace(issued.id)).rejects.toMatchObject({status:403});
    actor=adminId;
    const traced=(await solTrace(issued.id)).turns.find(turn=>turn.id===issued.id);
    expect(traced).toMatchObject({status:"FAILED",visualEvidence:true,visualAttempt:"confirmed"});
    actor=userId;
    expect(await archivedRows()).toEqual(before);
    expect(hash(objects.get(src.objectKey)!)).toBe(src.sha256);
    expect(hash(objects.get(dest.objectKey)!)).toBe(dest.sha256);
    expect(await prisma.studioGenerationRequest.count({where:{projectId}})).toBe(2);
    const usage=await prisma.$queryRaw<{operation:string;used:number}[]>`SELECT operation,used FROM "SolPilotUsage" WHERE "bindingId"=${userId} AND operation IN ('generate','vision','edit') ORDER BY operation`;
    expect(usage).toEqual([{operation:"vision",used:1}]);
    await prisma.asset.update({where:{id:src.assetId},data:{availableForGeneration:false}});
    const reread=await get();expect(reread.status).toBe(200);
    const hidden=(await reread.json()).find((item:{id:string})=>item.id===issued.id);
    expect(hidden.review.evidence).toEqual([]);
    expect(hidden.review.comparison).toBeUndefined();
    expect(hidden.review.checkedHash).toBeNull();
    const revoked=await submit(modified);
    expect([403,404,409,422]).toContain(revoked.status);
    expect(calls).toHaveLength(1);
    if(process.env.SOL_PAIR_TEST_TRACE==="1")console.info("PAIR_ACCEPTANCE",JSON.stringify({
      visualPosts:calls.length,imagesInSingleProviderPost:calls[0]!.images,outputSha:dest.sha256,sourceSha:src.sha256,
      editOrGeneratePosts:0,reviewOperandMismatchHttp:invalid.status,unpermittedActorHttp:denied.status,sourceRevokedHttp:revoked.status,
      rowStatus:row.status,outcome:row.review.comparison.outcome,confirmedEvidenceCount:row.review.evidence.length,
      afterRevocationEvidenceCount:hidden.review.evidence.length,humanDecisionsUnchanged:true,modelTraffic:"localhost HTTP fixture only",
      adminTraceConfirmed:traced?.visualEvidence,textErrorPosts:textErrors.length,plannerFailure:native?"Rust/DSH received HTTP 400 from local text gateway":"injected at DSH planner boundary"
    }));
  } finally {
    server.closeAllConnections();await new Promise<void>(ok=>server.close(()=>ok()));
    await rm(home,{recursive:true,force:true});
    if(db===process.env.DATABASE_URL){
      await prisma.$executeRaw`DELETE FROM "SolPilotUsage" WHERE "bindingId"=${userId}`;
      await prisma.brandWorkspace.deleteMany({where:{id:wsId}});
      await prisma.user.deleteMany({where:{id:{in:[userId,otherUserId,adminId]}}});
    }
    actor=userId;vi.restoreAllMocks();vi.unstubAllEnvs();
  }
},30_000);

it.skipIf(!db)("reopens the designer's exact pair, deduplicates its rework turn and checks the decision again before dispatch", async () => {
  const database = new URL(db!);
  if (db !== process.env.DATABASE_URL || database.hostname !== "127.0.0.1" || !["/sol_agent_test","/novart_integration_test"].includes(database.pathname))
    throw Error("Requires a disposable local Sol database");
  const { studioEditReview } = await import("../src/lib/studio-edit-review");
  const { createPosterBrief, confirmSolEdit, runPosterBrief } = await import("../src/lib/sol-poster-brief");
  const { assertStudioGenerationReady } = await import("../src/lib/studio-generation-lifecycle");
  const planner = vi.spyOn(await import("../src/lib/sol-brief-session"), "planSessionBrief");
  const s3 = await import("../src/lib/s3");
  vi.spyOn(s3, "getObjectStream").mockImplementation(async key => {
    const content = objects.get(key);
    if (!content) throw Error("unknown fixture artifact");
    return { body: Readable.from([content]), contentLength: content.length, contentType: "image/png" };
  });
  bindTestPilot(userId, "http://127.0.0.1:1/v1", userId);
  for (const [key, value] of Object.entries({ DEEPFLARE_V2_ENABLED: "1", DEEPFLARE_V2_WORKSPACE_IDS: wsId,
    SOL_DSH_ENABLED: "1", DEEPFLARE_V2_NATIVE_DISPATCH: "1" })) vi.stubEnv(key, value);
  const markReady = async (briefId: string, versionId: string, sha: string) => {
    await prisma.asyncTask.update({ where: { id: briefId }, data: { status: "SUCCEEDED", resultJson: { model: "fixture",
      audit: { skill: "targeted-revision/v1" }, review: { recommendation: "保护桌面", editInstruction: "只改墙色", evidence: [],
        versionId, checkedHash: sha } } } });
  };
  try {
    await prisma.user.createMany({ data: [userId, otherUserId].map(id => ({ id, email: id + "@example.test" })) });
    await prisma.brandWorkspace.create({ data: { id: wsId, ownerId: userId, name: "Review fixture" } });
    await prisma.project.create({ data: { id: projectId, workspaceId: wsId, name: "Rework" } });
    const gen = await prisma.generation.create({ data: { workspaceId: wsId, projectId, status: "SUCCEEDED", sceneType: "SCENE", scene: "fixture", sellingPoint: "test" } });
    const raw = await prisma.studioGenerationRequest.create({ data: { id: "sgr_" + id(), workspaceId: wsId, projectId, userId, generationId: gen.id,
      prompt: "original", mutationId: randomUUID(), payloadHash: id(), documentRevision: 1, workflowRevision: 0, contextHash: id(), status: "SUCCEEDED", jobData: {}, sizeSelection: {}, expiresAt } });
    const source = await archive(raw, "#2255cc", "APPROVED");
    const target = { shapeId: "shape:original", assetSha256: source.sha256 };
    await prisma.editorDocument.create({ data: { projectId, workspaceId: wsId, canvas: canvas([{ url: source.url, shape: target.shapeId }]),
      checksum: id(), mutationId: randomUUID(), updatedById: userId } });
    const scope = { documentRevision: 1, contextRevision: 0, target };
    const proposal = await createPosterBrief(wsId, projectId, userId, { ...scope, mutationId: randomUUID(), conversation: { access: "prepare-edit", message: "只改墙色" } });
    await markReady(proposal.id, source.versionId, source.sha256);
    const confirmation = { ...scope, action: "confirm-edit", briefId: proposal.id };
    const first = await confirmSolEdit(wsId, projectId, userId, confirmation);
    const rejected = await archive(await prisma.studioGenerationRequest.findUniqueOrThrow({ where: { id: first.requestId } }), "#dcaa66", "SUBMITTED");
    const record = { requestId: first.requestId, outputSha256: rejected.sha256, sourceAssetId: source.assetId, sourceSha256: source.sha256 };
    const review = (update?: unknown) => studioEditReview(wsId, projectId, userId, rejected.versionId, update);
    const modelCount = () => prisma.studioGenerationRequest.count({ where: { projectId } });
    const reason = "桌面也被改暖了。";
    const view = await review({ ...record, sourceVersionId: source.versionId, revision: 0, decision: "NEEDS_CHANGES", reason });
    const unrelated = await createPosterBrief(wsId, projectId, userId, { ...scope, mutationId: randomUUID(), conversation: { message: "单独一份新简报" } });
    await markReady(unrelated.id, source.versionId, source.sha256);
    expect(await review()).toMatchObject({ reason, revision: 1, originBriefId: proposal.id, resumeBriefId: proposal.id, resumeStyleAssetId: null,
      source: { assetId: source.assetId, versionId: source.versionId, requestId: raw.id, shapeId: target.shapeId } });
    expect(await modelCount()).toBe(2);
    const link = { requestId: first.requestId, versionId: rejected.versionId, outputSha256: rejected.sha256, revision: view.revision };
    const continuation = { ...scope, reworkReview: link, mutationId: randomUUID(), conversation: { parentId: proposal.id, access: "prepare-edit", message: reason } };
    const submit = (data: unknown) => createPosterBrief(wsId, projectId, userId, data);
    await expect(submit({ ...continuation, conversation: { ...continuation.conversation, parentId: unrelated.id } })).rejects.toMatchObject({ status: 409 });
    await expect(submit({ ...continuation, reworkReview: { ...link, revision: 2 } })).rejects.toMatchObject({ status: 409 });
    await expect(submit({ ...continuation, reworkReview: { ...link, outputSha256: source.sha256 } })).rejects.toMatchObject({ status: 409 });
    await expect(submit({ ...continuation, conversation: { ...continuation.conversation, message: "改成蓝色" } })).rejects.toMatchObject({ status: 409 });
    await expect(studioEditReview(wsId, projectId, otherUserId, rejected.versionId)).rejects.toMatchObject({ status: 404 });
    const [a, b] = await Promise.all([submit(continuation), submit({ ...continuation, mutationId: randomUUID() })]);
    expect(a.id).toBe(b.id);
    expect(a.reworkReview).toEqual(link);
    expect(a.conversation?.resumed).toBe(true);
    await markReady(a.id, source.versionId, source.sha256);
    const nextConfirmation = { ...confirmation, briefId: a.id };
    const redo = await confirmSolEdit(wsId, projectId, userId, nextConfirmation);
    expect((await confirmSolEdit(wsId, projectId, userId, nextConfirmation)).requestId).toBe(redo.requestId);
    expect(await modelCount()).toBe(3);
    const started = await prisma.studioGenerationRequest.update({ where: { id: redo.requestId }, data: { status: "RUNNING", providerStartedAt: new Date() } });
    await expect(assertStudioGenerationReady(started)).resolves.toBeUndefined();
    await review({ ...record, revision: 1, decision: "ACCEPTED" });
    await expect(assertStudioGenerationReady(started)).rejects.toMatchObject({ status: 409 });
    expect(await review()).toMatchObject({ decision: "ACCEPTED", reason: null, revision: 2 });
    await prisma.asyncTask.update({ where: { id: a.id }, data: { status: "PENDING" } });
    await runPosterBrief(a.id);
    expect((await prisma.asyncTask.findUniqueOrThrow({ where: { id: a.id } })).status).toBe("FAILED");
    expect(planner).not.toHaveBeenCalled();
  } finally {
    await prisma.$executeRaw`DELETE FROM "SolPilotUsage" WHERE "bindingId"=${userId}`;
    await prisma.brandWorkspace.deleteMany({ where: { id: wsId } });
    await prisma.user.deleteMany({ where: { id: { in: [userId,otherUserId] } } });
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  }
}, 30_000);
