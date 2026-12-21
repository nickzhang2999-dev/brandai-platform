import { PassThrough, Writable } from "node:stream";
import { afterEach, expect, it, vi } from "vitest";
import { planSessionBrief, type SolObservation, type SolTextSkill } from "../src/lib/sol-brief-session";
import { executionEvent, runtimeEvent, type ExecutionJournal } from "../src/lib/sol-execution-evidence";

const native = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ execFile: native }));
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); native.mockReset(); });

const items = ["投影", "对角线", "负空间"].map(title => ({ title, idea: "保留原风扇轮廓" }));
const corrected = { recommendation: "围绕风扇轮廓展开", directions: { items } };
function run(responses: unknown[], reads = ["get_project_context"], budget = 3,
  scenario?:{skill?:SolTextSkill; currentSkill?:"product-imagery"|"targeted-revision"; currentSkills?:string[]; inspect?:boolean;
    access?:"suggest"|"review"|"prepare-edit"; vision?:SolObservation["vision"]; runtimeFailure?:string; calls?:number; raw?:string; events?:unknown[];
    reference?:{status:string;cases:string[]}; previewObjects?:(args:unknown)=>Promise<unknown>; repairModel?:string; repairTool?:boolean; repairFailure?:string}) {
  vi.stubEnv("SOL_DSH_EXECUTABLE", "test-session");
  const record = vi.fn<ExecutionJournal["record"]>().mockResolvedValue(undefined);
  const claimRepair = vi.fn<ExecutionJournal["claimRepair"]>().mockResolvedValue(true);
  const references:{status:string;cases:string[];designStep?:string}[]=[];
  const frames: { sessionId: string; repairOnly?: boolean; callBudget: number; prompt:string;
    facts:{vision:SolObservation["vision"]} }[] = [];
  native.mockImplementation((_file, _args, _options, done) => {
    const stdout = new PassThrough();
    const stdin = new Writable({ write(chunk, _encoding, next) {
      next();
      if (String(chunk).trim() === "true") return;
      const frame = JSON.parse(String(chunk));
      if(frame.status && scenario?.reference){ references.push(frame);return; }
      if(frame.status==="disabled")return;
      frames.push(frame);
      const repair = frames.length === 2;
      const calls = repair ? 1 : (scenario?.calls??2);
      const seq = repair ? 9 : 5;
      const answer = (!repair && scenario?.raw) || JSON.stringify(responses[frames.length - 1]);
      const evidence = (item: unknown) => stdout.write(JSON.stringify({ op: "evidence", item }) + "\n");
      for (let call = 1; call <= calls; call++) {
        evidence({ kind: "model_dispatch", call });
        evidence({ kind: "model_response", call, status: 200 });
      }
      if(repair && scenario?.repairTool)stdout.write(JSON.stringify({op:"preview_objects",args:{operations:[]}})+"\n");
      if(!repair)for(const event of scenario?.events??[])evidence(event);
      if(!repair && scenario?.reference)stdout.write(JSON.stringify({op:"read_reference",args:{selected:true}})+"\n");
      const failure=repair?scenario?.repairFailure:scenario?.runtimeFailure;
      if(failure){
        stdout.end();
        setImmediate(()=>done(Object.assign(new Error("stub runtime failure"),{code:1}),"",failure+"\n"));
        return;
      }
      evidence({ kind: "answer_received", bytes: Buffer.byteLength(answer), seq: seq - 1 });
      stdout.end();
      const receipt = { sessionId: frame.sessionId, messageId: String(seq), seq, providerCalls: calls,
        libraryRevision: "b".repeat(64), skills: repair || scenario?.skill ? [] : scenario?.currentSkills??[scenario?.currentSkill??"design-research"],
        reads: repair ? [] : reads.map(name => ({ name, source: "agent" })), events: [{ seq, kind: "turn/end" }],
        text: answer, model: repair ? scenario?.repairModel??"protocol" : "protocol", version: "0.2.1-rc.2" };
      setImmediate(() => done(null, JSON.stringify(receipt), ""));
    } });
    return { stdin, stdout, kill: vi.fn() };
  });
  const result = planSessionBrief({ product: "风扇", brand: "试点", goal: "", audience: "", approvedCopy: "",
    ...(scenario?.reference && {referencePlanning:true}),
    visualRequirements: "", rules: [] }, { message: "给我三个创意方向", access: scenario?.access ?? "review",
      ...(scenario?.inspect && {inspectImage:true}) },
    { id: "a".repeat(64), affinity: "test", resume: Boolean(scenario?.skill), audience: "" }, 5000,
    { canvas: { shapeId: "fan", assetSha256: "c".repeat(64), name: "风扇", revision: 1 },
      work: [], vision: scenario?.vision ?? { versionId: null, checkedHash: null, evidence: [] } },
    budget, new AbortController().signal, undefined, undefined, { record, claimRepair },false,
    scenario?.reference ? {readReference:async()=>scenario.reference} :
    scenario?.previewObjects ? {previewObjects:scenario.previewObjects,hasPreview:()=>false} : scenario?.skill && {previousTextSkill:scenario.skill});
  return { result, frames, record, claimRepair, references };
}

it("repairs a bare list of creative directions once within the original turn budget", async () => {
  const { result, frames, record, claimRepair } = run([items, corrected]);
  await expect(result).resolves.toMatchObject({ kind: "review", review: corrected, audit: { providerCalls: 3 } });
  expect(frames).toHaveLength(2);
  expect(frames[1]).toMatchObject({ sessionId: frames[0].sessionId, repairOnly: true, callBudget: 1 });
  expect(claimRepair).toHaveBeenCalledTimes(1);
  expect(record).toHaveBeenCalledWith({ kind: "invalid_output", detail: expect.stringContaining("JSON 对象") }, false);
});

it("still requires the original tool evidence after repairing the output shape", async () => {
  const { result, frames } = run([items, corrected], []);
  await expect(result).rejects.toThrow("缺少必要的资料读取");
  expect(frames).toHaveLength(2);
});

it("preserves a substantive creative direction longer than 400 characters", async () => {
  const longIdea = "用逐层折叠的窗影表现气流方向，保留商品轮廓。".repeat(25);
  expect(longIdea.length).toBeGreaterThan(400);
  const answer = { ...corrected, directions: { items: [{ ...items[0], idea: longIdea }, ...items.slice(1)] } };
  const { result, frames, claimRepair } = run([answer]);
  await expect(result).resolves.toMatchObject({ kind: "review", review: answer });
  expect(frames).toHaveLength(1);
  expect(claimRepair).not.toHaveBeenCalled();
});

it("repairs only the overlong idea while retaining both other directions byte for byte", async () => {
  const answer={...corrected,directions:{items:[items[0],{...items[1],idea:"具体描述。".repeat(200)},items[2]]}};
  const {result,frames}=run([answer,{value:"用渐次升起的纸张表现方向。"}]);
  await expect(result).resolves.toMatchObject({kind:"review",review:{recommendation:corrected.recommendation,
    directions:{items:[items[0],{...items[1],idea:"用渐次升起的纸张表现方向。"},items[2]]}},
    audit:{creativeCorrection:{field:"directions.items.1.idea",method:"model"},providerCalls:3}});
  expect(frames[1]?.prompt).toContain("只返回 JSON 对象");
});

it("keeps all three directions when the text budget precludes another request", async () => {
  const answer={...corrected,directions:{items:[items[0],{...items[1],idea:"具体描述。".repeat(200)},items[2]]}};
  const {result,frames}=run([answer],undefined,2);
  const value=await result;
  expect(value).toMatchObject({kind:"review",audit:{creativeCorrection:{field:"directions.items.1.idea",method:"shortened"}}});
  if(value.kind!=="review")throw Error("review missing");
  const directions=value.review.directions?.items;
  expect(directions).toHaveLength(3);
  expect(directions?.[0]).toEqual(items[0]);
  expect(directions?.[2]).toEqual(items[2]);
  expect(directions?.[1]?.idea.length).toBeLessThanOrEqual(800);
  expect(frames).toHaveLength(1);
});

it("recovers the two-format plan if its one correction leaves a composition field too long",async()=>{
  const square={title:"方形主图",ratio:"1:1",direction:"保留商品轮廓，使用浅灰背景。"};
  const landscape={title:"横版广告",ratio:"16:9",direction:"保留木桌与商品原色，商品置左，右侧留白。".repeat(90)};
  const {result,frames,claimRepair}=run([
    {design:{items:[square,landscape],unknownExtra:"模型自己的正文字段"}},
    {design:{items:[square,landscape]}},
  ],[],3,{currentSkill:"product-imagery",access:"suggest"});
  const value=await result;
  expect(value).toMatchObject({kind:"design",audit:{providerCalls:3,
    creativeCorrection:{field:"design.items.1.direction",method:"shortened"}}});
  if(value.kind!=="design")throw Error("design plan missing");
  expect(value.design.items[0]).toEqual(square);
  expect(value.design.items[1]).toMatchObject({title:landscape.title,ratio:landscape.ratio});
  expect(value.design.items[1]?.direction).not.toEqual(landscape.direction);
  expect(frames).toHaveLength(2);
  expect(claimRepair).toHaveBeenCalledTimes(1);
});

it("accepts creative explanation beside a strictly executable design without a repair call",async()=>{
  const items=[
    {title:"方形主图",ratio:"1:1",direction:"保留商品轮廓，使用浅灰背景。"},
    {title:"横版广告",ratio:"16:9",direction:"横向展开场景，商品置于左侧。"},
  ];
  const {result,frames}=run([{design:{items},recommendation:"以明暗节奏串联两张作品。"}],
    [],3,{currentSkill:"product-imagery",access:"suggest"});
  await expect(result).resolves.toMatchObject({kind:"design",design:{items}});
  expect(frames).toHaveLength(1);
});

it("keeps a valid draft visible but does not offer execution when another ratio is invalid",async()=>{
  const good={title:"方形主图",ratio:"1:1",direction:"保留商品轮廓，使用浅灰背景。"};
  const bad={title:"横版广告",ratio:"5:2",direction:"没有获准的尺寸。"};
  const {result,frames}=run([{design:{items:[good,bad]}}],[],2,
    {currentSkill:"product-imagery",access:"suggest"});
  const outcome=await result;
  expect(outcome).toMatchObject({kind:"review",review:{question:expect.any(String),editInstruction:null,
    directions:{items:[{draftNumber:1,title:"方形主图 · 1:1",idea:good.direction},
      {draftNumber:2,title:bad.title,idea:bad.direction}]}}});
  expect(outcome).not.toHaveProperty("design");
  expect(frames).toHaveLength(1);
});

it("falls back to the original valid draft when a recorded correction loses the draft set",async()=>{
  const good={title:"方形主图",ratio:"1:1",direction:"保持产品本色和边缘。"};
  const unusable={title:"横版",ratio:"5:2",direction:"构图待确认。"};
  const {result,frames}=run([{design:{items:[good,unusable]}},{}],[],3,
    {currentSkill:"product-imagery",access:"suggest"});
  await expect(result).resolves.toMatchObject({kind:"review",review:{question:expect.any(String),editInstruction:null,
    directions:{items:[{draftNumber:1,title:"方形主图 · 1:1",idea:good.direction},
      {draftNumber:2,title:unusable.title,idea:unusable.direction}]}},audit:{providerCalls:3}});
  expect(frames).toHaveLength(2);
});

it("keeps both M8-style formats executable when a draft adopts more than three independent observations",async()=>{
  const techniques=Array.from({length:4},(_,i)=>({ref:"R-"+"a".repeat(24),imageId:"image-"+i,claimId:"observation-"+i,
    application:"将第 "+i+" 项观察应用到本稿的局部光线。"}));
  const design={items:[{title:"方稿",ratio:"1:1",direction:"商品居中",techniques},
    {title:"横稿",ratio:"16:9",direction:"重心放在左侧",techniques:[]}]};
  const {result,frames,claimRepair}=run([{design}],[],2,{currentSkill:"product-imagery",access:"suggest"});
  await expect(result).resolves.toMatchObject({kind:"design",design});
  expect(frames).toHaveLength(1);
  expect(claimRepair).not.toHaveBeenCalled();
});

it("corrects nested application and ratio fields while retaining unaffected directions and source identities",async()=>{
  const ref={ref:"R-"+"a".repeat(24),imageId:"image",claimId:"observation"};
  const square={title:"方稿",ratio:"1:1",direction:"商品居中"};
  const landscape={title:"横稿",ratio:"4:2",direction:"左重右轻",
    techniques:[{...ref,application:"使用侧光描述细节。".repeat(40)}]};
  const {result,frames}=run([{design:{items:[square,landscape],rationale:"两种画幅采用同一叙事。"}},{
    fields:{"design.items.1.ratio":"16:9","design.items.1.techniques.0.application":"用侧光勾出产品轮廓。",
      "design.items.0.direction":"不应覆盖有效构图","design.items.1.techniques.0.imageId":"wrong"},
  }],[],3,{currentSkill:"product-imagery",access:"suggest"});
  await expect(result).resolves.toMatchObject({kind:"design",design:{rationale:"两种画幅采用同一叙事。",
    items:[square,{...landscape,ratio:"16:9",techniques:[{...ref,application:"用侧光勾出产品轮廓。"}]}]},
    audit:{creativeCorrection:{fields:["design.items.1.ratio","design.items.1.techniques.0.application"]}}});
  expect(frames[1]?.prompt).toContain("design.items.1.techniques.0.application");
});

it.each([
  ["model response transport failed","transport","模型响应传输中断"],
  ["model response protocol failed","protocol","模型返回流出错"],
  ["model turn budget exhausted","budget","本轮达到推理次数上限"],
] as const)("records a bounded diagnosis for %s without retrying inference",async (runtimeFailure,reason,message)=>{
  const {result,frames,record,claimRepair}=run([],[],3,{runtimeFailure});
  await expect(result).rejects.toThrow(message);
  expect(record).toHaveBeenCalledWith({kind:"runtime_exit",reason,exitCode:1,signal:null},false);
  expect(frames).toHaveLength(1);
  expect(claimRepair).not.toHaveBeenCalled();
});

it.each([
  {budget:5,raw:"not JSON private-response",issue:"json",error:"无法解析为 JSON"},
  {budget:4,raw:JSON.stringify({recommendation:"private-copy",previewId:"11111111-1111-4111-8111-111111111111"}),
    issue:"preview_mismatch",error:"有效预演"},
  {budget:4,raw:JSON.stringify({previewId:"private-invalid-uuid"}),issue:"preview_format",error:"有效预演"},
])("retains a safe reason for skipped output repair on $issue at the last budgeted request",async ({budget,raw,issue,error})=>{
  const {result,frames,record,claimRepair}=run([],["observe_canvas","preview_objects"],budget,
    {currentSkill:"targeted-revision",previewObjects:async()=>({}),calls:budget,raw});
  await expect(result).rejects.toThrow(error);
  expect(frames).toHaveLength(1);
  expect(claimRepair).not.toHaveBeenCalled();
  expect(record).toHaveBeenCalledWith(expect.objectContaining({kind:"repair_decision",reason:"budget",issue,used:budget,budget}),false);
  expect(record).toHaveBeenCalledWith({kind:"repair_outcome",dispatchRecorded:false,result:"invalid"},false);
  expect(record.mock.calls.every(([event])=>executionEvent.safeParse(event).success)).toBe(true);
  expect(JSON.stringify(record.mock.calls)).not.toContain("private-");
});

it("distinguishes a deadline from a refused or failed repair ticket without adding a dispatch",async()=>{
  for(const reason of ["deadline","ticket_unavailable","claim_failed"]){
    const clock=vi.spyOn(Date,"now").mockReturnValue(1_000);
    const {result,frames,record,claimRepair}=run([items]);
    if(reason==="deadline")clock.mockReturnValue(7_000);
    else if(reason==="ticket_unavailable")claimRepair.mockResolvedValue(false);
    else claimRepair.mockRejectedValue(new Error("private-claim-failure"));
    await expect(result).rejects.toThrow(reason==="claim_failed"?"private-claim-failure":"JSON 对象");
    expect(record).toHaveBeenCalledWith(expect.objectContaining({kind:"repair_decision",reason,
      remainingMs:reason==="deadline"?0:5000}),false);
    expect(claimRepair).toHaveBeenCalledTimes(reason==="deadline"?0:1);
    expect(frames).toHaveLength(1);
    expect(JSON.stringify(record.mock.calls)).not.toContain("private-");
    clock.mockRestore();
  }
});

it("records the last incomplete tool before an exit without including its arguments or unsafe stderr",async()=>{
  const events=[
    {kind:"tool_start",tool:"read_reference",seq:1},
    {kind:"tool_result",tool:"read_reference",skill:null,outcome:"denied",error:false,seq:2},
    {kind:"tool_start",tool:"prepare_generation",seq:3,args:"private-input"},
  ];
  const {result,record,frames}=run([],[],3,{runtimeFailure:"private-stderr",events});
  await expect(result).rejects.toThrow("会话进程未正常结束");
  expect(frames).toHaveLength(1);
  expect(record).toHaveBeenCalledWith({kind:"tool_start",tool:"prepare_generation",seq:3},false);
  expect(record).toHaveBeenCalledWith({kind:"runtime_exit",reason:"process",exitCode:1,signal:null,
    lastTool:"prepare_generation",lastToolEvent:"tool_start"},false);
  expect(JSON.stringify(record.mock.calls)).not.toContain("private-");
  expect(runtimeEvent.safeParse({kind:"repair_outcome",result:"accepted",dispatchRecorded:true}).success).toBe(false);
});

it.each([
  {name:"success",second:corrected,resultName:"accepted",scenario:{}},
  {name:"invalid",second:null,resultName:"invalid",scenario:{}},
  {name:"mismatched",second:corrected,resultName:"receipt_mismatch",scenario:{repairModel:"other"}},
  {name:"exit",second:corrected,resultName:"interrupted",scenario:{repairFailure:"model response transport failed"}},
])("records the one bounded correction result on $name",async ({second,resultName,scenario})=>{
  const {result,record,frames,claimRepair}=run([items,second],undefined,3,scenario);
  if(resultName==="accepted")await expect(result).resolves.toMatchObject({kind:"review"});
  else await expect(result).rejects.toThrow();
  expect(claimRepair).toHaveBeenCalledTimes(1);
  expect(frames).toHaveLength(2);
  expect(record).toHaveBeenCalledWith(expect.objectContaining({kind:"repair_decision",reason:"claimed",issue:"shape"}),false);
  expect(record).toHaveBeenCalledWith({kind:"repair_outcome",dispatchRecorded:true,result:resultName},true);
});

it("keeps tools disabled in the correction while retaining the original observation",async()=>{
  const previewObjects=vi.fn(async()=>({}));
  const {result,frames}=run([items,{recommendation:"看已有画布"}],["observe_canvas"],3,
    {currentSkill:"targeted-revision",previewObjects,repairTool:true});
  await expect(result).resolves.toMatchObject({kind:"review",audit:{providerCalls:3}});
  expect(frames).toHaveLength(2);
  expect(previewObjects).not.toHaveBeenCalled();
});

const history:SolTextSkill={briefId:"spb_"+"d".repeat(64),name:"targeted-revision",libraryRevision:"b".repeat(64),scope:"review"};
it("shows Sol why the visual location is uncertain and keeps instructions available for manual marking", async () => {
  const vision={versionId:"wall-v1",checkedHash:"c".repeat(64),evidence:["已查看原稿"],
    editRegion:{status:"uncertain" as const,reason:"木桌与墙面边界不清楚"}};
  const reply={primarySkill:"targeted-revision",recommendation:"请在木桌上沿标出墙面的边界。",
    editInstruction:"仅将标出的墙面改为暖黄色。",maskEdge:"soft"};
  const {result,frames}=run([reply],["observe_canvas","inspect_visual","prepare_edit"],2,
    {currentSkill:"targeted-revision",access:"prepare-edit",inspect:true,vision});
  expect(frames).toHaveLength(1);
  expect(frames[0]?.facts.vision).toEqual(vision);
  expect(frames[0]?.prompt).toContain("只有状态为 located 时，才说明选区已准备");
  const outcome=await result;
  expect(outcome).toMatchObject({kind:"review",review:{recommendation:reply.recommendation,
    editInstruction:reply.editInstruction,maskEdge:"soft",versionId:vision.versionId,checkedHash:vision.checkedHash}});
  expect(outcome).not.toHaveProperty("review.editRegion");
});

it("continues a text checklist while recording its source separately from current skills and reads", async () => {
  const reply={primarySkill:"targeted-revision",recommendation:"核对改色和要保留的三个物件。",editInstruction:null};
  const {result,frames}=run([reply],[],2,{skill:history});
  await expect(result).resolves.toMatchObject({kind:"review",review:{recommendation:reply.recommendation,editInstruction:null,
    versionId:null,checkedHash:null,evidence:[]},audit:{skills:[],reads:[],historicalSkill:{briefId:history.briefId,name:history.name}}});
  expect(frames).toHaveLength(1);
});

it.each([
  {skill:history,inspect:true},
  {skill:history,access:"prepare-edit" as const},
  {skill:{...history,libraryRevision:"c".repeat(64)}},
])("requires a current skill receipt for a new observation, action or changed library", async scenario => {
  const {result}=run([{recommendation:"未经核对的结论"}],[],2,scenario);
  await expect(result).rejects.toThrow("答复缺少可验证的技能");
});

it("keeps undeclared skill names outside the output repair path", async () => {
  const { result, claimRepair } = run([{ primarySkill: "not-a-skill", ...corrected }]);
  await expect(result).rejects.toThrow("主技能标识无效");
  expect(claimRepair).not.toHaveBeenCalled();
});

const lookupReads=["get_project_context","search_references","read_reference"];
const currentResearch={kind:"tool_result",tool:"skill",skill:"design-research",error:false,seq:1};
const currentProduction={...currentResearch,skill:"product-imagery",seq:2};
const article={status:"compared",cases:["one","two"]};
const studiedPlan={primarySkill:"product-imagery",design:{items:[
  {title:"细部",ratio:"1:1",direction:"用窄侧光突出主体表面细纹。"},
  {title:"空间",ratio:"16:9",direction:"晨光穿过窗棂，主体靠左，右侧留白。"},
]}};

it("reports current skill receipts on the reference read and admits the model's two drafts when both skills ran",async()=>{
  const {result,references,claimRepair}=run([studiedPlan],lookupReads,8,{access:"suggest",calls:5,reference:article,
    currentSkills:["design-research","product-imagery"],events:[currentResearch,currentProduction]});
  await expect(result).resolves.toMatchObject({kind:"design",design:studiedPlan.design,audit:{providerCalls:5,skill:"product-imagery/v1"}});
  expect(references[0]).toMatchObject({cases:article.cases,currentProductionSkills:["product-imagery"]});
  expect(claimRepair).not.toHaveBeenCalled();
});

it("keeps the two research ideas without making an unloaded production skill executable or sending another request",async()=>{
  const draft={...studiedPlan,design:{...studiedPlan.design,rationale:"raw detail not to be promoted"}};
  const {result,frames,claimRepair,references}=run([draft],lookupReads,8,{
    access:"suggest",calls:5,reference:article,events:[currentResearch]});
  const answer=await result;
  expect(answer).toMatchObject({kind:"review",review:{question:expect.stringContaining("仅保留构图"),editInstruction:null,
    directions:{items:[{draftNumber:1,idea:studiedPlan.design.items[0]!.direction},{draftNumber:2,idea:studiedPlan.design.items[1]!.direction}]}},
    audit:{skill:"design-research/v1",skills:["design-research"],rejectedPrimarySkill:"product-imagery",providerCalls:5}});
  expect(answer).not.toHaveProperty("design");
  expect(JSON.stringify(answer)).not.toContain("raw detail");
  expect(references[0]).toMatchObject({currentProductionSkills:[],designStep:expect.stringContaining("本轮用 skill")});
  expect(claimRepair).not.toHaveBeenCalled();
  expect(frames).toHaveLength(1);
});

it("on the last response asks for research directions without suggesting another tool call",async()=>{
  const {result,references}=run([corrected],lookupReads,4,{
    access:"suggest",calls:3,reference:article,events:[currentResearch,{...currentProduction,error:true}]});
  await expect(result).resolves.toMatchObject({kind:"review"});
  expect(references[0]).toMatchObject({currentProductionSkills:[],designStep:expect.stringContaining("仅余答复")});
  expect(references[0]?.designStep).not.toContain("本轮用 skill");
});

it.each([
  {draft:{...studiedPlan,action:"approve"},reference:article},
  {draft:{...studiedPlan,editInstruction:"send"},reference:article},
  {draft:{...studiedPlan,primarySkill:"targeted-revision"},reference:article},
  {draft:studiedPlan,reference:{...article,status:"denied"}},
  {draft:studiedPlan,reference:article,access:"review" as const},
  {draft:studiedPlan,reference:article,missing:true},
])("blocks a missing skill outside a verified research-only recovery",async({draft,reference,access,missing})=>{
  const {result,claimRepair}=run([draft],lookupReads,8,{access:access??"suggest",calls:5,reference,
    events:missing?[]:[currentResearch]});
  await expect(result).rejects.toThrow("本轮未加载");
  expect(claimRepair).not.toHaveBeenCalled();
});

it("stops a cross-skill answer after research without silently granting a skill or buying a repair",async()=>{
  const {result,frames,record,claimRepair,references}=run([
    {primarySkill:"product-imagery",design:{items:[{title:"untrusted raw draft"}]}},
  ],["search_references","read_reference"],8,{access:"suggest",calls:5,reference:{status:"compared",cases:["one","two"]}});
  await expect(result).rejects.toThrow("本轮未加载");
  expect(claimRepair).not.toHaveBeenCalled();
  expect(frames).toHaveLength(1);
  expect(frames[0].prompt).toMatch(/本轮.*skill.*product-imagery/);
  expect(references).toEqual([{status:"compared",cases:["one","two"],currentProductionSkills:[],designStep:expect.stringContaining("本轮用 skill")}]);
  expect(record.mock.calls.slice(-3)).toEqual([
    [{kind:"invalid_output",detail:"本轮技能范围不符"},false],
    [expect.objectContaining({kind:"repair_decision",issue:"skill_scope",reason:"skill_required",used:5,budget:8}),false],
    [{kind:"repair_outcome",dispatchRecorded:false,result:"rejected"},false],
  ]);
  expect(JSON.stringify(record.mock.calls)).not.toContain("untrusted raw draft");
  for(const [event] of record.mock.calls.slice(-3)){
    expect(runtimeEvent.safeParse(event).success).toBe(false);
    expect(executionEvent.safeParse(event).success).toBe(true);
  }
});

it.each([
  ["review" as const,"compared",2],
  ["suggest" as const,"denied",2],
  ["suggest" as const,"read",95*1024-40],
])("keeps the original reference response for %s %s without a production hint",async(access,status,size)=>{
  const reference={status,cases:["a".repeat(size)]};
  const {result,references}=run([corrected],["get_project_context","read_reference"],4,{access,reference});
  await expect(result).resolves.toMatchObject({kind:"review"});
  expect(references).toEqual([reference]);
});

it("preserves the original budget when no correction fits", async () => {
  const { result, frames, claimRepair } = run([items], ["get_project_context"], 2);
  await expect(result).rejects.toThrow("JSON 对象");
  expect(frames).toHaveLength(1);
  expect(claimRepair).not.toHaveBeenCalled();
});

it("records a second malformed answer and stops", async () => {
  const { result, frames, record } = run([items, null]);
  await expect(result).rejects.toThrow("JSON 对象");
  expect(frames).toHaveLength(2);
  expect(record).toHaveBeenCalledWith({ kind: "invalid_output", detail: expect.stringContaining("JSON 对象") }, true);
});

// Same input, same budget, one variation per run. No native provider is invoked.
const duo = [
  {title:"方形主图",ratio:"1:1",direction:"保留商品本色，采用柔和侧光。",techniques:[
    {ref:"R-"+"b".repeat(24),imageId:"window",claimId:"light",application:"从窗边引入侧光。"}]},
  {title:"横版",ratio:"16:9",direction:"商品置于左侧，右侧开阔。"},
];
const designTurn={currentSkill:"product-imagery",access:"suggest",calls:6} as const;

it("keeps unrecognized prose out of execution while retaining declared creative notes and both references",async()=>{
  const design={items:[duo[0],{...duo[1],decorativeExtra:"private-hidden"}],
    creativeNotes:"两张图共享同一光源。",modelAside:"private-omitted"};
  const {result,frames,record,claimRepair}=run([{design}],[],8,designTurn);
  const value=await result;
  expect(value).toMatchObject({kind:"design",design:{items:duo,rationale:design.creativeNotes},
    audit:{providerCalls:6,omittedDesignFields:2}});
  expect(JSON.stringify([value,record.mock.calls])).not.toContain("private-");
  expect(claimRepair).not.toHaveBeenCalled();
  expect(frames).toHaveLength(1);
  expect(record).toHaveBeenCalledWith({kind:"repair_outcome",result:"local",dispatchRecorded:false},false);
});
it("retains the approved rationale and annotates a draft without changing its executable data",async()=>{
  const design={items:[{...duo[0],notes:"借鉴的是侧光，不是道具。"},duo[1]],rationale:"同一系列"};
  const {result}=run([{design}],[],6,designTurn);
  const value=await result;
  expect(value).toMatchObject({kind:"design",design:{items:duo,rationale:"同一系列\n第 1 稿 · 借鉴的是侧光，不是道具。"}});
});
it("only repairs the failing field even with extra prose and ignores replacement evidence and scope",async()=>{
  const design={items:[duo[0],{...duo[1],ratio:"4:2"}],extra:"private-hidden"};
  const {result,frames}=run([{design},{fields:{"design.items.1.ratio":"16:9"},
    design:{items:[{...duo[0],techniques:[]}]},action:"execute"}],[],8,designTurn);
  const value=await result;
  expect(value).toMatchObject({kind:"design",design:{items:duo},audit:{providerCalls:7,omittedDesignFields:1}});
  expect(frames).toHaveLength(2);
  expect(frames[1]?.prompt).toContain("design.items.1.ratio");
  expect(frames[1]?.prompt).not.toContain("private-hidden");
  expect(JSON.stringify(value)).not.toMatch(/private-hidden|execute/);
});
it.each([{skipApproval:true},{overrideBudget:900},{operations:[{action:"delete"}]},{settings:{model:"untrusted"}}])(
  "keeps unexpected controls read-only, with no repair dispatch or fabricated approval %j",async extras=>{
    const {result,frames,claimRepair}=run([{design:{items:duo,...extras}}],[],8,designTurn);
    const value=await result;
    expect(value).toMatchObject({kind:"review",review:{question:expect.any(String),directions:{items:[
      {draftNumber:1,techniques:duo[0]!.techniques},{draftNumber:2}]}}});
    expect(value).not.toHaveProperty("design");
    expect(value).not.toHaveProperty("review.previewId");
    expect(frames).toHaveLength(1);
    expect(claimRepair).not.toHaveBeenCalled();
  });
it("never strips fields from reference evidence to make it executable",async()=>{
  const design={items:[duo[0],{...duo[1],techniques:[{...duo[0]!.techniques![0],override:"private-forged"}]}]};
  const {result}=run([{design}],[],8,designTurn);
  const value=await result;
  expect(value).toMatchObject({kind:"review",review:{directions:{items:[{techniques:duo[0]!.techniques},{techniques:[]}]}}});
  expect(JSON.stringify(value)).not.toContain("private-forged");
  expect(value).not.toHaveProperty("design");
});
it("isolates prose even when the model supplies a prototype-like key and no spare calls",async()=>{
  const raw=JSON.stringify({design:{items:duo}}).replace('"items":','"__proto__":{"polluted":true},"items":');
  const {result}=run([],[],6,{...designTurn,raw});
  await expect(result).resolves.toMatchObject({kind:"review"});
  expect({}).not.toHaveProperty("polluted");
});
it("does not promote any draft under review-only access",async()=>{
  const {result}=run([{design:{items:duo,notes:"私有说明"}}],[],8,{...designTurn,access:"review"});
  await expect(result).rejects.toThrow("授权范围");
});
it("supplies only the server's live object capabilities to the session",async()=>{
  const {result,frames}=run([{design:{items:duo}}],[],8,designTurn);
  await result;
  expect(frames[0]?.facts).toMatchObject({objectQuery:false,objectPreview:false});
  expect(frames[0]?.prompt).not.toContain("150 至 300");
});
