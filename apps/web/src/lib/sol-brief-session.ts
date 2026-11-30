import { createInterface } from "node:readline";
import { execFile } from "node:child_process";
import { z } from "zod";
import { SolLayerChange,SolSkillName, SolSkillVersion, SolDesignPlan, SolPosterChoices, SolReferenceSearch, SolReadTool, SolReview, type SolPosterModelInput, type SolPosterInput } from "@brandai/contracts";

export const SessionBinding = z.object({
  id:z.string().regex(/^[a-f0-9]{64}$/), affinity:z.string(), rootAffinity:z.string().optional(), resume:z.boolean(), audience:z.string().max(1000),
  turnNumber:z.number().int().min(1).max(8).optional(),
  designNotes:z.string().min(1).max(4000).optional(),
});
export type SessionBinding = z.infer<typeof SessionBinding>;
const reply = z.object({
  sessionId:z.string(), messageId:z.string().min(1), seq:z.number().int().nonnegative(),
  providerCalls:z.number().int().min(1).max(8),
  libraryRevision:z.string().regex(/^[a-f0-9]{64}$/),
  skills:z.array(SolSkillName).min(1).max(12),
  reads:z.array(z.object({name:SolReadTool,
    source:z.enum(["snapshot","agent"]),skill:SolSkillName.optional(),scene:z.string().max(48).optional()})).max(24),
  events:z.array(z.object({seq:z.number().int(),kind:z.string()})).max(192), text:z.string().max(8192),
  model:z.string().min(1), version:z.literal("0.2.1-rc.2"),
});

export type SolObservation = {
  canvas:{shapeId:string;assetSha256:string;name:string;revision:number};
  work:{requestId:string;status:string;versions:string[]}[];
  vision:{versionId:string|null;checkedHash:string|null;evidence:string[]};
};
export class SolSessionReplyError extends Error {}

export async function planSessionBrief(facts:SolPosterModelInput, turn:NonNullable<SolPosterInput["conversation"]>,
  binding:SessionBinding, timeout:number, observation:SolObservation, callBudget:number, signal:AbortSignal, pilot?:import("./sol-pilot-binding").PilotModel, searchReferences?:(args:unknown)=>Promise<unknown>) {
  const exe=process.env.SOL_DSH_EXECUTABLE;
  if (!exe) throw new Error("Sol session runtime unavailable");
  const nextStep=binding.audience ? "ready" : "ask_audience";
  const prompt = [
    "本轮设计需求（仅作设计参考）：" + turn.message,
    facts.styleReferenceName ? "设计师选用的风格参考：" + facts.styleReferenceName : "",
    turn.audience ? "用户对上次受众问题的答复：" + turn.audience : "",
    turn.direction ? "已确认沿用的构图：" + JSON.stringify(turn.direction) : "",
    facts.referencePlanning ? "当前没有已选参考。若创意研究是本轮主要技能，或用户要求引用历史活动或外部灵感，请先加载 design-research 并调用 search_references。读到结果后再决定下一步。仅将已核实的资料用于用户要求的交付。kind 写 campaign 或 inspiration，点名时保留完整原名；无名称的历史发现可省略 query；只传用户明确指定的筛选条件。当前日期 "+facts.referenceDate+"。" : "",
    facts.referenceStyle?.length ? "已核实参考的标签，仅借鉴视觉风格："+JSON.stringify(facts.referenceStyle) : "",
    binding.designNotes ? "同一商品的累计要求："+binding.designNotes : "",
    "按需求用 skill 依次加载相关技能。需要品牌约束、检索或复核时可组合辅助技能。读取交付场景的资料，最后以实际加载的主要技能为 primarySkill，按它规定的 JSON 格式回答。同一轮可并列请求相互独立的工具。用户只要求查看时只作审阅。",
    "本轮权限："+(turn.access==="review"?"只审阅并给建议。":turn.access==="prepare-edit"?"审阅并准备所选作品的改稿方案；用户审核后执行。":"可以提出方案，设计师另行确认。"),
  ].filter(Boolean).join("\n");
  const payload = {callBudget,sessionId:binding.id,resume:binding.resume,facts:{...facts,...observation,access:turn.access??"suggest",audience:binding.audience},prompt};
  const env:NodeJS.ProcessEnv={NODE_ENV:process.env.NODE_ENV};
  for (const name of ["SYSTEMROOT","WINDIR","SOL_DSH_NODE","SOL_DSH_SIDECAR","SOL_DSH_HOME","SOL_DSH_MODULE_ROOT","SOL_DSH_MODEL_URL","SOL_DSH_MODEL"])
    if (process.env[name]) env[name]=process.env[name];
  if(pilot){
    env.SOL_DSH_MODEL_URL=pilot.baseUrl;
    env.SOL_DSH_MODEL=pilot.model;
    env.SOL_PILOT_TEXT_KEY=pilot.apiKey;
    if (process.env.SOL_LUNA_TOOLS_BASE_URL) env.SOL_LUNA_TOOLS_BASE_URL=process.env.SOL_LUNA_TOOLS_BASE_URL;
  }
  const raw=await new Promise<string>((resolve,reject)=>{
    const child=execFile(exe,[],{env,timeout,signal,windowsHide:true,maxBuffer:256*1024,encoding:"utf8"},
      (error,stdout)=>error ? reject(new Error("Sol session did not complete")) : resolve(stdout.trimEnd().split("\n").at(-1) ?? ""));
    child.stdin?.on("error",()=>{/* Completion callback owns the error. */});
    if (!searchReferences || !child.stdout || !child.stdin) {
      child.stdin?.end(JSON.stringify(payload));
      return;
    }
    const input=child.stdin;
    createInterface({input:child.stdout}).on("line",line=>{
      let frame;
      try { frame=JSON.parse(line); } catch { return; }
      if(frame?.op!=="search_references")return;
      void searchReferences(frame.args).then(result=>{
        if(!input.destroyed)input.write(JSON.stringify(result)+"\n");
      }).catch(()=>child.kill());
    });
    input.write(JSON.stringify(payload)+"\n");
  });
  const r=reply.parse(JSON.parse(raw));
  if(r.sessionId!==binding.id || r.events.at(-1)?.kind!=="turn/end" || r.events.at(-1)?.seq!==r.seq)
    throw new Error("Unconfirmed session outcome");
  const json=r.text.trim().replace(/^\x60\x60\x60(?:json)?\s*/i,"").replace(/\s*\x60\x60\x60$/,"");
  let parsed: unknown;
  try { parsed=JSON.parse(json); } catch { throw new SolSessionReplyError(); }
  const primary=z.object({primarySkill:SolSkillName.optional()}).parse(parsed).primarySkill;
  const skill=primary ?? r.skills.at(-1)!;
  if(searchReferences && !r.reads.some(read=>read.name==="search_references" && read.source==="agent") &&
     (skill==="design-research" || (parsed as Record<string,unknown>).search))throw new SolSessionReplyError();
  if(!r.skills.includes(skill))throw new SolSessionReplyError();
  const output={...(parsed as Record<string,unknown>)};
  delete output.primarySkill;
  const called=(tool:z.infer<typeof SolReadTool>)=>r.reads.some(read=>read.source==="agent" && read.name===tool);
  const trace={providerCalls:r.providerCalls,libraryRevision:r.libraryRevision,skill:SolSkillVersion.parse(skill+"/v1"),skills:[...new Set(r.skills)],
    messageId:r.messageId,seq:r.seq,reads:r.reads,events:r.events,version:r.version};
  if(skill==="product-imagery" || skill==="product-detail" || skill==="brand-campaign"){
    const plan=z.object({design:SolDesignPlan,search:SolReferenceSearch.nullable().optional()}).strict().parse(output);
    if((turn.access && turn.access!=="suggest") || !["get_brand_context","get_selected_product","prepare_generation"].every(name=>called(SolReadTool.parse(name))) || plan.design.items.some(item=>
      !r.reads.some(read=>read.name==="read_skill_reference" && read.skill===skill && read.scene===item.scene)))throw new SolSessionReplyError();
    return {kind:"design" as const, design:plan.design, search:facts.referencePlanning?plan.search:undefined,model:r.model,audit:{...trace,nextStep}};
  }
  if(skill!=="brand-poster"){
    const research=skill==="design-research", guidance=skill==="brand-guidance";
    const needed=research?["get_project_context"]:guidance?["get_brand_context","get_selected_product"]:["observe_canvas","read_work_result","inspect_visual"];
    const proposal=SolReview.pick({recommendation:true,editInstruction:true,directions:true}).extend({search:SolReferenceSearch.nullable().optional(),layerChange:SolLayerChange.optional()}).safeParse(output);
    if(!proposal.success || !needed.every(name=>called(SolReadTool.parse(name)))) throw new SolSessionReplyError();
    if(research && facts.referencePlanning && !proposal.data.search && !called("search_references"))throw new SolSessionReplyError();
    const editInstruction=!research && !guidance && turn.access==="prepare-edit" && called("prepare_edit") ? proposal.data.editInstruction : null;
    return {kind:"review" as const,search:research && facts.referencePlanning ? proposal.data.search : undefined,review:SolReview.parse({recommendation:proposal.data.recommendation,...(research && proposal.data.directions && {directions:proposal.data.directions}),editInstruction:proposal.data.layerChange?null:editInstruction,...(skill==="targeted-revision" && turn.access==="prepare-edit" && called("prepare_edit") && {layerChange:proposal.data.layerChange}),...(research || guidance ? {versionId:null,checkedHash:null,evidence:guidance?facts.rules.slice(0,8).map(rule=>rule.slice(0,320)):[]} : observation.vision)}),model:r.model,audit:trace};
  }
  if((turn.access && turn.access!=="suggest") || !called("prepare_generation")) throw new SolSessionReplyError();
  const answer=SolPosterChoices.extend({nextStep:z.enum(["ready","ask_audience"]).optional(),search:SolReferenceSearch.nullable().optional()}).safeParse(output);
  if(!answer.success) throw new SolSessionReplyError();
  const {nextStep:suggested,search,...choices}=answer.data;
  const modelNextStep=suggested ?? null;
  // A model guess cannot supply missing audience evidence or invalidate an existing answer.
  return {kind:"poster" as const,search:facts.referencePlanning ? search : undefined,choices:turn.direction ?? choices,model:r.model,audit:{nextStep,modelNextStep,
    ...trace}};
}
