import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SolPosterModelInput, SolPosterInput } from "@brandai/contracts";
import { planSessionBrief, SolSessionReplyError } from "../src/lib/sol-brief-session";

const fixture = vi.hoisted(() => ({ stderr: "", answer: {} as Record<string, unknown>, source: "agent" as "agent"|"snapshot",
  skill:"design-research", reads:["get_project_context"], frame:undefined as {prompt:string;facts:SolPosterModelInput}|undefined }));
const sessionId = "a".repeat(64);
vi.mock("node:child_process", () => ({
  execFile: (_exe: string, _args: string[], _options: unknown, done: (err: Error|null, stdout: string, stderr?: string) => void) => ({
    stdin: {
      on: () => {},
      end: (raw:string) => { fixture.frame=JSON.parse(raw); return fixture.stderr ? done(new Error("exit"), "", fixture.stderr) : done(null, JSON.stringify({
        sessionId, messageId: "research", seq: 1, providerCalls: 2, libraryRevision: "b".repeat(64),
        skills: [fixture.skill], reads: fixture.reads.map(name=>({name,source:fixture.source})),
        events: [{ seq: 1, kind: "turn/end" }], text: JSON.stringify(fixture.answer), model: "fixture", version: "0.2.1-rc.2",
      }));},
    },
  }),
}));

const suggestion = { recommendation: "整理参考的留白手法", editInstruction: null };
const query = { kind: "inspiration", query: "留白", year: null };
const textDirections = { requested: 3, items: [
  { title: "影子", idea: "用斜光投影呈现轮廓。" },
  { title: "切面", idea: "以近景切面呈现材质。" },
  { title: "留白", idea: "用中央的留白引导视线。" },
] };
it.each(["brand-poster","product-imagery","product-detail","brand-campaign","design-research","brand-guidance"])(
  "delivers valid text from %s with extra commentary while retaining only server evidence",async skill=>{
    fixture.skill=skill;
    fixture.reads=["get_project_context","get_brand_context","get_selected_product","search_references","read_reference"];
    fixture.answer={recommendation:"参考已找到的活动，给出三个方向。",directions:textDirections,
      closingNote:"可从使用场景中选一个。",nextStep:"ready",evidence:["model-supplied citation"],checkedHash:"untrusted",
      versionId:"untrusted",approved:true};
    const result=await plan(true,undefined,{message:"参考历史设计，给三个方向，暂时不要生图。",access:"review"});
    expect(result.kind).toBe("review");
    if(result.kind!=="review")throw new Error("expected a text recommendation");
    expect(result.review).toEqual({recommendation:fixture.answer.recommendation,directions:textDirections,editInstruction:null,
      checkedHash:null,versionId:null,evidence:[]});
    expect(result.search).toBeUndefined();
    expect(result.audit.reads.map(read=>read.name)).toContain("read_reference");
  }
);
it.each([
  {recommendation:"  "}, {directions:{items:[{title:"一",idea:42}]}}, {search:{...query,ownerId:"foreign"}},
  {editInstruction:"修改实际作品"}, {layerChange:{kind:"opacity",value:.5}}, {design:{items:[]}}, {action:"confirm-edit"},
])("rejects invalid consumed fields or executable payloads mixed with text",async extra=>{
  for(const skill of ["product-imagery","design-research","brand-guidance"]){
    fixture.skill=skill;
    fixture.reads=["get_project_context","get_selected_product","get_brand_context","read_reference"];
    fixture.answer={recommendation:"一个文字方案",directions:textDirections,closingNote:"补充说明",...extra};
    await expect(plan(true)).rejects.toBeInstanceOf(SolSessionReplyError);
  }
});
it("uses actual source reads even if the answer claims to have found a history reference",async()=>{
  fixture.skill="design-research"; fixture.reads=["get_project_context"];
  fixture.answer={recommendation:"创意方向已整理。",directions:textDirections,evidence:["purported source"],closingNote:"补充说明"};
  await expect(plan(true)).rejects.toThrow("缺少可核验的参考检索");
});
it("requires the actual paired observation before citing a visual comparison under any skill", async () => {
  const turn = {message:"检查本次修改", access:"review" as const, inspectImage:true as const, compareEditFor:"spb_"+"0".repeat(64)};
  const comparison = {sourceVersionId:"original",sourceSha256:"b".repeat(64),
    outputVersionId:"revised",outputSha256:"c".repeat(64),outcome:"fail" as const};
  const vision = {versionId:"revised",checkedHash:comparison.outputSha256,evidence:["标题消失"],comparison};
  fixture.skill="brand-guidance";
  fixture.answer={recommendation:"请核对标题。",comparison:{outcome:"pass"}};
  fixture.reads=["get_brand_context","get_selected_product"];
  await expect(plan(false,undefined,turn,"设计师",false,undefined,vision)).rejects.toThrow("尚未读取本次两版作品");
  fixture.reads.push("inspect_visual");
  fixture.source="snapshot";
  await expect(plan(false,undefined,turn,"设计师",false,undefined,vision)).rejects.toThrow("尚未读取本次两版作品");
  fixture.source="agent";
  await expect(plan(false,undefined,turn)).rejects.toThrow("尚未读取本次两版作品");
  await expect(plan(false,undefined,turn,"设计师",false,undefined,vision)).resolves.toMatchObject({
    kind:"review", review:{recommendation:"请核对标题。",editInstruction:null},
  });
});
it("delivers a critique from the verified edit pair without another canvas read", async () => {
  const turn = {message:"对照前后两张，检查桌面有没有跟着变暖。", access:"review" as const, inspectImage:true as const,
    compareEditFor:"spb_"+"0".repeat(64)};
  const comparison = {sourceVersionId:"original",sourceSha256:"b".repeat(64),
    outputVersionId:"revised",outputSha256:"c".repeat(64),outcome:"fail" as const};
  const vision = {versionId:"revised",checkedHash:comparison.outputSha256,evidence:["桌面也变暖了"],comparison};
  fixture.skill="design-critique";
  fixture.reads=["inspect_visual","read_work_result","get_brand_context","get_project_context"];
  fixture.answer={recommendation:"桌面也偏暖，建议缩小修改区域。",editInstruction:null};
  await expect(plan(false,undefined,turn,"设计师",false,undefined,vision)).resolves.toMatchObject({
    kind:"review",review:{recommendation:fixture.answer.recommendation,...vision},
  });
  expect(fixture.frame?.prompt).toContain("800 字以内");
  const wrongPair = {...vision,comparison:{...comparison,outputSha256:"d".repeat(64)}};
  await expect(plan(false,undefined,turn,"设计师",false,undefined,wrongPair)).rejects.toThrow("尚未读取本次两版作品");
  await expect(plan(false,undefined,{message:"查看这张图",access:"review"},"设计师",false,undefined,vision))
    .rejects.toThrow("observe_canvas");
});
it.each(["design-critique","targeted-revision"])("keeps %s canvas proposals strictly shaped",async skill=>{
  fixture.skill=skill; fixture.reads=["observe_canvas","inspect_visual","prepare_edit"];
  fixture.answer={recommendation:"审阅选中的作品",editInstruction:null,closingNote:"额外说明"};
  await expect(plan(false,undefined,{message:"查看当前选中的作品",access:"review"})).rejects.toBeInstanceOf(SolSessionReplyError);
});
it("keeps additional keys invalid on a structured deliverable",async()=>{
  fixture.skill="product-imagery";
  fixture.answer={design:{items:[{title:"主视觉",direction:"投影交错",ratio:"4:5"}]},closingNote:"额外说明"};
  await expect(plan(false)).rejects.toBeInstanceOf(SolSessionReplyError);
});
beforeEach(() => vi.stubEnv("SOL_DSH_EXECUTABLE", "fixture"));
afterEach(() => { fixture.source="agent"; fixture.stderr=""; fixture.skill="design-research"; fixture.reads=["get_project_context"]; vi.unstubAllEnvs(); });
function plan(referencePlanning: boolean, referenceStyle?: string[], turn:NonNullable<SolPosterInput["conversation"]>={message:"找留白的参考"}, audience="设计师",reviewingReturnedWork=false,ruleFacts?:Pick<SolPosterModelInput,"rules"|"ruleStrengths">,
  vision: Parameters<typeof planSessionBrief>[4]["vision"] = {versionId:null,checkedHash:null,evidence:[]},
  layer?: Parameters<typeof planSessionBrief>[4]["canvas"]["layer"],
  detailLayout?:Parameters<typeof planSessionBrief>[4]["canvas"]["detailLayout"]) {
  const facts: SolPosterModelInput = { product: "台灯", brand: "配件", goal: "", audience,
    approvedCopy: "", visualRequirements: "", rules: [], referencePlanning, referenceStyle, referenceDate: "2026-11-29", ...ruleFacts };
  return planSessionBrief(facts, turn, { id: sessionId, affinity: "test", resume: false, audience: facts.audience }, 5000,
    { canvas: { shapeId: "shape:lamp", assetSha256: "c".repeat(64), name: "台灯", revision: 1, layer, detailLayout },
      work: [], vision }, 8, new AbortController().signal,undefined,undefined,undefined,reviewingReturnedWork);
}
it.each([{}, { search: null }])("requires a usable query when research needs source discovery", async additional => {
  fixture.answer = { ...suggestion, ...additional };
  await expect(plan(true)).rejects.toBeInstanceOf(SolSessionReplyError);
});
it("returns the validated inspiration query for lookup by the project service", async () => {
  fixture.answer = { ...suggestion, search: query };
  await expect(plan(true)).resolves.toMatchObject({ kind: "review", search: query });
});
it("accepts a recommendation based on the selected source without running discovery again", async () => {
  fixture.answer = suggestion;
  await expect(plan(false, ["留白"])).resolves.toMatchObject({ kind: "review", search: undefined, review: suggestion });
});
it("discards unsolicited discovery when the user selected current project only", async () => {
  fixture.answer = { ...suggestion, search: query };
  await expect(plan(false)).resolves.toMatchObject({ kind: "review", search: undefined });
});
it("refuses a prior research context before dispatching an independent turn",async()=>{
  const turn={message:"从商品本身重新构思",researchMode:"independent" as const};
  fixture.frame=undefined;
  await expect(plan(true,undefined,turn)).rejects.toThrow("独立创作不加载外部研究上下文");
  await expect(plan(false,["上次的研究结论"],turn)).rejects.toThrow("独立创作不加载外部研究上下文");
  expect(fixture.frame).toBeUndefined();
  fixture.skill="brand-poster";
  fixture.answer={recommendation:"采用正面视角。"};
  await expect(plan(false,undefined,turn)).resolves.toMatchObject({kind:"review",search:undefined});
  expect(fixture.frame).toMatchObject({prompt:expect.stringContaining("独立创作")});
  expect(JSON.stringify(fixture.frame)).not.toMatch(/search_omni_methods|read_omni_method|上次的研究结论/);
});

it("accepts read-only research using the supplied project snapshot with no edit instruction", async () => {
  fixture.source = "snapshot";
  fixture.answer = { recommendation: suggestion.recommendation };
  await expect(plan(false, ["留白"])).resolves.toMatchObject({ kind: "review", review: suggestion });
});
it("still requires source discovery when a project snapshot is present", async () => {
  fixture.source = "snapshot";
  fixture.answer = { recommendation: suggestion.recommendation };
  await expect(plan(true)).rejects.toThrow("缺少可核验的参考检索");
});
it("reports malformed directions without storing their content in the error", async () => {
  fixture.answer = { ...suggestion, directions: { requested: 3, items: "private project text" } };
  await expect(plan(false)).rejects.toThrow("创意方向字段不符合交付格式");
});
it.each(["brand-poster","product-detail","product-imagery","brand-campaign"])("delivers unpriced prose from %s without asking the audience or preparing images", async skill=>{
  fixture.skill=skill;
  fixture.reads=[];
  fixture.answer={recommendation:"试着用倒影表现变换。",directions:{items:[{title:"折纸街道",idea:"在倒影里留下真实商品轮廓"}]}};
  await expect(plan(false,undefined,{message:"先给我一些方向",access:"review"},"")).resolves.toMatchObject({kind:"review",review:{...fixture.answer,editInstruction:null}});
  fixture.answer={...fixture.answer,editInstruction:"直接编辑已归档稿件"};
  await expect(plan(false)).rejects.toBeInstanceOf(SolSessionReplyError);
});
it("lets the model ask one consequential question under the active skill without producing a paid action",async()=>{
  fixture.skill="product-detail";
  fixture.reads=[];
  fixture.answer={question:"买家要重点对比哪些型号？"};
  await expect(plan(false,undefined,{message:"设计一份比较表"})).resolves.toMatchObject({kind:"review",review:{...fixture.answer,editInstruction:null}});
  fixture.answer={...fixture.answer,design:{items:[]}};
  await expect(plan(false)).rejects.toBeInstanceOf(SolSessionReplyError);
});
it("proposes a new custom scene from the authorized context without a second read or matching scenario filename",async()=>{
  const design={items:[{title:"折叠的街角",direction:"把纸折的负空间与商品轮廓相接",ratio:"4:5"}]};
  fixture.skill="product-imagery";
  fixture.reads=["get_selected_product","get_brand_context"];
  fixture.source="snapshot";
  fixture.answer={design};
  await expect(plan(false,undefined,{message:"请准备一张商品图"},"")).resolves.toMatchObject({kind:"design",design,audit:{nextStep:"ready"}});
  await expect(plan(false,undefined,{message:"只看，不要准备出图",access:"review"})).rejects.toThrow("授权范围");
});
it("uses an explicit audience question only when still unanswered and preserves a saved free-text direction",async()=>{
  fixture.skill="brand-poster";
  fixture.reads=[];
  const choices={appearance:"孔版错位",scene:"用条带表现风的绕行",detail:"前景布纹与商品接缝形成比例对照"};
  fixture.answer={...choices,nextStep:"ask_audience"};
  await expect(plan(false,undefined,{message:"准备海报"},"")).resolves.toMatchObject({kind:"poster",choices,audit:{nextStep:"ask_audience"}});
  const direction={...choices,scene:"上一张中三重倒影的交界处"};
  await expect(plan(false,undefined,{message:"明确沿用旧构图",direction},"买手")).resolves.toMatchObject({kind:"poster",choices:direction,audit:{nextStep:"ready"}});
});
it("can plan a layer operation from the selected canvas without reading unrelated work or pixels",async()=>{
  fixture.skill="targeted-revision";
  fixture.reads=["observe_canvas","prepare_edit"];
  fixture.answer={recommendation:"把所选图层透明度设为 60%。",layerChange:{kind:"opacity",value:0.6},editInstruction:null};
  await expect(plan(false,undefined,{message:"将该层改成 60%",access:"prepare-edit"})).resolves.toMatchObject({kind:"review",review:{...fixture.answer,checkedHash:null,evidence:[]}});
  const readonly=await plan(false,undefined,{message:"仅看方案",access:"review"});
  expect(readonly.kind==="review" && readonly.review.layerChange).toBeUndefined();
  fixture.answer={recommendation:"墙色需要修改",editInstruction:"改墙色"};
  await expect(plan(false,undefined,{message:"只用原生工具",access:"prepare-edit",nativeCanvasOnly:true})).rejects.toThrow("原生画布操作");

  await expect(plan(false,undefined,{message:"看看墙色"})).rejects.toThrow("inspect_visual");
});
it.each([
  {change:{kind:"rotation",value:0}, message:"把倾斜的图层扶正", missing:"当前角度"},
  {change:{kind:"module-title-align",value:"center"}, message:"把这张配图的模块标题居中", missing:"配套模块标题"},
])("binds native correction to observed properties: $message", async ({change,message,missing})=>{
  fixture.skill="targeted-revision";
  fixture.reads=["observe_canvas","prepare_edit"];
  fixture.answer={recommendation:message,editInstruction:null,layerChange:change};
  const turn={message,access:"prepare-edit"} as const;
  await expect(plan(false,undefined,turn)).rejects.toThrow(missing);
  const layer={angleDegrees:15,opacity:1,flippedHorizontally:false,crop:{x:0,y:0,w:1,h:1},moduleTitle:{alignment:"left",size:26,weight:"normal",family:"sans",style:"normal",color:"#171717",lineHeight:1.2,letterSpacing:0}} as const;
  await expect(plan(false,undefined,turn,undefined,false,undefined,undefined,layer)).resolves.toMatchObject({kind:"review",review:{editInstruction:null,layerChange:change}});
});
it("requires reading the actual work before reporting a returned generation",async()=>{
  fixture.skill="design-critique";
  fixture.reads=["observe_canvas","inspect_visual"];
  fixture.answer={recommendation:"已查阅本次结果",editInstruction:null};
  const turn={message:"读取刚才返回的任务",access:"review"} as const;
  await expect(plan(false,undefined,turn,"",true)).rejects.toThrow("归档任务");
  fixture.reads.push("read_work_result");
  await expect(plan(false,undefined,turn,"",true)).resolves.toMatchObject({kind:"review"});
});
it("delivers authorized strength labels to DSH alongside the unchanged rule text",async()=>{
  fixture.skill="brand-guidance";
  fixture.source="snapshot";fixture.reads=["get_brand_context","get_selected_product"];
  fixture.answer={recommendation:"标识需要保留；背景颜色可以另提方案。"};
  const ruleFacts={rules:["保持标识形状","偏好暖灰"],ruleStrengths:["STRONG","WEAK"] as ("STRONG"|"WEAK")[]};
  await plan(false,undefined,{message:"讲讲品牌规范"},"",false,ruleFacts);
  expect(fixture.frame?.facts).toMatchObject(ruleFacts);
  expect(fixture.frame?.prompt).toContain('["STRONG","WEAK"]');
  expect(fixture.frame?.prompt).toContain("WEAK 是可权衡的品牌偏好");
});

it.each([
  ["no completed assistant reply", "会话结束时缺少完整答复"],
  ["private provider message", "会话进程未正常结束"],
])("classifies a failed runtime without exposing provider output", async (stderr, expected) => {
  fixture.stderr=stderr;
  await expect(plan(false)).rejects.toMatchObject({message: expected});
});

it("checks every member of a batch against the observed selection and the original copy",async()=>{
  fixture.skill="targeted-revision";
  fixture.reads=["observe_canvas","prepare_edit"];
  const change={kind:"batch",changes:[{kind:"opacity",value:.8},{kind:"module-title-text",value:"新标题"}]};
  fixture.answer={recommendation:"降低透明度并替换标题",editInstruction:null,layerChange:change};
  const layer={angleDegrees:0,opacity:1,flippedHorizontally:false,crop:{x:0,y:0,w:1,h:1}};
  const turn={message:"替换为新标题，并将透明度设为 80%",access:"prepare-edit"} as const;
  await expect(plan(false,undefined,turn,undefined,false,undefined,undefined,layer)).rejects.toThrow("配套模块标题");
  const withTitle={...layer,moduleTitle:{alignment:"left",size:26,weight:"normal",family:"sans",style:"normal",color:"#171717",lineHeight:1.2,letterSpacing:0}} as const;
  await expect(plan(false,undefined,{...turn,message:"保留标题"},undefined,false,undefined,undefined,withTitle)).rejects.toThrow("标题原文");
  await expect(plan(false,undefined,turn,undefined,false,undefined,undefined,withTitle)).resolves.toMatchObject({kind:"review",review:{layerChange:change}});
});

it("accepts only an observed layout mode or a question for the designer's frozen module selection",async()=>{
  fixture.skill="targeted-revision";
  fixture.reads=["observe_canvas"];
  const selection={briefId:"spb_"+"9".repeat(64),indices:[0,2]};
  const turn={message:"让模块更整齐",nativeCanvasOnly:true,access:"prepare-edit",detailSelection:selection} as const;
  const choose=()=>plan(false,undefined,turn,undefined,false,undefined,undefined,undefined,{
    members:[],modes:["align-left","align-center"],frame:{width:100,height:100},
  });
  const answer={recommendation:"保持左边线。",detailLayoutMode:"align-left"};
  fixture.answer={...answer,indices:[1,2]};
  await expect(choose()).rejects.toThrow("可执行的排版方式");
  fixture.answer={...answer,detailLayoutMode:"distribute-vertical"};
  await expect(choose()).rejects.toThrow("可执行的排版方式");
  fixture.answer=answer;
  fixture.reads=[];
  await expect(choose()).rejects.toThrow("先读取");
  fixture.reads=["observe_canvas"];
  await expect(choose()).resolves.toMatchObject({review:{detailLayoutProposal:{...selection,mode:"align-left"}}});
  fixture.answer={question:"请确认需要保持哪条边线。"};
  const reply=await choose();
  expect(reply.kind==="review" && reply.review.question).toBe("请确认需要保持哪条边线。");
  if(reply.kind==="review")expect(reply.review.detailLayoutProposal).toBeUndefined();
});
