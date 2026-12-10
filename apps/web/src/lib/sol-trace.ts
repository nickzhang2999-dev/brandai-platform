import {archivedBrandRuleCount,checkArchivedBrief,traceGenerationInput,promptSha256} from "./sol-generation-input";
import {savedExecutionEvent,SOL_CONTEXT_WINDOW_CAUSE,SOL_MODEL_OUTPUT_LIMIT_MESSAGE} from "./sol-execution-evidence";
import {prisma} from "@brandai/db";
import {SolReadTool,SolSkillName,SolVisualExecutionReceipt} from "@brandai/contracts";
import {z} from "zod";
import {requireAdmin} from "./admin";
import {SOL_TASK_KIND,resultIds} from "./sol-agent-work";
import {ApiException} from "./api-exception";
import {confirmedComparison,requireComparisonHistory} from "./sol-comparison-receipt";

const pass=z.object({reviewBudget:z.enum(["saved_layer","returned_archive","selected_archive"]).optional(),skills:z.array(SolSkillName),tools:z.array(SolReadTool),calls:z.number().int().nonnegative(),model:z.string().max(160)});
const meta=z.object({userId:z.string(),session:z.object({id:z.string()}).optional(),sessionStopped:z.boolean().optional(),
  withdrawnAt:z.string().optional(),modelSteps:z.number().int().nonnegative().optional(),tracePasses:z.array(pass).optional(),
  executionEvidence:z.array(savedExecutionEvent).optional(),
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

export async function solTrace(brief?:string){
  await requireAdmin();
  const recent=await prisma.asyncTask.findMany({where:{kind:SOL_TASK_KIND},orderBy:[{createdAt:"desc"},{id:"desc"}],take:30,
    select:{id:true,status:true,createdAt:true}});
  if(!brief || !/^spb_[0-9a-f]{64}$/.test(brief))return {recent,turns:[]};
  const anchor=await prisma.asyncTask.findFirst({where:{id:brief,kind:SOL_TASK_KIND}});
  const actor=meta.safeParse(anchor?.inputJson);
  if(!anchor?.refId || !actor.success)return {recent,turns:[]};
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
    const ids=resultIds(row.resultJson),passes=input.tracePasses??[],evidence=input.executionEvidence??[];
    return {id:row.id,status:row.status,when:row.createdAt,stop:input.sessionStopped?"用户终止任务":input.withdrawnAt?"方案已撤回":cause(row.error),
      evidence,textRequests:textRequestEvidence(evidence),passes,reserved:input.modelSteps,legacySkills:result.audit?.skills??[],legacyTools:result.audit?.reads?.filter(r=>r.source==="agent").map(r=>r.name)??[],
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
  return {recent,turns};
}
