// Offline only. tsx tests/sol-delivery-session.integration.ts <Rust binary> <DSH SDK root>
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { planSessionBrief } from "../src/lib/sol-brief-session";
import type { ExecutionEvent } from "../src/lib/sol-execution-evidence";

assert.equal(process.argv.length,4);
const home=await mkdtemp(join(tmpdir(),"sol-delivery-offline-"));
Object.assign(process.env,{
  SOL_DSH_EXECUTABLE:resolve(process.argv[2]!),SOL_DSH_MODULE_ROOT:resolve(process.argv[3]!),
  SOL_DSH_SIDECAR:fileURLToPath(new URL("./sol-delivery-sidecar.mjs",import.meta.url)),
  SOL_DSH_HOME:home,SOL_DSH_NODE:process.execPath,
  SOL_DSH_MODEL:"deepseek-v4.1-flash",SOL_DSH_MODEL_URL:"http://127.0.0.1:1/v1",
});
try {
  const sourceId="shape:product", events:ExecutionEvent[]=[];
  let read=0;
  const result=await planSessionBrief({product:"茶",brand:"样片",goal:"",audience:"",rules:[],
    approvedCopy:"",visualRequirements:""},
    {message:"选中图做方图+小红书竖版+横幅，主标题「雨后  青山」，眉题「春茶」。",access:"prepare-edit",nativeCanvasOnly:true},
    {id:randomBytes(32).toString("hex"),affinity:"fixture",resume:false,audience:""},25000,
    {canvas:{name:"画布",revision:9},work:[],vision:{versionId:null,checkedHash:null,evidence:[]}},
    4,new AbortController().signal,undefined,undefined,
    {record:async event=>{events.push(event);},claimRepair:async()=>true},false,{
      deliverySource:sourceId,queryObjects:async args=>{
        assert.deepEqual(args,{mode:"read",id:sourceId});read++;
        return {status:"ok",id:sourceId,kind:"image"};
      },previewObjects:async()=>assert.fail(),acceptDelivery:plan=>read===1 && plan.sourceId===sourceId,
    });
  assert.equal(result.audit.providerCalls,4);
  assert.equal(read,1);
  assert(events.some(e=>e.kind==="tool_result" && e.tool==="inspect_visual" && e.outcome===null && e.error===false));
  assert(events.some(e=>e.kind==="repair_outcome" && e.result==="accepted"));
  assert.deepEqual("delivery" in result && result.delivery,{
    sourceId,title:"雨后  青山",kicker:"春茶",layout:"editorial",sizes:["square","portrait","landscape"],
  });
  console.log("Offline DSH passed: empty visual read, exact image read, bounded repair, original copy, three channels");
  const critique=await planSessionBrief({product:"茶",brand:"样片",goal:"",audience:"",rules:[],
    approvedCopy:"",visualRequirements:""},
    {message:"仅点评茶叶海报",access:"review",nativeCanvasOnly:true},
    {id:randomBytes(32).toString("hex"),affinity:"fixture",resume:false,audience:""},25000,
    {canvas:{name:"画布",revision:9,overview:{editable:false,selectedIds:["shape:poster"]}},work:[],
      vision:{versionId:null,checkedHash:"a".repeat(64),evidence:["标题下方与商品相距两像素"],
        rendered:{scope:"rendered_frame",revision:9,frameId:"shape:poster",width:1080,height:1440,receiptState:"valid"}}},
    3,new AbortController().signal,undefined,undefined,
    {record:async event=>{events.push(event);},claimRepair:async()=>true},false,{reviewOnly:true});
  assert(critique.kind==="review" && critique.audit.skill==="design-critique/v1");
  assert.equal(critique.review.checkedHash,"a".repeat(64));
  assert.deepEqual(critique.review.evidence,["标题下方与商品相距两像素"]);
  assert(!("delivery" in critique) && !("objectPreviewId" in critique));
  console.log("Offline DSH passed: read-only single-frame critique with matching hash and evidence");
  const session=randomBytes(32).toString("hex");
  for(const phase of ["begin","miss","finish"]){
    const calls:ExecutionEvent[]=[];
    const reply=await planSessionBrief({product:"器物",brand:"样片",goal:"",audience:"",rules:[],
      approvedCopy:"",visualRequirements:"",referencePlanning:true},
      {message:"同一器物要方图和横幅。只提方案，暂不出图。study-"+phase,access:"suggest"},
      {id:session,affinity:"fixture",resume:phase!=="begin",audience:""},25000,
      {canvas:{name:"画布",revision:1},work:[],vision:{versionId:null,checkedHash:null,evidence:[]}},
      6,new AbortController().signal,undefined,async()=>assert.fail(),
      {record:async event=>{calls.push(event);},claimRepair:async()=>assert.fail("Unexpected repair during "+phase+JSON.stringify(calls.filter(e=>e.kind==="invalid_output")))},false,
      {readReference:async args=>{
        assert.deepEqual(args,{ref:"R-studio"});
        return {status:"read",remaining:0,cases:[{title:"工作室用光"}]};
      }});
    assert.equal(calls.filter(e=>e.kind==="model_dispatch").length,3);
    assert.equal(calls.filter(e=>e.kind==="model_response").length,reply.audit.providerCalls);
    if(phase==="miss"){
      assert(reply.kind==="review" && reply.review.question && !("design" in reply));
      assert.deepEqual(reply.audit.skills,["design-research"]);
      assert.deepEqual(reply.review.directions?.items.map(i=>i.draftNumber),[1,2]);
    }else if(phase==="finish"){
      assert(reply.kind==="design" && reply.audit.skills.includes("product-imagery"));
      assert.deepEqual(reply.design.items.map(i=>i.ratio),["1:1","16:9"]);
    }
  }
  console.log("Offline DSH passed: resumed research, two text drafts retained, fresh production skill before proposal");
} finally {
  await rm(home,{recursive:true,force:true});
}
