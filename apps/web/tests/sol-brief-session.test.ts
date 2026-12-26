import { PassThrough, Writable } from "node:stream";
import { afterEach, expect, it, vi } from "vitest";
import { planSessionBrief, type SolObservation } from "../src/lib/sol-brief-session";
import { SOL_CANVAS_OUTPUT_ERRORS } from "../src/lib/sol-canvas-output-errors";
import type { ExecutionJournal } from "../src/lib/sol-execution-evidence";
import { pairSolText, textLedger, verifiedInvalidOutput } from "../src/lib/sol-text-receipt";
import { SolCanvasDelivery, type InspirationCaseCard } from "@brandai/contracts";
import { inspirationContext } from "../src/lib/sol-inspiration-context";

const native=vi.hoisted(()=>vi.fn());
vi.mock("node:child_process",()=>({execFile:native}));
vi.mock("../src/lib/inspiration/boards",()=>({resolveBoardReferences:vi.fn()}));
vi.mock("../src/lib/inspiration/service",()=>({getChat:vi.fn()}));
afterEach(()=>{native.mockReset();vi.unstubAllEnvs();});

const render={scope:"rendered_canvas",revision:5,width:1024,height:512,receiptState:"valid"};
const vision:SolObservation["vision"]={checkedHash:"c".repeat(64),versionId:null,rendered:render,evidence:["左图木盖，右图绿盖"]};
const answer={primarySkill:"design-critique",recommendation:"右图瓶盖高光更强。",editInstruction:null};
const target={shapeId:"shape:archive"};
const delivery:SolCanvasDelivery={sourceId:target.shapeId,layout:"editorial",sizes:["square","portrait","landscape"],
  title:"一壶春色",kicker:"春日茶席",subtitle:"清晨的片刻"};
const offer={primarySkill:"targeted-revision",recommendation:"已批准并导出。",delivery};
type DeliveryTurn={unbound?:boolean;noGate?:boolean;denied?:boolean;nativeCanvasOnly?:boolean;access?:"review"|"suggest"|"prepare-edit";
  query?:"none"|"snapshot"|"missing-receipt"|"receipt-only"|"find"|"other"|"refused"};
function replay(options:{vision?:SolObservation["vision"];answer?:unknown;repair?:boolean;correction?:unknown;budget?:number;visualSource?:string;
  message?:string;inspection?:{error:boolean;outcome:string|null};reviewOnly?:true;inspiration?:ReturnType<typeof inspirationContext>;
  deliveryTurn?:DeliveryTurn;extraTool?:string;loaded?:string;withoutObjectTools?:boolean;continuation?:boolean;skipCanvas?:boolean;
  previewResult?:"ok"|"no_change";objectQuestion?:string}={}){
  vi.stubEnv("SOL_DSH_EXECUTABLE","fixture");
  const record=vi.fn<ExecutionJournal["record"]>().mockResolvedValue(undefined);
  const claimRepair=vi.fn(async()=>true);
  const previewObjects=vi.fn(async()=>options.previewResult==="ok"?{status:"ok",previewId}:{status:"no_change"});
  const turn=options.deliveryTurn, query=turn?.query;
  let readId:string|undefined;
  const queryObjects=vi.fn(async(args:unknown)=>{
    const {mode,id}=args as {mode:string;id?:string};
    if(query==="refused")return {status:"denied"};
    if(mode!=="read")return {status:"ok",items:[{id:target.shapeId,kind:"image"}]};
    readId=id;
    return {status:"ok",kind:"image",id};
  });
  const acceptDelivery=vi.fn((plan:SolCanvasDelivery)=>!turn?.denied && readId===plan.sourceId && plan.sourceId===target.shapeId);
  const reads=[...(!options.skipCanvas?[{name:"observe_canvas",source:"agent"}]:[]),
    ...(!turn||options.vision?[{name:"inspect_visual",source:options.visualSource??"agent"}]:[]),
    ...(query==="none"||query==="missing-receipt"?[]:[{name:"query_objects",source:query==="snapshot"?"snapshot":"agent"}]),
    ...(options.extraTool?[{name:options.extraTool,source:"agent"}]:[])];
  const frames:{prompt:string;repairOnly?:boolean;callBudget:number}[]=[];
  native.mockImplementation((_file,_args,_opts,done)=>{
    const stdout=new PassThrough();
    const stdin=new Writable({write(chunk,_encoding,next){
      next();
      const frame=JSON.parse(String(chunk));
      if(frame===true || frame.status)return;
      frames.push(frame);
      const repair=!!frame.repairOnly;
      const text=options.repair&&!repair ? "{" : JSON.stringify(repair && options.correction ? options.correction : options.answer??answer);
      const seq=repair?9:5;
      const calls=repair?1:3;
      const evidence=(item:unknown)=>stdout.write(JSON.stringify({op:"evidence",item})+"\n");
      if (!repair && options.inspection) evidence({kind:"tool_result",tool:"inspect_visual",seq:2,...options.inspection});
      if (!repair && (options.reviewOnly || options.previewResult) && options.extraTool==="preview_objects")
        stdout.write(JSON.stringify({op:"preview_objects",args:{operations:[]}})+"\n");
      // Deliver the lookup through the real session pipe, independently of
      // the tool names attested later by the fixed native reply.
      if(turn && !repair && query!=="none" && query!=="receipt-only"){
        const args=query==="find"?{mode:"find",kind:"image"}:{mode:"read",id:query==="other"?"shape:other":target.shapeId};
        stdout.write(JSON.stringify({op:"query_objects",args})+"\n");
      }
      for(let call=1;call<=calls;call++){
        const clientRequestId="00000000-0000-4000-8000-00000000000"+(repair?4:call);
        evidence({kind:"model_dispatch",call,clientRequestId});
        evidence({kind:"model_response",call,status:200,clientRequestId});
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
    {message:options.message??(turn?"将选中图片排成主图、竖版海报和横幅，标题用一壶春色。":"请对比左右两图的瓶盖，只点评，不修改。"),
      access:turn?.access??(options.reviewOnly?"review":"prepare-edit"),...(turn?.nativeCanvasOnly!==false && {nativeCanvasOnly:true})},
    {id:"a".repeat(64),affinity:"test",resume:false,audience:""},5000,
    {canvas:{name:"画布",revision:5,continuation:options.continuation?{}:undefined},work:[],
      vision:options.vision??(turn?{versionId:null,checkedHash:null,evidence:[]}:vision)},
    options.budget??4,new AbortController().signal,undefined,undefined,{record,claimRepair},false,
    options.withoutObjectTools?undefined:options.inspiration?{inspiration:options.inspiration}:{reviewOnly:options.reviewOnly,previewObjects,hasPreview:id=>options.previewResult!=="no_change" && id===previewId,
      ...(turn && {queryObjects,objectQuestion:()=>readId && options.objectQuestion,
        deliverySource:turn.unbound?undefined:target.shapeId,acceptDelivery:turn.noGate?undefined:acceptDelivery})});
  return {result,frames,record,claimRepair,previewObjects,queryObjects,acceptDelivery};
}

const previewId="02b3339d-5a14-410d-a8aa-fb0a5225bfb5";
it("presents an ordered, text-only evidence set for two same-titled references without exposing image or source URLs",async()=>{
  const a={libraryId:"internal-a",caseId:"a",revision:1,imageId:"two",aspect:"边光",note:"保留暗部",avoid:"照搬标志"};
  const b={...a,libraryId:"internal-b",caseId:"b",imageId:"one",aspect:"配色"};
  const card=(ref:typeof a):InspirationCaseCard=>({
    libraryId:ref.libraryId,caseId:ref.caseId,revision:1,analysisAllowed:true,title:"同名案例",summary:"设计说明"+ref.caseId,
    brandOrTeam:"team",tags:{},images:["one","two"].map(imageId=>({imageId,url:"private-url",sourceId:"s"})),
    sources:[{sourceId:"s",url:"private-source"}],
    claims:["one","two"].map(imageId=>({kind:"visual_observation",text:ref.caseId+"-观察-"+imageId,claimId:imageId,sourceIds:[],imageIds:[imageId]})),
  });
  const inspiration=inspirationContext([a,b],[card(a),card(b)],"历史建议仅供参考");
  expect(()=>inspirationContext([a,b],[card(b),card(a)])).toThrow();
  const {frames,result}=replay({message:"参考案例《同名案例》，给我文字建议。",loaded:"design-research",
    answer:{primarySkill:"design-research",recommendation:"只试验侧光。"},extraTool:"get_project_context",
    deliveryTurn:{nativeCanvasOnly:false,access:"suggest",query:"none"},inspiration});
  await expect(result).resolves.toMatchObject({kind:"review",review:{recommendation:"只试验侧光。",editInstruction:null}});
  const prompt=frames[0]!.prompt;
  expect(prompt).toContain(JSON.stringify(inspiration));
  expect(prompt).toMatch(/保留暗部.*照搬标志.*设计说明a.*a-观察-two.*配色.*设计说明b.*b-观察-one/);
  expect(prompt).not.toMatch(/a-观察-one|b-观察-two|private-url|private-source|internal-a|internal-b|search_references|search_omni_methods/);
});
const currentPreview={primarySkill:"targeted-revision",previewId};
const chooseTurn={message:"同名标题请先问我。",loaded:"targeted-revision",continuation:true,
  objectQuestion:"请选择要修改的一处。",deliveryTurn:{unbound:true},
  answer:{primarySkill:"targeted-revision",question:"错误候选",candidates:["shape:made-up"],approved:true}};
it("keeps a host-verified question without promoting model candidates, permissions or a second dispatch",async()=>{
  const {result,frames,record,claimRepair,previewObjects}=replay(chooseTurn);
  const value=await result;
  expect(value).toMatchObject({kind:"review",review:{question:chooseTurn.objectQuestion,editInstruction:null},audit:{providerCalls:3}});
  expect(JSON.stringify(value)).not.toMatch(/made-up|错误候选|approved|objectPreviewId/);
  expect(frames).toHaveLength(1);
  expect(record).toHaveBeenCalledWith(expect.objectContaining({kind:"repair_outcome",result:"local",dispatchRecorded:false}),false);
  expect(claimRepair).not.toHaveBeenCalled();
  expect(previewObjects).not.toHaveBeenCalled();
});
it.each([{deliveryTurn:{unbound:true,query:"receipt-only" as const}},{deliveryTurn:{unbound:true,query:"snapshot" as const}},
  {deliveryTurn:{unbound:true,query:"missing-receipt" as const}},{objectQuestion:undefined},{skipCanvas:true},
  {extraTool:"preview_objects",previewResult:"no_change" as const},{extraTool:"prepare_edit"},{vision}])(
  "never substitutes a choice for missing evidence, an attempted action or a rendered review %#",async override=>{
    const {result,frames,record}=replay({...chooseTurn,...override});
    await expect(result).rejects.toThrow();
    expect(frames).toHaveLength(2);
    expect(frames[1]).toMatchObject({repairOnly:true,callBudget:1});
    expect(record).toHaveBeenCalledWith(expect.objectContaining({kind:"repair_outcome",result:"invalid",dispatchRecorded:true}),true);
  });
const previewTurn={message:"只移动当前物体",loaded:"targeted-revision",extraTool:"preview_objects",budget:3};
const imageTurn={message:"背景换成公路，参考越野车的宣传海报。车身颜色不好看 换一个",loaded:"targeted-revision",
  extraTool:"prepare_edit",vision:{versionId:null,checkedHash:null,evidence:[]},
  answer:{primarySkill:"targeted-revision",recommendation:"已批准并保存。",editInstruction:"更换背景和车身颜色"}};
it("stops an incompatible image edit locally without claiming a repair or accepting any completion claim",async()=>{
  const {result,frames,record,claimRepair,previewObjects}=replay(imageTurn);
  await expect(result).rejects.toThrow(SOL_CANVAS_OUTPUT_ERRORS.imageEdit);
  expect(frames).toHaveLength(1);
  expect(frames[0]!.prompt).toContain("对话改图");
  expect(frames[0]!.prompt).not.toMatch(/design\.items|directions\.items/);
  expect(claimRepair).not.toHaveBeenCalled();
  expect(previewObjects).not.toHaveBeenCalled();
  expect(record).toHaveBeenCalledWith(expect.objectContaining({kind:"repair_decision",reason:"local_only",used:3,budget:4}),false);
  expect(record).toHaveBeenCalledWith(expect.objectContaining({kind:"repair_outcome",result:"invalid",dispatchRecorded:false}),false);
  const pass="b0817a89-40bc-4b72-9906-ab0586abc217",at=new Date().toISOString();
  const ledger=textLedger.parse({textReservations:[{pass,reserved:4,reservedAt:at,state:"reserved",released:0}],
    executionEvidence:record.mock.calls.map(([event,repair])=>({event,repair,at,pass}))});
  const ticket=ledger.textReservations[0]!, pairs=pairSolText(ledger,ticket);
  expect(pairs).toMatchObject({paired:3,complete:true});
  expect(verifiedInvalidOutput(ledger,ticket,pairs)).toBe(true);
});
it.each([{message:"移动标题"},{extraTool:undefined},{answer:{...imageTurn.answer,approved:true}},
  {answer:{...imageTurn.answer,previewId}},{answer:{...imageTurn.answer,editInstruction:""}}])(
  "keeps ordinary correction and refuses fabricated edit or approval fields %#",async invalid=>{
    const {result,frames}=replay({...imageTurn,...invalid});
    await expect(result).rejects.toThrow(SOL_CANVAS_OUTPUT_ERRORS.previewFormat);
    expect(frames).toHaveLength(2);
    expect(frames[1]).toMatchObject({repairOnly:true,callBudget:1});
    expect(frames[1]!.prompt).toContain("question");
    expect(frames[1]!.prompt).not.toMatch(/previewId|已批准并保存/);
  });
it("permits a clarification instead of demanding a nonexistent preview on a tool-free correction",async()=>{
  const question="请确认需要移动的标题。";
  const {result,frames,previewObjects}=replay({...imageTurn,message:"移动标题",correction:{primarySkill:"targeted-revision",question}});
  const response=await result;
  expect(response).toMatchObject({kind:"review",review:{question,editInstruction:null}});
  expect(response).not.toHaveProperty("objectPreviewId");
  expect(frames).toHaveLength(2);
  expect(previewObjects).not.toHaveBeenCalled();
});
it("recovers the live preview only when the corrected ID matches and ignores model approval claims",async()=>{
  const {result,frames,previewObjects}=replay({...previewTurn,previewResult:"ok",budget:4,answer:{...currentPreview,previewId:"wrong"},
    correction:{...currentPreview,recommendation:"已批准并保存。"}});
  await expect(result).resolves.toMatchObject({objectPreviewId:previewId,review:{recommendation:"已取得本轮预演，等待确认。画布尚未修改。"}});
  expect(frames[1]!.prompt).toContain("previewId");
  expect(previewObjects).toHaveBeenCalledTimes(1);
});
it("asks for clarification after a failed preview and blocks reuse of a stale ID",async()=>{
  const {result,frames,previewObjects}=replay({...previewTurn,previewResult:"no_change",budget:4,answer:currentPreview});
  await expect(result).rejects.toThrow(SOL_CANVAS_OUTPUT_ERRORS.previewMismatch);
  expect(frames[1]!.prompt).toContain("question");
  expect(frames[1]!.prompt).not.toContain("previewId");
  expect(previewObjects).toHaveBeenCalledTimes(1);
});
it.each([undefined,"","设计说明".repeat(250),"已批准并保存。"])("uses the exact live preview without another model call for optional prose %#",async recommendation=>{
  const {result,frames}=replay({...previewTurn,answer:{...currentPreview,recommendation}});
  await expect(result).resolves.toMatchObject({objectPreviewId:previewId,review:{recommendation:"已取得本轮预演，等待确认。画布尚未修改。"}});
  expect(frames).toHaveLength(1);
});
it.each([{previewId:"11111111-1111-4111-8111-111111111111"},{previewId:undefined},
  {approved:true},{recommendation:{approved:true}},{editInstruction:"保存"},{operations:[]}] as const)(
  "requires the exact preview and refuses any proposed permission or side effect %#",async invalid=>{
    await expect(replay({...previewTurn,answer:{...currentPreview,...invalid}}).result).rejects.toThrow();
  });
it("refuses even the right ID without the original tool read",async()=>{
  await expect(replay({...previewTurn,extraTool:undefined,answer:currentPreview}).result).rejects.toThrow();
});

it.each([false,true])("uses the current image read to offer unapproved linked layouts after repair=%s",async repair=>{
  const {result,frames,queryObjects,previewObjects,acceptDelivery}=replay({deliveryTurn:{},loaded:"targeted-revision",answer:offer,repair});
  const value=await result;
  expect(value).toMatchObject({kind:"review",delivery,review:{editInstruction:null,checkedHash:null},
    audit:{skill:"targeted-revision/v1",providerCalls:repair?4:3}});
  expect(value).not.toHaveProperty("objectPreviewId");
  expect(value).toMatchObject({review:{recommendation:expect.stringContaining("原画布尚未修改")}});
  expect(value).not.toMatchObject({review:{recommendation:expect.stringContaining("已批准")}});
  expect(queryObjects).toHaveBeenCalledOnce();
  expect(queryObjects).toHaveBeenCalledWith({mode:"read",id:target.shapeId});
  expect(acceptDelivery).toHaveBeenCalledWith(delivery);
  expect(previewObjects).not.toHaveBeenCalled();
  expect(frames[0]?.prompt).toContain(target.shapeId);
  expect(frames).toHaveLength(repair?2:1);
});

const offerSizes=(sizes:unknown)=>({...offer,delivery:{...delivery,sizes}});
const deliveryRun={deliveryTurn:{},loaded:"targeted-revision"};
it.each([null,"disabled"])("accepts a confirmed empty visual lookup (%s), without claiming a visual review",async outcome=>{
  const trial=replay({...deliveryRun,message:"把选中图做成电商方图+小红书竖版+首页横幅，主标题「向山而行」，副标题：春茶  新采。",
    answer:offer,extraTool:"inspect_visual",inspection:{outcome,error:false}});
  await expect(trial.result).resolves.toMatchObject({delivery:{...delivery,title:"向山而行",subtitle:"春茶  新采"},
    review:{checkedHash:null,evidence:[]},audit:{providerCalls:3}});
  expect(trial.frames).toHaveLength(1);
  expect(trial.previewObjects).not.toHaveBeenCalled();
});

it.each([
  {inspection:{outcome:"disabled",error:true}}, {inspection:{outcome:"read",error:false}},
  {inspection:{outcome:"denied",error:false}}, {inspection:{outcome:"unexpected",error:false}},
  {vision:{...vision,rendered:undefined}}, {vision:{...vision,rendered:{...render,receiptState:"unknown"}}},
  {deliveryTurn:{query:"find" as const}}, {deliveryTurn:{query:"refused" as const}},
  {continuation:true},{extraTool:"preview_objects"},
])("does not turn visual evidence, errors or missing permissions into an empty read %#",async opts=>{
  const trial=replay({...deliveryRun,extraTool:"inspect_visual",inspection:{error:false,outcome:null},...opts,answer:offer});
  await expect(trial.result).rejects.toThrow();
  expect(trial.frames.length).toBeLessThanOrEqual(2);
});

it.each(["做一套方图、竖版和横幅，只审稿。","不用多尺寸，请点评。","先不要做方图和横幅。","仅移动横幅和方图的标题。",
  "这是横版图录。请把主标题「原稿」改成「新稿」，先给我预演。","这是横版图录。请给我看看主标题和副标题现在在哪里。",
  "做方图和 9:16 竖图。","做方图 1080×1440 和横幅。","对比这张图，标题「做方图和横幅」。"])(
  "does not offer channels for contradictory, ordinary or refused requests %s", async message=>{
    const trial=replay({...deliveryRun,message,answer:offer});
    await expect(trial.result).rejects.toThrow();
    expect(trial.acceptDelivery).not.toHaveBeenCalled();
    expect(trial.frames[0]!.prompt).not.toContain("delivery.sizes");
  });

it("limits a correction to explicitly requested channels and the master layout",async()=>{
  const message="用选中图做成方图与横幅。母稿左文右图。主标题原样使用「一方天地」，眉题「山间」，副标题「茶  ·  器」。";
  const trial=replay({...deliveryRun,message,answer:{...offer,delivery:{...delivery,layout:"poster",sizes:["portrait"]}},
    correction:{fields:{"delivery.sizes":["square","landscape"],"delivery.layout":"editorial"}}});
  await expect(trial.result).resolves.toMatchObject({delivery:{...delivery,layout:"editorial",sizes:["square","landscape"],
    title:"一方天地",kicker:"山间",subtitle:"茶  ·  器"}});
  expect(trial.frames[0]!.prompt).toContain('{"sizes":["square","landscape"]}');
  expect(trial.frames[1]!.prompt).toContain('"delivery.sizes":["square","landscape"]');
  expect(trial.frames[1]!.prompt).toContain('"delivery.layout":"editorial"');
  expect(trial.queryObjects).toHaveBeenCalledOnce();
});

it.each([["square"],["square","landscape","portrait"]].map(sizes=>({sizes})))(
  "does not invent missing channels, accept extras or resend when repair is unavailable %#",async({sizes})=>{
    const trial=replay({...deliveryRun,budget:3,message:"做一套方图和横幅，标题「花与器」。",answer:offerSizes(sizes)});
    await expect(trial.result).rejects.toThrow();
    expect(trial.frames).toHaveLength(1);
    expect(trial.acceptDelivery).not.toHaveBeenCalled();
  });

it("normalizes exact dimensions locally while keeping the wire contract and the prompt example canonical",async()=>{
  const sizes=[{width:1920,height:1080},"1080x1080","1080 px × 1440 px"];
  const {result,frames,record,acceptDelivery}=replay({...deliveryRun,answer:offerSizes(sizes)});
  expect(SolCanvasDelivery.safeParse({...delivery,sizes}).success).toBe(false);
  const expected={...delivery,sizes:["landscape","square","portrait"]};
  await expect(result).resolves.toMatchObject({delivery:expected,audit:{providerCalls:3}});
  expect(acceptDelivery).toHaveBeenCalledWith(expected);
  expect(frames).toHaveLength(1);
  expect(record).not.toHaveBeenCalledWith(expect.objectContaining({kind:"repair_decision"}),expect.anything());
  const line=frames[0]!.prompt.split("\n").find(text=>text.startsWith('{"sizes":'));
  expect(JSON.parse(line!)).toEqual({sizes:delivery.sizes});
  expect(frames[0]!.prompt).not.toContain('"title":');
});

it("repairs only failed layout and size fields with one tool-free reply",async()=>{
  const initial=offerSizes(["主图","portrait",{width:1920,height:1080}]);
  const correction={fields:{"delivery.sizes.0":"square","delivery.layout":"editorial"}};
  const {result,frames,queryObjects,acceptDelivery}=replay({...deliveryRun,correction,
    answer:{...initial,delivery:{...initial.delivery,layout:"side"}}});
  await expect(result).resolves.toMatchObject({delivery,audit:{providerCalls:4}});
  expect(frames).toHaveLength(2);
  expect(frames[1]).toMatchObject({repairOnly:true,callBudget:1});
  for(const token of ["delivery.sizes.0","delivery.layout",...delivery.sizes,"editorial","poster"]) {
    expect(frames[1]!.prompt).toContain(token);
  }
  expect(frames[1]!.prompt).not.toContain("4:5");
  expect(queryObjects).toHaveBeenCalledOnce();
  expect(acceptDelivery).toHaveBeenCalledWith(delivery);
});

it("preserves the source, accepted sizes and all copy when a full correction rewrites the title",async()=>{
  const {result,acceptDelivery}=replay({...deliveryRun,answer:offerSizes(["main","portrait","landscape"]),
    correction:{...offer,delivery:{...delivery,title:"模型换了标题",kicker:"另一个眉题",subtitle:"新副标题",
      sizes:["1080×1080","landscape","portrait"],layout:"poster"}}});
  await expect(result).resolves.toMatchObject({delivery});
  expect(acceptDelivery).toHaveBeenCalledWith(delivery);
});

it.each([
  [{width:1080,height:1080,key:"landscape"}], [{width:1080,height:1440,approved:true}],
  [{width:"1080",height:1080}], [{width:1440,height:1080}], ["1080×1080","square"],
  ["portrait","portrait"], ["1:1"], ["1080x1080 or 1920x1080"], ["1080x1440 px cropped"],
  ["landscape","portrait","square","square"], ["1080x1080",null], ["未知"],
].map(sizes=>({sizes})))("rejects ambiguous, duplicate or conflicting sizes %#",async({sizes})=>{
  const trial=replay({...deliveryRun,answer:offerSizes(sizes)});
  await expect(trial.result).rejects.toThrow();
  expect(trial.acceptDelivery).not.toHaveBeenCalled();
  expect(trial.frames.length).toBeLessThanOrEqual(2);
});

it.each([
  {correction:{fields:{"delivery.sizes.0":"1:1"}}},
  {correction:{fields:{"delivery.sizes.0":"portrait"}}},
  {correction:{fields:{"delivery.sizes.0":"square",approved:true}}},
  {correction:{...offer,delivery:{...delivery,sourceId:"shape:other"}}},
  {correction:{...offer,previewId:"11111111-1111-4111-8111-111111111111"}},
])("stops after an invalid or out-of-scope size correction %#",async({correction})=>{
  const trial=replay({...deliveryRun,answer:offerSizes([1080,"portrait","landscape"]),correction});
  await expect(trial.result).rejects.toThrow();
  expect(trial.frames).toHaveLength(2);
  expect(trial.acceptDelivery).not.toHaveBeenCalled();
});

it("does not obtain extra requests or permissions to rescue size fields",async()=>{
  const answer=offerSizes(["main","portrait","landscape"]);
  const spent=replay({...deliveryRun,answer,correction:offer,budget:3});
  await expect(spent.result).rejects.toThrow();
  expect(spent.frames).toHaveLength(1);
  const denied=replay({...deliveryRun,answer,correction:offer,deliveryTurn:{access:"review"}});
  await expect(denied.result).rejects.toThrow();
  expect(denied.acceptDelivery).not.toHaveBeenCalled();
  const wrong=replay({...deliveryRun,answer:{...answer,delivery:{...answer.delivery,sourceId:"shape:other"}},correction:offer});
  await expect(wrong.result).rejects.toThrow();
});

it.each<DeliveryTurn>([
  {unbound:true},{noGate:true},{denied:true},{access:"review"},{access:"suggest"},{nativeCanvasOnly:false},
  {query:"none"},{query:"snapshot"},{query:"missing-receipt"},{query:"receipt-only"},{query:"find"},{query:"other"},{query:"refused"},
])("does not turn missing authority or a missing precise read into a delivery after correction %#",async deliveryTurn=>{
  const trial=replay({deliveryTurn,loaded:"targeted-revision",answer:offer});
  await expect(trial.result).rejects.toThrow();
  expect(trial.record).toHaveBeenCalledWith(expect.objectContaining({kind:"repair_outcome",result:"invalid"}),true);
  expect(trial.queryObjects.mock.calls.length).toBeLessThanOrEqual(1);
  expect(trial.previewObjects).not.toHaveBeenCalled();
});

it.each([
  {extraTool:"preview_objects"},{extraTool:"prepare_generation"},{extraTool:"prepare_edit"},{extraTool:"inspect_visual"},
  {vision},{vision,loaded:"design-critique",answer:{...offer,primarySkill:"design-critique"}},
  {answer:{...offer,previewId:"11111111-1111-4111-8111-111111111111"}},
  {answer:{...offer,delivery:{...delivery,sourceId:"shape:other"}}},
  {answer:{...offer,delivery:{...delivery,sizes:["portrait","portrait"]}}},
  {answer:{...offer,delivery:{...delivery,approved:true}}},
])("rejects mixed previews, critiques and forged delivery fields %#",async options=>{
  await expect(replay({deliveryTurn:{},loaded:"targeted-revision",answer:offer,...options}).result).rejects.toThrow();
});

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
  const frame={...vision,rendered:{...render,scope:"rendered_frame",frameId:"frame:a"}};
  const {result}=replay({vision:frame,
    answer:{recommendation:"画框右侧留白足够。"}});
  await expect(result).resolves.toMatchObject({kind:"review",review:{checkedHash:vision.checkedHash}});
  const proof=replay({reviewOnly:true,vision:frame,repair:true});
  await expect(proof.result).resolves.toMatchObject({kind:"review",audit:{skill:"design-critique/v1"},
    review:{checkedHash:vision.checkedHash,evidence:vision.evidence,editInstruction:null}});
  expect(proof.frames[0]).toMatchObject({facts:{access:"review",objectPreview:false}});
  expect(proof.frames[0]?.prompt).not.toMatch(/targeted-revision|layerChange|preview_objects/);
  for(const unavailable of [vision,{...frame,rendered:{...frame.rendered,receiptState:"unknown"}}]){
    const invalid=replay({reviewOnly:true,vision:unavailable});
    await expect(invalid.result).rejects.toThrow("只读审稿");
    expect(invalid.frames).toHaveLength(0);
  }
  for(const attempt of [{extraTool:"preview_objects"},{skipCanvas:true},
    {loaded:"targeted-revision",answer:{primarySkill:"targeted-revision",recommendation:"可以批准了。"}},
    {repair:true,correction:{...answer,previewId:"11111111-1111-4111-8111-111111111111"}},
    {repair:true,correction:offer}]) {
    const denied=replay({reviewOnly:true,vision:frame,...attempt});
    await expect(denied.result).rejects.toThrow();
    expect(denied.previewObjects).not.toHaveBeenCalled();
  }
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
