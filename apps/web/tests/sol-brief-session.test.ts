import { PassThrough, Writable } from "node:stream";
import { afterEach, expect, it, vi } from "vitest";
import { planSessionBrief, type SolObservation } from "../src/lib/sol-brief-session";
import type { ExecutionJournal } from "../src/lib/sol-execution-evidence";

const native=vi.hoisted(()=>vi.fn());
vi.mock("node:child_process",()=>({execFile:native}));
afterEach(()=>{native.mockReset();vi.unstubAllEnvs();});

const render={scope:"rendered_canvas",revision:5,width:1024,height:512,receiptState:"valid"};
const vision:SolObservation["vision"]={checkedHash:"c".repeat(64),versionId:null,rendered:render,evidence:["左图木盖，右图绿盖"]};
const answer={primarySkill:"design-critique",recommendation:"右图瓶盖高光更强。",editInstruction:null};
function replay(options:{vision?:SolObservation["vision"];answer?:unknown;repair?:boolean;visualSource?:string;
  extraTool?:string;loaded?:string;withoutObjectTools?:boolean;continuation?:boolean;skipCanvas?:boolean}={}){
  vi.stubEnv("SOL_DSH_EXECUTABLE","fixture");
  const record=vi.fn<ExecutionJournal["record"]>().mockResolvedValue(undefined);
  const previewObjects=vi.fn(async()=>({}));
  const reads=[...(!options.skipCanvas?[{name:"observe_canvas",source:"agent"}]:[]),
    {name:"inspect_visual",source:options.visualSource??"agent"},{name:"query_objects",source:"agent"},
    ...(options.extraTool?[{name:options.extraTool,source:"agent"}]:[])];
  const frames:{prompt:string;repairOnly?:boolean;callBudget:number}[]=[];
  native.mockImplementation((_file,_args,_opts,done)=>{
    const stdout=new PassThrough();
    const stdin=new Writable({write(chunk,_encoding,next){
      next();
      const frame=JSON.parse(String(chunk));
      if(frame===true)return;
      frames.push(frame);
      const repair=!!frame.repairOnly;
      const text=options.repair&&!repair ? "{" : JSON.stringify(options.answer??answer);
      const seq=repair?9:5;
      const calls=repair?1:3;
      const evidence=(item:unknown)=>stdout.write(JSON.stringify({op:"evidence",item})+"\n");
      for(let call=1;call<=calls;call++){
        evidence({kind:"model_dispatch",call});
        evidence({kind:"model_response",call,status:200});
      }
      evidence({kind:"answer_received",bytes:Buffer.byteLength(text),seq:seq-1});
      stdout.end();
      const envelope={sessionId:frame.sessionId,messageId:String(seq),seq,providerCalls:calls,
        libraryRevision:"b".repeat(64),skills:repair?[]:[options.loaded??"design-critique"],reads:repair?[]:reads,
        events:[{seq,kind:"turn/end"}],text,model:"fixture",version:"0.2.1-rc.2"};
      setImmediate(()=>done(null,JSON.stringify(envelope),""));
    }});
    return {stdin,stdout,kill:vi.fn()};
  });
  const result=planSessionBrief({product:"香水",brand:"样片",goal:"",audience:"",approvedCopy:"",visualRequirements:"",rules:[]},
    {message:"请对比左右两图的瓶盖，只点评，不修改。",access:"prepare-edit",nativeCanvasOnly:true},
    {id:"a".repeat(64),affinity:"test",resume:false,audience:""},5000,
    {canvas:{name:"画布",revision:5,continuation:options.continuation?{}:undefined},work:[],vision:options.vision??vision},
    4,new AbortController().signal,undefined,undefined,{record,claimRepair:async()=>true},false,
    options.withoutObjectTools?undefined:{previewObjects,hasPreview:()=>true});
  return {result,frames,record,previewObjects};
}

it.each([false,true])("retains the current rendered critique without write authority after repair=%s",async repair=>{
  const {result,frames,record,previewObjects}=replay({repair});
  const value=await result;
  expect(value).toMatchObject({kind:"review",audit:{skill:"design-critique/v1",providerCalls:repair?4:3},
    review:{recommendation:answer.recommendation,editInstruction:null,evidence:vision.evidence,checkedHash:vision.checkedHash}});
  expect(value).not.toHaveProperty("objectPreviewId");
  expect(previewObjects).not.toHaveBeenCalled();
  expect(frames[0]?.prompt).toContain("design-critique");
  expect(frames).toHaveLength(repair?2:1);
  if(repair){
    expect(frames[1]).toMatchObject({repairOnly:true,callBudget:1});
    expect(record).toHaveBeenCalledWith(expect.objectContaining({kind:"repair_outcome",result:"accepted"}),true);
  }
});
it("allows a selected frame with the same receipt protections",async()=>{
  const {result}=replay({vision:{...vision,rendered:{...render,scope:"rendered_frame",frameId:"frame:a"}},
    answer:{recommendation:"画框右侧留白足够。"}});
  await expect(result).resolves.toMatchObject({kind:"review",review:{checkedHash:vision.checkedHash}});
});
it.each([
  {vision:{...vision,rendered:undefined}},
  {vision:{...vision,rendered:{...render,revision:4}}},
  {vision:{...vision,rendered:{...render,receiptState:"unknown"}}},
  {vision:{...vision,rendered:{...render,scope:"source_asset"}}},
  {vision:{...vision,rendered:{...render,scope:"rendered_frame"}}},
  {vision:{...vision,checkedHash:null}},
  {vision:{...vision,evidence:[]}},
  {visualSource:"snapshot",repair:true},{withoutObjectTools:true},{loaded:"design-research"},
  {extraTool:"preview_objects"},{extraTool:"prepare_edit"},{extraTool:"prepare_generation"},
  {continuation:true,skipCanvas:true},
  {answer:{...answer,previewId:"11111111-1111-4111-8111-111111111111"},repair:true},
  {answer:{...answer,editInstruction:"改色"}},{answer:{...answer,layerChange:{degrees:45}}},
])("does not grant a critique on invalid evidence or executable fields %#",async options=>{
  await expect(replay(options).result).rejects.toThrow();
});
