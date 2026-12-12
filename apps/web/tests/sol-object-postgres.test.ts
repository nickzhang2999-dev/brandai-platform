import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { prisma } from "@brandai/db";
import { readEditorDocument, saveEditorDocument } from "../src/lib/editor-documents";
import { decodeOwnedCanvas, encodeOwnedCanvas } from "../src/lib/owned-canvas-codec";
import { emptyOwnedDocument, type OwnedCanvasItem } from "../src/lib/owned-canvas-model";
import { approveSolObjects, readSolObjects, runSolObjects, submitSolObjects } from "../src/lib/sol-object-task";
import { pilotTextLimit } from "../src/lib/sol-pilot-binding";
import { reservePilotCalls, releaseUnusedPilotText } from "../src/lib/sol-pilot-budget";
import { bindTestPilot } from "./sol-pilot-fixture";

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
  const seen:string[]=[], visualIds:string[]=[];
  let requests=0,followup=false;
  const server=createServer(async(req,res)=>{
    let body="";
    for await(const chunk of req)body+=chunk;
    if(req.url==="/v1/compliance/check"){
      visualIds.push(String(req.headers["x-novart-request-id"]));
      // The gateway accepted the POST but did not establish a provider outcome.
      res.writeHead(500,{"Content-Type":"application/json"}).end("{}");
      return;
    }
    const {messages}=JSON.parse(body) as {messages:{role:string;content:unknown}[]};
    const toolResults=messages.filter(message=>message.role==="tool").map(message=>JSON.stringify(message.content));
    const i=toolResults.length;
    if(i>0)seen.push(toolResults.at(-1)!);
    requests++;
    const step=(followup?[["skill",{name:"targeted-revision"}],["observe_canvas",{}]]:steps)[i];
    const answer=step?{tool_calls:[{id:"call_"+i,index:0,type:"function",function:{name:step[0],arguments:JSON.stringify(step[1])}}]}:
      {content:JSON.stringify({primarySkill:"targeted-revision",recommendation:followup?"已核对上次保存":"调整独立标题与画框内形状",
        ...(!followup && {previewId:toolResults.at(-1)?.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/)?.[0]})})};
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
    const old={...frame,mutationId:randomUUID()};
    const historical=await submitSolObjects(workspaceId,projectId,owner,old);
    await prisma.asyncTask.update({where:{id:historical.id},data:{
      inputJson:{userId:owner,bindingId:owner,request:{...old,inspect:{}}}}});
    expect(await readSolObjects(workspaceId,projectId,owner,historical.id)).toMatchObject({status:"PENDING"});
    await runSolObjects(historical.id);
    expect(await readSolObjects(workspaceId,projectId,owner,historical.id))
      .toMatchObject({status:"FAILED",error:expect.stringContaining("重新确认审稿范围")});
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
    await runSolObjects(task.id);
    await runSolObjects(task.id);
    const planned=await readSolObjects(workspaceId,projectId,owner,task.id);
    expect(planned).toMatchObject({status:"SUCCEEDED",preview:{operations:batch}});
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
    followup=true;
    const review={...frame,revision:persisted.revision,mutationId:randomUUID(),message:"核对上一轮实际保存内容",
      inspect:{scope:"rendered_frame",frameId:"shape:frame"}};
    const submitReview=()=>submitSolObjects(workspaceId,projectId,owner,review);
    const [next,duplicate]=await Promise.all([submitReview(),submitReview()]);
    expect(duplicate.id).toBe(next.id);
    await expect(submitSolObjects(workspaceId,projectId,owner,{...review,inspect:{scope:"rendered_canvas"}}))
      .rejects.toMatchObject({status:409});
    await Promise.all([runSolObjects(next.id),runSolObjects(duplicate.id)]);
    const reviewed=await readSolObjects(workspaceId,projectId,owner,next.id);
    expect(reviewed).toMatchObject({status:"SUCCEEDED",recommendation:"已核对上次保存"});
    expect(seen.at(-1)).toContain("lastExecution");
    expect(seen.at(-1)).toContain("新的画布标题");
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

    followup=false;
    batch[0]!.value="并发保存后不得覆盖的标题";
    const stale=await submitSolObjects(workspaceId,projectId,owner,{...input,revision:persisted.revision,mutationId:randomUUID()});
    await runSolObjects(stale.id);
    const stalePlan=await readSolObjects(workspaceId,projectId,owner,stale.id);
    expect(stalePlan).toMatchObject({status:"SUCCEEDED",preview:{operations:batch}});
    const manual=await saveEditorDocument(workspaceId,projectId,owner,{revision:persisted.revision,format:"novart-native-v1",
      mutationId:randomUUID(),canvas:await encodeOwnedCanvas({...parsed,items:parsed.items.map(i=>i.id==="shape:title"?{...i,text:"另一标签页保存的文字"}:i)})});
    await expect(approveSolObjects(workspaceId,projectId,owner,{...approval,id:stale.id,previewId:stalePlan!.preview!.previewId}))
      .rejects.toMatchObject({status:409});
    const confirmed=await readEditorDocument(workspaceId,projectId,owner);
    expect(confirmed.checksum).toBe(manual.checksum);
    expect(confirmed.revision).toBe(manual.revision);
  }finally{
    await new Promise<void>(resolve=>{server.close(()=>resolve());server.closeAllConnections();});
    vi.restoreAllMocks();
    await prisma.solVisualCheckpoint.deleteMany({where:{task:{workspaceId}}});
    vi.unstubAllEnvs();
    await rm(home,{recursive:true,force:true});
  }
},45_000);
