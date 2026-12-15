import { createHash } from "node:crypto";
import type { SolPosterInput } from "@brandai/contracts";
import type { SolObservation } from "./sol-brief-session";
import { z } from "zod";
import { prisma, type Prisma } from "@brandai/db";
import { ApiException } from "./api-exception";
import { pilotModel, pilotVisionModel, pilotScope, pilotCallLimit, PilotBindingUnavailable, type PilotScope, type PilotOperation } from "./sol-pilot-binding";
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
  async function quota(operation:PilotOperation, enabled:boolean) {
    const used=rows.find(row=>row.bindingId===ledger && row.operation===operation)?.used??0;
    let limit: number | null;
    try {
      if(operation==="vision")await pilotVisionModel(scope);
      else pilotModel(scope,operation);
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
  const [text,generate,edit,vision]=await Promise.all([
    quota("text",active),quota("generate",native),quota("edit",dsh && native),quota("vision",active && dsh),
  ]);
  const reviewLimit=allocation?.entry.reviewText;
  const generalUsed=rows.find(row=>row.bindingId===ledger+":general" && row.operation==="text")?.used??0;
  const generalRemaining=reviewLimit && text.remaining!==null
    ? Math.min(text.remaining,Math.max(0,allocation!.entry.text-reviewLimit-generalUsed)) : undefined;
  // The Worker's local lexicon check consumes a pilot text slot, not a provider call.
  // Vision is requested within a text turn.
  const needsStorage=text.state==="available" && (generate.state==="available" || edit.state==="available");
  const storageReady=!needsStorage || (await getEffectiveStorage()).configured;
  function availableMedia(media:Awaited<ReturnType<typeof quota>>,requiresStorage:boolean) {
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

// A fresh DSH turn must load skills / read evidence before it can answer.
export const SOL_FRESH_TURN_MINIMUM=2;
type PlanningTurn = Pick<NonNullable<SolPosterInput["conversation"]>, "access" | "nativeCanvasOnly"> & {returnFor?:string};
type MediaOperation = "generate" | "edit";

// A live request may still need its text precheck. The request is claimed before
// that POST, so providerStartedAt alone is not evidence that the precheck ran.
// Until completion err on the side of deferring further planning / approvals.
async function pendingMedia(tx:Prisma.TransactionClient, scope:PilotScope, returnFor?:string) {
  const [pending]=await tx.$queryRaw<{generate:number;edit:number}[]>`SELECT
    count(*) FILTER (WHERE NOT ("jobData" ? 'studioEdit'))::int AS generate,
    count(*) FILTER (WHERE "jobData" ? 'studioEdit')::int AS edit
    FROM "StudioGenerationRequest"
    WHERE "workspaceId"=${scope.workspaceId} AND "userId"=${scope.userId} AND "projectId"=${scope.projectId}
      AND "jobData"->>'solPilotBindingId'=${scope.bindingId} AND status IN ('PENDING','RUNNING')`;
  // Each confirmed set has one return, even during the parent → child handoff.
  // Once its Worker reserves modelSteps the normal usage ledger takes over.
  const [returns]=await tx.$queryRaw<{slots:number}[]>`SELECT count(DISTINCT parent)::int AS slots FROM (
    SELECT CASE WHEN status='SUCCEEDED' THEN id
      ELSE COALESCE("inputJson"->>'sessionParentId',"inputJson"#>>'{input,conversation,parentId}') END AS parent
    FROM "AsyncTask"
    WHERE "workspaceId"=${scope.workspaceId} AND "refId"=${scope.projectId}
      AND "inputJson"->>'userId'=${scope.userId} AND "inputJson"->>'pilotBindingId'=${scope.bindingId}
      AND COALESCE("inputJson"->>'sessionStopped','false')<>'true' AND NOT ("inputJson" ? 'withdrawnAt')
      AND ((status='SUCCEEDED' AND "resultJson"->>'returnState' IN ('waiting','waiting_canvas'))
        OR (status IN ('PENDING','RUNNING') AND "inputJson" ? 'returnedRequests' AND COALESCE("inputJson"->>'modelSteps','0')='0'))
    ) queued WHERE parent<>${returnFor??""}`;
  return {...pending!,review:returns!.slots*SOL_FRESH_TURN_MINIMUM};
}

// Called in the existing serializable intake transaction, after replay checks.
// Reject the entire batch before reserving product quota or enqueuing any job.
// Only the actual Worker POST charges the pilot ledgers.
export async function requirePilotDelivery(tx:Prisma.TransactionClient,scope:PilotScope,operation:MediaOperation,quantity:number,returnResult=false) {
  const allocation=projectAllowance(scope);
  if(!allocation)return;
  const {ledger,entry}=allocation;
  const text=allocatedLimit(allocation,"text",pilotCallLimit(scope,"text"))!;
  const media=allocatedLimit(allocation,operation,pilotCallLimit(scope,operation))!;
  // A separate object planner can reserve text without the brief advisory lock.
  // Lock the existing project ledgers in charging order until intake commits.
  const rows=await tx.$queryRaw<{bindingId:string;operation:string;used:number}[]>`SELECT "bindingId",operation,used
    FROM "SolPilotUsage" WHERE "bindingId" IN (${ledger},${ledger+":general"})
    ORDER BY "bindingId",operation FOR UPDATE`;
  const pending=await pendingMedia(tx,scope);
  const used=(op:PilotOperation,id=ledger)=>rows.find(r=>r.bindingId===id && r.operation===op)?.used??0;
  const remaining=text-used("text");
  const general=entry.reviewText ? Math.min(remaining,text-entry.reviewText-used("text",ledger+":general")) : remaining;
  const prechecks=quantity+pending.generate+pending.edit;
  if(quantity+pending[operation]>media-used(operation))
    throw new ApiException(429,`剩余制图额度不足以提交本批 ${quantity} 张。已有在途任务时，请先核对其回执。`);
  if(prechecks>general || prechecks+pending.review>remaining)
    throw new ApiException(429,`扣除已确认任务后，剩余文字额度不足以完成本批 ${quantity} 次制图预检。`);
  if(returnResult && remaining-prechecks-pending.review<SOL_FRESH_TURN_MINIMUM)
    throw new ApiException(429,`制图预检后，自动回读至少还需 ${SOL_FRESH_TURN_MINIMUM} 次文字调用。请核对剩余额度或取消自动回读。`);
}

// The same binding has one allowance across sessions, projects and workers.
// A missing upstream receipt keeps the reservation, including after a crash.
export async function reservePilotCalls(tx: Prisma.TransactionClient, scope:PilotScope, operation:PilotOperation, wanted:number, minimum=1, review?:ReviewEvidence, turn?:PlanningTurn | "post") {
  const limit=pilotCallLimit(scope,operation);
  const allocation=projectAllowance(scope);
  const projectLimit=allocatedLimit(allocation,operation,limit);
  // All workers lock the window first. Both charges commit or roll back together.
  const ledgers=[{id:scope.bindingId,limit},...(allocation ? [{id:allocation.ledger,limit:projectLimit}] : [])];
  if(allocation?.entry.reviewText && operation==="text" && !review)
    ledgers.push({id:allocation.ledger+":general",limit:allocation.entry.text-allocation.entry.reviewText});
  let remaining=Infinity, projectRemaining=Infinity;
  for(const ledger of ledgers){
    await tx.$executeRaw`INSERT INTO "SolPilotUsage" ("bindingId", operation) VALUES (${ledger.id}, ${operation})
      ON CONFLICT DO NOTHING`;
    const [row]=await tx.$queryRaw<{used:number}[]>`SELECT used FROM "SolPilotUsage" WHERE "bindingId"=${ledger.id}
      AND operation=${operation} FOR UPDATE`;
    if(ledger.limit!==null){
      remaining=Math.min(remaining,ledger.limit-row!.used);
      if(ledger.id===allocation?.ledger)projectRemaining=ledger.limit-row!.used;
    }
  }
  if(operation==="text" && allocation && turn!=="post" && (allocation.entry.generate || allocation.entry.edit)){
    const pending=await pendingMedia(tx,scope,turn?.returnFor);
    if(pending.review){
      remaining=Math.min(remaining,projectRemaining-pending.review);
      if(remaining<minimum)throw new ApiException(429,"需为已确认任务保留自动回读额度，请先核对其回执。");
    }
    // Only a media-capable planning turn protects *future* dispatches. The
    // signed project allocation, never a model reply, bounds that commitment.
    // Apply the floor to available credit, not to the per-turn step ceiling.
    const media=!turn || turn.nativeCanvasOnly || turn.access==="review" || !nativeDispatchEnabled(scope.workspaceId)
      ? undefined : turn.access==="prepare-edit" ? "edit" : "generate";
    if(media && allocation.entry[media]){
      const authorized=allocatedLimit(allocation,media,pilotCallLimit(scope,media))!;
      const spent=await tx.solPilotUsage.findUnique({where:{bindingId_operation:{bindingId:allocation.ledger,operation:media}},select:{used:true}});
      pending[media]=Math.max(pending[media],authorized-(spent?.used??0));
    }
    const held=pending.generate+pending.edit;
    if(held){
      remaining-=held;
      if(remaining<minimum)throw new ApiException(429,`需为 ${held} 次制图文字预检保留额度，剩余次数不足以继续规划。`);
    }
  }
  const count=Math.min(wanted,remaining);
  if(!Number.isInteger(count) || count<1)throw new ApiException(429,allocation?"这项任务的专用调用额度已用完。":"本轮试点的专用调用额度已用完。");
  if(count<minimum)throw new ApiException(429,"剩余额度不足以加载本轮技能并交付答复。");
  for(const ledger of ledgers)
    await tx.$executeRaw`UPDATE "SolPilotUsage" SET used=used+${count} WHERE "bindingId"=${ledger.id} AND operation=${operation}`;
  return count;
}

export async function reservePilotPost(scope:PilotScope, operation:PilotOperation,
  canvas?:import("./sol-visual-receipt").SolVisualExecution):Promise<void|(()=>Promise<void>)> {
  if(canvas && (operation!=="vision" || canvas.operation!=="canvas" || !scope.projectId))
    throw new Error("Invalid canvas reservation");
  const allocation=canvas ? projectAllowance(scope) : undefined;
  await prisma.$transaction(tx=>reservePilotCalls(tx,scope,operation,1,1,undefined,"post"));
  if(!canvas)return;
  const {taskId,current:{requestId}}=canvas;
  const ledgers=[scope.bindingId,...(allocation?[allocation.ledger]:[])];
  // A local pre-dispatch failure can occur after the task expires. Consume the
  // unique ticket and undo only this charge, even when normal task writes are closed.
  return async()=>prisma.$transaction(async tx=>{
    const removed=await tx.solVisualCheckpoint.deleteMany({where:{taskId,requestId}});
    if(removed.count!==1)throw new Error("Canvas reservation no longer cancellable");
    const receipt={...canvas.current,serviceDispatch:"not_sent",state:"not_sent",
      localReservation:"unreserved",updatedAt:new Date().toISOString()};
    const reset=await tx.$executeRaw`UPDATE "AsyncTask" SET "inputJson"=jsonb_set("inputJson",'{visualReceipt}',${JSON.stringify(receipt)}::jsonb)
      WHERE id=${taskId} AND kind='SOL_CANVAS_OBJECTS_V1' AND "workspaceId"=${scope.workspaceId} AND "refId"=${scope.projectId}
        AND "inputJson"->>'userId'=${scope.userId} AND "inputJson"->>'bindingId'=${scope.bindingId}
        AND "inputJson"->'visualReceipt'->>'requestId'=${requestId}
        AND NOT ("inputJson"->'visualReceipt' ?| ARRAY['provider','recoveredAt','serviceHttpStatus'])`;
    if(reset!==1)throw new Error("Canvas receipt changed before cancellation");
    for(const bindingId of ledgers){
      const released=await tx.solPilotUsage.updateMany({where:{bindingId,operation:"vision",used:{gte:1}},data:{used:{decrement:1}}});
      if(released.count!==1)throw new Error("Invalid canvas reservation");
    }
  });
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
