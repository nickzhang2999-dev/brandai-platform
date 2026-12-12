import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { planSessionBrief, type SolObservation } from "../src/lib/sol-brief-session";
import { createHash, randomUUID } from "node:crypto";
import { prisma } from "@brandai/db";
import { expect, it, vi } from "vitest";
import { readPilotBudget, releaseUnusedPilotText, requirePilotDelivery, reservePilotCalls, reservePilotPost } from "../src/lib/sol-pilot-budget";
import { bindTestMediaWindow } from "./sol-pilot-fixture";

vi.mock("../src/lib/settings",()=>({getEffectiveStorage:async()=>({configured:true})}));

const db=process.env.SOL_AGENT_TEST_DB??process.env.SOL_OBJECT_TEST_DB;
const isolated=it.skipIf(!db);

async function fixture(credits:{text:number;generate:number;edit:number;reviewText?:number},
  run:(task:{projectId:string;workspaceId:string;userId:string;bindingId:string})=>Promise<void>) {
  const url=new URL(db!);
  if(db!==process.env.DATABASE_URL || url.hostname!=="127.0.0.1" ||
    url.pathname!==(process.env.SOL_AGENT_TEST_DB?"/sol_agent_test":"/sol_protocol_fixture"))throw Error("isolated DB required");
  const {text,generate,edit,reviewText}=credits;
  const projectId=randomUUID(),workspaceId=randomUUID(),userId=randomUUID();
  const plan=JSON.stringify([{projectId,text,generate,edit,vision:1,reviewText}]);
  const bindingId="sol-product-20261212-media-alloc-"+createHash("sha256").update(plan).digest("hex").slice(0,32);
  const ledger=bindingId+":"+projectId;
  const {scope}=bindTestMediaWindow({bindingId,userId,workspaceId,textLimit:text,generateLimit:generate,editLimit:edit,visionLimit:1});
  vi.stubEnv("SOL_PILOT_PROJECT_ALLOWANCES",plan);
  try {
    await prisma.user.create({data:{id:userId,email:userId+"@example.invalid"}});
    await prisma.brandWorkspace.create({data:{id:workspaceId,ownerId:userId,name:"预算验证"}});
    await prisma.project.create({data:{id:projectId,workspaceId,name:"预算验证"}});
    await run({...scope,projectId});
  } finally {
    vi.unstubAllEnvs();
    await prisma.brandWorkspace.deleteMany({where:{id:workspaceId}});
    await prisma.user.deleteMany({where:{id:userId}});
    await prisma.solPilotUsage.deleteMany({where:{bindingId:{in:[bindingId,ledger,ledger+":general"]}}});
  }
}

isolated("keeps two prechecks plus verified review inside the same seven text calls across workers",async()=>{
  await fixture({text:7,generate:2,edit:0,reviewText:1},async task=>{
    const plan=()=>prisma.$transaction(tx=>reservePilotCalls(tx,task,"text",8,2,undefined,{access:"suggest"}));
    const calls=await Promise.allSettled([plan(),plan()]);
    expect(calls.filter(r=>r.status==="fulfilled")).toEqual([{status:"fulfilled",value:4}]);
    expect(calls.find(r=>r.status==="rejected")).toMatchObject({reason:{status:429}});
    await prisma.$transaction(tx=>releaseUnusedPilotText(tx,task,2));
    await expect(plan()).resolves.toBe(2);
    await expect(prisma.$transaction(tx=>requirePilotDelivery(tx,task,"generate",2,true))).rejects.toMatchObject({
      status:429,message:expect.stringContaining("自动回读至少还需 2 次")});
    await prisma.$transaction(tx=>requirePilotDelivery(tx,task,"generate",2));
    expect(await readPilotBudget(task)).toMatchObject({
      text:{used:4,generalRemaining:2,reviewOnlyRemaining:1},generate:{used:0,remaining:2}});
    for(let i=0;i<2;i++){
      await reservePilotPost(task,"text");
      await reservePilotPost(task,"generate");
    }
    await expect(reservePilotPost(task,"text")).rejects.toMatchObject({status:429});
    await expect(prisma.$transaction(tx=>reservePilotCalls(tx,task,"text",8,1,"selected_archive",{access:"review"}))).resolves.toBe(1);
    expect(await readPilotBudget(task)).toMatchObject({text:{used:7,remaining:0},generate:{used:2,remaining:0}});
  });
});

isolated("keeps the full signed review allocation when configured for fresh DSH readback",async()=>{
  await fixture({text:8,generate:2,edit:0,reviewText:2},async task=>{
    await expect(prisma.$transaction(tx=>reservePilotCalls(tx,task,"text",8,2,undefined,{access:"suggest"}))).resolves.toBe(4);
    await prisma.$transaction(tx=>requirePilotDelivery(tx,task,"generate",2,true));
    await Promise.all([reservePilotPost(task,"text"),reservePilotPost(task,"text")]);
    await expect(prisma.$transaction(tx=>reservePilotCalls(tx,task,"text",8,1,undefined,{access:"review"}))).rejects.toMatchObject({status:429});
    await expect(prisma.$transaction(tx=>reservePilotCalls(tx,task,"text",8,2,"returned_archive",{access:"review"}))).resolves.toBe(2);
  });
});

isolated("does not reserve unrequested image types, completed dispatches or a fraction of every turn",async()=>{
  await fixture({text:14,generate:2,edit:1},async task=>{
    await reservePilotPost(task,"text");
    await reservePilotPost(task,"generate");
    const plan=()=>prisma.$transaction(tx=>reservePilotCalls(tx,task,"text",8,2,undefined,{}));
    await expect(plan()).resolves.toBe(8);
    await expect(plan()).resolves.toBe(4);
    await expect(prisma.$transaction(tx=>requirePilotDelivery(tx,task,"generate",2))).rejects.toMatchObject({status:429});
    await prisma.$transaction(tx=>requirePilotDelivery(tx,task,"generate",1));
  });
  await fixture({text:5,generate:0,edit:0},async task=>{
    await expect(prisma.$transaction(tx=>reservePilotCalls(tx,task,"text",8,2,undefined,{}))).resolves.toBe(5);
  });
  for(const turn of [{access:"review"},{access:"prepare-edit",nativeCanvasOnly:true}] as const){
    await fixture({text:5,generate:2,edit:1},async task=>{
      await expect(prisma.$transaction(tx=>reservePilotCalls(tx,task,"text",8,2,undefined,turn))).resolves.toBe(5);
    });
  }
});

isolated("rejects unaffordable planning and partial confirmation without charging a failed batch",async()=>{
  await fixture({text:4,generate:2,edit:1,reviewText:1},async task=>{
    await expect(prisma.$transaction(tx=>reservePilotCalls(tx,task,"text",8,2,undefined,{}))).rejects.toMatchObject({status:429});
    expect((await readPilotBudget(task)).text.used).toBe(0);
    await expect(prisma.$transaction(tx=>reservePilotCalls(tx,task,"text",8,2,undefined,{access:"prepare-edit"}))).resolves.toBe(2);
    await expect(prisma.$transaction(tx=>requirePilotDelivery(tx,task,"generate",2))).rejects.toMatchObject({status:429});
    await prisma.$transaction(tx=>requirePilotDelivery(tx,task,"edit",1));
    expect(await readPilotBudget(task)).toMatchObject({text:{used:2,generalRemaining:1,reviewOnlyRemaining:1},edit:{used:0}});
  });
});

isolated("protects outstanding jobs against other planners and new batches, without blocking Worker prechecks",async()=>{
  await fixture({text:4,generate:2,edit:0,reviewText:1},async task=>{
    const {workspaceId,projectId,userId,bindingId}=task;
    for(const status of ["PENDING","RUNNING"] as const){
      const gen=await prisma.generation.create({data:{workspaceId,projectId,status,sceneType:"SCENE",scene:"fixture",sellingPoint:"fixture"}});
      await prisma.studioGenerationRequest.create({data:{workspaceId,projectId,userId,generationId:gen.id,mutationId:randomUUID(),
        prompt:"fixture",payloadHash:randomUUID(),contextHash:randomUUID(),sizeSelection:{},workflowRevision:0,documentRevision:1,
        status,jobData:{solPilotBindingId:bindingId},providerStartedAt:status==="PENDING"?null:new Date(),expiresAt:new Date(Date.now()+60_000)}});
    }
    await expect(prisma.$transaction(tx=>reservePilotCalls(tx,task,"text",8,2))).rejects.toMatchObject({status:429});
    await expect(prisma.$transaction(tx=>requirePilotDelivery(tx,task,"generate",1))).rejects.toMatchObject({status:429});
    await expect(prisma.$transaction(tx=>reservePilotCalls(tx,task,"text",8,1,undefined,{}))).resolves.toBe(1);
    await Promise.all([reservePilotPost(task,"text"),reservePilotPost(task,"text")]);
    expect((await readPilotBudget(task)).text).toMatchObject({used:3,reviewOnlyRemaining:1});
  });
});


it.skipIf(!db || !process.env.SOL_DSH_EXECUTABLE)("executes the short DSH plan and approved return within the same seven-call project",async()=>{
  await fixture({text:7,generate:2,edit:0,reviewText:1},async task=>{
    const sessionId=createHash("sha256").update(task.projectId).digest("hex");
    const briefId="spb_"+sessionId;
    const home=await mkdtemp(join(tmpdir(),"sol-budget-"));
    const design={items:[{title:"窗台",direction:"暖光落在木质桌面，台灯靠左",ratio:"4:5"},
      {title:"书架",direction:"台灯挂在书架边缘，突出可折叠支架",ratio:"9:16"}]};
    const calls:string[][]=[["skill"],["prepare_generation"],[],["skill","read_work_result"],[]];
    let index=0;
    const observations:string[]=[];
    const server=createServer(async(req,res)=>{
      let body="";
      for await(const chunk of req)body+=chunk;
      const parsed=JSON.parse(body);
      observations.push(parsed.tool_choice);
      const step=calls[index++]??[];
      const answer=step.length?{tool_calls:step.map((name,i)=>({id:"call_"+index+"_"+i,index:i,type:"function",
        function:{name,arguments:JSON.stringify(name==="skill"?{name:"brand-poster"}:{})}}))}:
        {content:JSON.stringify({primarySkill:"brand-poster",...(index===3?{design}:{recommendation:"两张均已归档，需设计师确认。"})})};
      const emit=(delta:object,finish_reason:string|null)=>res.write("data: "+JSON.stringify({
        id:"fixture",model:"protocol",object:"chat.completion.chunk",created:1,choices:[{index:0,delta,finish_reason}],
      })+"\n\n");
      res.writeHead(200,{"Content-Type":"text/event-stream"});
      emit({role:"assistant",...answer},null);emit({},step.length?"tool_calls":"stop");res.end("data: [DONE]\n\n");
    });
    try {
      await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
      const address=server.address();
      if(!address || typeof address==="string")throw Error("loopback fixture unavailable");
      vi.stubEnv("SOL_DSH_HOME",home);
      vi.stubEnv("SOL_DSH_MODEL_URL","http://127.0.0.1:"+address.port+"/v1");
      vi.stubEnv("SOL_DSH_MODEL","protocol");
      const facts={product:"台灯",brand:"本地测试",audience:"学生",goal:"双海报",approvedCopy:"",visualRequirements:"",rules:[]};
      const observation:SolObservation={canvas:{name:"台灯",revision:1,shapeId:"shape:lamp",assetSha256:"a".repeat(64)},
        work:[],vision:{versionId:null,checkedHash:null,evidence:[]}};
      const session={id:sessionId,affinity:"test",audience:facts.audience,resume:false};
      const budget=await prisma.$transaction(tx=>reservePilotCalls(tx,task,"text",8,2,undefined,{access:"suggest"}));
      const proposal=await planSessionBrief(facts,{message:"两张海报"},session,15000,observation,budget,new AbortController().signal);
      expect(proposal).toMatchObject({kind:"design",design,audit:{providerCalls:3,reads:expect.arrayContaining([expect.objectContaining({name:"prepare_generation"})])}});
      await prisma.$transaction(tx=>releaseUnusedPilotText(tx,task,budget-proposal.audit.providerCalls));
      await prisma.$transaction(tx=>requirePilotDelivery(tx,task,"generate",2,true));
      const inputJson={userId:task.userId,pilotBindingId:task.bindingId};
      await prisma.asyncTask.create({data:{id:briefId,workspaceId:task.workspaceId,refId:task.projectId,kind:"SOL_POSTER_BRIEF_V1",
        status:"SUCCEEDED",inputJson,resultJson:{returnState:"waiting"},expiresAt:new Date(Date.now()+60_000)}});
      for(const [i,draft] of design.items.entries()){
        await reservePilotPost(task,"text");
        await reservePilotPost(task,"generate");
        observation.work.push({requestId:randomUUID(),briefId,kind:"initial",draftNumber:i+1,requestedRatio:draft.ratio,
          status:"SUCCEEDED",archive:["已归档"],archiveState:"complete",versions:["v"+i],
          files:[{versionId:"v"+i,sha256:"c".repeat(64),width:800,height:1000}]});
      }
      await expect(prisma.$transaction(tx=>reservePilotCalls(tx,task,"text",1))).rejects.toMatchObject({status:429});
      const review=await prisma.$transaction(tx=>reservePilotCalls(tx,task,"text",8,2,"returned_archive",{access:"review",returnFor:briefId}));
      const result=await planSessionBrief(facts,{message:"回读已经归档的两张设计",access:"review",parentId:briefId},
        {...session,resume:true},15000,observation,review,new AbortController().signal,undefined,undefined,undefined,true);
      expect(result).toMatchObject({kind:"review",audit:{providerCalls:2,reads:expect.arrayContaining([expect.objectContaining({name:"read_work_result"})])}});
      expect(index).toBe(5);
      expect(observations[4]).toBe("none");
      expect(await readPilotBudget(task)).toMatchObject({text:{used:7,remaining:0},generate:{used:2,remaining:0}});
    } finally {
      await new Promise<void>(resolve=>{server.close(()=>resolve());server.closeAllConnections();});
      await prisma.asyncTask.deleteMany({where:{id:briefId,workspaceId:task.workspaceId}});
      await rm(home,{recursive:true,force:true});
    }
  });
},45_000);
