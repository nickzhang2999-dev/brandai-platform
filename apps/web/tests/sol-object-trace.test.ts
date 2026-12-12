import {createHash, randomUUID} from "node:crypto";
import * as React from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {afterEach,beforeEach,expect,it,vi} from "vitest";
import SolTracePage from "../src/app/(admin)/admin/sol-trace/page";
import {solTrace} from "../src/lib/sol-trace";
import {newSolVisualExecution} from "../src/lib/sol-visual-receipt";

const db=vi.hoisted(()=>({user:{findUnique:vi.fn()},asyncTask:{findFirst:vi.fn(),findMany:vi.fn()},
  editorDocument:{findFirst:vi.fn()}}));
vi.mock("@brandai/db",()=>({prisma:db}));
vi.mock("../src/auth",()=>({auth:async()=>({user:{id:"operator",email:"operator@example.test"}})}));

const workspaceId="private-workspace",refId="private-project",userId="private-designer",mutationId=randomUUID(),previewId=randomUUID();
const id="sco_"+createHash("sha256").update(JSON.stringify([workspaceId,refId,userId,mutationId])).digest("hex");
const request={action:"plan-objects",revision:7,mutationId,message:"private-brief",selectedIds:["shape:frame"],
  inspect:{scope:"rendered_frame",frameId:"shape:frame"}};
const visualReceipt={...newSolVisualExecution(id,"canvas").current,scope:"rendered_frame",inputSha256:"1".repeat(64),
  state:"unknown",serviceDispatch:"attempted",localReservation:"reserved"};
const inputJson={userId,request,visualReceipt,bindingId:"private-binding",ticket:"private-recovery",
  executionEvidence:[{at:"private-at",pass:"private-pass",repair:false,event:{kind:"invalid_output",detail:"private-detail"}}]};
const row={id,workspaceId,refId,kind:"SOL_CANVAS_OBJECTS_V1",createdAt:new Date(),status:"SUCCEEDED",inputJson,error:null};
const before={id:"shape:private-text",kind:"text",label:"private-label",text:"private-copy",x:2,y:3,width:8,height:9,
  degrees:0,opacity:1,parentId:"shape:frame"};
const after={...before,text:"private-caption"};
const preview={previewId,operations:[{id:before.id,action:"text",value:after.text}],changes:[{before,after}]};
const execution={revision:8,objects:[after]};
const page=async(brief?:string)=>renderToStaticMarkup(await SolTracePage({searchParams:Promise.resolve({brief})}));

beforeEach(()=>{
  vi.stubGlobal("React",React);
  vi.stubEnv("ADMIN_EMAILS","operator@example.test");
  db.user.findUnique.mockResolvedValue({isActive:true});
  db.asyncTask.findMany.mockResolvedValue([]);
  db.asyncTask.findFirst.mockResolvedValue({...row,resultJson:{preview,recommendation:"private-model-output"}});
  db.editorDocument.findFirst.mockResolvedValue(null);
});
afterEach(()=>{vi.resetAllMocks();vi.unstubAllEnvs();vi.unstubAllGlobals();});

it("gates both task kinds before lookup, and lists only usable trace links",async()=>{
  vi.stubEnv("ADMIN_EMAILS","different@example.test");
  await expect(solTrace(id)).rejects.toMatchObject({status:403});
  await expect(solTrace()).rejects.toMatchObject({status:403});
  expect(db.asyncTask.findFirst).not.toHaveBeenCalled();
  expect(db.asyncTask.findMany).not.toHaveBeenCalled();
  vi.stubEnv("ADMIN_EMAILS","operator@example.test");
  const brief="spb_"+"2".repeat(64),summary={createdAt:row.createdAt,status:row.status};
  db.asyncTask.findMany.mockResolvedValue([{...summary,id},{...summary,id:brief},{...summary,id:"private-broken-id"}]);
  const html=await page();
  expect(db.asyncTask.findMany).toHaveBeenCalledWith(expect.objectContaining({
    where:{kind:{in:["SOL_POSTER_BRIEF_V1",row.kind]}},take:30,select:{id:true,status:true,createdAt:true}}));
  expect(html).toContain("?brief="+brief);
  expect(html).toContain("?brief="+id);
  expect(html).not.toContain("private-");
  expect(await page("sco_private-broken-id")).not.toContain("private-");
  expect(db.asyncTask.findFirst).not.toHaveBeenCalled();
});

it("never joins other projects, workspaces or users to a canvas trace",async()=>{
  for(const wrong of [{workspaceId:"other"},{refId:"other"},{inputJson:{...inputJson,userId:"other"}}]){
    db.asyncTask.findFirst.mockResolvedValueOnce({...row,resultJson:{preview,execution},...wrong});
    expect((await solTrace(id)).canvas).toBeNull();
  }
  expect(db.asyncTask.findFirst).toHaveBeenCalledWith(expect.objectContaining({where:{id,kind:row.kind}}));
  expect(db.asyncTask.findMany).not.toHaveBeenCalled();
  expect(db.editorDocument.findFirst).not.toHaveBeenCalled();
});

it("isolates the approval receipt from planning success, no-op approval and mismatched readback",async()=>{
  const trace=await solTrace(id);
  expect(trace.canvas).toMatchObject({stage:"preview",revision:7,operations:1,affected:1,executionRevision:null});
  expect(trace.turns).toEqual([]);
  expect(await page(id)).toContain("尚未审批");
  expect(await page(id)).toContain("实际用量待核对");
  expect(JSON.stringify(trace)+await page(id)).not.toMatch(/private-|shape:frame/);
  for(const [resultJson,stage] of [
    [{recommendation:"private-question"},"no_preview"],
    [{preview:{...preview,changes:[]},execution:{revision:7,objects:[]}},"no_change"],
    [{preview,execution:{revision:9,objects:[after]}},"inconsistent"],
    [{preview,execution:{revision:8,objects:[{...after,id:"shape:wrong"}]}},"inconsistent"],
  ]){
    db.asyncTask.findFirst.mockResolvedValueOnce({...row,resultJson});
    expect((await solTrace(id)).canvas?.stage).toBe(stage);
  }
  expect(db.editorDocument.findFirst).not.toHaveBeenCalled();
});

it("matches a saved revision and render to their exact approvals and omits sensitive material",async()=>{
  const receipt={...visualReceipt,state:"valid",serviceHttpStatus:200,settlement:"provider_usage_reported",
    provider:{requestId:visualReceipt.requestId,dispatch:"attempted",gatewayRequestId:"gw-23",upstreamStatus:200,usage:{totalTokens:53}}};
  const visual={...request.inspect,revision:7,renderSha256:receipt.inputSha256,width:80,height:90,evidence:["private-inspection"]};
  const resultJson={preview,execution,visual,recommendation:"private-model-output"};
  db.asyncTask.findFirst.mockResolvedValue({...row,inputJson:{...inputJson,visualReceipt:receipt},resultJson});
  db.editorDocument.findFirst.mockResolvedValue({revision:8});
  const trace=await solTrace(id);
  expect(db.editorDocument.findFirst).toHaveBeenCalledWith({where:{workspaceId,projectId:refId,updatedById:userId,
    mutationId:previewId,revision:8},select:{revision:true}});
  expect(trace.canvas).toMatchObject({stage:"saved",executionRevision:8,currentMatch:true,visualEvidence:true});
  const html=await page(id);
  expect(html).toContain("已审批并保存");
  expect(html).toContain("gw-23");
  expect(html).toContain("53");
  for(const secret of ["private-",mutationId,previewId])expect(html+JSON.stringify(trace)).not.toContain(secret);
  db.editorDocument.findFirst.mockResolvedValue(null);
  db.asyncTask.findFirst.mockResolvedValueOnce({...row,inputJson:{...inputJson,visualReceipt:receipt},
    resultJson:{...resultJson,visual:{...visual,revision:6}}});
  expect((await solTrace(id)).canvas).toMatchObject({stage:"saved",currentMatch:false,visualEvidence:false});
});

it("distinguishes a failed task with retained work from a revalidated preview and a saved recovery",async()=>{
  const failed={...row,status:"FAILED",inputJson:{...inputJson,canvasCheckpoint:preview}};
  db.asyncTask.findFirst.mockResolvedValue({...failed,resultJson:null});
  expect((await solTrace(id)).canvas).toMatchObject({status:"FAILED",stage:"failed",hasCheckpoint:true,recovered:false});
  expect(await page(id)).toContain("历史预演不能直接批准");
  const fresh={...preview,previewId:randomUUID()};
  const resultJson={preview:fresh,recoveredFrom:previewId};
  db.asyncTask.findFirst.mockResolvedValue({...failed,resultJson});
  expect((await solTrace(id)).canvas).toMatchObject({status:"FAILED",stage:"preview",recovered:true,executionRevision:null});
  db.asyncTask.findFirst.mockResolvedValue({...failed,resultJson:{...resultJson,execution}});
  db.editorDocument.findFirst.mockResolvedValue({revision:8});
  const recovered=await solTrace(id);
  expect(recovered.canvas).toMatchObject({stage:"saved",currentMatch:true,recovered:true,status:"FAILED",executionRevision:8});
  expect(JSON.stringify(recovered)+await page(id)).not.toMatch(/private-|shape:/);
  expect(await page(id)).toContain("原规划仍记为失败");
  for(const broken of [{recoveredFrom:randomUUID()},{preview},{preview:{...fresh,changes:[]}}]){
    db.asyncTask.findFirst.mockResolvedValueOnce({...failed,resultJson:{...resultJson,execution,...broken}});
    expect((await solTrace(id)).canvas).toMatchObject({stage:"inconsistent",recovered:false,executionRevision:null});
  }
});

it("projects repair and crash diagnostics with unmatched reservations without exposing identifiers or body text",async()=>{
  const pass=randomUUID(),clientRequestId=randomUUID(),at=new Date().toISOString();
  const events=[
    {kind:"model_dispatch",clientRequestId,call:1},
    {kind:"model_response",clientRequestId,call:1,status:200},
    {kind:"tool_start",tool:"read_reference",seq:1},
    {kind:"tool_result",tool:"read_reference",outcome:"denied",error:false,skill:null,seq:2},
    {kind:"tool_start",tool:"prepare_generation",seq:3,args:"private-source"},
    {kind:"runtime_exit",reason:"process",exitCode:1,signal:null,lastTool:"prepare_generation",lastToolEvent:"tool_start"},
  ];
  const failed={...row,status:"FAILED",resultJson:null};
  db.asyncTask.findFirst.mockResolvedValue({...failed,inputJson:{...inputJson,modelSteps:8,
    textReservations:[{pass,reserved:8,reservedAt:at,state:"reserved",released:0}],
    executionEvidence:events.map(event=>({at,pass,repair:false,event}))}});
  const trace=await solTrace(id);
  expect(trace.canvas).toMatchObject({textRequests:{responded:1,missingResponse:0},lastTool:{tool:"prepare_generation",event:"tool_start"},
    textReservations:[{reserved:8,held:8,paired:1,unresolved:7,state:"unknown",requests:[{call:1,status:200}]}]});
  const html=await page(id);
  expect(html).toContain("占用中未配对 7");
  expect(html).toContain("待核对，勿重发");
  expect(html).toContain("退出前最后工具事件 prepare_generation 开始");
  for(const value of ["private-",pass,clientRequestId])expect(JSON.stringify(trace)+html).not.toContain(value);
  db.asyncTask.findFirst.mockResolvedValue({...failed,inputJson:{...inputJson,executionEvidence:[
    ...inputJson.executionEvidence,
    {at,pass,repair:false,event:{kind:"repair_decision",issue:"preview_mismatch",reason:"budget",used:4,budget:4,remainingMs:111}},
    {at,pass,repair:false,event:{kind:"repair_outcome",dispatchRecorded:false,result:"invalid"}},
  ]}});
  const skipped=await page(id);
  expect(skipped).toContain("预演回执未匹配");
  expect(skipped).toContain("文字次数用尽");
  expect(skipped).toContain("未见纠错发送准备记录");
  expect(skipped).not.toContain("private-");
});

it("keeps whitelisted tool outcomes and valid HTTP receipts if a diagnostic is unreadable",async()=>{
  const outcomes=["denied","no_change","goal_mismatch","candidate_mismatch","product_mismatch","read_current_objects_first","excluded_copy"];
  const events=[
    {kind:"model_dispatch",call:1},
    {kind:"model_response",call:1,status:200},
    {kind:"future_unsupported_kind",data:"private-record"},
    ...outcomes.map((outcome,seq)=>({kind:"tool_result",seq,tool:"preview_objects",skill:null,error:false,outcome})),
    {kind:"tool_result",seq:10,tool:"preview_objects",skill:null,error:true,outcome:"private-status"},
  ];
  db.asyncTask.findFirst.mockResolvedValue({...row,status:"FAILED",resultJson:null,inputJson:{...inputJson,
    executionEvidence:events.map(event=>({at:"private-at",pass:"private-pass",repair:false,event}))}});
  const trace=await solTrace(id),html=await page(id);
  expect(trace.canvas).toMatchObject({incomplete:true,textRequests:{responded:1,missingResponse:0},textReservations:[]});
  expect(html).toContain("执行记录不完整");
  expect(html).toContain("工具报错");
  for(const status of outcomes)expect(html).toContain(status);
  expect(JSON.stringify(trace)+html).not.toContain("private-");
});

it("preserves unknown paid attempts independently of a failed planner, refusing unrelated receipts",async()=>{
  const failed={...row,status:"FAILED",error:"private-error",resultJson:null};
  db.asyncTask.findFirst.mockResolvedValue(failed);
  expect((await solTrace(id)).canvas).toMatchObject({stage:"failed",visualReceipt:{state:"unknown"},visualEvidence:false});
  expect(await page(id)).not.toContain("private-");
  for(const mismatch of [{scope:"source_asset"},{requestId:"svi_"+"0".repeat(32)},
    {provider:{dispatch:"attempted",requestId:"svi_"+"0".repeat(32),gatewayRequestId:"private-other"}}]){
    db.asyncTask.findFirst.mockResolvedValueOnce({...failed,inputJson:{...inputJson,visualReceipt:{...visualReceipt,...mismatch}}});
    expect((await solTrace(id)).canvas?.visualReceipt).toBeNull();
  }
});
