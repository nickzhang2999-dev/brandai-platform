import { createInterface } from "node:readline";
import { execFile } from "node:child_process";
import { executionEvent, type ExecutionJournal } from "./sol-execution-evidence";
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
class RepairableOutputError extends SolSessionReplyError {
  constructor(message:string, readonly skill?:z.infer<typeof SolSkillName>){super(message);}
}
function formatError(skill:z.infer<typeof SolSkillName>, label:string, issues:z.ZodIssue[]) {
  // Only schema-owned field names and error codes enter the journal or correction prompt.
  const issue=issues[0];
  if(!issue)return new RepairableOutputError(label,skill);
  const path=issue.path.filter(key=>typeof key==="number" || /^[A-Za-z][A-Za-z0-9_]{0,40}$/.test(String(key))).join(".");
  return new RepairableOutputError(label+" ("+(path||"root")+", "+issue.code+")",skill);
}

export async function planSessionBrief(facts:SolPosterModelInput, turn:NonNullable<SolPosterInput["conversation"]>,
  binding:SessionBinding, timeout:number, observation:SolObservation, callBudget:number, signal:AbortSignal, pilot?:import("./sol-pilot-binding").PilotModel, searchReferences?:(args:unknown)=>Promise<unknown>, journal?:ExecutionJournal) {
  const exe=process.env.SOL_DSH_EXECUTABLE;
  if (!exe) throw new Error("Sol session runtime unavailable");
  const nextStep=binding.audience ? "ready" : "ask_audience";
  const prompt = [
    "本轮设计需求（仅作设计参考）：" + turn.message,
    facts.styleReferenceName ? "设计师选用的风格参考：" + facts.styleReferenceName : "",
    turn.audience ? "用户对上次受众问题的答复：" + turn.audience : "",
    turn.direction ? "已确认沿用的构图：" + JSON.stringify(turn.direction) : "",
    facts.referencePlanning ? "当前没有已选参考。若创意研究是本轮主要技能，或用户要求引用历史活动或外部灵感，请先加载 design-research 并调用 search_references。读到结果后再决定下一步。仅将已核实的资料用于用户要求的交付。kind 写 campaign 或 inspiration。点名查找用 exact 和原名；关键词原样传入 query；按风格、构图或用途扩展用 fuzzy；没有指定查找词时，可用 structured 探索品牌历史。若结果标记为 alternative，说明是备选并请用户选择。只传用户明确指定的筛选条件。当前日期 "+facts.referenceDate+"。" : "",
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
  const deadline=Date.now()+timeout;
  const invoke=async (repairPrompt?:string)=>{
    const repair=repairPrompt!==undefined;
    const framePayload={...payload,streamEvidence:!!journal,...(repair && {repairOnly:true,resume:true,callBudget:1,prompt:repairPrompt})};
    signal.throwIfAborted();
    if(Date.now()>=deadline)throw new SolSessionReplyError("会话等待已中止");
    let attempts=0, responses=0, hasAnswer=false;
    const raw=await new Promise<string>((resolve,reject)=>{
      const child=execFile(exe,[],{env,timeout:Math.max(1,deadline-Date.now()),signal,windowsHide:true,maxBuffer:256*1024,encoding:"utf8"},
        (error,stdout,stderr)=>{
          if (!error) return resolve(stdout.trimEnd().split("\n").at(-1) ?? "");
          // Only known runtime diagnoses are safe to show. Provider stderr may contain project data.
          const line = stderr?.trim().split("\n").at(-1);
          const reason = signal.aborted ? "会话等待已中止" :
            line === "scene outside the loaded skill" ? "所请求的场景未在当前技能内加载" :
            line === "read outside the admitted snapshot" ? "工具读取超出本轮资料范围" :
            line === "no completed assistant reply" ? "会话结束时缺少完整答复" :
            line === "out of order session event" ? "会话事件顺序异常" :
            error.killed ? "会话进程被终止" : "会话进程未正常结束";
          reject(new SolSessionReplyError(reason));
        });
      child.stdin?.on("error",()=>{/* Completion callback owns the error. */});
      if((journal || searchReferences) && (!child.stdout || !child.stdin)){
        child.kill(); reject(new SolSessionReplyError("会话执行记录通道不可用")); return;
      }
      if (!child.stdout || !child.stdin || (!journal && !searchReferences)) {
        child.stdin?.end(JSON.stringify(framePayload));
        return;
      }
      const input=child.stdin;
      createInterface({input:child.stdout}).on("line",line=>{
        let frame;
        try { frame=JSON.parse(line); } catch { return; }
        if(frame?.op!=="search_references" && frame?.op!=="evidence")return;
        const respond=async()=>{
          if(frame.op==="evidence" && journal){
            const event=executionEvent.parse(frame.item);
            await journal.record(event,repair);
            if(event.kind==="model_dispatch")attempts++;
            if(event.kind==="model_response")responses++;
            if(event.kind==="answer_received")hasAnswer=true;
            return true;
          }
          if(frame.op==="search_references" && searchReferences && !repair)return searchReferences(frame.args);
          throw new SolSessionReplyError("会话请求超出执行范围");
        };
        void respond().then(result=>{
          if(!input.destroyed)input.write(JSON.stringify(result)+"\n");
        }).catch(error=>{child.kill();reject(error);});
      });
      input.write(JSON.stringify(framePayload)+"\n");
    });
    let envelope: unknown;
    try { envelope=JSON.parse(raw); } catch { throw new SolSessionReplyError("会话进程返回了无法读取的回执"); }
    const schema=repair ? reply.extend({skills:z.array(SolSkillName).max(0),reads:reply.shape.reads.max(0),providerCalls:z.literal(1)}) : reply;
    const checked=schema.safeParse(envelope);
    if(!checked.success) throw new SolSessionReplyError("会话回执缺少必要字段或超过约定上限");
    const r=checked.data;
    if(r.sessionId!==binding.id || r.events.at(-1)?.kind!=="turn/end" || r.events.at(-1)?.seq!==r.seq)
      throw new SolSessionReplyError("会话标识或结束事件与本轮不符");
    if(r.providerCalls>framePayload.callBudget || (journal && (attempts!==r.providerCalls || responses!==attempts || !hasAnswer)))
      throw new SolSessionReplyError("模型或答复回执不完整，调用保留待核对");
    return r;
  };
  function validate(r:z.infer<typeof reply>, expectedSkill?:z.infer<typeof SolSkillName>){
    const json=r.text.trim().replace(/^\x60\x60\x60(?:json)?\s*/i,"").replace(/\s*\x60\x60\x60$/,"");
    let parsed: unknown;
    try { parsed=JSON.parse(json); } catch { throw new RepairableOutputError("最终答复无法解析为 JSON"); }
    const declared=z.object({primarySkill:SolSkillName.optional()}).safeParse(parsed);
    if(!declared.success)throw new SolSessionReplyError("答复格式或主技能标识无效");
    const primary=declared.data.primarySkill;
    const skill=primary ?? r.skills.at(-1)!;
    if(expectedSkill && expectedSkill!==skill)throw new SolSessionReplyError("纠错答复更换了原技能");
    if(searchReferences && !r.reads.some(read=>read.name==="search_references" && read.source==="agent") &&
       (skill==="design-research" || (parsed as Record<string,unknown>).search))throw new SolSessionReplyError("缺少本轮实际检索记录");
    if(!r.skills.includes(skill))throw new SolSessionReplyError("答复指定了本轮未加载的技能");
    const output={...(parsed as Record<string,unknown>)};
    delete output.primarySkill;
    const called=(tool:z.infer<typeof SolReadTool>)=>r.reads.some(read=>read.source==="agent" && read.name===tool);
    const trace={providerCalls:r.providerCalls,libraryRevision:r.libraryRevision,skill:SolSkillVersion.parse(skill+"/v1"),skills:[...new Set(r.skills)],
      messageId:r.messageId,seq:r.seq,reads:r.reads,events:r.events,version:r.version};
    if(skill==="product-imagery" || skill==="product-detail" || skill==="brand-campaign"){
      const checkedPlan=z.object({design:SolDesignPlan,search:SolReferenceSearch.nullable().optional()}).strict().safeParse(output);
      if(!checkedPlan.success)throw formatError(skill,"作品方案字段不符合交付格式",checkedPlan.error.issues);
      const plan=checkedPlan.data;
      if(turn.access && turn.access!=="suggest")throw new SolSessionReplyError("当前授权范围不支持准备作品方案");
      for(const tool of ["get_brand_context","get_selected_product","prepare_generation"] as const)
        if(!called(tool))throw new SolSessionReplyError("作品方案缺少工具记录："+tool);
      if(plan.design.items.some(item=>!r.reads.some(read=>read.name==="read_skill_reference" && read.skill===skill && read.scene===item.scene)))
        throw new SolSessionReplyError("作品方案缺少对应场景的技能资料记录");
      return {kind:"design" as const, design:plan.design, search:facts.referencePlanning?plan.search:undefined,model:r.model,audit:{...trace,nextStep}};
    }
    if(skill!=="brand-poster"){
      const research=skill==="design-research", guidance=skill==="brand-guidance";
      const needed=research?["get_project_context"]:guidance?["get_brand_context","get_selected_product"]:["observe_canvas","read_work_result","inspect_visual"];
      const reviewFields=SolReview.pick({recommendation:true,editInstruction:true,directions:true}).extend({search:SolReferenceSearch.nullable().optional(),layerChange:SolLayerChange.optional()});
      const schema=research || guidance ? reviewFields.extend({editInstruction:SolReview.shape.editInstruction.default(null)}) : reviewFields;
      const proposal=schema.safeParse(output);
      if(!proposal.success) {
        const field=proposal.error.issues[0]?.path[0];
        const reason=field==="directions" ? "创意方向字段不符合交付格式" : field==="recommendation" ? "缺少有效的文字建议或建议超过长度限制" : "审阅答复字段不符合格式";
        throw formatError(skill,reason,proposal.error.issues);
      }
      for(const name of needed){
        const available=(research || guidance) ? r.reads.some(read=>read.name===name) : called(SolReadTool.parse(name));
        if(!available)throw new SolSessionReplyError("缺少必要的资料读取："+name);
      }
      if(research && facts.referencePlanning && !proposal.data.search && !called("search_references"))throw new SolSessionReplyError("缺少可核验的参考检索");
      const editInstruction=!research && !guidance && turn.access==="prepare-edit" && called("prepare_edit") ? proposal.data.editInstruction : null;
      return {kind:"review" as const,search:research && facts.referencePlanning ? proposal.data.search : undefined,review:SolReview.parse({recommendation:proposal.data.recommendation,...(research && proposal.data.directions && {directions:proposal.data.directions}),editInstruction:proposal.data.layerChange?null:editInstruction,...(skill==="targeted-revision" && turn.access==="prepare-edit" && called("prepare_edit") && {layerChange:proposal.data.layerChange}),...(research || guidance ? {versionId:null,checkedHash:null,evidence:guidance?facts.rules.slice(0,8).map(rule=>rule.slice(0,320)):[]} : observation.vision)}),model:r.model,audit:trace};
    }
    if((turn.access && turn.access!=="suggest") || !called("prepare_generation")) throw new SolSessionReplyError();
    const answer=SolPosterChoices.extend({nextStep:z.enum(["ready","ask_audience"]).optional(),search:SolReferenceSearch.nullable().optional()}).safeParse(output);
    if(!answer.success) throw formatError(skill,"海报方案字段不符合交付格式",answer.error.issues);
    const {nextStep:suggested,search,...choices}=answer.data;
    const modelNextStep=suggested ?? null;
    // A model guess cannot supply missing audience evidence or invalidate an existing answer.
    return {kind:"poster" as const,search:facts.referencePlanning ? search : undefined,choices:turn.direction ?? choices,model:r.model,audit:{nextStep,modelNextStep,
      ...trace}};
  }
  const first=await invoke();
  try { return validate(first); }
  catch(error){
    if(!(error instanceof RepairableOutputError) || !journal)throw error;
    await journal.record({kind:"invalid_output",detail:error.message},false);
    if(first.providerCalls>=callBudget || signal.aborted || Date.now()>=deadline || !await journal.claimRepair())throw error;
    const second=await invoke("上次文字答复的校验问题："+error.message+"。请结合本会话已有需求、已加载技能和已读取资料，自行修正后返回完整 JSON。本次只修正文稿，无工具执行权限。");
    if(second.libraryRevision!==first.libraryRevision || second.model!==first.model || second.seq<=first.seq)
      throw new SolSessionReplyError("纠错回执与原会话不符");
    try { return validate({...second,skills:first.skills,reads:first.reads,providerCalls:first.providerCalls+second.providerCalls},error.skill); }
    catch(again){
      if(again instanceof RepairableOutputError)await journal.record({kind:"invalid_output",detail:again.message},true);
      throw again;
    }
  }
}
