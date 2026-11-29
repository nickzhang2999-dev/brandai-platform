import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { prisma } from "@brandai/db";
import { SOL_QUEUED_IMAGE_CANCELLED } from "@brandai/contracts";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { listPosterBriefs, stopPosterWork, createPosterBrief, runPosterBrief, confirmPosterSet } from "../src/lib/sol-poster-brief";

// The service entry receives an authenticated user ID. Membership and all writes use PostgreSQL.
vi.mock("@/lib/api", () => ({
  ApiException: class extends Error { constructor(public status: number, message: string) { super(message); } },
}));
// External generation stays disconnected. The original PostgreSQL intake and quota run in full.
vi.mock("../src/lib/studio-generation-policy",async load=>({...await load<object>(),requireStudioGenerationServices:vi.fn()}));
vi.mock("../src/lib/studio-generation-queue",()=>({enqueueStudioGeneration:vi.fn()}));

const url=process.env.SOL_AGENT_TEST_DB;
const id=()=>randomUUID().replaceAll("-","");
const owner=id(), ws=id(), project=id(), other=id();
const roles=["appearance","scene","detail"] as const;
const expiresAt=new Date(Date.now()+300000);

(url ? describe : describe.skip)("Sol project withdrawal on PostgreSQL",()=>{
  beforeAll(async()=>{
    if (url!==process.env.DATABASE_URL || new URL(url!).hostname!=="127.0.0.1" || new URL(url!).pathname!=="/sol_agent_test")
      throw new Error("Requires dedicated loopback database");
    vi.stubEnv("DEEPFLARE_V2_ENABLED","1"); vi.stubEnv("DEEPFLARE_V2_WORKSPACE_IDS",ws);
    await prisma.user.createMany({data:[owner,other].map(id=>({id,email:id+"@example.invalid"}))});
    await prisma.brandWorkspace.create({data:{id:ws,ownerId:owner,name:"试点"}});
    await prisma.project.create({data:{id:project,workspaceId:ws,name:"试点项目"}});
  });
  afterAll(()=>vi.unstubAllEnvs());
  afterEach(async()=>{
    if (url===process.env.DATABASE_URL && new URL(url!).hostname==="127.0.0.1" && new URL(url!).pathname==="/sol_agent_test") {
      await prisma.generation.deleteMany({where:{workspaceId:ws}});
      await prisma.asyncTask.deleteMany({where:{workspaceId:ws,kind:"SOL_POSTER_BRIEF_V1"}});
    }
  });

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
  it("replays a single cancellation and refuses to cancel a claimed sibling",async()=>{
    const {briefId}=await fixture();
    const cancel=(role:string)=>stopPosterWork(ws,project,owner,{action:"cancel-queued-image",briefId,role});
    expect((await cancel("appearance")).withdrawnAt).toBeUndefined();
    await expect(cancel("appearance")).resolves.toHaveProperty("id",briefId);
    await expect(cancel("scene")).rejects.toMatchObject({status:409});
  });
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
  it.skipIf(!process.env.SOL_DSH_EXECUTABLE)("resumes a real DSH session, approves the revised plan once and reopens its cancelled children",async()=>{
    const textTurns:string[]=[];
    const server=createServer(async(req,res)=>{
      if(req.url!=="/v1/chat/completions"){res.writeHead(404).end();return;}
      const buffers:Buffer[]=[];for await(const chunk of req) buffers.push(Buffer.from(chunk));
      const body=JSON.parse(Buffer.concat(buffers).toString());
      textTurns.push(JSON.stringify(body.messages));
      const choices={appearance:"正面主视",scene:"陈列台",detail:"局部放大",nextStep:textTurns.length===1?"ask_audience":"ready"};
      res.writeHead(200,{"Content-Type":"text/event-stream"});
      for(const choice of [{delta:{role:"assistant",content:JSON.stringify(choices)},finish_reason:null},{delta:{},finish_reason:"stop"}])
        res.write("data: "+JSON.stringify({id:"fixture",model:"protocol",object:"chat.completion.chunk",created:1,choices:[{index:0,...choice}]})+"\n\n");
      res.end("data: [DONE]\n\n");
    });
    const home=await mkdtemp(join(tmpdir(),"sol-agent-check-"));
    await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
    try {
      const address=server.address();if(!address || typeof address==="string") throw new Error("missing loopback port");
      vi.stubEnv("SOL_DSH_HOME",home); vi.stubEnv("SOL_DSH_ENABLED","1");vi.stubEnv("DEEPFLARE_V2_NATIVE_DISPATCH","1");
      vi.stubEnv("SOL_DSH_MODEL_URL","http://127.0.0.1:"+address.port+"/v1");vi.stubEnv("SOL_DSH_MODEL","protocol");
      const p=await prisma.project.create({data:{workspaceId:ws,name:"DSH简报联调"}});
      const assetId=id(), assetSha256="a".repeat(64), shapeId="shape:fan", raw="/api/workspaces/"+ws+"/assets/"+assetId+"/raw";
      await prisma.asset.create({data:{id:assetId,workspaceId:ws,category:"PRODUCT",fileName:"办公风扇.png",url:raw,
        mimeType:"image/png",storageKey:assetId,sizeBytes:100,projectLinks:{create:{projectId:p.id}}}});
      const upload=await prisma.asyncTask.create({data:{workspaceId:ws,kind:"STUDIO_UPLOAD",status:"SUCCEEDED"}});
      await prisma.studioMaterialUpload.create({data:{workspaceId:ws,projectId:p.id,userId:owner,taskId:upload.id,mutationId:randomUUID(),
        assetId,sha256:assetSha256,width:100,height:100,fileName:"办公风扇.png",mimeType:"image/png",sizeBytes:100,objectKey:assetId,expiresAt}});
      const store={[shapeId]:{id:shapeId,type:"c-image",typeName:"shape",props:{url:raw,w:100,h:100}}};
      const canvas="SHAKKERDATA://"+gzipSync(JSON.stringify({tldrawSnapshot:{document:{schema:{},store}}})).toString("base64");
      await prisma.editorDocument.create({data:{workspaceId:ws,projectId:p.id,canvas,checksum:id(),mutationId:randomUUID(),updatedById:owner}});
      const scope={target:{shapeId,assetSha256},documentRevision:1,contextRevision:0};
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
      expect(next.planningRecord).toMatchObject({planner:"dsh",parentId:first.id,skill:"brand-poster/v1"});
      expect(next.planningRecord?.lastSequence).toBeGreaterThan(0);
      const command={...scope,briefId:next.id,action:"confirm-set"};
      const accepted=await confirmPosterSet(ws,p.id,owner,command);
      const replay=await confirmPosterSet(ws,p.id,owner,command);
      expect(new Set(accepted.requests.map(r=>r.requestId)).size).toBe(3);
      expect(replay.requests.map(r=>r.requestId)).toEqual(accepted.requests.map(r=>r.requestId));
      await stopPosterWork(ws,p.id,owner,{action:"withdraw-brief",briefId:next.id});
      expect((await history())[0]).toMatchObject({withdrawnAt:expect.any(String),imageSet:{scene:accepted.requests[1]!.requestId}});
      expect(await prisma.studioGenerationRequest.count({where:{projectId:p.id,error:SOL_QUEUED_IMAGE_CANCELLED,providerStartedAt:null}})).toBe(3);
      expect(textTurns).toHaveLength(2);
    } finally {
      server.closeAllConnections(); await new Promise<void>(resolve=>server.close(()=>resolve()));
      if(dirname(resolve(home))===resolve(tmpdir())) await rm(home,{recursive:true,force:true});
    }
  },60000);
});
