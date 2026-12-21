import { createHash, randomUUID } from "node:crypto";
import { prisma } from "@brandai/db";
import { expect, it, vi } from "vitest";
import { taskExecutionJournal } from "../src/lib/sol-execution-journal";
import { reserveSolText, settleSolText, solTextReservations } from "../src/lib/sol-text-reservation";
import { bindTestMediaWindow } from "./sol-pilot-fixture";

const db=process.env.SOL_AGENT_TEST_DB??process.env.SOL_OBJECT_TEST_DB;
const isolated=it.skipIf(!db);
type Ticket=Awaited<ReturnType<typeof reserveSolText>>;

async function fixture() {
  const url=new URL(db!);
  if(db!==process.env.DATABASE_URL || url.hostname!=="127.0.0.1" ||
    url.pathname!==(process.env.SOL_AGENT_TEST_DB?"/sol_agent_test":"/sol_protocol_fixture"))throw Error("isolated DB required");
  const workspaceId=randomUUID(),userId=randomUUID(),projectId=randomUUID();
  const plan=JSON.stringify([{projectId,text:16,generate:0,edit:0,vision:1,reviewText:2}]);
  const bindingId="sol-product-20261213-media-alloc-"+createHash("sha256").update(plan).digest("hex").slice(0,32);
  const scope={workspaceId,userId,projectId,bindingId};
  const ids=[bindingId,bindingId+":"+projectId,bindingId+":"+projectId+":general"];
  await prisma.$transaction(async tx=>{
    await tx.user.create({data:{id:userId,email:userId+"@example.invalid"}});
    await tx.brandWorkspace.create({data:{id:workspaceId,ownerId:userId,name:"文字预留回归"}});
    await tx.project.create({data:{id:projectId,workspaceId,name:"文字预留回归"}});
  });
  bindTestMediaWindow({...scope,textLimit:16,generateLimit:0,editLimit:0,visionLimit:1});
  vi.stubEnv("SOL_PILOT_PROJECT_ALLOWANCES",plan);
  const create=async(canvas:boolean)=>{
    const {id}=await prisma.asyncTask.create({data:{workspaceId,refId:projectId,status:"RUNNING",
      kind:canvas?"SOL_CANVAS_OBJECTS_V1":"SOL_POSTER_BRIEF_V1",expiresAt:new Date(Date.now()+60_000),
      inputJson:{userId,...(canvas?{bindingId}:{pilotBindingId:bindingId}),preserve:"unchanged"}}});
    return id;
  };
  const usage=async()=>Promise.all(ids.map(async ledger=>(await prisma.solPilotUsage.findUniqueOrThrow({
    where:{bindingId_operation:{bindingId:ledger,operation:"text"}}})).used));
  return {scope,ids,create,usage,
    read:async(id:string)=>(await prisma.asyncTask.findUniqueOrThrow({where:{id}})).inputJson,
    reserve:(id:string,wanted=8)=>prisma.$transaction(tx=>reserveSolText(tx,scope,id,wanted,2)),
    journal:(t:Ticket)=>taskExecutionJournal(t.taskId,workspaceId,async()=>{},t.pass),
    settle:(t:Ticket,calls:number)=>prisma.$transaction(tx=>settleSolText(tx,scope,t,{providerCalls:calls})),
    cancel:(t:Ticket)=>prisma.$transaction(tx=>settleSolText(tx,scope,t,{beforeDispatch:true})),
    close:async()=>{
      vi.unstubAllEnvs();
      await prisma.brandWorkspace.deleteMany({where:{id:workspaceId}});
      await prisma.user.deleteMany({where:{id:userId}});
      await prisma.solPilotUsage.deleteMany({where:{bindingId:{in:ids}}});
    },
  };
}

isolated("keeps the full brief hold after 1 of 8 requests and process exit, with no replay",async()=>{
  const f=await fixture();
  try{
    const id=await f.create(false);
    const claims=await Promise.allSettled([f.reserve(id),f.reserve(id)]);
    const [t]=claims.flatMap(x=>x.status==="fulfilled"?[x.value]:[]);
    expect(claims.filter(x=>x.status==="fulfilled")).toHaveLength(1);
    const journal=f.journal(t!),clientRequestId=randomUUID();
    await journal.record({kind:"model_dispatch",clientRequestId,call:1},false);
    await journal.record({kind:"model_response",clientRequestId,call:1,status:200},false);
    await journal.record({kind:"runtime_exit",reason:"process",exitCode:1,signal:null},false);
    await expect(f.cancel(t!)).rejects.toMatchObject({status:409});
    await expect(f.settle(t!,1)).rejects.toMatchObject({status:409});
    await expect(f.journal(t!).record({kind:"model_dispatch",call:2,clientRequestId:randomUUID()},false)).rejects.toMatchObject({status:409});
    await expect(f.reserve(id)).rejects.toMatchObject({status:409});
    expect(await f.usage()).toEqual([8,8,8]);
    expect(solTextReservations(await f.read(id))).toEqual([{reserved:8,released:0,held:8,paired:1,
      missingResponse:0,unresolved:7,state:"unknown",requests:[{call:1,repair:false,status:200}]}]);
  }finally{await f.close();}
});

isolated("pairs a restarted correction ordinal, rolls back a failed settlement and refunds unused credit once",async()=>{
  const f=await fixture();
  try{
    const id=await f.create(false),t=await f.reserve(id),j=f.journal(t);
    const first=randomUUID();
    for(const repair of [false,true]){
      if(repair)expect(await j.claimRepair()).toBe(true);
      const clientRequestId=repair?randomUUID():first;
      const sent={kind:"model_dispatch" as const,call:1,clientRequestId};
      await j.record(sent,repair);
      await expect(j.record(sent,repair)).rejects.toMatchObject({status:409});
      await expect(j.record({kind:"model_response",call:1,clientRequestId:randomUUID(),status:200},repair)).rejects.toMatchObject({status:409});
      await j.record({kind:"model_response",call:1,clientRequestId,status:200},repair);
      await j.record({kind:"answer_received",bytes:16,seq:3},repair);
    }
    await expect(f.settle(t,1)).rejects.toMatchObject({status:409});
    await expect(prisma.$transaction(async tx=>{
      await settleSolText(tx,f.scope,t,{providerCalls:2});
      throw new Error("rollback after counters");
    })).rejects.toThrow("rollback after counters");
    expect(await f.usage()).toEqual([8,8,8]);
    const other=await f.reserve(await f.create(true));
    expect(other.reserved).toBe(6);
    const results=await Promise.allSettled([f.settle(t,2),f.settle(t,2)]);
    expect(results.filter(x=>x.status==="fulfilled")).toHaveLength(1);
    expect(await f.usage()).toEqual([8,8,8]);
    expect(await f.read(id)).toMatchObject({modelSteps:2,preserve:"unchanged"});
    expect(solTextReservations(await f.read(id))).toMatchObject([{state:"settled",held:2,released:6,unresolved:0,paired:2}]);
    await f.cancel(other);
    const next=await f.reserve(id,6);
    await expect(f.journal(next).record({kind:"model_dispatch",call:1,clientRequestId:first},false)).rejects.toMatchObject({status:409});
    await f.cancel(next);
    expect(await f.usage()).toEqual([2,2,2]);
    expect(solTextReservations(await f.read(id)).map(x=>x.state)).toEqual(["settled","cancelled"]);
  }finally{await f.close();}
});

isolated("only cancels the exact canvas ticket before dispatch, including after a stop",async()=>{
  const f=await fixture();
  try{
    const id=await f.create(true),t=await f.reserve(id);
    const sibling=await f.reserve(await f.create(true));
    for(const key of ["workspaceId","projectId","userId","bindingId"]){
      await expect(prisma.$transaction(tx=>settleSolText(tx,{...f.scope,[key]:randomUUID()},t,{beforeDispatch:true}))).rejects.toMatchObject({status:409});
    }
    await expect(f.cancel({...t,pass:sibling.pass})).rejects.toMatchObject({status:409});
    await prisma.asyncTask.update({where:{id},data:{status:"FAILED"}});
    const cancels=await Promise.allSettled([f.cancel(t),f.cancel(t)]);
    expect(cancels.filter(x=>x.status==="fulfilled")).toHaveLength(1);
    expect(await f.usage()).toEqual([6,6,6]);
    expect(await f.read(id)).toMatchObject({modelSteps:0,textReservations:[{state:"cancelled",released:8}]});
    await expect(f.journal(t).record({kind:"model_dispatch",call:1,clientRequestId:randomUUID()},false)).rejects.toMatchObject({status:409});
  }finally{await f.close();}
});

isolated("accepts only a matching late response after interruption, never another dispatch or release",async()=>{
  const f=await fixture();
  try{
    const id=await f.create(true),t=await f.reserve(id),j=f.journal(t);
    const clientRequestId=randomUUID();
    await j.record({kind:"model_dispatch",clientRequestId,call:1},false);
    // Even a fresh ID while still RUNNING cannot take the next slot after an unknown send.
    await expect(j.record({kind:"model_dispatch",call:2,clientRequestId:randomUUID()},false)).rejects.toMatchObject({status:409});
    await prisma.asyncTask.update({where:{id},data:{status:"FAILED"}});
    expect(solTextReservations(await f.read(id),"FAILED")).toMatchObject([{state:"unknown",missingResponse:1,unresolved:8}]);
    await expect(j.record({kind:"model_dispatch",call:2,clientRequestId:randomUUID()},false)).rejects.toMatchObject({status:409});
    const response={kind:"model_response" as const,call:1,clientRequestId,status:503};
    await expect(j.record(response,true)).rejects.toMatchObject({status:409});
    await j.record(response,false);
    await expect(j.record(response,false)).rejects.toMatchObject({status:409});
    await expect(f.cancel(t)).rejects.toMatchObject({status:409});
    await expect(f.settle(t,1)).rejects.toMatchObject({status:409});
    expect(await f.usage()).toEqual([8,8,8]);
    expect(solTextReservations(await f.read(id),"FAILED")).toMatchObject([{state:"unknown",paired:1,missingResponse:0,unresolved:7}]);
  }finally{await f.close();}
});

async function invalidAnswer(f:Awaited<ReturnType<typeof fixture>>,t:Ticket,repair=false) {
  const j=f.journal(t);
  for(const correction of repair?[false,true]:[false]){
    if(correction)expect(await j.claimRepair()).toBe(true);
    for(let call=1;call<=(correction?1:6);call++){
      const clientRequestId=randomUUID();
      await j.record({kind:"model_dispatch",call,clientRequestId},correction);
      await j.record({kind:"model_response",status:200,call,clientRequestId},correction);
    }
    await j.record({kind:"answer_received",bytes:99,seq:correction?9:4},correction);
    await j.record({kind:"invalid_output",detail:"fields"},correction);
    if(!correction)await j.record({kind:"repair_decision",issue:"fields",reason:repair?"claimed":"local_only",
      used:6,budget:8,remainingMs:58_898},false);
  }
  await j.record({kind:"repair_outcome",result:"invalid",dispatchRecorded:repair},repair);
}

isolated.each([false,true])("settles only paired text on a failed output, preserving checkpoints (canvas %s)",async canvas=>{
  const f=await fixture();
  try{
    const id=await f.create(canvas), t=await f.reserve(id);
    if(canvas)await prisma.$executeRaw`UPDATE "AsyncTask" SET "inputJson"=jsonb_set("inputJson",'{canvasCheckpoint}','{"saved":true}') WHERE id=${id}`;
    await invalidAnswer(f,t,canvas);
    const fail=()=>prisma.$transaction(tx=>settleSolText(tx,f.scope,t,{invalidOutput:"invalid reply",signal:new AbortController().signal}));
    const concurrent=await Promise.allSettled([fail(),fail()]);
    expect(concurrent.filter(r=>r.status==="fulfilled")).toHaveLength(1);
    const row=await prisma.asyncTask.findUniqueOrThrow({where:{id}});
    expect(row).toMatchObject({status:"FAILED",error:"invalid reply"});
    const n=canvas?7:6;
    expect(row.inputJson).toMatchObject({modelSteps:n,preserve:"unchanged",...(canvas&&{canvasCheckpoint:{saved:true}})});
    expect(solTextReservations(row.inputJson,row.status)).toMatchObject([{state:"settled",reserved:8,held:n,released:8-n,paired:n,unresolved:0}]);
    expect(await f.usage()).toEqual([n,n,n]);
    await expect(f.reserve(id,2)).rejects.toMatchObject({status:409});
    await expect(fail()).rejects.toMatchObject({status:409});
  }finally{await f.close();}
});

isolated("leaves an incomplete skill refusal frozen and releases only three unused slots on terminal proof",async()=>{
  const f=await fixture();
  try{
    const id=await f.create(false),t=await f.reserve(id),j=f.journal(t);
    for(let call=1;call<=5;call++){
      const clientRequestId=randomUUID();
      await j.record({kind:"model_dispatch",call,clientRequestId},false);
      await j.record({kind:"model_response",status:200,call,clientRequestId},false);
    }
    await j.record({kind:"answer_received",bytes:5646,seq:27},false);
    const fail=()=>prisma.$transaction(tx=>settleSolText(tx,f.scope,t,{invalidOutput:"skill denied",signal:new AbortController().signal}));
    await expect(fail()).rejects.toMatchObject({status:409});
    expect(await f.usage()).toEqual([8,8,8]);
    await j.record({kind:"invalid_output",detail:"本轮技能范围不符"},false);
    await j.record({kind:"repair_decision",issue:"skill_scope",reason:"skill_required",used:5,budget:8,remainingMs:22000},false);
    await expect(fail()).rejects.toMatchObject({status:409});
    await j.record({kind:"repair_outcome",result:"rejected",dispatchRecorded:false},false);
    expect((await Promise.allSettled([fail(),fail()])).filter(r=>r.status==="fulfilled")).toHaveLength(1);
    const saved=await prisma.asyncTask.findUniqueOrThrow({where:{id}});
    expect(saved).toMatchObject({status:"FAILED",error:"skill denied",inputJson:{modelSteps:5,preserve:"unchanged"}});
    expect(solTextReservations(saved.inputJson,saved.status)).toMatchObject([{state:"settled",reserved:8,held:5,paired:5,released:3,missingResponse:0}]);
    expect(await f.usage()).toEqual([5,5,5]);
  }finally{await f.close();}
});

isolated("closes a rejected review after three calls and one verified repair, once",async()=>{
  const f=await fixture();
  try{
    const id=await f.create(true),t=await f.reserve(id),j=f.journal(t);
    const visualReceipt={state:"valid",scope:"rendered_canvas"};
    await prisma.$executeRaw`UPDATE "AsyncTask" SET "inputJson"=jsonb_set("inputJson",'{visualReceipt}',${JSON.stringify(visualReceipt)}::jsonb) WHERE id=${id}`;
    for(let call=1;call<=3;call++){
      const clientRequestId=randomUUID();
      await j.record({kind:"model_dispatch",call,clientRequestId},false);
      await j.record({kind:"model_response",status:200,call,clientRequestId},false);
    }
    await j.record({kind:"answer_received",bytes:141,seq:11},false);
    await j.record({kind:"invalid_output",detail:"json"},false);
    expect(await j.claimRepair()).toBe(true);
    await j.record({kind:"repair_decision",issue:"json",reason:"claimed",used:3,budget:8,remainingMs:9180},false);
    const request={call:1,purpose:"final_output" as const,clientRequestId:randomUUID()};
    await j.record({kind:"model_dispatch",...request},true);
    await j.record({kind:"model_response",...request,status:200},true);
    await j.record({kind:"answer_received",bytes:218,seq:13},true);
    const fail=()=>prisma.$transaction(tx=>settleSolText(tx,f.scope,t,{invalidOutput:"skill mismatch",signal:new AbortController().signal}));
    await expect(fail()).rejects.toMatchObject({status:409});
    expect(await f.usage()).toEqual([8,8,8]);
    await j.record({kind:"repair_outcome",result:"rejected",dispatchRecorded:true},true);
    const results=await Promise.allSettled([fail(),fail()]);
    expect(results.filter(r=>r.status==="fulfilled")).toHaveLength(1);
    const task=await prisma.asyncTask.findUniqueOrThrow({where:{id}});
    expect(task).toMatchObject({status:"FAILED",error:"skill mismatch",inputJson:{modelSteps:4,visualReceipt}});
    expect(solTextReservations(task.inputJson,task.status)).toMatchObject([{state:"settled",reserved:8,paired:4,held:4,released:4,unresolved:0}]);
    expect(await f.usage()).toEqual([4,4,4]);
    await expect(j.record({kind:"model_dispatch",call:2,clientRequestId:randomUUID()},true)).rejects.toMatchObject({status:409});
  }finally{await f.close();}
});

isolated.each(["abort","timeout","stopped","withdrawn","source withdrawn","interrupted","missing","historical","rollback"])(
  "does not settle an invalid output after %s",async mode=>{
    const f=await fixture();
    try{
      const id=await f.create(false),t=await f.reserve(id),abort=new AbortController();
      const j=f.journal(t);
      if(mode==="missing")await j.record({kind:"model_dispatch",call:1,clientRequestId:randomUUID()},false);
      else await invalidAnswer(f,t);
      if(mode==="interrupted")await j.record({kind:"runtime_exit",reason:"timeout",exitCode:null,signal:null},false);
      if(mode==="timeout")await prisma.asyncTask.update({where:{id},data:{expiresAt:new Date(Date.now()-1000)}});
      if(mode==="historical")await prisma.asyncTask.update({where:{id},data:{status:"FAILED"}});
      if(mode==="stopped")await prisma.$executeRaw`UPDATE "AsyncTask" SET "inputJson"=jsonb_set("inputJson",'{sessionStopped}','true') WHERE id=${id}`;
      if(mode==="withdrawn")await prisma.$executeRaw`UPDATE "AsyncTask" SET "inputJson"=jsonb_set("inputJson",'{withdrawnAt}','"withdrawn"') WHERE id=${id}`;
      if(mode==="abort")abort.abort();
      const before=await f.read(id);
      const attempt=prisma.$transaction(async tx=>{
        await settleSolText(tx,f.scope,t,{invalidOutput:"invalid reply",signal:abort.signal,
          checkSource:async()=>{if(mode==="source withdrawn")throw Error("source withdrawn");}});
        if(mode==="rollback")throw Error("rollback");
      });
      if(mode==="rollback" || mode==="source withdrawn")await expect(attempt).rejects.toThrow(mode);
      else await expect(attempt).rejects.toBeDefined();
      expect(await f.usage()).toEqual([8,8,8]);
      expect(await f.read(id)).toEqual(before);
      expect((await prisma.asyncTask.findUniqueOrThrow({where:{id}})).status).toBe(mode==="historical"?"FAILED":"RUNNING");
    }finally{await f.close();}
  });
