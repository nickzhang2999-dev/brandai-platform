import { createHash } from "node:crypto";
import type { SolObservation } from "./sol-brief-session";
import { z } from "zod";
import { prisma, type Prisma } from "@brandai/db";
import { ApiException } from "./api-exception";
import { pilotModel, pilotScope, pilotCallLimit, PilotBindingUnavailable, type PilotScope, type PilotOperation } from "./sol-pilot-binding";
import { nativeDispatchEnabled, posterPlanner } from "./deepflare-v2/feature";
import { getEffectiveStorage } from "./settings";

// An allocated window's binding ID commits to the immutable, operator-provided
// project plan. Missing or divergent worker configuration fails closed.
const allowance=z.number().int().min(0).max(32);
const projectPlan=z.array(z.object({
  projectId:z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
  text:allowance,generate:allowance,edit:allowance,vision:allowance,reviewText:z.number().int().min(1).max(2).optional(),
}).strict().refine(p=>(p.reviewText??0)<=p.text)).min(1).max(32);

function projectAllowance(scope:PilotScope) {
  if(!/^sol-product-\d{8}-media-alloc-/.test(scope.bindingId))return;
  try {
    const plan=projectPlan.parse(JSON.parse(process.env.SOL_PILOT_PROJECT_ALLOWANCES??""));
    plan.sort((a,b)=>a.projectId < b.projectId ? -1 : a.projectId > b.projectId ? 1 : 0);
    const digest=createHash("sha256").update(JSON.stringify(plan)).digest("hex").slice(0,32);
    const entry=plan.find(p=>p.projectId===scope.projectId);
    if(!scope.bindingId.endsWith("-alloc-"+digest) || !entry || new Set(plan.map(p=>p.projectId)).size!==plan.length)
      throw new PilotBindingUnavailable();
    return {entry,plan,ledger:scope.bindingId+":"+entry.projectId};
  } catch {throw new PilotBindingUnavailable("任务未分配额度或窗口分额配置不一致。");}
}

export function protectedReviewText(scope:PilotScope) {
  return projectAllowance(scope)?.entry.reviewText??0;
}

// Called only with the worker observation: sessionWork scoped the parent requests to
// project + actor; projection included the confirmed files. A review label alone
// cannot unlock the reserve, and an unrelated archived selection cannot match.
export function reviewBudgetEvidence(input:{
  reviewRequested:boolean;researchRequested:boolean;selectedLayerVersion?:string;iterationVersion?:string;
  returnedRequests?:string[];work:SolObservation["work"];selectedVersion?:string|null;targetSha256:string;
}) {
  if(input.researchRequested || !input.reviewRequested)return;
  if(input.selectedLayerVersion)return "saved_layer" as const;
  for(const job of input.work){
    if(job.status!=="SUCCEEDED" || !job.files.length)continue;
    if(input.returnedRequests?.includes(job.requestId))return "returned_archive" as const;
    if(job.files.some(f=>f.sha256===input.targetSha256 && f.versionId===(input.iterationVersion??input.selectedVersion)))
      return "selected_archive" as const;
  }
}
type ReviewEvidence=ReturnType<typeof reviewBudgetEvidence>;

function allocatedLimit(allocation:ReturnType<typeof projectAllowance>,operation:PilotOperation,limit:number|null){
  if(!allocation)return limit;
  if(limit===null || allocation.plan.reduce((sum,item)=>sum+item[operation],0)>limit)
    throw new PilotBindingUnavailable("任务分额总和超过本次窗口授权。");
  return allocation.entry[operation];
}

export async function readPilotBudget(scope:PilotScope) {
  if(pilotScope(scope.workspaceId,scope.userId).bindingId!==scope.bindingId)throw new PilotBindingUnavailable();
  const allocation=projectAllowance(scope);
  const ledger=allocation?.ledger??scope.bindingId;
  const rows=await prisma.solPilotUsage.findMany({where:{bindingId:{in:allocation?.entry.reviewText ? [ledger,ledger+":general"] : [ledger]}},
    select:{bindingId:true,operation:true,used:true}});
  const native=nativeDispatchEnabled(scope.workspaceId);
  const dsh=posterPlanner(scope.workspaceId)==="dsh";
  function quota(operation:PilotOperation, enabled:boolean) {
    const used=rows.find(row=>row.bindingId===ledger && row.operation===operation)?.used??0;
    let limit: number | null;
    try {
      pilotModel(scope,operation);
      limit=allocatedLimit(allocation,operation,pilotCallLimit(scope,operation));
    } catch(error) {
      if(!(error instanceof PilotBindingUnavailable))throw error;
      return {limit:0,used,remaining:0,state:"unconfigured" as const};
    }
    if(!enabled)return {limit:0,used,remaining:0,state:"disabled" as const};
    if(limit===null)return {limit,used,remaining:null,state:"available" as const};
    return {limit,used,remaining:Math.max(0,limit-used),state:used>=limit?"exhausted" as const:"available" as const};
  }
  const active=process.env.DEEPFLARE_V2_NATIVE_DISPATCH!=="paused";
  const text=quota("text",active), generate=quota("generate",native), edit=quota("edit",dsh && native), vision=quota("vision",active && dsh);
  const reviewLimit=allocation?.entry.reviewText;
  const generalUsed=rows.find(row=>row.bindingId===ledger+":general" && row.operation==="text")?.used??0;
  const generalRemaining=reviewLimit && text.remaining!==null
    ? Math.min(text.remaining,Math.max(0,allocation!.entry.text-reviewLimit-generalUsed)) : undefined;
  // Each image Worker runs a paid text precheck. Vision is requested within a text turn.
  const needsStorage=text.state==="available" && (generate.state==="available" || edit.state==="available");
  const storageReady=!needsStorage || (await getEffectiveStorage()).configured;
  function availableMedia(media:ReturnType<typeof quota>,requiresStorage:boolean) {
    if(media.state!=="available")return media;
    const availableText=requiresStorage && generalRemaining!==undefined ? generalRemaining : text.remaining;
    if(text.state!=="available" || availableText===0)return {...media,remaining:0,state:"requires_text" as const};
    if(requiresStorage && !storageReady)return {...media,remaining:0,state:"requires_storage" as const};
    if(media.remaining===null)return {...media,remaining:availableText};
    if(availableText===null)return media;
    return {...media,remaining:Math.min(availableText,media.remaining)};
  }
  return {text:generalRemaining===undefined ? text : {...text,generalRemaining,reviewOnlyRemaining:text.remaining!-generalRemaining},generate:availableMedia(generate,true),edit:availableMedia(edit,true),vision:availableMedia(vision,false)};
}

// The same binding has one allowance across sessions, projects and workers.
// A missing upstream receipt keeps the reservation, including after a crash.
export async function reservePilotCalls(tx: Prisma.TransactionClient, scope:PilotScope, operation:PilotOperation, wanted:number, minimum=1, review?:ReviewEvidence) {
  const limit=pilotCallLimit(scope,operation);
  const allocation=projectAllowance(scope);
  const projectLimit=allocatedLimit(allocation,operation,limit);
  // All workers lock the window first. Both charges commit or roll back together.
  const ledgers=[{id:scope.bindingId,limit},...(allocation ? [{id:allocation.ledger,limit:projectLimit}] : [])];
  if(allocation?.entry.reviewText && operation==="text" && !review)
    ledgers.push({id:allocation.ledger+":general",limit:allocation.entry.text-allocation.entry.reviewText});
  let count=wanted;
  for(const ledger of ledgers){
    await tx.$executeRaw`INSERT INTO "SolPilotUsage" ("bindingId", operation) VALUES (${ledger.id}, ${operation})
      ON CONFLICT DO NOTHING`;
    const [row]=await tx.$queryRaw<{used:number}[]>`SELECT used FROM "SolPilotUsage" WHERE "bindingId"=${ledger.id}
      AND operation=${operation} FOR UPDATE`;
    if(ledger.limit!==null)count=Math.min(count,ledger.limit-row!.used);
  }
  if(!Number.isInteger(count) || count<1)throw new ApiException(429,allocation?"这项任务的专用调用额度已用完。":"本轮试点的专用调用额度已用完。");
  if(count<minimum)throw new ApiException(429,"剩余额度不足以加载本轮技能并交付答复。");
  for(const ledger of ledgers)
    await tx.$executeRaw`UPDATE "SolPilotUsage" SET used=used+${count} WHERE "bindingId"=${ledger.id} AND operation=${operation}`;
  return count;
}

export async function reservePilotPost(scope:PilotScope, operation:PilotOperation) {
  await prisma.$transaction(tx=>reservePilotCalls(tx,scope,operation,1));
}

export async function releaseUnusedPilotText(tx:Prisma.TransactionClient,scope:PilotScope,unused:number,review?:ReviewEvidence) {
  if(unused<=0)return;
  const allocation=projectAllowance(scope);
  const ids=[scope.bindingId,...(allocation ? [allocation.ledger] : [])];
  if(allocation?.entry.reviewText && !review)ids.push(allocation.ledger+":general");
  for(const id of ids){
    const rows=await tx.$executeRaw`UPDATE "SolPilotUsage" SET used=used-${unused}
      WHERE "bindingId"=${id} AND operation='text' AND used>=${unused}`;
    if(rows!==1)throw new Error("Invalid Sol text reservation");
  }
}
