// Run the real Rust host, DSH loop and Web decoder. Only the model stream,
// geometry reads and persistence callbacks are isolated. No external traffic.
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it, vi } from "vitest";
import { planSessionBrief } from "@/lib/sol-brief-session";
import type { ExecutionEvent } from "@/lib/sol-execution-evidence";

afterEach(() => vi.unstubAllEnvs());
const enabled = process.env.SOL_DSH_EXECUTABLE && process.env.SOL_DSH_MODULE_ROOT;
const query = (id: number) => ["query_objects", {mode:"read", id:"shape:image-" + id}] as const;
const start = [["skill", {name:"targeted-revision"}], ["observe_canvas", {}], ["read_work_result", {}]] as const;
const reads = (first:number, n:number) => Array.from({length:n}, (_,i)=>query(i+first));

// The first trace mirrors the field report: 3 implicit snapshot reads,
// 3 observation reads and 18 successful queries followed by an oversized batch.
it.skipIf(!enabled).each([
  { label:"burst", batches:[start, [["inspect_visual",{}], query(1)], reads(2,4), reads(6,12), reads(18,3)],
    accepted:18, finalOnly:true },
  { label:"repeat", batches:[start, [query(1)], [query(1)], [query(1)]], accepted:3, finalOnly:true },
  { label:"progress", batches:[start, [query(1)], [query(2)], [query(3)]], accepted:3, finalOnly:false },
])("finishes a canvas lookup without losing the session: $label",async ({batches,accepted,finalOnly})=>{
  const events:ExecutionEvent[] = [], choices:unknown[]=[];
  const home=await mkdtemp(join(tmpdir(),"sol-read-limit-"));
  const queryObjects=vi.fn(async (args:unknown)=>({status:"ok",revision:10,kind:"image",...(args as object)}));
  const previewObjects=vi.fn(async ()=>({ok:false}));
  const reply={primarySkill:"targeted-revision",question:"目前仅能核对布局，要查看所选图片的画面吗？"};
  const server=createServer(async(req,res)=>{
    let raw="";
    for await(const chunk of req)raw+=chunk;
    const {tool_choice}=JSON.parse(raw);
    const step=choices.length;
    choices.push(tool_choice);
    const batch=batches[step];
    const delta=batch?{role:"assistant",tool_calls:batch.map(([name,args],index)=>({
      index,id:"step_"+step+"_"+index,type:"function",function:{name,arguments:JSON.stringify(args)}
    }))}:{role:"assistant",content:JSON.stringify(reply)};
    res.writeHead(200,{"Content-Type":"text/event-stream"});
    for(const choice of [{delta,finish_reason:null},{delta:{},finish_reason:batch?"tool_calls":"stop"}]){
      res.write("data: "+JSON.stringify({id:"fixture",object:"chat.completion.chunk",created:1,model:"protocol",choices:[{index:0,...choice}]})+"\n\n");
    }
    res.end("data: [DONE]\n\n");
  });
  try{
    server.listen(0,"127.0.0.1");
    await once(server,"listening");
    const address=server.address();
    if(!address||typeof address==="string")throw Error("loopback unavailable");
    vi.stubEnv("SOL_DSH_HOME",home);
    vi.stubEnv("SOL_DSH_NODE",process.env.SOL_DSH_NODE||process.execPath);
    vi.stubEnv("SOL_DSH_SIDECAR",process.env.SOL_DSH_SIDECAR||fileURLToPath(new URL("../../sol-session/sidecar.mjs",import.meta.url)));
    vi.stubEnv("SOL_DSH_MODEL","protocol");
    vi.stubEnv("SOL_DSH_MODEL_URL","http://127.0.0.1:"+address.port+"/v1");
    const result=await planSessionBrief(
      {product:"所选图片",brand:"",goal:"查看布局",audience:"",approvedCopy:"",visualRequirements:"",rules:[]},
      {message:"这张图可以怎样优化？",access:"prepare-edit",nativeCanvasOnly:true},
      {id:randomBytes(32).toString("hex"),affinity:"fixture",resume:false,audience:""},
      20000,{canvas:{name:"画布",revision:10},work:[],vision:{versionId:null,checkedHash:null,evidence:[]}},
      8,new AbortController().signal,undefined,undefined,
      {record:async e=>{events.push(e);},claimRepair:async()=>false},false,{queryObjects,previewObjects});
    expect(result).toMatchObject({kind:"review",review:{question:reply.question}});
    expect(queryObjects).toHaveBeenCalledTimes(accepted);
    expect(previewObjects).not.toHaveBeenCalled();
    expect(choices.length).toBe(batches.length+1);
    expect(choices.slice(0,-1)).not.toContain("none");
    expect(choices.at(-1)==="none").toBe(finalOnly);
    expect(events.filter(e=>e.kind==="runtime_exit")).toHaveLength(0);
    expect(events.filter(e=>e.kind==="model_dispatch").length).toBe(result.audit.providerCalls);
    expect(events.filter(e=>e.kind==="model_response").length).toBe(result.audit.providerCalls);
    expect(events.filter(e=>e.kind==="answer_received")).toHaveLength(1);
  }finally{
    server.close();
    server.closeAllConnections();
    await rm(home,{recursive:true,force:true,maxRetries:3});
  }
},30000);
