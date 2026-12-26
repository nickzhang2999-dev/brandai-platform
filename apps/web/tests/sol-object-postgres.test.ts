import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { prisma } from "@brandai/db";
import { readEditorDocument, saveEditorDocument } from "../src/lib/editor-documents";
import { decodeOwnedCanvas, encodeOwnedCanvas } from "../src/lib/owned-canvas-codec";
import { emptyOwnedDocument, type OwnedCanvasItem } from "../src/lib/owned-canvas-model";
import { cancelQueuedSolObjects, approveSolObjects, dispatchSolObjects, recoverSolObjects, readSolObjects, runSolObjects, submitSolObjects } from "../src/lib/sol-object-task";
import { previewSolObjects, solObjectReadback } from "../src/lib/sol-object-harness";
import { pilotTextLimit } from "../src/lib/sol-pilot-binding";
import { reservePilotCalls, releaseUnusedPilotText } from "../src/lib/sol-pilot-budget";
import { bindTestMediaWindow, bindTestPilot } from "./sol-pilot-fixture";

vi.mock("@/lib/api",async()=>({ApiException:(await import("../src/lib/api-exception")).ApiException}));
vi.mock("@/lib/queue",()=>({connection:{},queuePrefix:"sol-fixture",enqueueImagePreview:vi.fn()}));

const db=process.env.SOL_OBJECT_TEST_DB;
const item=(name:string,kind:OwnedCanvasItem["kind"],x:number,y:number,w:number,h:number):OwnedCanvasItem=>
  ({id:"shape:"+name,kind,x,y,w,h,rotation:0,opacity:1});

it.skipIf(!db || !process.env.SOL_DSH_EXECUTABLE)("uses pinned Rust/DSH, scoped reads, recoverable preview and one atomic approved PostgreSQL write",async()=>{
  if(db!==process.env.DATABASE_URL || new URL(db!).hostname!=="127.0.0.1" || new URL(db!).pathname!=="/sol_protocol_fixture")
    throw new Error("Requires the dedicated loopback sol_protocol_fixture database");
  const owner=randomUUID(), other=randomUUID(), workspaceId=randomUUID(), projectId=randomUUID(), foreign=randomUUID();
  const home=await mkdtemp(join(tmpdir(),"sol-object-fixture-"));
  const document=emptyOwnedDocument();
  document.items=[
    item("frame","frame",40,100,550,600),
    {...item("title","text",70,130,200,45),text:"替换前标题",fontSize:36,frameId:"shape:frame"},
    {...item("subtitle","text",70,210,210,36),text:"活动副标题",fontSize:24,frameId:"shape:frame"},
    {...item("shape","shape",80,300,140,110),shape:"ellipse",frameId:"shape:frame"},
    {...item("locked","text",80,610,140,50),locked:true,text:"保留注脚",frameId:"shape:frame"},
  ];
  const batch=[
    {id:"shape:title",action:"text",value:"新的画布标题"},
    {id:"shape:shape",action:"frame-layout",left:0.4,top:0.35,width:0.4},
  ];
  const steps:[string,object][]=[
    ["skill",{name:"targeted-revision"}],
    ["query_objects",{mode:"overview"}],
    ["query_objects",{mode:"find",kind:"text",text:"替换前"}],
    ["query_objects",{mode:"read",id:"shape:title"}],
    ["preview_objects",{operations:[{id:"shape:locked",action:"text",value:"不应写入"}]}],
    ["preview_objects",{operations:batch}],
  ];
  const observe:[string,object][]=[["skill",{name:"targeted-revision"}],["observe_canvas",{}]];
  const question="画框里的两处标题，要改哪一个？";
  const second=[{id:"shape:subtitle",action:"text",value:"午后清风"}];
  const scenarios:Record<"plan"|"review"|"ask"|"choose"|"fresh"|"broken"|"upright"|"claim",[string,object][]>={
    plan:steps,review:observe,
    claim:observe,
    upright:[...observe,["query_objects",{mode:"read",id:"shape:shape"}],
      ["preview_objects",{operations:[{id:"shape:shape",action:"rotate",degrees:-15}]}],
      ["preview_objects",{operations:[{id:"shape:shape",action:"rotate",degrees:0}]}]],
    broken:[...observe,["preview_objects",{operations:[{id:"shape:subtitle",action:"move",dx:2,dy:0}]}],
      ["preview_objects",{operations:second}],["preview_objects",{operations:[{id:"shape:locked",action:"move",dx:2,dy:0}]}]],
    fresh:[...observe,["preview_objects",{operations:second}],["query_objects",{mode:"find",kind:"text",text:"标题"}],
      ["preview_objects",{operations:[{id:"shape:subtitle",action:"move",dx:4,dy:0}]}]],
    ask:[...observe,["query_objects",{mode:"find",kind:"text",text:"标题"}]],
    choose:[...observe,["preview_objects",{operations:[{id:"shape:title",action:"text",value:"误选第一处标题"}]}],
      ["preview_objects",{operations:[{id:"shape:subtitle",action:"text",value:"活动副标题"},{id:"shape:shape",action:"move",dx:8,dy:0}]}],
      ["preview_objects",{operations:[...second,{id:"shape:subtitle",action:"resize",width:120,height:36}]}],
      ["preview_objects",{operations:second}]],
  };
  const seen:string[]=[], observations:string[]=[], visualIds:string[]=[];
  let firstObjectTools:string[]|undefined;
  let requests=0,scenario:keyof typeof scenarios="plan";
  let duringClaim:(()=>Promise<void>)|undefined;
  let cancellationStatus:number|undefined;
  let liveActivity:unknown;
  const server=createServer(async(req,res)=>{
    let body="";
    for await(const chunk of req)body+=chunk;
    if(req.url==="/v1/compliance/check"){
      visualIds.push(String(req.headers["x-novart-request-id"]));
      // The gateway accepted the POST but did not establish a provider outcome.
      res.writeHead(500,{"Content-Type":"application/json"}).end("{}");
      return;
    }
    const {messages,tools}=JSON.parse(body) as {messages:{role:string;content:unknown}[];tools?:{function:{name:string}}[]};
    if(!requests)firstObjectTools=tools?.map(tool=>tool.function.name);
    if(duringClaim){
      const check=duringClaim;duringClaim=undefined;
      await check().catch(()=>{cancellationStatus=-1;});
    }
    const toolResults=messages.filter(message=>message.role==="tool").map(message=>JSON.stringify(message.content));
    const i=toolResults.length;
    if(i>0)seen.push(toolResults.at(-1)!);
    requests++;
    if(scenarios[scenario][i-1]?.[0]==="observe_canvas")observations.push(toolResults.at(-1)!);
    const step=scenarios[scenario][i];
    const output=scenario==="claim"?{recommendation:"已经扶正并保存"}:scenario==="broken"?{unexpected:true}:scenario==="ask" || scenario==="fresh"?{question}:scenario==="review"?{recommendation:"已核对上次保存"}:{
      recommendation:scenario==="upright"?"已经保存为负十五度":scenario==="choose"?"只改选定的第二处标题":"调整独立标题与画框内形状",
      previewId:toolResults.at(-1)?.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/)?.[0],
    };
    const answer=step?{tool_calls:[{id:"call_"+i,index:0,type:"function",function:{name:step[0],arguments:JSON.stringify(step[1])}}]}:
      {content:JSON.stringify({primarySkill:"targeted-revision",...output})};
    const emit=(delta:object,finish_reason:string|null)=>res.write("data: "+JSON.stringify({
      id:"fixture",model:"protocol",object:"chat.completion.chunk",created:1,choices:[{index:0,delta,finish_reason}],
    })+"\n\n");
    res.writeHead(200,{"Content-Type":"text/event-stream"});
    emit({role:"assistant",...answer},null);emit({},step?"tool_calls":"stop");res.end("data: [DONE]\n\n");
  });
  try{
    await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
    const address=server.address();
    if(!address || typeof address==="string")throw new Error("Substitute server unavailable");
    const base="http://127.0.0.1:"+address.port;
    bindTestPilot(owner,base+"/v1",owner);
    vi.stubEnv("SETTINGS_ENC_KEY",randomUUID());
    vi.spyOn(await import("../src/lib/ai-service"),"resolveAiService")
      .mockResolvedValue({base,source:"configured",imageReceiptsAvailable:true});
    vi.stubEnv("DEEPFLARE_V2_ENABLED","1");vi.stubEnv("DEEPFLARE_V2_WORKSPACE_IDS",workspaceId);
    vi.stubEnv("SOL_DSH_ENABLED","1");vi.stubEnv("SOL_DSH_HOME",home);
    await prisma.user.createMany({data:[owner,other].map(id=>({id,email:id+"@example.invalid"}))});
    await prisma.brandWorkspace.create({data:{id:workspaceId,ownerId:owner,name:"画布验证"}});
    await prisma.project.createMany({data:[projectId,foreign].map(id=>({id,workspaceId,name:"验证项目"}))});
    const initial=await saveEditorDocument(workspaceId,projectId,owner,{revision:0,format:"novart-native-v1",
      mutationId:randomUUID(),canvas:await encodeOwnedCanvas(document)});
    const input={action:"plan-objects",revision:initial.revision,mutationId:randomUUID(),
      selectedIds:["shape:title","shape:shape"],message:"修改标题，并把图形放到画框左侧 40%、上方 35%，宽度为画框的 40%。"};
    const frame={...input,selectedIds:["shape:frame"],mutationId:randomUUID()};
    for(const inspect of [{},{frameId:"shape:frame"},{scope:"rendered_frame",frameId:"shape:other"}])
      await expect(submitSolObjects(workspaceId,projectId,owner,{...frame,inspect})).rejects.toMatchObject({status:422});
    expect(await readSolObjects(workspaceId,projectId,owner)).toBeNull();
    const mismatch=await submitSolObjects(workspaceId,projectId,owner,{...frame,inspect:{scope:"rendered_canvas"}});
    await runSolObjects(mismatch.id);
    expect(await readSolObjects(workspaceId,projectId,owner,mismatch.id))
      .toMatchObject({status:"FAILED",error:expect.stringContaining("画框选择不符")});
    // A queued pre-migration request remains readable, but {} must never authorize a new dispatch.
    const old={...frame,selectedIds:[],mutationId:randomUUID()};
    const historical=await submitSolObjects(workspaceId,projectId,owner,old);
    await prisma.asyncTask.update({where:{id:historical.id},data:{
      inputJson:{userId:owner,bindingId:owner,request:{...old,inspect:{}}}}});
    expect(await readSolObjects(workspaceId,projectId,owner,historical.id)).toMatchObject({status:"PENDING"});
    await runSolObjects(historical.id);
    expect(await readSolObjects(workspaceId,projectId,owner,historical.id))
      .toMatchObject({status:"FAILED",selectedIds:[],error:expect.stringContaining("重新确认审稿范围")});
    expect(visualIds).toHaveLength(0);
    expect(requests).toBe(0);
    expect(await prisma.solPilotUsage.count({where:{bindingId:owner}})).toBe(0);

    const queuedRequest={...frame,mutationId:randomUUID(),inspect:{scope:"rendered_frame",frameId:"shape:frame"}};
    const queued=await submitSolObjects(workspaceId,projectId,owner,queuedRequest);
    const cancel={action:"cancel-queued-objects",id:queued.id,mutationId:queuedRequest.mutationId};
    await expect(cancelQueuedSolObjects(workspaceId,projectId,other,cancel)).rejects.toMatchObject({status:404});
    await expect(cancelQueuedSolObjects(workspaceId,foreign,owner,cancel)).rejects.toMatchObject({status:404});
    await expect(cancelQueuedSolObjects(workspaceId,projectId,owner,{...cancel,mutationId:randomUUID()})).rejects.toMatchObject({status:404});
    expect((await readSolObjects(workspaceId,projectId,owner,queued.id))?.status).toBe("PENDING");
    const withdrawals=await Promise.all([1,2].map(()=>cancelQueuedSolObjects(workspaceId,projectId,owner,cancel)));
    for(const row of withdrawals)expect(row).toMatchObject({status:"FAILED",cancelledBeforeStart:true});
    await runSolObjects(queued.id);
    expect(await submitSolObjects(workspaceId,projectId,owner,queuedRequest)).toMatchObject({id:queued.id,cancelledBeforeStart:true});
    expect(visualIds).toHaveLength(0);
    expect(requests).toBe(0);
    expect(await prisma.solPilotUsage.count({where:{bindingId:owner}})).toBe(0);
    // A concurrent task leaves just one text call. Do not spend vision on a turn that cannot finish.
    const pilot={workspaceId,projectId,userId:owner,bindingId:owner};
    const held=await prisma.$transaction(tx=>reservePilotCalls(tx,pilot,"text",pilotTextLimit(pilot)!-1));
    const starved=await submitSolObjects(workspaceId,projectId,owner,{...frame,mutationId:randomUUID(),
      inspect:{scope:"rendered_frame",frameId:"shape:frame"}});
    await runSolObjects(starved.id);
    const denied=await readSolObjects(workspaceId,projectId,owner,starved.id);
    expect(denied).toMatchObject({status:"FAILED",error:expect.stringContaining("剩余额度不足")});
    expect(denied?.visualReceipt).toBeUndefined();
    expect(visualIds).toHaveLength(0);
    expect(requests).toBe(0);
    expect(await prisma.solVisualCheckpoint.count({where:{taskId:starved.id}})).toBe(0);
    expect(await prisma.solPilotUsage.findMany({where:{bindingId:owner}}))
      .toEqual([{bindingId:owner,operation:"text",used:held}]);
    await prisma.$transaction(tx=>releaseUnusedPilotText(tx,pilot,held));

    const task=await submitSolObjects(workspaceId,projectId,owner,input);
    expect((await submitSolObjects(workspaceId,projectId,owner,input)).id).toBe(task.id);
    duringClaim=async()=>{
      liveActivity=(await readSolObjects(workspaceId,projectId,owner,task.id))?.activity;
      cancellationStatus=await cancelQueuedSolObjects(workspaceId,projectId,owner,{...cancel,id:task.id,mutationId:input.mutationId})
        .then(()=>200,(err:{status:number})=>err.status);
    };
    await runSolObjects(task.id);
    await runSolObjects(task.id);
    const planned=await readSolObjects(workspaceId,projectId,owner,task.id);
    expect(planned,planned?.error??"object task").toMatchObject({status:"SUCCEEDED",preview:{operations:batch}});
    expect(firstObjectTools).toEqual(expect.arrayContaining(["query_objects","preview_objects"]));
    expect(firstObjectTools).not.toContain("prepare_edit");
    expect(cancellationStatus).toBe(409);
    expect(liveActivity).toMatchObject({current:"model"});
    expect(planned?.activity?.current).toBeNull();
    expect(planned?.activity?.recent).toEqual(expect.arrayContaining([
      {action:"preview_objects",result:"blocked"},{action:"preview_objects",result:"confirmed"}]));
    expect(requests).toBe(7);
    expect(seen.join("\n")).toContain("object_protected");
    expect(seen.join("\n")).toContain("替换前标题");
    expect((await readEditorDocument(workspaceId,projectId,owner)).revision).toBe(initial.revision);
    const approval={action:"approve-objects",id:task.id,previewId:planned!.preview!.previewId};
    await expect(approveSolObjects(workspaceId,projectId,other,approval)).rejects.toMatchObject({status:403});
    await expect(approveSolObjects(workspaceId,foreign,owner,approval)).rejects.toMatchObject({status:409});
    const executions=await Promise.all([approveSolObjects(workspaceId,projectId,owner,approval),
      approveSolObjects(workspaceId,projectId,owner,approval)]);
    expect(executions[0]?.execution).toEqual(executions[1]?.execution);
    expect(executions[0]?.execution).toMatchObject({revision:initial.revision+1,objects:[
      {id:"shape:title",text:"新的画布标题"},
      {id:"shape:shape",x:260,y:310,width:220},
    ]});
    const persisted=await readEditorDocument(workspaceId,projectId,owner);
    const parsed=await decodeOwnedCanvas(persisted.canvas);
    expect(parsed.items.find(i=>i.id==="shape:locked")).toMatchObject({locked:true,text:"保留注脚"});
    scenario="review";
    const review={...frame,revision:persisted.revision,mutationId:randomUUID(),parentTaskId:task.id,message:"核对上一轮实际保存内容",
      inspect:{scope:"rendered_frame",frameId:"shape:frame"}};
    const submitReview=()=>submitSolObjects(workspaceId,projectId,owner,review);
    const [next,duplicate]=await Promise.all([submitReview(),submitReview()]);
    expect(duplicate.id).toBe(next.id);
    await expect(submitSolObjects(workspaceId,projectId,owner,{...review,inspect:{scope:"rendered_canvas"}}))
      .rejects.toMatchObject({status:409});
    await Promise.all([runSolObjects(next.id),runSolObjects(duplicate.id)]);
    const reviewed=await readSolObjects(workspaceId,projectId,owner,next.id);
    expect(reviewed).toMatchObject({status:"SUCCEEDED",parentTaskId:task.id,recommendation:"已核对上次保存"});
    expect(observations).toHaveLength(1);
    expect(observations[0]).toContain("lastExecution");
    expect(observations[0]).toContain("新的画布标题");
    expect(observations[0]).toContain(task.id);
    expect(observations[0]).not.toContain(approval.previewId);
    expect(reviewed?.preview).toBeUndefined();
    expect(reviewed?.visualReceipt).toMatchObject({scope:"rendered_frame",state:"unknown",serviceDispatch:"attempted",
      serviceHttpStatus:500,localReservation:"reserved",settlement:"pending"});
    expect(reviewed?.visual).toBeUndefined();
    expect((await submitReview()).visualReceipt).toEqual(reviewed?.visualReceipt);
    await runSolObjects(next.id);
    expect(visualIds).toEqual([reviewed!.visualReceipt!.requestId]);
    expect(await prisma.solVisualCheckpoint.count({where:{taskId:next.id}})).toBe(1);
    expect(await prisma.solPilotUsage.findUnique({where:{bindingId_operation:{bindingId:owner,operation:"vision"}}}))
      .toMatchObject({used:1});

    // Same owner, project and revision. A new request must not silently resume any prior task.
    scenario="ask";
    const ask={...input,revision:persisted.revision,selectedIds:["shape:title","shape:subtitle"],constraints:{keepSize:true},
      mutationId:randomUUID(),message:"帮我把标题改成午后清风"};
    const clarification=await submitSolObjects(workspaceId,projectId,owner,ask);
    await runSolObjects(clarification.id);
    const reopened=await readSolObjects(workspaceId,projectId,owner);
    expect(reopened).toMatchObject({id:clarification.id,status:"SUCCEEDED",message:ask.message,question,candidates:[
      {id:"shape:title",kind:"text",parentId:"shape:frame",label:"新的画布标题"},
      {id:"shape:subtitle",kind:"text",parentId:"shape:frame",label:"活动副标题"},
    ]});
    expect(reopened?.preview).toBeUndefined();
    expect(reopened?.visualReceipt).toBeUndefined();
    expect(observations).toHaveLength(2);
    expect(observations[1]).toContain("overview");
    expect(observations[1]).not.toMatch(/lastExecution|continuation|新的画布标题/);

    const choose={...ask,constraints:undefined,mutationId:randomUUID(),parentTaskId:clarification.id,
      candidateId:"shape:subtitle",message:"按原要求修改我指定的对象。"};
    // Use identical documents in both projects so a revision/shape match cannot mask an ownership bug.
    const copy=await saveEditorDocument(workspaceId,foreign,owner,{revision:0,format:"novart-native-v1",
      mutationId:randomUUID(),canvas:await encodeOwnedCanvas(document)});
    const mirror=await saveEditorDocument(workspaceId,foreign,owner,{revision:copy.revision,format:"novart-native-v1",
      mutationId:randomUUID(),canvas:persisted.canvas});
    expect(mirror.revision).toBe(choose.revision);
    const beforeRejected=requests;
    const alternate=randomUUID();
    const usage=()=>prisma.solPilotUsage.findMany({where:{bindingId:{in:[owner,alternate]}},orderBy:{operation:"asc"}});
    const beforeUsage=await usage();
    expect(await readSolObjects(workspaceId,foreign,owner,clarification.id)).toBeNull();
    await expect(submitSolObjects(workspaceId,foreign,owner,choose)).rejects.toMatchObject({status:409});
    await expect(submitSolObjects(workspaceId,projectId,other,choose)).rejects.toMatchObject({status:403});
    // Even an admitted editor can only continue their own work.
    await prisma.membership.create({data:{userId:other,workspaceId,role:"EDITOR"}});
    bindTestPilot(other,base+"/v1",owner);
    await expect(cancelQueuedSolObjects(workspaceId,projectId,other,cancel)).rejects.toMatchObject({status:404});
    expect(await readSolObjects(workspaceId,projectId,other,clarification.id)).toBeNull();
    await expect(submitSolObjects(workspaceId,projectId,other,choose)).rejects.toMatchObject({status:409});
    bindTestPilot(owner,base+"/v1",owner);
    await expect(submitSolObjects(workspaceId,projectId,owner,{...choose,candidateId:"shape:shape"}))
      .rejects.toMatchObject({status:409});
    bindTestPilot(owner,base+"/v1",alternate);
    await expect(submitSolObjects(workspaceId,projectId,owner,choose)).rejects.toMatchObject({status:409});
    bindTestPilot(owner,base+"/v1",owner);
    expect(await usage()).toEqual(beforeUsage);
    expect(requests).toBe(beforeRejected);

    scenario="choose";
    const selected=await submitSolObjects(workspaceId,projectId,owner,choose);
    expect((await submitSolObjects(workspaceId,projectId,owner,choose)).id).toBe(selected.id);
    await expect(submitSolObjects(workspaceId,projectId,owner,{...choose,candidateId:"shape:title"}))
      .rejects.toMatchObject({status:409});
    await runSolObjects(selected.id);
    const plannedSelection=await readSolObjects(workspaceId,projectId,owner,selected.id);
    expect(plannedSelection).toMatchObject({status:"SUCCEEDED",parentTaskId:clarification.id,preview:{operations:second}});
    expect(observations).toHaveLength(3);
    for(const value of ["continuation",clarification.id,ask.message,question])
      expect(observations[2]).toContain(value);
    expect(observations[2]!.replaceAll("\\","")).toMatch(/"candidateId"\s*:\s*"shape:subtitle"/);
    expect(observations[2]).not.toMatch(/lastExecution|previewId|visualReceipt/);
    expect(seen.at(-4)).toContain("candidate_mismatch");
    expect(seen.at(-3)).toContain("candidate_mismatch");
    expect(seen.at(-2)).toContain("goal_mismatch");
    expect(seen.at(-2)).toContain("size");
    expect(seen.at(-2)).not.toContain("previewId");
    expect(visualIds).toHaveLength(1);
    expect((await readEditorDocument(workspaceId,projectId,owner)).checksum).toBe(persisted.checksum);

    // A preview from an older worker could have also touched an unrelated object.
    // Even when its list of changes matches the recomputed plan, approval must reject it.
    const current=await prisma.asyncTask.findUniqueOrThrow({where:{id:selected.id}});
    const original=JSON.parse(JSON.stringify(current.resultJson));
    // A historical worker might have checkpointed an exact but invalid resize.
    // Both recovery and approval must recompute the parent's constraints.
    const wrong=previewSolObjects(parsed,[...second,{id:"shape:subtitle",action:"resize",width:120,height:36}]);
    if(!wrong.ok)throw new Error("Expected resize fixture");
    const invalid={...original.preview,operations:wrong.operations,changes:[{
      before:solObjectReadback(parsed,wrong.affected)[0],after:solObjectReadback(wrong.document,wrong.affected)[0]}]};
    const storedInput=JSON.parse(JSON.stringify(current.inputJson));
    const invalidInput={...storedInput,canvasCheckpoint:invalid};
    await prisma.asyncTask.update({where:{id:selected.id},data:{inputJson:invalidInput,resultJson:{...original,preview:invalid}}});
    const oldToken={id:selected.id,previewId:invalid.previewId};
    await expect(approveSolObjects(workspaceId,projectId,owner,{...oldToken,action:"approve-objects"})).rejects.toMatchObject({status:409});
    await prisma.asyncTask.update({where:{id:selected.id},data:{status:"FAILED",resultJson:{}}});
    await expect(recoverSolObjects(workspaceId,projectId,owner,{...oldToken,action:"recover-objects"})).rejects.toMatchObject({status:409});
    await prisma.asyncTask.update({where:{id:selected.id},data:{status:"SUCCEEDED",inputJson:storedInput,resultJson:original}});
    const legacy=structuredClone(original);
    const sideEffect={...legacy.preview.changes[0].after,id:"shape:shape",kind:"shape"};
    legacy.preview.operations.push({id:"shape:shape",action:"move",dx:8,dy:0});
    legacy.preview.changes.push({before:sideEffect,after:{...sideEffect,x:sideEffect.x+8}});
    await prisma.asyncTask.update({where:{id:selected.id},data:{resultJson:legacy}});
    await expect(approveSolObjects(workspaceId,projectId,owner,{...approval,id:selected.id,previewId:legacy.preview.previewId}))
      .rejects.toMatchObject({status:409});
    expect((await readEditorDocument(workspaceId,projectId,owner)).checksum).toBe(persisted.checksum);
    await prisma.asyncTask.update({where:{id:selected.id},data:{resultJson:original}});

    // Another editor saved after the clarification. Neither the old candidate nor the preview authorizes a write.
    const manual=await saveEditorDocument(workspaceId,projectId,owner,{revision:persisted.revision,format:"novart-native-v1",
      mutationId:randomUUID(),canvas:await encodeOwnedCanvas({...parsed,items:parsed.items.map(i=>i.id==="shape:title"?{...i,text:"另一标签页保存的文字"}:
        ["shape:subtitle","shape:shape"].includes(i.id)?{...i,groupId:"group:manual"}:i)})});
    const beforeStale=await usage();
    await expect(approveSolObjects(workspaceId,projectId,owner,{...approval,id:selected.id,previewId:plannedSelection!.preview!.previewId}))
      .rejects.toMatchObject({status:409});
    await expect(submitSolObjects(workspaceId,projectId,owner,{...choose,mutationId:randomUUID(),revision:manual.revision}))
      .rejects.toMatchObject({status:409});
    await expect(submitSolObjects(workspaceId,projectId,owner,{...ask,parentTaskId:selected.id,mutationId:randomUUID(),revision:manual.revision}))
      .rejects.toMatchObject({status:409});
    expect(await usage()).toEqual(beforeStale);
    const confirmed=await readEditorDocument(workspaceId,projectId,owner);
    expect(confirmed.checksum).toBe(manual.checksum);
    expect(confirmed.revision).toBe(manual.revision);
    scenario="fresh";
    const fresh={...ask,message:"按原目标重新查找",constraints:undefined,
      mutationId:randomUUID(),parentTaskId:clarification.id,revision:manual.revision,requery:true};
    await expect(submitSolObjects(workspaceId,projectId,owner,{...fresh,candidateId:"shape:subtitle"}))
      .rejects.toMatchObject({status:422});
    const restart=await submitSolObjects(workspaceId,projectId,owner,fresh);
    await runSolObjects(restart.id);
    expect(await readSolObjects(workspaceId,projectId,owner,restart.id)).toMatchObject({
      status:"SUCCEEDED",requery:true,goal:ask.message,editIntent:{message:ask.message,constraints:ask.constraints},candidates:[{id:"shape:subtitle"}],
      trace:{skills:["targeted-revision"],toolReads:expect.arrayContaining(["observe_canvas","query_objects"])}});
    expect(observations.at(-1)).toContain("requery");
    expect(observations.at(-1)).toContain("editRequest");
    expect(observations.at(-1)).toContain(ask.message);
    expect(observations.at(-1)).not.toMatch(/新的画布标题|candidateId|candidates|previewId|lastExecution|visualReceipt/);
    expect(seen.at(-3)).toContain("read_current_objects_first");
    expect(seen.at(-1)).toContain("read_current_objects_first");
    expect(seen.at(-1)).toContain("shape:shape");
    expect(seen.at(-1)).not.toContain("previewId");
    expect(visualIds).toHaveLength(1);

    // A later rejected preview, malformed answer and a failed repair cannot
    // erase the second valid batch. No client may approve its checkpoint ID.
    scenario="broken";
    const binding=randomUUID();
    bindTestPilot(owner,base+"/v1",binding);
    const interrupted=async(revision:number)=>{
      const row=await submitSolObjects(workspaceId,projectId,owner,{...ask,revision,mutationId:randomUUID()});
      await runSolObjects(row.id);
      const failure=await readSolObjects(workspaceId,projectId,owner,row.id);
      expect(failure).toMatchObject({status:"FAILED",selectedIds:ask.selectedIds,recoverablePreviewId:expect.any(String)});
      expect(failure?.preview).toBeUndefined();
      const stored=await prisma.asyncTask.findUniqueOrThrow({where:{id:row.id}});
      expect(stored.inputJson,stored.error??"failed task").toMatchObject({canvasCheckpoint:{previewId:failure?.recoverablePreviewId,operations:second},
        modelSteps:7,textReservations:[{state:"settled",reserved:8,released:1}],
        executionEvidence:expect.arrayContaining([expect.objectContaining({repair:true,
          event:{kind:"repair_outcome",result:"invalid",dispatchRecorded:true}})])});
      return {id:row.id,previewId:failure!.recoverablePreviewId!,action:"recover-objects"};
    };
    const oldBatch=await interrupted(manual.revision);
    const retrievable=await interrupted(manual.revision);
    const afterFailure=requests;
    const recover=(body:unknown)=>recoverSolObjects(workspaceId,projectId,owner,body);
    await expect(recover(oldBatch)).rejects.toMatchObject({status:409});
    await expect(recover({...retrievable,previewId:randomUUID()})).rejects.toMatchObject({status:409});
    await expect(recover({...retrievable,operations:batch})).rejects.toThrow();
    await expect(recoverSolObjects(workspaceId,foreign,owner,retrievable)).rejects.toMatchObject({status:409});
    await expect(recoverSolObjects(workspaceId,projectId,other,retrievable)).rejects.toMatchObject({status:403});
    bindTestPilot(owner,base+"/v1",alternate);
    await expect(recover(retrievable)).rejects.toMatchObject({status:409});
    bindTestPilot(owner,base+"/v1",binding);
    await prisma.user.update({where:{id:owner},data:{isActive:false}});
    await expect(recover(retrievable)).rejects.toMatchObject({status:403});
    await prisma.user.update({where:{id:owner},data:{isActive:true}});
    const staleToken={...retrievable,action:"approve-objects"};
    await expect(approveSolObjects(workspaceId,projectId,owner,staleToken)).rejects.toMatchObject({status:409});
    const [restored,again]=await Promise.all([recover(retrievable),recover(retrievable)]);
    expect(restored).toMatchObject({status:"FAILED",recoveredFrom:retrievable.previewId,preview:{operations:second}});
    expect(restored.preview?.previewId).not.toBe(retrievable.previewId);
    expect(restored.preview).toEqual(again.preview);
    expect(restored.execution).toBeUndefined();
    expect((await readEditorDocument(workspaceId,projectId,owner)).checksum).toBe(manual.checksum);
    await expect(approveSolObjects(workspaceId,projectId,owner,staleToken)).rejects.toMatchObject({status:409});
    await runSolObjects(retrievable.id);
    const commit={...staleToken,previewId:restored.preview!.previewId};
    const apply=()=>approveSolObjects(workspaceId,projectId,owner,commit);
    const [written,repeat]=await Promise.all([apply(),apply()]);
    expect(written.execution).toEqual(repeat.execution);
    expect(written).toMatchObject({status:"FAILED",execution:{revision:manual.revision+1,
      objects:[{id:"shape:subtitle",text:"午后清风"}]}});
    expect(requests).toBe(afterFailure);
    const savedAfterFailure=await readEditorDocument(workspaceId,projectId,owner);
    expect(savedAfterFailure.revision).toBe(manual.revision+1);
    expect((await decodeOwnedCanvas(savedAfterFailure.canvas)).items.find(i=>i.id==="shape:subtitle")?.text).toBe("午后清风");

    second[0]!.value="下一次中断";
    const stalled=await interrupted(savedAfterFailure.revision);
    const beforeSweep=requests;
    await prisma.asyncTask.update({where:{id:stalled.id},data:{status:"RUNNING",expiresAt:new Date(0)}});
    await dispatchSolObjects();
    expect(await readSolObjects(workspaceId,projectId,owner,stalled.id))
      .toMatchObject({status:"FAILED",recoverablePreviewId:stalled.previewId,error:expect.stringContaining("超时")});
    const target=document.items.find(i=>i.id==="shape:shape")!;
    target.rotation=Math.PI/12;
    const tilted=await saveEditorDocument(workspaceId,projectId,owner,{revision:savedAfterFailure.revision,
      format:"novart-native-v1",mutationId:randomUUID(),canvas:await encodeOwnedCanvas(document)});
    await expect(recover(stalled)).rejects.toMatchObject({status:409});
    expect(requests).toBe(beforeSweep);

    // The three independent failed tasks each used six calls and one repair.
    // Recovery and retrying a finished worker never submit a new model request.
    expect(await prisma.solPilotUsage.findUnique({where:{bindingId_operation:{bindingId:binding,operation:"text"}}}))
      .toMatchObject({used:21});
    // A real Rust/DSH client with a fixed reply tries a relative correction,
    // gets executable feedback and replans. Neither attempt may claim a save.
    bindTestPilot(owner,base+"/v1",randomUUID());
    scenario="claim";
    const talk=await submitSolObjects(workspaceId,projectId,owner,{...ask,mutationId:randomUUID(),
      revision:tilted.revision,selectedIds:[target.id],message:"请扶正选中对象"});
    await runSolObjects(talk.id);
    const onlyWords=await readSolObjects(workspaceId,projectId,owner,talk.id);
    expect(onlyWords?.preview).toBeUndefined();
    expect(onlyWords?.recommendation).toContain("没有可保存的预演");
    expect(onlyWords?.recommendation).not.toContain("已经扶正");
    scenario="upright";
    const rotate=await submitSolObjects(workspaceId,projectId,owner,{...ask,mutationId:randomUUID(),
      revision:tilted.revision,selectedIds:[target.id],message:"请把选中的图形扶正，保持中心、尺寸不变，其余不动。"});
    await runSolObjects(rotate.id);
    const proposal=await readSolObjects(workspaceId,projectId,owner,rotate.id);
    expect(proposal,proposal?.error??"goal review").toMatchObject({status:"SUCCEEDED",preview:{changes:[{before:{degrees:15},after:{degrees:0}}]}});
    expect(seen.at(-3)).toContain("degrees");
    expect(seen.at(-3)).not.toContain("rotationRadians");
    expect(seen.at(-2)).toContain("goal_mismatch");
    expect(seen.at(-2)).not.toContain("previewId");
    expect(proposal?.recommendation).toContain("15° → 0°");
    expect(proposal?.recommendation).not.toMatch(/已保存|负十五/);
    expect((await readEditorDocument(workspaceId,projectId,owner)).revision).toBe(tilted.revision);
    const token={...approval,id:rotate.id,previewId:proposal!.preview!.previewId};
    const source=await prisma.asyncTask.findUniqueOrThrow({where:{id:rotate.id}});
    const forged=JSON.parse(JSON.stringify(source.resultJson));
    forged.preview.changes[0].after.degrees=-15;
    await prisma.asyncTask.update({where:{id:rotate.id},data:{resultJson:forged}});
    await expect(approveSolObjects(workspaceId,projectId,owner,token)).rejects.toMatchObject({status:409});
    await prisma.asyncTask.update({where:{id:rotate.id},data:{resultJson:JSON.parse(JSON.stringify(source.resultJson))}});
    const saved=await approveSolObjects(workspaceId,projectId,owner,token);
    expect(saved.execution).toMatchObject({revision:tilted.revision+1,objects:[{id:target.id,degrees:0}]});
    expect(saved.recommendation).toContain("已保存到版本");
    expect((await decodeOwnedCanvas((await readEditorDocument(workspaceId,projectId,owner)).canvas)).items
      .find(item=>item.id===target.id)?.rotation).toBe(0);
    expect(visualIds).toHaveLength(1);

    // A dedicated frame review cannot fall back to an editable geometry task on a failed inspection.
    const proof={...queuedRequest,revision:tilted.revision+1,mutationId:randomUUID(),reviewOnly:true,message:"只点评当前画框"};
    const readOnly=await submitSolObjects(workspaceId,projectId,owner,proof);
    await expect(submitSolObjects(workspaceId,projectId,owner,{...proof,reviewOnly:undefined})).rejects.toMatchObject({status:409});
    const beforeReview=requests;
    await runSolObjects(readOnly.id);
    await runSolObjects(readOnly.id);
    const failedReview=await readSolObjects(workspaceId,projectId,owner,readOnly.id);
    expect(failedReview).toMatchObject({status:"FAILED",error:expect.stringContaining("审稿证据"),
      visualReceipt:{state:"unknown",scope:"rendered_frame",serviceHttpStatus:500}});
    expect(visualIds).toHaveLength(2);
    expect(requests).toBe(beforeReview);
    // Even a copied, previously valid checkpoint must not turn review consent into approval.
    const proofRow=await prisma.asyncTask.findUniqueOrThrow({where:{id:readOnly.id}});
    const copied=JSON.parse(JSON.stringify(proofRow.inputJson));
    copied.canvasCheckpoint=proposal!.preview;
    await prisma.asyncTask.update({where:{id:readOnly.id},data:{inputJson:copied}});
    const proofToken={...token,id:readOnly.id};
    expect((await readSolObjects(workspaceId,projectId,owner,readOnly.id))?.recoverablePreviewId).toBeUndefined();
    await expect(recover({...proofToken,action:"recover-objects"})).rejects.toMatchObject({status:409,message:expect.stringContaining("只读")});
    await prisma.asyncTask.update({where:{id:readOnly.id},data:{status:"SUCCEEDED",resultJson:{preview:copied.canvasCheckpoint}}});
    expect((await readSolObjects(workspaceId,projectId,owner,readOnly.id))?.preview).toBeUndefined();
    await expect(approveSolObjects(workspaceId,projectId,owner,proofToken)).rejects.toMatchObject({status:409,message:expect.stringContaining("只读")});
    expect((await readEditorDocument(workspaceId,projectId,owner)).revision).toBe(proof.revision);
    expect(requests).toBe(beforeReview);
    expect(visualIds).toHaveLength(2);

    // Frame placement must survive an invalid final answer, reissue and
    // approval without reinterpretation. Use a native shape as a pixel-free
    // stand-in with the original case's frame, position and dimensions.
    bindTestPilot(owner,base+"/v1",randomUUID());
    const horizontal=emptyOwnedDocument();
    horizontal.items=[item("frame","frame",2956,100,1000,900),
      {...item("shape","shape",2996,340,400,400),shape:"ellipse",frameId:"shape:frame"}];
    const basePlacement=await saveEditorDocument(workspaceId,projectId,owner,{revision:proof.revision,
      mutationId:randomUUID(),format:"novart-native-v1",canvas:await encodeOwnedCanvas(horizontal)});
    scenario="broken";
    scenarios.broken=[...observe,["query_objects",{mode:"read",id:"shape:shape"}],
      ["preview_objects",{operations:[{id:"shape:shape",action:"frame-layout",left:.56,top:.2667,width:.4}]}]];
    const move=await submitSolObjects(workspaceId,projectId,owner,{...input,mutationId:randomUUID(),selectedIds:["shape:shape"],
      revision:basePlacement.revision,constraints:{keepSize:true},message:"仅把选中图形的中心水平移到画框宽度的 76%，纵向位置、尺寸不变。"});
    await runSolObjects(move.id);
    const interruptedMove=await readSolObjects(workspaceId,projectId,owner,move.id);
    expect(interruptedMove,interruptedMove?.error??"interrupted horizontal placement").toMatchObject({status:"FAILED",recoverablePreviewId:expect.any(String)});
    const oldId=interruptedMove!.recoverablePreviewId!;
    const calls=requests;
    await expect(approveSolObjects(workspaceId,projectId,owner,{...token,id:move.id,previewId:oldId})).rejects.toMatchObject({status:409});
    const reissued=await recover({action:"recover-objects",id:move.id,previewId:oldId});
    expect(reissued.preview!.previewId).not.toBe(oldId);
    expect(reissued.preview!.changes).toMatchObject([{before:{x:2996,y:340},after:{x:3516,y:340,width:400,height:400}}]);
    expect((await readEditorDocument(workspaceId,projectId,owner)).revision).toBe(basePlacement.revision);
    await approveSolObjects(workspaceId,projectId,owner,{...token,id:move.id,previewId:reissued.preview!.previewId});
    const reopenedMove=await readEditorDocument(workspaceId,projectId,owner);
    expect(reopenedMove.revision).toBe(basePlacement.revision+1);
    const before=(await decodeOwnedCanvas(basePlacement.canvas)).items;
    expect((await decodeOwnedCanvas(reopenedMove.canvas)).items).toEqual([before[0],{...before[1],x:3516}]);
    expect(requests).toBe(calls);
    expect(visualIds).toHaveLength(2);
  }finally{
    await new Promise<void>(resolve=>{server.close(()=>resolve());server.closeAllConnections();});
    vi.restoreAllMocks();
    await prisma.solVisualCheckpoint.deleteMany({where:{task:{workspaceId}}});
    vi.unstubAllEnvs();
    await rm(home,{recursive:true,force:true});
  }
},75_000);

it.skipIf(!db).each(["discovery","reserved","disabled","stopped","unqualified"] as const)(
  "protects the text budget before dispatch on a stale canvas or missing visual evidence (%s)",async mode=>{
  if(db!==process.env.DATABASE_URL || new URL(db!).hostname!=="127.0.0.1" || new URL(db!).pathname!=="/sol_protocol_fixture")
    throw new Error("Requires the dedicated loopback sol_protocol_fixture database");
  const userId=randomUUID(),workspaceId=randomUUID(),projectId=randomUUID();
  const plan=JSON.stringify([{projectId,text:8,generate:0,edit:0,vision:2}]);
  const bindingId="sol-product-20261212-media-alloc-"+createHash("sha256").update(plan).digest("hex").slice(0,32);
  const ledgers=[bindingId,bindingId+":"+projectId];
  const budget=await import("../src/lib/sol-pilot-budget"),reserve=budget.reservePilotPost;
  const network=vi.fn().mockRejectedValue(new Error("Unexpected visual request"));
  vi.stubGlobal("fetch",network);
  bindTestMediaWindow({userId,workspaceId,bindingId,textLimit:8,generateLimit:0,editLimit:0,visionLimit:2});
  vi.stubEnv("SOL_PILOT_PROJECT_ALLOWANCES",plan);
  vi.stubEnv("SETTINGS_ENC_KEY",randomUUID());
  try{
    await prisma.user.create({data:{id:userId,email:userId+"@example.invalid"}});
    await prisma.brandWorkspace.create({data:{id:workspaceId,ownerId:userId,name:"视觉投递校验"}});
    await prisma.project.create({data:{id:projectId,workspaceId,name:"原生画布"}});
    const doc=emptyOwnedDocument();
    doc.items=[{...item("shape","shape",20,20,120,120),shape:"ellipse"}];
    const save=async(revision:number)=>saveEditorDocument(workspaceId,projectId,userId,{revision,format:"novart-native-v1",
      mutationId:randomUUID(),canvas:await encodeOwnedCanvas(doc)});
    const saved=await save(0);
    const request={action:"plan-objects",mutationId:randomUUID(),revision:saved.revision,selectedIds:[],
      message:"检查构图",inspect:{scope:"rendered_canvas"}};
    const task=await submitSolObjects(workspaceId,projectId,userId,request);
    if(mode==="unqualified")network.mockImplementationOnce(async(_url:string,init:RequestInit)=>{
      const requestId=new Headers(init.headers).get("X-Novart-Request-Id");
      const sent=JSON.parse(String(init.body));
      // Service and upstream both answered, but no item checks bind the
      // requested overview. No model-written sentence can replace them.
      return Response.json({results:[],report:{overall:"PASS",checkedAt:new Date().toISOString()},visualCheckPerformed:true,
        visualProviderReceipt:{requestId,dispatch:"attempted",upstreamStatus:200,usage:{totalTokens:73}},
        visualFidelityReport:{revision:"visual-fidelity-guard/1",inputSha256:sent.visualFidelityPlan.inputSha256,
          outputSha256:sent.outputSha256,checkPerformed:true,overall:"unknown",checks:[],warnings:[]}});
    });
    const invalidate=async()=>{
      if(mode==="disabled")await prisma.user.update({where:{id:userId},data:{isActive:false}});
      else if(mode==="stopped")await prisma.asyncTask.update({where:{id:task.id},data:{status:"FAILED",error:"已终止"}});
      else {doc.items[0]!.x+=40;await save(saved.revision);}
    };
    const discovery=vi.spyOn(await import("../src/lib/ai-service"),"resolveAiService").mockImplementation(async()=>{
      if(mode==="discovery")await invalidate();
      return {base:"http://127.0.0.1:1",source:"configured",imageReceiptsAvailable:true};
    });
    const charge=vi.spyOn(budget,"reservePilotPost").mockImplementation(async(...args)=>{
      const cancel=await reserve(...args);
      // A different caller holds the other slot. Cancelling this one may not erase it.
      if(mode==="reserved")await reserve(args[0],"vision");
      if(mode!=="discovery" && mode!=="unqualified")await invalidate();
      return cancel;
    });
    const text=vi.spyOn(await import("../src/lib/sol-brief-session"),"planSessionBrief")
      .mockRejectedValue(new Error("Unexpected text request"));
    await runSolObjects(task.id);
    await runSolObjects(task.id);
    expect(discovery).toHaveBeenCalledOnce();
    expect(charge).toHaveBeenCalledTimes(mode==="discovery"?0:1);
    expect(network).toHaveBeenCalledTimes(mode==="unqualified"?1:0);
    expect(text).not.toHaveBeenCalled();
    const row=await prisma.asyncTask.findUniqueOrThrow({where:{id:task.id}});
    if(mode==="unqualified"){
      expect(row).toMatchObject({status:"FAILED",error:expect.stringContaining("审稿证据"),
        inputJson:{modelSteps:0,textReservations:[{state:"cancelled",reserved:8,released:8}],
          visualReceipt:{scope:"rendered_canvas",state:"result_unqualified",serviceDispatch:"attempted",serviceHttpStatus:200,
            localReservation:"reserved",settlement:"provider_usage_reported",provider:{usage:{totalTokens:73}}}}});
      const reopened=await submitSolObjects(workspaceId,projectId,userId,request);
      expect(reopened.id).toBe(task.id);
      expect(reopened.preview).toBeUndefined();
      expect(reopened.recommendation).toBeUndefined();
      expect((await readEditorDocument(workspaceId,projectId,userId)).revision).toBe(saved.revision);
      expect(network).toHaveBeenCalledOnce();
    }else{
      expect(row).toMatchObject({status:"FAILED",inputJson:{visualReceipt:{scope:"rendered_canvas",state:"not_sent",
        serviceDispatch:"not_sent",localReservation:"unreserved",settlement:"pending"}}});
      expect(await prisma.solVisualCheckpoint.count({where:{taskId:task.id}})).toBe(0);
    }
    const usage=await prisma.solPilotUsage.findMany({where:{bindingId:{in:ledgers}}});
    for(const id of ledgers){
      expect(usage.find(row=>row.bindingId===id && row.operation==="text")?.used).toBe(0);
      expect(usage.find(row=>row.bindingId===id && row.operation==="vision")?.used??0).toBe(mode==="reserved"||mode==="unqualified"?1:0);
    }
  }finally{
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await prisma.solVisualCheckpoint.deleteMany({where:{task:{workspaceId}}});
    await prisma.asyncTask.deleteMany({where:{workspaceId}});
    await prisma.solPilotUsage.deleteMany({where:{bindingId:{in:ledgers}}});
  }
},20_000);
