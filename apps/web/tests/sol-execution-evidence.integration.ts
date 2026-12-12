// Opt-in, offline provider. Run via tsx against the isolated local test database.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { prisma } from "@brandai/db";
import { planSessionBrief } from "../src/lib/sol-brief-session";
import { savedExecutionEvent } from "../src/lib/sol-execution-evidence";
import { taskExecutionJournal } from "../src/lib/sol-execution-journal";

async function plan(id:string, budget:number){
  const result=await planSessionBrief({
    product:"fixture",brand:"fixture",goal:"研究",audience:"设计师",rules:[],
    approvedCopy:"",visualRequirements:"",
  },{message:"给我一个方向"},{id:randomBytes(32).toString("hex"),affinity:"fixture",resume:false,audience:"设计师"},
  25000,{canvas:{shapeId:"S",assetSha256:"a".repeat(64),name:"sample",revision:1},work:[],vision:{versionId:null,checkedHash:null,evidence:[]}},
  budget,new AbortController().signal,undefined,undefined,taskExecutionJournal(id,"test",async()=>{}));
  return result;
}

async function evidence(id:string){
  const row=await prisma.asyncTask.findUniqueOrThrow({where:{id}});
  const data=row.inputJson as Record<string,unknown>;
  return savedExecutionEvent.array().parse(data.executionEvidence);
}

async function run(){
  const db=new URL(process.env.DATABASE_URL??"");
  assert.equal(db.hostname,"127.0.0.1");
  assert.ok(db.port,"Use an explicit port for the dedicated local PostgreSQL instance");
  assert.equal(db.pathname,"/sol_evidence_test");
  if(process.argv[2]==="worker"){await plan(process.argv[3]!,4);return;}
  const owner=await prisma.user.upsert({where:{email:"test-sol-evidence@example.invalid"},update:{},
    create:{email:"test-sol-evidence@example.invalid"}});
  await prisma.brandWorkspace.upsert({where:{id:"test"},update:{},create:{id:"test",ownerId:owner.id,name:"Sol journal fixture"}});
  const home=await mkdtemp(join(tmpdir(),"sol-evidence-"));
  process.env.SOL_DSH_HOME=home;
  process.env.SOL_DSH_MODEL="offline-fixture";
  let posts=0, mode="repair";
  let taskId="";
  const clientRequestIds:string[]=[];
  const gatewayReceipt="req_"+"a".repeat(24);
  let onDispatch=()=>{};
  const server=createServer(async(req,res)=>{
    let body="";
    for await(const part of req)body+=part;
    assert.equal(req.url,"/v1/chat/completions");
    posts++;
    const clientRequestId=req.headers["x-client-request-id"];
    assert.ok(typeof clientRequestId==="string");
    assert.match(clientRequestId,/^[a-f0-9-]{36}$/);
    assert.ok(!clientRequestIds.includes(clientRequestId));
    clientRequestIds.push(clientRequestId);
    const recorded=(await evidence(taskId)).map(row=>row.event);
    assert.ok(recorded.some(event=>event.kind==="model_dispatch" && event.clientRequestId===clientRequestId));
    assert.ok(!recorded.some(event=>event.kind==="model_response" && event.clientRequestId===clientRequestId));
    if(mode==="crash" && posts===2){onDispatch();return;}
    if(mode==="http-error"){
      res.writeHead(503,{"Content-Type":"application/json","X-Request-Id":gatewayReceipt});
      res.end(JSON.stringify({error:{message:"loopback unavailable"}}));
      return;
    }
    const repair=posts===3;
    if(repair)assert.match(body,/recommendation/);
    const tool=posts===1?"skill":repair && mode==="tool"?"prepare_generation":null;
    const args=tool==="skill"?{name:"design-research"}:{};
    const delta=tool?{role:"assistant",tool_calls:[{index:0,id:"fixture"+posts,type:"function",function:{name:tool,arguments:JSON.stringify(args)}}]}:
      {role:"assistant",content:JSON.stringify({recommendation:repair && mode==="repair"?"尝试对角构图":3})};
    res.writeHead(200,{"Content-Type":"text/event-stream",...(posts===1 ? {"X-Request-Id":gatewayReceipt} :
      posts===2 ? {"X-Request-Id":"not a recognized receipt / loopback"} : {})});
    for(const choice of [{delta,finish_reason:null},{delta:{},finish_reason:tool?"tool_calls":"stop"}])
      res.write("data: "+JSON.stringify({id:"fixture",object:"chat.completion.chunk",created:1,model:"offline-fixture",choices:[{index:0,...choice}]})+"\n\n");
    res.end("data: [DONE]\n\n");
  });
  server.listen(0,"127.0.0.1");await once(server,"listening");
  const addr=server.address();assert(addr && typeof addr==="object");
  process.env.SOL_DSH_MODEL_URL="http://127.0.0.1:"+addr.port+"/v1";
  try{
    for(mode of ["stopped","repair","invalid","tool","no-budget","http-error","crash"]){
      posts=0;
      clientRequestIds.length=0;
      const id="journal-test-"+randomUUID();
      taskId=id;
      await prisma.asyncTask.create({data:{id,workspaceId:"test",kind:"SOL_TEST",status:"RUNNING",expiresAt:new Date(Date.now()+60000),inputJson:{modelSteps:4}}});
      if(mode==="stopped"){
        await prisma.asyncTask.update({where:{id},data:{status:"FAILED"}});
        await assert.rejects(plan(id,4));
        assert.equal(posts,0);
      }else if(mode==="crash"){
        const sent=new Promise<void>(resolve=>{onDispatch=resolve;});
        const child=spawn(process.execPath,[...process.execArgv,fileURLToPath(import.meta.url),"worker",id],{stdio:"inherit"});
        const exited=once(child,"exit");
        const timer=setTimeout(()=>child.kill(),30000);
        try{
          await Promise.race([sent,exited.then(()=>{throw Error("worker exited before second POST");})]);
          child.kill();
          await exited;
          const rows=await evidence(id);
          assert.deepEqual(rows.at(-1)?.event,{kind:"model_dispatch",call:2,clientRequestId:clientRequestIds[1]});
          assert.equal(rows.filter(x=>x.event.kind==="model_response").length,1);
          assert.equal(rows.filter(x=>x.event.kind==="tool_start" && x.event.tool==="skill").length,1);
          assert.equal(rows.filter(x=>x.event.kind==="tool_result").length,1);
          assert.equal(posts,2);
        }finally{clearTimeout(timer);}
      }else if(mode==="http-error"){
        await assert.rejects(plan(id,4));
        const responses=(await evidence(id)).flatMap(({event})=>event.kind==="model_response"?[event]:[]);
        assert.equal(posts,1);
        assert.deepEqual(responses,[{kind:"model_response",call:1,status:503,clientRequestId:clientRequestIds[0],providerRequestId:gatewayReceipt}]);
      }else{
        if(mode==="repair"){
          const out=await plan(id,4);assert.equal(out.kind,"review");
          assert.equal(out.audit.providerCalls,3);
        }else await assert.rejects(plan(id,mode==="no-budget"?2:4));
        const rows=await evidence(id);
        assert.equal(posts,mode==="no-budget"?2:3);
        const responses=rows.flatMap(({event})=>event.kind==="model_response"?[event]:[]);
        assert.deepEqual(responses.map(event=>event.clientRequestId),clientRequestIds);
        assert.ok(responses.every(event=>event.status===200));
        assert.equal(responses[0]?.providerRequestId,gatewayReceipt);
        assert.ok(responses.slice(1).every(event=>event.providerRequestId===undefined));
        assert(rows.some(x=>x.event.kind==="tool_result" && x.event.skill==="design-research" && x.event.tool==="skill"));
        assert(rows.some(x=>x.event.kind==="answer_received" && !x.repair));
        assert(rows.some(x=>x.event.kind==="invalid_output" && x.event.detail.includes("recommendation")));
        const start=rows.findIndex(x=>x.event.kind==="tool_start" && x.event.tool==="skill");
        assert(start>=0 && start<rows.findIndex(x=>x.event.kind==="tool_result" && x.event.tool==="skill"));
        const decisions=rows.flatMap(x=>x.event.kind==="repair_decision"?[x.event]:[]);
        assert.equal(decisions.length,1);
        assert.equal(decisions[0]!.reason,mode==="no-budget"?"budget":"claimed");
        assert.equal(decisions[0]!.used,2);
        const outcomes=rows.flatMap(x=>x.event.kind==="repair_outcome"?[x.event]:[]);
        assert.equal(outcomes.length,1);
        assert.equal(outcomes[0]!.dispatchRecorded,mode!=="no-budget");
        if(mode==="tool")assert.notEqual(outcomes[0]!.result,"accepted");
        else assert.equal(outcomes[0]!.result,mode==="repair"?"accepted":"invalid");
        if(mode!=="no-budget")assert.equal(await taskExecutionJournal(id,"test",async()=>{}).claimRepair(),false);
        if(mode==="tool")assert(rows.some(x=>x.repair && x.event.kind==="tool_result" && x.event.error===true));
      }
      console.log(mode+" verified, provider POSTs="+posts);
    }
  }finally{server.closeAllConnections();server.close();await rm(home,{recursive:true,force:true,maxRetries:5,retryDelay:100});}
}
run().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>prisma.$disconnect());
