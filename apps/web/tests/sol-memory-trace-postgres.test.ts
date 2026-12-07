import {randomUUID} from "node:crypto";
import {prisma} from "@brandai/db";
import * as React from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {expect,it,vi} from "vitest";
import {GET,POST} from "../src/app/api/workspaces/[wsId]/projects/[projectId]/sol-design-memory/route";
import SolTracePage from "../src/app/(admin)/admin/sol-trace/page";
import {solTrace} from "../src/lib/sol-trace";
import {SOL_CONTEXT_RESUME_MESSAGE,SOL_CONTEXT_WINDOW_MESSAGE,SOL_MODEL_OUTPUT_LIMIT_MESSAGE} from "../src/lib/sol-execution-evidence";
const {login}=vi.hoisted(()=>({login:vi.fn()}));
vi.mock("../src/auth",()=>({auth:login}));
const db=process.env.SOL_AGENT_TEST_DB;
it.skipIf(!db)("scopes confirmed memory and replays a full Sol trace only for admins",async()=>{
  if(db!==process.env.DATABASE_URL || new URL(db!).hostname!=="127.0.0.1" || new URL(db!).pathname!=="/sol_agent_test")throw Error("isolated DB required");
  const ws=randomUUID(), owner=randomUUID(),editor=randomUUID(),viewer=randomUUID(),admin=randomUUID(),p=randomUUID(),other=randomUUID();
  const rows=[owner,editor,viewer,admin];
  const uri="http://127.0.0.1:26490";
  let actor=owner;
  login.mockImplementation(async()=>({user:{id:actor}}));
  vi.stubEnv("DEEPFLARE_V2_ENABLED","1");vi.stubEnv("DEEPFLARE_V2_WORKSPACE_IDS",ws);vi.stubEnv("ADMIN_EMAILS","");
  vi.stubEnv("AUTH_URL",uri);
  const call=(id:string,body?:object)=> {
    const request=new Request(uri+"/api/workspaces/"+ws+"/projects/"+id+"/sol-design-memory",{method:body?"POST":"GET",
      headers:{"X-Novart-User":actor,"Content-Type":"application/json",origin:uri},body:body?JSON.stringify(body):undefined});
    return (body?POST:GET)(request,{params:Promise.resolve({wsId:ws,projectId:id})});
  };
  try{
    await prisma.user.createMany({data:rows.map(id=>({id,email:id+"@example.invalid",isAdmin:id===admin}))});
    await prisma.brandWorkspace.create({data:{id:ws,name:"测试品牌",ownerId:owner}});
    await prisma.project.createMany({data:[p,other].map(id=>({id,workspaceId:ws,name:id}))});
    await prisma.membership.createMany({data:[{workspaceId:ws,userId:editor,role:"EDITOR"},{workspaceId:ws,userId:viewer,role:"VIEWER"}]});
    const personal={action:"confirm",mutationId:randomUUID(),scope:"personal",category:"构图",note:"标题左侧留白"};
    const project={...personal,mutationId:randomUUID(),scope:"project",note:"上市主图保留规格信息"};
    const first=await call(p,personal);expect(first.status).toBe(200);
    const [{id}]=await first.json();
    expect(await (await call(p,personal)).json()).toHaveLength(1);
    expect(await (await call(p,project)).json()).toHaveLength(2);
    expect(await (await call(other)).json()).toHaveLength(1);
    actor=editor;
    const shared=await (await call(p)).json();
    expect(shared).toHaveLength(1);expect(shared[0]).toMatchObject({scope:"项目经验",mine:false,note:project.note});
    expect((await call(p,{action:"withdraw",id:shared[0].id})).status).toBe(404);
    expect(await (await call(other)).json()).toEqual([]);
    actor=viewer;expect((await call(p,personal)).status).toBe(403);
    actor=owner;expect(await (await call(p,{action:"withdraw",id})).json()).toHaveLength(1);
    expect((await call(p,personal)).status).toBe(409);
    expect(await (await call(other)).json()).toEqual([]);
    if(process.env.TEST_CHROME){
      await require("./sol-panel-browser.cjs")({workspaceId:ws,projectId:other,userId:owner,scope:{target:{shapeId:"shape:p",assetSha256:"a".repeat(64)}},
        endpoint:"/api/workspaces/"+ws+"/projects/"+other+"/sol-poster-brief",
        handler:()=>Response.json([],{headers:{"X-Sol-Conversation":"1","X-Sol-Agent":"0"}}),
        memoryHandler:(r:Request)=>(r.method==="GET"?GET:POST)(r,{params:Promise.resolve({wsId:ws,projectId:other})})});
    }
    const session="e".repeat(64), brief="spb_"+randomUUID().replaceAll("-","").repeat(2);
    const data={kind:"SOL_POSTER_BRIEF_V1",workspaceId:ws,refId:p};
    await prisma.asyncTask.create({data:{...data,id:brief,status:"SUCCEEDED",inputJson:{userId:owner,session:{id:session},modelSteps:6,
      tracePasses:[{calls:2,skills:["design-research"],tools:["get_project_context"],model:"fixture"},{calls:4,skills:["brand-campaign"],tools:["prepare_generation"],model:"fixture"}]}}});
    // A worker lease is acquired before preflight and before the image service is called.
    const accepted=new Date("2026-01-02T10:00:00.000Z");
    const claimed=new Date(accepted.getTime()+1500), saved=new Date(claimed.getTime()+4000);
    const expiresAt=new Date(saved.getTime()+60_000);
    const imageIds:string[]=[];
    for(const status of ["PENDING","RUNNING","SUCCEEDED"] as const){
      const id="sgr_"+randomUUID().replaceAll("-","");
      const generation=await prisma.generation.create({data:{workspaceId:ws,projectId:p,status,sceneType:"SCENE",scene:"trace",sellingPoint:"trace"}});
      await prisma.studioGenerationRequest.create({data:{id,workspaceId:ws,projectId:p,userId:owner,generationId:generation.id,
        mutationId:randomUUID(),payloadHash:"trace",contextHash:"trace",prompt:"trace",jobData:{},sizeSelection:{},
        workflowRevision:0,documentRevision:1,status,createdAt:accepted,providerStartedAt:status==="PENDING"?null:claimed,expiresAt}});
      if(status==="SUCCEEDED")await prisma.studioGenerationOutput.create({data:{id:id+"-0",workspaceId:ws,projectId:p,
        requestId:id,index:0,widthHint:1024,heightHint:1024,params:{},createdAt:saved,expiresAt}});
      imageIds.push(id);
    }
    await prisma.asyncTask.update({where:{id:brief},data:{resultJson:{deliveries:imageIds}}});
    const at=new Date().toISOString();
    const clientRequestId=randomUUID(), missingClientRequestId=randomUUID(), providerRequestId="req_"+"b".repeat(24);
    const malformedReceipt="fixture header / not a request ID";
    await prisma.asyncTask.create({data:{...data,status:"FAILED",error:"会话回执缺少必要字段或超过约定上限",inputJson:{
      userId:owner,session:{id:session},modelSteps:8,
      executionEvidence:[
        {at,pass:"fixture",repair:false,event:{kind:"model_dispatch",call:1}},
        {at,pass:"fixture",repair:false,event:{kind:"model_response",call:1,status:200,providerRequestId:malformedReceipt}},
        {at,pass:"fixture",repair:true,event:{kind:"model_dispatch",call:1,clientRequestId}},
        {at,pass:"fixture",repair:true,event:{kind:"model_response",call:1,status:503,clientRequestId,providerRequestId}},
        {at,pass:"fixture-2",repair:false,event:{kind:"model_dispatch",call:1,clientRequestId:missingClientRequestId}},
      ]}}});
    await prisma.asyncTask.create({data:{...data,status:"SUCCEEDED",inputJson:{userId:editor,session:{id:session}}}});
    await expect(solTrace(brief)).rejects.toMatchObject({status:403});
    actor=admin;
    const trace=await solTrace(brief);
    expect(trace.turns).toHaveLength(2);
    expect(trace.turns.find(t=>t.id===brief)).toMatchObject({calls:6,reserved:6,textRequests:null,passes:[{skills:["design-research"]},{skills:["brand-campaign"]}]});
    expect(trace.turns.find(t=>t.status==="FAILED")).toMatchObject({calls:null,reserved:8,
      stop:"会话回执校验未通过",textRequests:{responded:2,missingResponse:1}});
    vi.stubGlobal("React",React);
    const page=renderToStaticMarkup(await SolTracePage({searchParams:Promise.resolve({brief})}));
    const imageTrace=trace.turns.find(turn=>turn.id===brief)!.outputs;
    expect(imageTrace.find(output=>output.id===imageIds[0])).toMatchObject({timing:{queueMs:null,claimToOutputMs:null}});
    expect(imageTrace.find(output=>output.id===imageIds[1])).toMatchObject({timing:{queueMs:1500,claimToOutputMs:null}});
    expect(imageTrace.find(output=>output.id===imageIds[2])).toMatchObject({timing:{queueMs:1500,claimToOutputMs:4000}});
    expect(page).toContain("受理到领取 1500 ms");
    expect(page).toContain("领取到结果入库 4000 ms");
    expect(page).not.toContain("有提交起始记录");
    expect(page).toContain("收到 HTTP 回应 2 次");
    expect(page).toContain("待核对发送记录 1 条");
    expect(page).toContain("文字预算占用 8");
    expect(page).toContain("客户端请求号 "+clientRequestId);
    expect(page).toContain("客户端请求号 "+missingClientRequestId);
    expect(page).toContain("网关回执号 "+providerRequestId);
    expect(page).toContain("HTTP 503");
    expect(page).not.toContain(malformedReceipt);
    for(const [error,stop] of [[SOL_CONTEXT_WINDOW_MESSAGE,"模型上下文超限"],[SOL_CONTEXT_RESUME_MESSAGE,"模型上下文超限"],[SOL_MODEL_OUTPUT_LIMIT_MESSAGE,"模型输出超限"]] as const){
      const id="spb_"+randomUUID().replaceAll("-","").repeat(2);
      await prisma.asyncTask.create({data:{...data,id,status:"FAILED",error:error+"。可以查看已有任务。",inputJson:{userId:owner}}});
      expect((await solTrace(id)).turns).toMatchObject([{id,status:"FAILED",stop}]);
    }
    const outputHash="a".repeat(64),sourceHash="b".repeat(64),origin="spb_"+"c".repeat(64);
    const check={planHash:"d".repeat(64),evidence:["本地测试敏感视觉描述"],comparison:{
      sourceVersionId:"v1",sourceSha256:sourceHash,outputVersionId:"v2",outputSha256:outputHash,outcome:"pass"}};
    const pairInput={userId:owner,session:{id:session},pilotBindingId:"closed-test",assetId:"output",
      input:{target:{assetSha256:outputHash},conversation:{compareEditFor:origin,inspectImage:true,access:"review"}}};
    for(const state of ["requested","intent-only","withdrawn","wrong-origin"]){
      const inputJson={...pairInput,visualAttempt:state==="requested"?"requested":"confirmed",
        ...(state!=="intent-only" && {confirmedComparison:check}),...(state==="withdrawn" && {withdrawnAt:at})};
      await prisma.asyncTask.create({data:{...data,id:state+session,status:"FAILED",inputJson,
        resultJson:{review:{checkedHash:outputHash}}}});
    }
    const protectedTrace=await solTrace(brief);
    expect(protectedTrace.turns.filter(t=>t.id.endsWith(session)).map(t=>t.visualEvidence)).toEqual([false,false,false,false]);
    expect(JSON.stringify(protectedTrace)).not.toContain(check.evidence[0]);
  }finally{
    await prisma.asyncTask.deleteMany({where:{workspaceId:ws}});
    await prisma.brandWorkspace.deleteMany({where:{id:ws}});
    await prisma.user.deleteMany({where:{id:{in:rows}}});
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  }
},45000);
