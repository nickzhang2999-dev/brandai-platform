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
