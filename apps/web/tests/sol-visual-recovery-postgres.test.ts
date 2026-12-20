import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { prisma, type Prisma } from "@brandai/db";
import { ComplianceCheckRequest, SolVisualExecutionReceipt } from "@brandai/contracts";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { newSolVisualExecution, visualReceiptUpdate } from "../src/lib/sol-visual-receipt";
import { runSolVisualInspection } from "../src/lib/sol-visual-inspection";
import { dispatchSolVisualRecovery } from "../src/lib/sol-visual-recovery";
import { bindTestMediaWindow, bindTestPilot } from "./sol-pilot-fixture";

const service=vi.hoisted(()=>vi.fn());
vi.mock("@/lib/ai-service",()=>({resolveAiService:service}));
vi.mock("@/lib/api",async()=>({ApiException:(await import("../src/lib/api-exception")).ApiException}));
vi.mock("@/lib/queue",()=>({connection:{},queuePrefix:"sol-fixture"}));
const db=process.env.SOL_OBJECT_TEST_DB;

it.skipIf(!db)("checks one paid POST against the original GET after worker loss, with no replay or task promotion", async()=>{
  if(db!==process.env.DATABASE_URL || new URL(db!).hostname!=="127.0.0.1" || new URL(db!).pathname!=="/sol_protocol_fixture")
    throw new Error("Requires the dedicated loopback sol_protocol_fixture database");
  // Exercise recovery in a fresh process with no access to the original in-memory execution.
  if(process.env.SOL_VISUAL_RECOVERY_CHILD==="1"){
    await dispatchSolVisualRecovery();
    return;
  }
  const userId=randomUUID(), workspaceId=randomUUID(), projectId=randomUUID(), bindingId="sol-product-20261212-media-"+randomUUID();
  const pilot={workspaceId,projectId,userId,bindingId};
  const inputSha256="b".repeat(64),outputSha256="a".repeat(64),revision="visual-fidelity-guard/1";
  const request=ComplianceCheckRequest.parse({imageUrl:"data:image/png;base64,YQ==",termLib:[],outputSha256,
    visualFidelityPlan:{inputSha256,revision,constraints:[{id:"review",strength:"soft",source:"user",target:"poster",attribute:"position",expected:"left"}]}});
  const events:string[]=[], keys=new Map<string,string>();
  let mode="",validHeaders=true,pausedTask="";
  const server=createServer(async(req,res)=>{
    const id=String(req.headers["x-novart-request-id"]), key=String(req.headers["x-novart-recovery-key"]);
    events.push(req.method+" "+req.url);
    if(req.method==="POST"){
      req.resume();
      keys.set(id,key);
      const stored=await prisma.solVisualCheckpoint.findUnique({where:{requestId:id}});
      validHeaders &&=!!stored && /^[a-f0-9]{64}$/.test(key) && !stored.ticket.includes(key);
      res.writeHead(500);res.end();return;
    }
    validHeaders &&=!!keys.get(id) && key===keys.get(id) && !req.headers["x-ov-vlm-key"];
    if(mode==="withdraw")await prisma.$executeRaw`UPDATE "AsyncTask" SET "inputJson"="inputJson" || '{"sessionStopped":true}'::jsonb WHERE id=${pausedTask}`;
    res.writeHead(200,{"Content-Type":"application/json"});
    res.end(JSON.stringify({results:[],report:{overall:"PASS",checkedAt:new Date().toISOString()},visualCheckPerformed:true,
      visualProviderReceipt:{requestId:mode==="wrong-id"?"svi_"+"d".repeat(32):id,dispatch:"attempted",
        gatewayRequestId:"gateway-1",upstreamStatus:200,...(mode!=="wrong-hash" && {usage:{totalTokens:27}})},
      visualFidelityReport:{revision,inputSha256,outputSha256:mode==="wrong-hash"?inputSha256:outputSha256,overall:"not_applicable",
        checkPerformed:true,warnings:[],checks:mode==="partial-canvas" ? [
          {id:"review",status:"unknown",observation:"无法判断",evidence:"看不清"},
          {id:"structure-1",status:"fail",objectRegion:"下沿",observation:"多出一根支架",evidence:"右侧参照区没有对应接点"},
        ] : [{id:"review",status:"fail",objectRegion:"title",observation:"cropped",evidence:"left edge"}]}}));
  });
  try{
    await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
    const address=server.address();
    if(!address || typeof address==="string")throw new Error("No loopback service");
    const base="http://127.0.0.1:"+address.port;
    service.mockResolvedValue({base,imageReceiptsAvailable:true});
    bindTestMediaWindow({userId,workspaceId,bindingId,generateLimit:0,editLimit:0,visionLimit:8});
    vi.stubEnv("SETTINGS_ENC_KEY",randomUUID());
    await prisma.user.create({data:{id:userId,email:userId+"@example.invalid"}});
    await prisma.brandWorkspace.create({data:{id:workspaceId,ownerId:userId,name:"receipt test"}});
    await prisma.project.create({data:{id:projectId,workspaceId,name:"isolated fixture"}});
    for(const scenario of ["canvas","partial-canvas","wrong-id","wrong-hash","withdraw","superseded","revoked","expired"]){
      mode=scenario;
      const canvas=mode==="canvas" || mode==="partial-canvas",automatic=mode==="wrong-hash",id=randomUUID();
      pausedTask=id;
      const slot=canvas?"visualReceipt":automatic?"automaticVisualExecution":"visualExecution";
      const input=canvas?{userId,bindingId,request:{revision:1,inspect:{scope:"rendered_canvas"}}}:
        {userId,pilotBindingId:bindingId,input:{conversation:{inspectImage:true}},visualAttempt:"requested"};
      const execution=newSolVisualExecution(id,canvas?"canvas":automatic?"automatic-comparison":"image-inspection",async state=>{
        await prisma.$executeRaw`UPDATE "AsyncTask" SET "inputJson"=${visualReceiptUpdate(slot,state)} WHERE id=${id}`;
      });
      await prisma.asyncTask.create({data:{id,kind:canvas?"SOL_CANVAS_OBJECTS_V1":"SOL_POSTER_BRIEF_V1",refId:projectId,workspaceId,
        status:automatic?"SUCCEEDED":"RUNNING",expiresAt:new Date(Date.now()+90_000),inputJson:input as Prisma.InputJsonObject}});
      await execution.record({scope:canvas?"rendered_canvas":automatic?"source_comparison":"source_asset",inputSha256:outputSha256});
      const count=events.length;
      const plan=request.visualFidelityPlan!;
      const submitted=mode==="partial-canvas" ? {...request,visualFidelityPlan:{...plan,
        constraints:[...plan.constraints,{...plan.constraints[0]!,id:"structure-1"}]}} : request;
      const failure=await runSolVisualInspection(submitted,AbortSignal.timeout(5000),pilot,execution).catch(error=>error);
      expect(failure).toBeInstanceOf(Error);
      if(execution.current.serviceDispatch==="not_sent")throw failure;
      expect(execution.current).toMatchObject({state:"unknown",serviceDispatch:"attempted",localReservation:"reserved"});
      const requestId=execution.current.requestId;
      await prisma.asyncTask.update({where:{id},data:{status:automatic?"SUCCEEDED":"FAILED"}});
      await prisma.solVisualCheckpoint.update({where:{requestId},data:{nextCheckAt:new Date(0),...(mode==="expired" && {expiresAt:new Date(0)})}});
      if(mode==="revoked")await prisma.user.update({where:{id:userId},data:{isActive:false}});
      if(mode==="superseded")await execution.record({state:"provider_rejected"});
      if(mode==="canvas"){
        await promisify(execFile)(process.execPath,["node_modules/vitest/vitest.mjs","run","--no-cache","tests/sol-visual-recovery-postgres.test.ts","-t","checks one paid POST"],
          {env:{...process.env,SOL_VISUAL_RECOVERY_CHILD:"1"},timeout:20_000,windowsHide:true});
      }else await Promise.all([dispatchSolVisualRecovery(),dispatchSolVisualRecovery()]);
      // A late timeout from the submitting process cannot undo a verified result.
      if(canvas || automatic)await execution.record({state:"transport_failed"});
      const saved=await prisma.asyncTask.findUniqueOrThrow({where:{id}});
      expect(saved.status).toBe(automatic?"SUCCEEDED":"FAILED");
      expect(saved.resultJson).toBeNull();
      const receipt=SolVisualExecutionReceipt.parse((saved.inputJson as Prisma.JsonObject)[slot]);
      const queried=!["revoked","superseded","expired"].includes(mode);
      expect(events.slice(count)).toEqual(["POST /v1/compliance/check",...(queried?["GET /v1/studio/image-receipt"]:[])]);
      expect(validHeaders).toBe(true);
      if(canvas)expect(receipt).toMatchObject({requestId,state:"valid",settlement:"provider_usage_reported",
        provider:{gatewayRequestId:"gateway-1",usage:{totalTokens:27}},recoveredAt:expect.any(String)});
      else if(automatic)expect(receipt).toMatchObject({state:"result_unqualified",settlement:"pending"});
      else expect(receipt.state).toBe(mode==="superseded"?"provider_rejected":"unknown");
      if(canvas || automatic || mode==="expired")expect(await prisma.solVisualCheckpoint.count({where:{requestId}})).toBe(0);
      if(mode==="revoked")await prisma.user.update({where:{id:userId},data:{isActive:true}});
      await prisma.asyncTask.delete({where:{id}});
    }
    expect((await prisma.solPilotUsage.findUniqueOrThrow({where:{bindingId_operation:{bindingId,operation:"vision"}}})).used).toBe(8);
  }finally{
    await new Promise<void>(resolve=>{server.close(()=>resolve());server.closeAllConnections();});
    vi.unstubAllEnvs();
    await prisma.asyncTask.deleteMany({where:{workspaceId}});
  }
},30_000);

it.skipIf(!db)("interrupts the submitting process before and after the response and recovers in another process",async()=>{
  if(db!==process.env.DATABASE_URL || new URL(db!).hostname!=="127.0.0.1" || new URL(db!).pathname!=="/sol_protocol_fixture")
    throw new Error("Requires the dedicated loopback sol_protocol_fixture database");
  const child=process.env.SOL_RECEIPT_CRASH_TEST;
  const sha="f".repeat(64);
  if(child){
    const {base,id}=JSON.parse(child);
    if(!/^http:\/\/127\.0\.0\.1:\d+$/.test(base))throw Error("Local receipt service required");
    const row=await prisma.asyncTask.findUniqueOrThrow({where:{id}});
    const {userId,pilotBindingId:bindingId}=row.inputJson as {userId:string;pilotBindingId:string};
    bindTestPilot(userId,base+"/v1",bindingId);
    vi.stubEnv("DEEPFLARE_V2_ENABLED","1");vi.stubEnv("DEEPFLARE_V2_WORKSPACE_IDS",row.workspaceId);
    service.mockResolvedValue({base,imageReceiptsAvailable:true});
    const exec=newSolVisualExecution(id,"image-inspection",async state=>{
      if(state.provider){
        // Instrument the point between parsing the response and committing its receipt.
        await prisma.asyncTask.update({where:{id},data:{progress:61}});
        await new Promise(()=>{});
      }
      await prisma.$executeRaw`UPDATE "AsyncTask" SET "inputJson"=${visualReceiptUpdate("visualExecution",state)} WHERE id=${id}`;
    });
    await exec.record({inputSha256:sha});
    await runSolVisualInspection(ComplianceCheckRequest.parse({imageUrl:"data:image/png;base64,YQ==",termLib:[]}),
      AbortSignal.timeout(40_000),{userId,bindingId,workspaceId:row.workspaceId,projectId:row.refId!},exec);
    throw Error("Expected interruption before completion");
  }
  const userId=randomUUID(),workspaceId=randomUUID(),projectId=randomUUID();
  vi.stubEnv("SETTINGS_ENC_KEY",randomUUID());
  vi.stubEnv("DEEPFLARE_V2_ENABLED","1");vi.stubEnv("DEEPFLARE_V2_WORKSPACE_IDS",workspaceId);
  await prisma.user.create({data:{id:userId,email:userId+"@example.invalid"}});
  await prisma.brandWorkspace.create({data:{id:workspaceId,ownerId:userId,name:"worker loss"}});
  await prisma.project.create({data:{id:projectId,workspaceId,name:"interruptions"}});
  try{
    for(const responded of [false,true]){
      const id=randomUUID(),bindingId=randomUUID();
      const requestId=newSolVisualExecution(id,"image-inspection").current.requestId;
      const calls:string[]=[];
      let secret="",matched=true;
      const endpoint=createServer((req,res)=>{
        req.resume();
        const key=String(req.headers["x-novart-recovery-key"]);
        matched &&=req.headers["x-novart-request-id"]===requestId && /^[0-9a-f]{64}$/.test(key);
        calls.push(req.method+" "+req.url);
        if(req.method==="POST"){
          secret=key;
          if(!responded)return;
        }else matched &&=key===secret;
        res.writeHead(200,{"Content-Type":"application/json"});
        res.end(JSON.stringify({results:[],report:{overall:"PASS",checkedAt:new Date().toISOString()},visualCheckPerformed:true,
          visualProviderReceipt:{requestId,dispatch:"attempted",gatewayRequestId:"original-1",upstreamStatus:200}}));
      });
      await new Promise<void>(ok=>endpoint.listen(0,"127.0.0.1",ok));
      const address=endpoint.address();
      if(!address || typeof address==="string")throw Error("No fixture listener");
      const base="http://127.0.0.1:"+address.port;
      bindTestPilot(userId,base+"/v1",bindingId);
      await prisma.asyncTask.create({data:{id,workspaceId,refId:projectId,kind:"SOL_POSTER_BRIEF_V1",status:"RUNNING",
        inputJson:{userId,pilotBindingId:bindingId,input:{conversation:{inspectImage:true}},visualAttempt:"requested"},
        expiresAt:new Date(Date.now()+90_000)}});
      // Single thread pool keeps the process under test and its DB connection in this one child.
      const submitter=spawn(process.execPath,["node_modules/vitest/vitest.mjs","run","--no-cache","--pool=threads",
        "--poolOptions.threads.singleThread","tests/sol-visual-recovery-postgres.test.ts","-t","interrupts the submitting process"],
        {windowsHide:true,stdio:["ignore","pipe","pipe"],env:{...process.env,SOL_RECEIPT_CRASH_TEST:JSON.stringify({id,base})}});
      const exited=new Promise<void>(ok=>submitter.once("exit",()=>ok()));
      let diagnostic="";
      for(const stream of [submitter.stdout,submitter.stderr])stream.on("data",chunk=>{diagnostic=(diagnostic+String(chunk)).slice(-3000);});
      try{
        try{
          await Promise.race([exited.then(()=>{throw Error("Fixture exited before interruption: "+diagnostic.replace(/postgres(ql)?:[^\s]+/gi,"[database]"));}),vi.waitFor(async()=>{
            expect(calls).toEqual(["POST /v1/compliance/check"]);
            if(responded)expect((await prisma.asyncTask.findUniqueOrThrow({where:{id}})).progress).toBe(61);
          },{timeout:15_000,interval:80})]);
          expect(submitter.exitCode).toBeNull();
        }finally{
          if(submitter.exitCode===null)submitter.kill();
          await exited;
        }
        const read=async()=>SolVisualExecutionReceipt.parse(((await prisma.asyncTask.findUniqueOrThrow({where:{id}})).inputJson as Prisma.JsonObject).visualExecution);
        expect(await read()).toMatchObject({requestId,state:"unknown",localReservation:"reserved"});
        expect((await read()).provider).toBeUndefined();
        await prisma.solVisualCheckpoint.update({where:{requestId},data:{nextCheckAt:new Date(0)}});
        await dispatchSolVisualRecovery();
        await dispatchSolVisualRecovery();
        expect(await read()).toMatchObject({requestId,state:"valid",provider:{gatewayRequestId:"original-1"},
          recoveredAt:expect.any(String),settlement:"pending"});
        expect(matched).toBe(true);
        expect(calls).toEqual(["POST /v1/compliance/check","GET /v1/studio/image-receipt"]);
        expect((await prisma.solPilotUsage.findUniqueOrThrow({where:{bindingId_operation:{bindingId,operation:"vision"}}})).used).toBe(1);
      }finally{
        await new Promise<void>(ok=>{endpoint.close(()=>ok());endpoint.closeAllConnections();});
      }
    }
  }finally{
    await prisma.asyncTask.deleteMany({where:{workspaceId}});
    vi.unstubAllEnvs();
  }
},60_000);
