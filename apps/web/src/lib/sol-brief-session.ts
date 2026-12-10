import { createInterface } from "node:readline";
import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, lstat, readdir } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { executionEvent, SOL_CONTEXT_RESUME_MESSAGE, SOL_CONTEXT_WINDOW_MESSAGE, SOL_MODEL_OUTPUT_LIMIT_MESSAGE, type ExecutionEvent, type ExecutionJournal } from "./sol-execution-evidence";
import { PilotMediaPostNotSent, type PilotModel } from "./sol-pilot-binding";
import { z } from "zod";
import { SolDetailLayoutMode,SolLayerChange,SolSkillName, SolSkillVersion, SolDesignPlan, SolPosterChoices, SolReferenceSearch, SolReadTool, SolReview, type SolEditRegionSummary, type SolPosterModelInput, type SolPosterInput, type SolHistoricalSkill } from "@brandai/contracts";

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
  skills:z.array(SolSkillName).max(12),
  reads:z.array(z.object({name:SolReadTool,
    source:z.enum(["snapshot","agent"]),skill:SolSkillName.optional(),scene:z.string().max(48).optional()})).max(24),
  events:z.array(z.object({seq:z.number().int(),kind:z.string()})).max(192), text:z.string().max(8192),
  model:z.string().min(1), version:z.literal("0.2.1-rc.2"),
});

export type SolObservation = {
  canvas:{shapeId:string;assetSha256:string;name:string;revision:number;detailLayout?:ReturnType<typeof import("../components/owned-canvas/sol-design-placement").observeDetailLayout>;layer?:ReturnType<typeof import("./sol-canvas-layer").selectedLayerFacts>};
  work:{
    requestId:string;briefId:string;kind:"initial"|"revision";draftNumber:number|null;requestedRatio:string|null;
    status:string;archive:string[];archiveState:string;versions:string[];
    files:{versionId:string;sha256:string|null;width:number|null;height:number|null}[];
  }[];
  vision:Pick<z.infer<typeof SolReview>, "versionId" | "checkedHash" | "evidence" | "comparison"> & {
    editRegion?:z.infer<typeof SolEditRegionSummary>;
  };
};
export type SolTextSkill = SolHistoricalSkill & {scope:"directions"|"review"};
export class SolSessionReplyError extends Error {}

const unavailableSessionLog=()=>new SolSessionReplyError("原对话记录暂不可用。已保存的方案和作品仍可查看，也可以开始新需求");

export function solSessionHome(sessionId:string) {
  const home=process.env.SOL_DSH_HOME;
  if(!home || !isAbsolute(home) || !SessionBinding.shape.id.safeParse(sessionId).success)throw unavailableSessionLog();
  return resolve(home);
}

export async function findSolSessionLog(sessionId:string) {
  const home=solSessionHome(sessionId);
  const sessionHome=join(home,sessionId);
  const sessions=join(sessionHome,"sessions");
  try {
    if(!(await lstat(sessionHome)).isDirectory() || !(await lstat(sessions)).isDirectory())throw unavailableSessionLog();
    let log:{home:string;project:string;filename:string;path:string}|undefined;
    // The pinned DSH backend looks up this session under its project directories
    // and selects the highest canonical JSONL generation there.
    for(const project of await readdir(sessions,{withFileTypes:true})){
      if(!project.isDirectory())continue;
      const directory=join(sessions,project.name,sessionId);
      const entry=await lstat(directory).catch(error=>{
        if(error.code==="ENOENT")return undefined;
        throw error;
      });
      if(!entry?.isDirectory())continue;
      let latest:{name:string;version:number}|undefined;
      for(const name of await readdir(directory)){
        const generation=/^session(?:\.v([1-9]\d*))?\.jsonl(\.zstd)?$/.exec(name);
        if(!generation)continue;
        const version=Number(generation[1]??0);
        if(!Number.isSafeInteger(version))continue;
        if(generation[2])throw unavailableSessionLog(); // Sol configures uncompressed logs.
        if(!latest || version>latest.version)latest={name,version};
      }
      if(!latest)continue;
      if(log || latest.version>4)throw unavailableSessionLog(); // DSH 0.2.1-rc.2 format version.
      log={home,project:project.name,filename:latest.name,path:join(directory,latest.name)};
    }
    return log;
  } catch(error) {
    if((error as NodeJS.ErrnoException).code==="ENOENT")return undefined;
    throw unavailableSessionLog();
  }
}

export async function requireSolSessionLog(binding:SessionBinding) {
  if(!binding.resume)return;
  try {
    const log=await findSolSessionLog(binding.id);
    const metadata=log && await lstat(log.path);
    if(!log || !metadata?.isFile() || !metadata.size)throw unavailableSessionLog();
    await access(log.path,constants.R_OK);
  } catch {
    throw unavailableSessionLog();
  }
}

type CreativeField = {answer:Record<string,unknown>; field:string; limit:number; value:string; replace:(value:string)=>void};
type CreativeCorrection = {field:string; method:"shortened"|"model"};
function creativeField(source:unknown,issues:z.ZodIssue[]):CreativeField|undefined {
  const issue=issues[0];
  if(!source || typeof source!=="object" || issues.length!==1 || issue?.code!=="too_big" ||
    issue.type!=="string" || typeof issue.maximum!=="number")return;
  const answer=structuredClone(source) as Record<string,unknown>;
  const [root,items,index,key]=issue.path;
  const creativeItem=(root==="directions" && (key==="idea" || key==="title")) ||
    (root==="design" && key==="direction");
  const parent=issue.path.length===1 && root==="recommendation" ? answer :
    issue.path.length===4 && creativeItem && (root==="directions" || root==="design") && items==="items" && typeof index==="number"
      ? (answer[root] as {items:Record<string,unknown>[]}).items[index] : undefined;
  const property=parent===answer ? "recommendation" : key;
  if(!parent || typeof property!=="string" || typeof parent[property]!=="string")return;
  return {answer,field:issue.path.join("."),limit:issue.maximum,value:parent[property],replace:value=>{parent[property]=value;}};
}
class RepairableOutputError extends SolSessionReplyError {
  constructor(message:string, readonly skill?:z.infer<typeof SolSkillName>, readonly length?:CreativeField){super(message);}
}
function formatError(skill:z.infer<typeof SolSkillName>, label:string, issues:z.ZodIssue[], source?:unknown) {
  // Only schema-owned field names and error codes enter the journal or correction prompt.
  const issue=issues[0];
  if(!issue)return new RepairableOutputError(label,skill);
  const path=issue.path.filter(key=>typeof key==="number" || /^[A-Za-z][A-Za-z0-9_]{0,40}$/.test(String(key))).join(".");
  return new RepairableOutputError(label+" ("+(path||"root")+", "+issue.code+")",skill,creativeField(source,issues));
}
function readReplyJson(text:string):unknown {
  return JSON.parse(text.trim().replace(/^\x60\x60\x60(?:json)?\s*/i,"").replace(/\s*\x60\x60\x60$/,""));
}
function shortened(field:CreativeField) {
  const room=field.value.trim().slice(0,field.limit-1).replace(/[\uD800-\uDBFF]$/u,"");
  const sentenceEnd=Math.max(...["。","！","？","\n",". ","! ","? "].map(mark=>room.lastIndexOf(mark)));
  return (sentenceEnd>=room.length/2 ? room.slice(0,sentenceEnd+1) : room).trimEnd()+"…";
}

function usableDrafts(value:unknown) {
  const submitted=z.object({items:z.array(z.unknown()).min(1).max(3)}).safeParse(value);
  if(!submitted.success)return;
  const items=submitted.data.items.flatMap(raw=>{
    const checked=SolDesignPlan.safeParse({items:[raw]});
    const draft=checked.success ? checked.data.items[0] : undefined;
    return draft ? [{title:draft.title+" · "+draft.ratio,idea:draft.direction}] : [];
  });
  if(items.length)return {items};
}

export async function planSessionBrief(facts:SolPosterModelInput, turn:NonNullable<SolPosterInput["conversation"]>,
  binding:SessionBinding, timeout:number, observation:SolObservation, callBudget:number, signal:AbortSignal, pilot?:PilotModel, searchReferences?:(args:unknown)=>Promise<unknown>, journal?:ExecutionJournal, reviewingReturnedWork=false,
  liveTools?:{readReference?:(args:unknown)=>Promise<unknown>;searchMemory?:(args:unknown)=>Promise<unknown>;previousTextSkill?:SolTextSkill}) {
  const exe=process.env.SOL_DSH_EXECUTABLE;
  if (!exe) throw new Error("Sol session runtime unavailable");
  const prompt = [
    "本轮设计需求（仅作设计参考）：" + turn.message,
    turn.compareEditFor ? `本轮授权对照改稿与它实际使用的原稿。inspect_visual 含同一次检查的变更、保留项和不确定项。根据这些观察在 ${SolReview.shape.recommendation.maxLength} 字以内给出建议，人工签认由设计师完成。` : "",
    turn.detailSelection ? "使用 targeted-revision 并读取 observe_canvas。detailLayout 提供所选模块各对象相对画框的位置、尺寸和可安全执行的 modes。结合本轮需求在可用方式中自主选择，返回 {recommendation:选择理由,detailLayoutMode:所选方式}；资料不足时返回 {question:需要确认的问题}。仅建议，不调用 prepare_edit。":turn.nativeCanvasOnly ? "用户仅授权原生画布操作。读取所选对象的实际参数，提出可确认的 layerChange；无法用现有图层完成时说明原因。可以使用已批准的布局经验。完成后由画布数据验证。" : "",
    (turn.locateEditRegion || observation.vision.editRegion) ? "inspect_visual 的 editRegion 给出当前原稿的选区状态。只有状态为 located 时，才说明选区已准备。需要核对时，请指出缺少的区域或边界信息；可留下手工标注后使用的简短改图指令。" : "",
    facts.styleReferenceName ? "设计师选用的风格参考：" + facts.styleReferenceName : "",
    turn.audience ? "用户对上次受众问题的答复：" + turn.audience : "",
    turn.direction ? "已确认沿用的构图：" + JSON.stringify(turn.direction) : "",
    facts.ruleStrengths?.length ? "品牌快照 rules 逐项对应的强度为 "+JSON.stringify(facts.ruleStrengths)+"。STRONG 是硬性要求，FORBIDDEN 是禁止项，WEAK 是可权衡的品牌偏好。明确用户要求须在硬性边界内满足；其他创意由你决定。" : "",
    facts.referencePlanning ? "可研究授权历史活动或 Omni 案例。使用外部参考时加载 design-research。search_references 中 kind 可选 campaign 或 inspiration。点名时用 exact 并保留原名；关键词原样传入 query。可按视觉意图探索，也可用 structured 浏览品牌历史。read_reference 能按 ref 或 selected 读取资料，按 compareWith 对照案例。引用资料明示的内容，有逐图观察时标出对应图片。由你构思的技法和迁移方案标为本次设计建议。alternative 是备选，需用户选择。当前日期 "+facts.referenceDate+"。" : "",
    liveTools?.searchMemory ? "需要沿用设计经验时，search_design_memory 可查当前有权使用的已确认经验。引用时说明作用范围与版本。个人偏好可调整，品牌硬规则必须遵守。" : "",
    facts.referenceStyle?.length ? "参考资料列出的标签，按标签原义引用："+JSON.stringify(facts.referenceStyle) : "",
    binding.designNotes ? "同一商品的累计要求："+binding.designNotes : "",
    "按目标选择和组合技能。已提供的品牌、商品和项目快照可以直接使用，专业场景资料按需读取。用 primarySkill 标出实际加载的主技能。独立工具可以并行。",
    "多张图会按逐稿方案独立生成。每项 direction 写清本稿构图、适用的用户要求和实际采用的项目经验，不引用其他稿的布置。title 是交付清单上的名称。工作区名、文件名和参考标题均为资料标识；画面新增文字以已确认文案为准。",
    liveTools?.previousTextSkill && "可沿用本会话有回执的技能 "+liveTools.previousTextSkill.name+"，仅梳理上一轮建议或修订已有文字方向。新方案、图像观察、引用资料或准备执行时请加载并使用本轮技能。",
    "只要创意时可用 recommendation 和 directions.items（各含 title、idea）直接交付文字，可自由描述构图、视觉叙事和商业表达。每个 idea 建议用 150 至 300 字交代重点，最多 800 个字符，出处可简写。仅当缺失资料妨碍目标时，返回 {question: 一个明确的问题}。已有信息不用再问。只改某个文字方向时保留同组其余项。",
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
  const dispatchWindow=pilot?.dispatchWindow;
  if(dispatchWindow){
    if(!journal)throw new PilotMediaPostNotSent();
    if(dispatchWindow.expiresAt !== undefined) env.SOL_PILOT_MEDIA_EXPIRES_AT=String(dispatchWindow.expiresAt);
  }
  const deadline=Date.now()+timeout;
  const invoke=async (repairPrompt?:string)=>{
    const repair=repairPrompt!==undefined;
    const framePayload={...payload,streamEvidence:!!journal,...(repair && {repairOnly:true,resume:true,callBudget:1,prompt:repairPrompt})};
    signal.throwIfAborted();
    if(Date.now()>=deadline)throw new SolSessionReplyError("会话等待已中止");
    dispatchWindow?.verifyBeforeDispatch();
    let attempts=0, responses=0, hasAnswer=false;
    const raw=await new Promise<string>((resolve,reject)=>{
      const child=execFile(exe,[],{env,timeout:Math.max(1,deadline-Date.now()),signal,windowsHide:true,maxBuffer:256*1024,encoding:"utf8"},
        (error,stdout,stderr)=>{
          if(dispatchWindow && stderr?.split(/\r?\n/u).includes("SOL_PILOT_MEDIA_POST_NOT_SENT")){
            return reject(new PilotMediaPostNotSent());
          }
          if (!error) return resolve(stdout.trimEnd().split("\n").at(-1) ?? "");
          // Only known runtime diagnoses are safe to show. Provider stderr may contain project data.
          const line = stderr?.trim().split("\n").at(-1);
          const reasons:Record<string,readonly [Extract<ExecutionEvent,{kind:"runtime_exit"}>["reason"], string]> = {
            "scene outside the loaded skill":["tool_scope","所请求的场景未在当前技能内加载"],
            "read outside the admitted snapshot":["tool_scope","工具读取超出本轮资料范围"],
            "model context window exceeded":["context",binding.resume ? SOL_CONTEXT_RESUME_MESSAGE : SOL_CONTEXT_WINDOW_MESSAGE],
            "model output limit reached":["output_limit",SOL_MODEL_OUTPUT_LIMIT_MESSAGE],
            "model response transport failed":["transport","模型响应传输中断，本轮没有完整答复"],
            "model response protocol failed":["protocol","模型返回流出错，本轮没有完整答复"],
            "model turn budget exhausted":["budget","本轮达到推理次数上限，尚未完成答复"],
            "no completed assistant reply":["incomplete","会话结束时缺少完整答复"],
            "out of order session event":["sequence","会话事件顺序异常"],
          };
          const [reason,message] = signal.aborted ? ["cancelled","会话等待已中止"] as const
            : (line && Object.hasOwn(reasons,line) ? reasons[line] : undefined)
              ?? (error.code==="ERR_CHILD_PROCESS_STDIO_MAXBUFFER" ? ["io_limit","会话进程回执超过容量限制"] as const
                : error.killed && Date.now()>=deadline ? ["timeout","本轮超过会话执行时限"] as const
                : error.killed ? ["killed","会话进程被终止"] as const : ["process","会话进程未正常结束"] as const);
          const exitCode=typeof error.code==="number" && error.code>=0 && error.code<=255 ? error.code : null;
          const terminalSignal=error.signal==="SIGTERM" || error.signal==="SIGKILL" || error.signal==="SIGABRT" ||
            error.signal==="SIGSEGV" ? error.signal : null;
          const failure=new SolSessionReplyError(message);
          if(!journal)return reject(failure);
          void journal.record({kind:"runtime_exit",reason,exitCode,signal:terminalSignal},repair)
            .then(()=>reject(failure),()=>reject(failure));
        });
      child.stdin?.on("error",()=>{/* Completion callback owns the error. */});
      if((journal || searchReferences || liveTools) && (!child.stdout || !child.stdin)){
        child.kill(); reject(new SolSessionReplyError("会话执行记录通道不可用")); return;
      }
      if (!child.stdout || !child.stdin || (!journal && !searchReferences && !liveTools)) {
        child.stdin?.end(JSON.stringify(framePayload));
        return;
      }
      const input=child.stdin;
      createInterface({input:child.stdout}).on("line",line=>{
        let frame;
        try { frame=JSON.parse(line); } catch { return; }
        if(!["search_references","search_design_memory","read_reference","evidence"].includes(frame?.op))return;
        const respond=async()=>{
          if(frame.op==="evidence" && journal){
            const event=executionEvent.parse(frame.item);
            if(event.kind==="model_dispatch")dispatchWindow?.verifyBeforeDispatch();
            await journal.record(event,repair);
            if(event.kind==="model_dispatch"){
              attempts++;
              dispatchWindow?.verifyBeforeDispatch();
            }
            if(event.kind==="model_response")responses++;
            if(event.kind==="answer_received")hasAnswer=true;
            return true;
          }
          if(frame.op==="search_references" && searchReferences && !repair)return searchReferences(frame.args);
          if(frame.op==="read_reference" && liveTools?.readReference && !repair)return liveTools.readReference(frame.args);
          if(frame.op==="search_design_memory" && liveTools?.searchMemory && !repair)return liveTools.searchMemory(frame.args);
          throw new SolSessionReplyError("会话请求超出执行范围");
        };
        void respond().then(result=>{
          const line=JSON.stringify(result)+"\n";
          if(Buffer.byteLength(line)>95*1024)throw new SolSessionReplyError("工具单页结果过大。");
          if(!input.destroyed)input.write(line);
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
  function validate(r:z.infer<typeof reply>, expectedSkill?:z.infer<typeof SolSkillName>,correction?:CreativeCorrection,allowPartialDesign=false){
    const previous=liveTools?.previousTextSkill;
    // History supports a text continuation. Only this turn can attest an action or observation.
    const inherited=!r.skills.length && previous?.libraryRevision===r.libraryRevision && binding.resume &&
      !reviewingReturnedWork && !turn.inspectImage && !turn.compareEditFor && !turn.reference &&
      (!turn.access || turn.access==="suggest" || turn.access==="review")
      ? previous : undefined;
    if(!r.skills.length && !inherited)throw new SolSessionReplyError("答复缺少可验证的技能");
    let parsed: unknown;
    try { parsed=readReplyJson(r.text); } catch { throw new RepairableOutputError("最终答复无法解析为 JSON"); }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new RepairableOutputError("最终答复应为一个 JSON 对象，请把已有内容放入所选技能规定的字段", inherited?.name ?? r.skills.at(-1));
    }
    const declared=z.object({primarySkill:SolSkillName.optional()}).safeParse(parsed);
    if(!declared.success)throw new SolSessionReplyError("答复格式或主技能标识无效");
    const primary=declared.data.primarySkill;
    const output={...(parsed as Record<string,unknown>)};
    delete output.primarySkill;
    const skills=inherited ? [inherited.name] : r.skills;
    const skill=primary ?? skills.at(-1)!;
    if(turn.nativeCanvasOnly && skill!=="targeted-revision")throw new SolSessionReplyError("本轮仅允许准备所选对象的原生画布操作。");
    if(expectedSkill && expectedSkill!==skill)throw new SolSessionReplyError("纠错答复更换了原技能");
    if(!skills.includes(skill))throw new SolSessionReplyError("答复指定了本轮未加载的技能");
    const called=(tool:z.infer<typeof SolReadTool>)=>r.reads.some(read=>read.source==="agent" && read.name===tool);
    const trace={providerCalls:r.providerCalls,libraryRevision:r.libraryRevision,skill:SolSkillVersion.parse(skill+"/v1"),skills:[...new Set(r.skills)],
      ...(inherited && {historicalSkill:{briefId:inherited.briefId,name:inherited.name,libraryRevision:inherited.libraryRevision}}),
      ...(correction && {creativeCorrection:correction}),
      messageId:r.messageId,seq:r.seq,reads:r.reads,events:r.events,version:r.version};
    if(reviewingReturnedWork && !called("read_work_result"))throw new SolSessionReplyError("缺少本次归档任务的实际读取记录");
    const prose=(recommendation:string)=>({recommendation,editInstruction:null,versionId:null,checkedHash:null,evidence:[]});
    if(inherited){
      const historicalAdvice=SolReview.pick({recommendation:true}).extend({editInstruction:z.null().optional()});
      const scoped=inherited.scope==="directions" ? historicalAdvice.extend({directions:SolReview.shape.directions.unwrap()}) : historicalAdvice;
      const advice=scoped.strict().safeParse(output);
      if(!advice.success)throw formatError(skill,"历史技能只支持承接已保存的文字内容",advice.error.issues,parsed);
      const directions="directions" in advice.data ? advice.data.directions : undefined;
      return {kind:"review" as const,review:SolReview.parse({...prose(advice.data.recommendation),directions}),
        search:undefined,model:r.model,audit:trace};
    }
    if("question" in output){
      const clarification=SolReview.pick({question:true}).required().strict().safeParse(output);
      if(!clarification.success)throw formatError(skill,"待确认问题格式无效",clarification.error.issues);
      const {question}=clarification.data;
      return {kind:"review" as const,review:SolReview.parse({...prose(question),question}),search:undefined,model:r.model,audit:trace};
    }
    if (turn.detailSelection) {
      const observed = observation.canvas.detailLayout;
      const choice = z.object({recommendation:SolReview.shape.recommendation,detailLayoutMode:SolDetailLayoutMode}).strict().safeParse(output);
      if (!called("observe_canvas") || called("prepare_edit") || called("prepare_generation") || !observed || !choice.success || !observed.modes.includes(choice.data.detailLayoutMode))
        throw new SolSessionReplyError("请先读取选定模块的画布参数，再从可执行的排版方式中选择，或向设计师提问。");
      return {kind:"review" as const,review:SolReview.parse({...prose(choice.data.recommendation),
        detailLayoutProposal:{...turn.detailSelection,mode:choice.data.detailLayoutMode}}),model:r.model,audit:trace};
    }
    if (turn.compareEditFor && (!called("inspect_visual") || !observation.vision.comparison ||
        observation.vision.comparison.outputSha256 !== observation.canvas.assetSha256))
      throw new SolSessionReplyError("尚未读取本次两版作品的视觉对照");
    if(searchReferences && !called("search_references") && !called("read_reference") && (skill==="design-research" || output.search))
      throw new SolSessionReplyError("缺少本轮实际检索记录");
    const production=skill==="product-imagery" || skill==="product-detail" || skill==="brand-campaign";
    const searchField=SolReferenceSearch.nullable().optional();
    // Extra narrative is advisory. Never project a model's claimed approval, sources or canvas version.
    const textSuggestion=SolReview.pick({recommendation:true,directions:true}).extend({
      search:searchField, editInstruction:z.null().optional(), layerChange:z.null().optional(),
      design:z.null().optional(), action:z.null().optional(),
    }).strip();
    if((production || skill==="brand-poster") && "recommendation" in output && output.design==null){
      const suggestion=textSuggestion.safeParse(output);
      if(!suggestion.success)throw formatError(skill,"文字设计方向字段不符合交付格式",suggestion.error.issues,parsed);
      const {recommendation,directions,search}=suggestion.data;
      return {kind:"review" as const,review:SolReview.parse({...prose(recommendation),directions}),search:facts.referencePlanning?search:undefined,model:r.model,audit:trace};
    }
    const nextStep=(suggested:"ask_audience"|"ready"|undefined)=>suggested==="ask_audience" && !binding.audience ? "ask_audience" as const : "ready" as const;
    if(production || (skill==="brand-poster" && "design" in output)){
      if(turn.access && turn.access!=="suggest")throw new SolSessionReplyError("当前授权范围不支持准备作品方案");
      // Accept a creative explanation, while keeping a separate strict approval payload.
      const checkedPlan=z.object({design:SolDesignPlan,nextStep:z.enum(["ready","ask_audience"]).optional(),search:searchField,
        recommendation:z.string().optional()}).strict().safeParse(output);
      if(!checkedPlan.success){
        const itemIssues=checkedPlan.error.issues.every(issue=>issue.path[0]==="design" && issue.path[1]==="items" &&
          typeof issue.path[2]==="number" && issue.code!=="unrecognized_keys");
        const directions=allowPartialDesign && itemIssues ? usableDrafts(output.design) : undefined;
        if(directions){
          const question="已保留可读的构图。出图前还需核对方案的执行信息，是否继续补齐？";
          return {kind:"review" as const,search:undefined,model:r.model,audit:trace,
            review:SolReview.parse({...prose(question),question,directions})};
        }
        throw formatError(skill,"作品方案字段不符合交付格式",checkedPlan.error.issues,parsed);
      }
      const plan=checkedPlan.data;
      return {kind:"design" as const, design:plan.design, search:facts.referencePlanning?plan.search:undefined,model:r.model,audit:{...trace,nextStep:nextStep(plan.nextStep)}};
    }
    if(skill!=="brand-poster"){
      const research=skill==="design-research", guidance=skill==="brand-guidance";
      const reviewFields=SolReview.pick({recommendation:true,editInstruction:true,directions:true,maskEdge:true}).extend({search:searchField,layerChange:SolLayerChange.optional()});
      const schema=research || guidance ? textSuggestion : reviewFields;
      const proposal=schema.safeParse(output);
      if(!proposal.success) {
        const field=proposal.error.issues[0]?.path[0];
        const reason=field==="directions" ? "创意方向字段不符合交付格式" : field==="recommendation" ? "缺少有效的文字建议或建议超过长度限制" : "审阅答复字段不符合格式";
        throw formatError(skill,reason,proposal.error.issues,parsed);
      }
      if (turn.nativeCanvasOnly && proposal.data.editInstruction)
        throw new SolSessionReplyError("请改用原生画布操作，或说明当前对象无法执行的原因。");
      // The paired inspection already proved which selected canvas output was read above.
      // Other canvas advice still needs the selected object, and pixel advice needs a visual read.
      const layerOnly=skill==="targeted-revision" && !!proposal.data.layerChange;
      const layerChange = proposal.data.layerChange;
      const changes = layerChange?.kind === "batch" ? layerChange.changes : layerChange ? [layerChange] : [];
      for (const change of changes) {
        if (change.kind === "frame-layout" && !observation.canvas.layer?.frameLayout)
          throw new SolSessionReplyError("这张图片没有可用于定位的独立画框，请重新观察排版对象。");
        if (change.kind === "rotation" && !observation.canvas.layer)
          throw new SolSessionReplyError("未读到所选图层的当前角度，请重新核对图层。");
        if (change.kind === "module-title-text" && !turn.message.includes(change.value))
          throw new SolSessionReplyError("请使用用户在本轮给出的标题原文。");
        if ((change.kind.startsWith("module-title-") || change.kind==="module-stack" || change.kind==="module-group") && !observation.canvas.layer?.moduleTitle)
          throw new SolSessionReplyError("选中的图片没有可编辑的配套模块标题，请核对观察结果。");
        if ((layerChange?.kind === "batch" || change.kind === "crop" || change.kind === "layer-duplicate" || change.kind === "layer-lock") && !observation.canvas.layer)
          throw new SolSessionReplyError("请先核对当前画布中的独立可编辑图层。");
      }
      const needed=research?["get_project_context"]:guidance?["get_brand_context","get_selected_product"]:
        turn.compareEditFor ? [] : ["observe_canvas",...(layerOnly || turn.nativeCanvasOnly?[]:["inspect_visual"])];
      for(const name of needed){
        const available=(research || guidance) ? r.reads.some(read=>read.name===name) : called(SolReadTool.parse(name));
        if(!available)throw new SolSessionReplyError("缺少必要的资料读取："+name);
      }
      if(research && facts.referencePlanning && !proposal.data.search && !called("search_references") && !called("read_reference"))throw new SolSessionReplyError("缺少可核验的参考检索");
      const {editRegion,...visualEvidence}=observation.vision;
      const editInstruction=!research && !guidance && turn.access==="prepare-edit" && called("prepare_edit") ? proposal.data.editInstruction : null;
      const softEdge=skill==="targeted-revision" && editInstruction && !proposal.data.layerChange && "maskEdge" in proposal.data && proposal.data.maskEdge==="soft";
      return {kind:"review" as const,search:research && facts.referencePlanning ? proposal.data.search : undefined,review:SolReview.parse({recommendation:proposal.data.recommendation,...(softEdge && {maskEdge:"soft"}),...((research || guidance) && proposal.data.directions && {directions:proposal.data.directions}),editInstruction:proposal.data.layerChange?null:editInstruction,...(skill==="targeted-revision" && turn.access==="prepare-edit" && called("prepare_edit") && {layerChange:proposal.data.layerChange}),...(research || guidance || layerOnly ? {versionId:null,checkedHash:null,evidence:guidance?facts.rules.slice(0,8).map(rule=>rule.slice(0,320)):[]} : visualEvidence)}),model:r.model,audit:trace};
    }
    if(turn.access && turn.access!=="suggest")throw new SolSessionReplyError("当前权限只允许文字审阅或改稿建议");
    const answer=SolPosterChoices.extend({nextStep:z.enum(["ready","ask_audience"]).optional(),search:SolReferenceSearch.nullable().optional()}).safeParse(output);
    if(!answer.success) throw formatError(skill,"海报方案字段不符合交付格式",answer.error.issues);
    const {nextStep:suggested,search,...choices}=answer.data;
    const modelNextStep=suggested ?? null;
    return {kind:"poster" as const,search:facts.referencePlanning ? search : undefined,choices:turn.direction ?? choices,model:r.model,audit:{nextStep:nextStep(suggested),modelNextStep,
      ...trace}};
  }
  const first=await invoke();
  try { return validate(first); }
  catch(error){
    if(!(error instanceof RepairableOutputError))throw error;
    await journal?.record({kind:"invalid_output",detail:error.message},false);
    const field=error.length;
    const applyLengthFix=(field:CreativeField,receipt:z.infer<typeof reply>,value:string,method:CreativeCorrection["method"])=>{
      field.replace(value);
      return validate({...receipt,text:JSON.stringify(field.answer)},error.skill,{field:field.field,method},true);
    };
    signal.throwIfAborted();
    if(!journal || first.providerCalls>=callBudget || Date.now()>=deadline || !await journal.claimRepair()){
      if(field)return applyLengthFix(field,first,shortened(field),"shortened");
      return validate(first,error.skill,undefined,true);
    }
    const prompt=field ? "上次答复只有 "+field.field+" 超限。保留设计含义，将该字段压缩到 "+field.limit+
      " 字符以内，只返回 JSON 对象 {\"value\":\"缩短后的文字\"}。保留已列的逐图用法、商品保留项和品牌约束。其余内容由系统原样保留。勿调用工具。" :
      "上次文字答复的校验问题："+error.message+"。请结合本会话已有需求、已加载技能和已读取资料，自行修正后返回完整 JSON。本次只修正文稿，无工具执行权限。";
    const second=await invoke(prompt);
    if(second.libraryRevision!==first.libraryRevision || second.model!==first.model || second.seq<=first.seq)
      throw new SolSessionReplyError("纠错回执与原会话不符");
    const receipt={...second,skills:first.skills,reads:first.reads,providerCalls:first.providerCalls+second.providerCalls};
    if(field){
      let corrected:unknown;
      try { corrected=readReplyJson(second.text); } catch { /* The stored original still has the other complete directions. */ }
      const text=z.object({value:z.string().trim().min(1).max(field.limit)}).strict().safeParse(corrected);
      if(!text.success)await journal.record({kind:"invalid_output",detail:"单字段纠错回执无有效文字：" + field.field},true);
      return applyLengthFix(field,receipt,text.success ? text.data.value : shortened(field),text.success?"model":"shortened");
    }
    try { return validate(receipt,error.skill); }
    catch(again){
      if(again instanceof RepairableOutputError){
        await journal.record({kind:"invalid_output",detail:again.message},true);
        signal.throwIfAborted();
        try {
          return again.length ? applyLengthFix(again.length,receipt,shortened(again.length),"shortened")
            : validate(receipt,error.skill,undefined,true);
        } catch(partialError) {
          if(!(partialError instanceof RepairableOutputError))throw partialError;
          // The second turn was fully recorded. Preserve the usable content of the first answer if correction lost it.
          return validate({...receipt,text:first.text},error.skill,undefined,true);
        }
      }
      throw again;
    }
  }
}
