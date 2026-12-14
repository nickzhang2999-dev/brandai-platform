import { expect,it } from "vitest";
import { SolWorkActivity, SolCanvasQueueCancel } from "@brandai/contracts";
import { solWorkActivity } from "../src/lib/sol-work-activity";

const project=(events:unknown[],status="RUNNING")=>solWorkActivity({
  executionEvidence: events.map((event,i)=>({at:"time",pass:"secret-pass",repair:false,event,seq:i})),
},status);
const read={kind:"tool_result",seq:1,tool:"query_objects",skill:null,error:false,outcome:"ok",args:"private"};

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
  expect(view.recent).toHaveLength(8);
  expect(view.recent.slice(-2)).toEqual([{action:"summary",result:"confirmed"},{action:"repair",result:"failed"}]);
  expect(project([null,{kind:"unknown"}])).toBeUndefined();
  expect(SolWorkActivity.safeParse({...view,recent:[...view.recent,read]}).success).toBe(false);
});
it("binds queue cancellation to the original id and mutation without granting any other action",()=>{
  const request={action:"cancel-queued-objects",id:"sco_"+"a".repeat(64),mutationId:crypto.randomUUID()};
  expect(SolCanvasQueueCancel.parse(request)).toEqual(request);
  for(const change of [{id:"spb_"+"a".repeat(64)},{mutationId:undefined},{force:true},{action:"approve-objects"}])
    expect(SolCanvasQueueCancel.safeParse({...request,...change}).success).toBe(false);
});
