import { expect,it } from "vitest";
import { SolWorkActivity, SolCanvasQueueCancel } from "@brandai/contracts";
import { solWorkActivity } from "../src/lib/sol-work-activity";

const project=(events:unknown[],status="RUNNING")=>solWorkActivity({
  executionEvidence: events.map((event,i)=>({at:"time",pass:"secret-pass",repair:false,event,seq:i})),
},status);
const read={kind:"tool_result",seq:1,tool:"query_objects",skill:null,error:false,outcome:"ok",args:"private"};

it("keeps a verified reference comparison but does not invent a repair on skill rejection",()=>{
  const evidence=[{...read,tool:"read_reference",outcome:"compared"},
    {kind:"repair_decision",issue:"skill_scope",reason:"skill_required",used:5,budget:8,remainingMs:1200},
    {kind:"repair_outcome",result:"rejected",dispatchRecorded:false}];
  expect(project(evidence,"FAILED")).toEqual({recent:[{action:"read_reference",result:"confirmed"}],current:null,partial:false});
  expect(project([read,{kind:"repair_outcome",result:"rejected",dispatchRecorded:true}],"FAILED")?.recent.at(-1))
    .toEqual({action:"repair",result:"failed"});
});

it("projects only known results, separates outstanding work from terminal states and drops raw evidence",()=>{
  const events=[read,{...read,outcome:"object_protected"},{...read,error:true},{...read,outcome:"empty"},
    {...read,outcome:"future_result"},{kind:"model_response",call:1,status:200,providerRequestId:"req_"+"a".repeat(16)}];
  const view=project(events)!;
  expect(view.recent.map(x=>x.result)).toEqual(["confirmed","blocked","failed","empty","returned"]);
  expect(view.current).toBe("checking");
  expect(view.partial).toBe(false);
  expect(SolWorkActivity.parse(view)).toEqual(view);
  expect(JSON.stringify(view)).not.toMatch(/private|secret|req_|status|charged|seq/);
  expect(project(events,"PENDING")).toBeUndefined();
  expect(project(events,"FAILED")?.current).toBeNull();
  expect(project([{kind:"model_response",call:1,status:200}],"SUCCEEDED")).toBeUndefined();
});
it("limits history, tolerates malformed old records, and reports compaction or repair without inventing success",()=>{
  expect(project([{kind:"model_dispatch",purpose:"compaction",call:1}])?.current).toBe("summary");
  const view=project([...Array(99).fill(read),null,{kind:"context_compaction",phase:"completed",seq:2},
    {kind:"repair_outcome",dispatchRecorded:true,result:"invalid"},{kind:"tool_start",tool:"observe_canvas",seq:3}])!;
  expect(view).toMatchObject({partial:true,current:"observe_canvas"});
  expect(view.recent).toHaveLength(3);
  expect(view.recent[0]).toMatchObject({action:"query_objects",result:"confirmed",count:92});
  expect(view.recent.slice(-2)).toEqual([{action:"summary",result:"confirmed"},{action:"repair",result:"failed"}]);
  expect(project([null,{kind:"unknown"}])).toBeUndefined();
  expect(SolWorkActivity.safeParse({...view,recent:Array(9).fill(view.recent[0])}).success).toBe(false);
});
it("shows completed queries separately from an in-flight lookup at process exit",()=>{
  const failure={kind:"runtime_exit",reason:"process",exitCode:1,signal:null,lastTool:"query_objects",lastToolEvent:"tool_start"};
  const view=project([...Array(18).fill(read),{kind:"tool_start",tool:"query_objects",seq:67},failure],"FAILED");
  expect(view).toEqual({partial:false,current:null,recent:[
    {action:"query_objects",result:"confirmed",count:18},
    {action:"query_objects",result:"interrupted"},
  ]});
  expect(SolWorkActivity.parse(view)).toEqual(view);
  expect(project([read,{...failure,lastToolEvent:"tool_result"}],"FAILED")?.recent).toHaveLength(1);
  expect(project([read,{...read,tool:"preview_objects"},read])?.recent).toHaveLength(3);
});
it("binds queue cancellation to the original id and mutation without granting any other action",()=>{
  const request={action:"cancel-queued-objects",id:"sco_"+"a".repeat(64),mutationId:crypto.randomUUID()};
  expect(SolCanvasQueueCancel.parse(request)).toEqual(request);
  for(const change of [{id:"spb_"+"a".repeat(64)},{mutationId:undefined},{force:true},{action:"approve-objects"}])
    expect(SolCanvasQueueCancel.safeParse({...request,...change}).success).toBe(false);
});
