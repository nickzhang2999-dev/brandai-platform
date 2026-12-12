import {createHash} from "node:crypto";
import {isDeepStrictEqual} from "node:util";
import {solTextReservations} from "./sol-text-receipt";
import {archivedBrandRuleCount,checkArchivedBrief,traceGenerationInput,promptSha256} from "./sol-generation-input";
import {savedExecutionEvent,SOL_CONTEXT_WINDOW_CAUSE,SOL_MODEL_OUTPUT_LIMIT_MESSAGE} from "./sol-execution-evidence";
import {prisma} from "@brandai/db";
import {SolCanvasPreview,SolCanvasTaskId,SolCanvasTaskView,SolStoredCanvasTaskRequest,SolReadTool,SolSkillName,SolVisualExecutionReceipt} from "@brandai/contracts";
import {z} from "zod";
import {requireAdmin} from "./admin";
import {SOL_TASK_KIND,resultIds} from "./sol-agent-work";
import {ApiException} from "./api-exception";
import {confirmedComparison,requireComparisonHistory} from "./sol-comparison-receipt";
import {newSolVisualExecution} from "./sol-visual-receipt";

const pass=z.object({reviewBudget:z.enum(["saved_layer","returned_archive","selected_archive"]).optional(),skills:z.array(SolSkillName),tools:z.array(SolReadTool),calls:z.number().int().nonnegative(),model:z.string().max(160)});
// Display can retain older, individually verifiable entries alongside an unknown event.
// Settlement always uses strict parsing of the original row, never this partial view.
const traceEvidence=z.unknown().transform(value=>{
  const rows=Array.isArray(value) ? value : [];
  const entries=rows.flatMap(item=>{
    const parsed=savedExecutionEvent.safeParse(item);
    return parsed.success ? [parsed.data] : [];
  });
  return {entries,incomplete:value!==undefined && (!Array.isArray(value) || entries.length!==rows.length)};
});
const meta=z.object({userId:z.string(),session:z.object({id:z.string()}).optional(),sessionStopped:z.boolean().optional(),
  withdrawnAt:z.string().optional(),modelSteps:z.number().int().nonnegative().optional(),tracePasses:z.array(pass).optional(),
  executionEvidence:traceEvidence,
  visualAttempt:z.enum(["requested","confirmed"]).optional(),visualExecution:SolVisualExecutionReceipt.optional(),
  automaticVisualExecution:SolVisualExecutionReceipt.optional()});
const audit=z.object({skills:z.array(SolSkillName).optional(),reads:z.array(z.object({name:SolReadTool,source:z.string()})).optional()});
const linkedEdit=z.object({input:z.object({conversation:z.object({compareEditFor:z.string()})})});
const checkedTurn=z.object({
  userId:z.string(),assetId:z.string(),pilotBindingId:z.string(),confirmedComparison,
  input:z.object({target:z.object({assetSha256:z.string()}),conversation:z.object({
    compareEditFor:z.string().regex(/^spb_[0-9a-f]{64}$/),inspectImage:z.literal(true),access:z.literal("review"),
  })}),
});
async function visualEvidence(raw:unknown,owner:z.infer<typeof meta>,workspaceId:string,projectId:string,legacyHash?:string|null){
  if(owner.withdrawnAt || owner.sessionStopped)return false;
  if(!linkedEdit.safeParse(raw).success)return !!legacyHash;
  if(owner.visualAttempt!=="confirmed")return false;
  const saved=checkedTurn.safeParse(raw);
  if(!saved.success || saved.data.input.target.assetSha256!==saved.data.confirmedComparison.comparison.outputSha256)return false;
  try {
    await prisma.$transaction(tx=>requireComparisonHistory(tx,workspaceId,projectId,owner.userId,undefined,saved.data));
    return true;
  } catch(error) {
    if(error instanceof ApiException && [403,404,409,422].includes(error.status))return false;
    throw error;
  }
}
function cause(error:string|null){
  if(!error)return null;
  if(error.startsWith(SOL_CONTEXT_WINDOW_CAUSE))return "模型上下文超限";
  if(error.startsWith(SOL_MODEL_OUTPUT_LIMIT_MESSAGE))return "模型输出超限";
  if(/取消|撤回|终止/.test(error))return "已停止或撤回";
  if(/超时|过期/.test(error))return "超过任务时限";
  if(/权限|授权|许可/.test(error))return "权限或授权不满足";
  if(/会话回执|会话标识或结束事件|模型或答复回执不完整|答复缺少可验证的技能/.test(error))return "会话回执校验未通过";
  if(/答复格式|答复.*无法解析|字段不符合|缺少有效的文字建议/.test(error))return "文字答复校验未通过";
  if(/限额|预算|配额|上限/.test(error))return "达到执行限制";
  if(/更新|变化|版本/.test(error))return "上下文或版本已变化";
  if(/技能/.test(error))return "技能返回内容无法执行";
  return "缺少可确认的结果或进一步归因";
}
function textRequestEvidence(evidence:z.infer<typeof savedExecutionEvent>[]){
  const prepared=new Set<string>(), responded=new Set<string>();
  for(const {pass,repair,event} of evidence){
    if(event.kind!=="model_dispatch" && event.kind!=="model_response")continue;
    // Older receipts identify requests by pass because call numbering can restart during correction.
    const key=event.clientRequestId ?? JSON.stringify([pass,repair,event.call]);
    if(event.kind==="model_dispatch")prepared.add(key);
    else responded.add(key);
  }
  if(!prepared.size && !responded.size)return null;
  return {responded:responded.size,missingResponse:[...prepared].filter(key=>!responded.has(key)).length};
}
function elapsedMs(start:Date|null,end:Date|null){
  if(!start || !end || end < start)return null;
  return end.getTime()-start.getTime();
}

const canvasKind="SOL_CANVAS_OBJECTS_V1";
const briefId=/^spb_[0-9a-f]{64}$/;
const canvasInput=z.object({
  userId:z.string().min(1),request:SolStoredCanvasTaskRequest,visualReceipt:z.unknown(),canvasCheckpoint:z.unknown(),
  executionEvidence:traceEvidence,
});
const canvasResult=SolCanvasTaskView.pick({preview:true,execution:true,recommendation:true,recoveredFrom:true});

// The planner finishes before approval. Only the approval transaction writes execution.
function approvalStage(status:SolCanvasTaskView["status"],revision:number,result:z.infer<typeof canvasResult>|undefined,recovered:boolean){
  if(status==="FAILED" && !recovered)return result?.recoveredFrom || result?.execution ? "inconsistent" : "failed";
  if(status!=="SUCCEEDED" && !recovered)return "pending";
  if(!result)return "inconsistent";
  const {preview,execution}=result;
  if(!preview)return !execution && result.recommendation ? "no_preview" : "inconsistent";
  if(!execution)return "preview";
  const changed=preview.changes.length>0;
  if(execution.revision!==revision+(changed?1:0) || execution.objects.length!==preview.changes.length ||
    preview.changes.some(({before,after},i)=>before.id!==after.id || after.id!==execution.objects[i]?.id))return "inconsistent";
  return changed ? "saved" : "no_change";
}

async function canvasTrace(id:string){
  const row=await prisma.asyncTask.findFirst({where:{id,kind:canvasKind},select:{
    workspaceId:true,refId:true,createdAt:true,status:true,error:true,inputJson:true,resultJson:true,
  }});
  const input=canvasInput.safeParse(row?.inputJson);
  if(!row?.refId || !input.success)return null;
  const {userId,request,executionEvidence:{entries:executionEvidence,incomplete}}=input.data;
  const {revision,inspect}=request;
  // submitSolObjects binds all three owner keys to the mutation. Never infer a
  // session from a shared project or a revision number.
  const identity=[row.workspaceId,row.refId,userId,request.mutationId];
  if(id!=="sco_"+createHash("sha256").update(JSON.stringify(identity)).digest("hex"))return null;
  const result=canvasResult.safeParse(row.resultJson).data;
  const {preview,execution}=result??{};
  // A failed planner stays failed even if its separate checkpoint was revalidated
  // and later approved. Neither the old identifier nor a changed payload proves recovery.
  const checkpoint=SolCanvasPreview.safeParse(input.data.canvasCheckpoint).data;
  const recovered=!!(row.status==="FAILED" && checkpoint && preview && result?.recoveredFrom===checkpoint.previewId &&
    preview.previewId!==checkpoint.previewId && isDeepStrictEqual(preview,{...checkpoint,previewId:preview.previewId}));
  const stage=approvalStage(row.status,revision,result,recovered);
  const events=executionEvidence.map(e=>e.event);
  const diagnostics=events.filter(e=>
    e.kind==="runtime_exit" || e.kind==="repair_decision" || e.kind==="repair_outcome");
  const toolResults=events.flatMap(e=>e.kind==="tool_result" ? [{tool:e.tool,outcome:e.outcome,error:e.error}] : []);
  const lastTool=events.reverse().find(e=>e.kind==="tool_start" || e.kind==="tool_result");
  // The editor stores just the current document. A later save cannot erase
  // the historical transaction receipt or prove what is currently displayed.
  const currentMatch=stage==="saved" && execution && preview ? !!await prisma.editorDocument.findFirst({
    where:{workspaceId:row.workspaceId,projectId:row.refId,updatedById:userId,mutationId:preview.previewId,revision:execution.revision},
    select:{revision:true},
  }) : null;

  // Read the journal separately. A failed planner can still have a paid visual attempt.
  const frameId=inspect && "frameId" in inspect ? inspect.frameId : undefined;
  const scope=inspect ? (frameId ? "rendered_frame" : "rendered_canvas") : null;
  const receipt=SolVisualExecutionReceipt.safeParse(input.data.visualReceipt).data;
  const visualReceipt=receipt && receipt.scope===scope && receipt.requestId===newSolVisualExecution(id,"canvas").current.requestId &&
    (!receipt.provider || receipt.provider.requestId===receipt.requestId) ? receipt : null;
  const visual=SolCanvasTaskView.pick({visual:true}).safeParse(row.resultJson).data?.visual;
  const visualEvidence=!!visual && visualReceipt?.state==="valid" && visual.scope===scope &&
    (visual.frameId??undefined)===frameId && visual.revision===revision &&
    visual.renderSha256===visualReceipt.inputSha256 && visual.evidence.length>0;
  // Project counts and verified identifiers only. Labels, operation arguments,
  // raw planner events, approval keys and provider recovery data stay private.
  return {id,status:row.status,when:row.createdAt,stage,stop:cause(row.error),revision,currentMatch,
    hasCheckpoint:!!checkpoint,recovered,diagnostics,toolResults,incomplete,textReservations:solTextReservations(row.inputJson,row.status),
    lastTool:lastTool ? {tool:lastTool.tool,event:lastTool.kind} : null,
    operations:preview?.operations.length,affected:preview?.changes.length,
    executionRevision:stage==="saved" || stage==="no_change" ? execution?.revision : null,
    textRequests:textRequestEvidence(executionEvidence),scope,visualReceipt,visualEvidence};
}

export async function solTrace(brief?:string){
  await requireAdmin();
  if(!brief){
    const recent=await prisma.asyncTask.findMany({where:{kind:{in:[SOL_TASK_KIND,canvasKind]}},orderBy:[{createdAt:"desc"},{id:"desc"}],take:30,
      select:{id:true,status:true,createdAt:true}});
    return {recent:recent.filter(row=>briefId.test(row.id) || SolCanvasTaskId.safeParse(row.id).success),turns:[],canvas:null};
  }
  if(SolCanvasTaskId.safeParse(brief).success)return {recent:[],turns:[],canvas:await canvasTrace(brief)};
  if(typeof brief!=="string" || !briefId.test(brief))return {recent:[],turns:[],canvas:null};
  const anchor=await prisma.asyncTask.findFirst({where:{id:brief,kind:SOL_TASK_KIND}});
  const actor=meta.safeParse(anchor?.inputJson);
  if(!anchor?.refId || !actor.success)return {recent:[],turns:[],canvas:null};
  const {userId,session}=actor.data;
  const rows=await prisma.asyncTask.findMany({where:{kind:SOL_TASK_KIND,workspaceId:anchor.workspaceId,refId:anchor.refId,
    ...(session?{AND:[{inputJson:{path:["session","id"],equals:session.id}},{inputJson:{path:["userId"],equals:userId}}]}:{id:anchor.id})},
    orderBy:[{createdAt:"asc"},{id:"asc"}]});
  const requests=await prisma.studioGenerationRequest.findMany({where:{workspaceId:anchor.workspaceId,projectId:anchor.refId,userId,
    id:{in:rows.flatMap(row=>resultIds(row.resultJson))}},select:{id:true,status:true,error:true,createdAt:true,providerStartedAt:true,prompt:true,
    outputs:{where:{workspaceId:anchor.workspaceId,projectId:anchor.refId,index:0},select:{createdAt:true}},
    artifacts:{where:{workspaceId:anchor.workspaceId,projectId:anchor.refId,userId},select:{versionId:true,status:true,sha256:true,version:{select:{params:true}}}}}});
  const turns=await Promise.all(rows.map(async row=>{
    const input=meta.parse(row.inputJson),result=z.object({audit:audit.optional(),model:z.string().optional(),totalTokens:z.number().optional(),
      automaticVisualExecution:SolVisualExecutionReceipt.optional(),editRequestId:z.string().optional(),review:z.object({checkedHash:z.string().nullable().optional()}).optional()}).parse(row.resultJson??{});
    const ids=resultIds(row.resultJson),passes=input.tracePasses??[],evidence=input.executionEvidence.entries;
    return {id:row.id,status:row.status,when:row.createdAt,stop:input.sessionStopped?"用户终止任务":input.withdrawnAt?"方案已撤回":cause(row.error),
      evidence,incomplete:input.executionEvidence.incomplete,textRequests:textRequestEvidence(evidence),textReservations:solTextReservations(row.inputJson,row.status),passes,reserved:input.modelSteps,legacySkills:result.audit?.skills??[],legacyTools:result.audit?.reads?.filter(r=>r.source==="agent").map(r=>r.name)??[],
      // A reservation survives a lost receipt. Preserve this uncertainty, even for otherwise successful older turns.
      calls:passes.length?passes.reduce((sum,p)=>sum+p.calls,0):null,tokens:result.totalTokens,visualAttempt:input.visualAttempt,
      visualReceipts:[input.visualExecution,input.automaticVisualExecution??result.automaticVisualExecution].filter(value=>!!value),
      visualEvidence:await visualEvidence(row.inputJson,input,anchor.workspaceId,anchor.refId!,result.review?.checkedHash),
      outputs:requests.filter(r=>ids.includes(r.id)).map(r=>{
        const inputAudit=traceGenerationInput(row.resultJson,r.id);
        const acceptedPromptSha256=promptSha256(r.prompt);
        const archives=r.artifacts.filter(a=>a.status==="SUCCEEDED" && a.versionId).map(a=>({
          versionId:a.versionId,sha256:a.sha256,appliedBrandRuleCount:archivedBrandRuleCount(a.version?.params),provider:checkArchivedBrief(a.version?.params,acceptedPromptSha256),
        }));
        return {id:r.id,kind:r.id===result.editRequestId?"改图":"初稿",status:r.status,
          timing:{queueMs:elapsedMs(r.createdAt,r.providerStartedAt),claimToOutputMs:elapsedMs(r.providerStartedAt,r.outputs[0]?.createdAt??null)},
          versions:archives.map(a=>a.versionId),reason:cause(r.error),archives,inputAudit,acceptedPromptSha256,
          promptMatches:inputAudit ? acceptedPromptSha256===inputAudit.promptSha256 : null};
      })};
  }));
  return {recent:[],turns,canvas:null};
}
