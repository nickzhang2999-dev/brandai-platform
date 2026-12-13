import { randomUUID } from "node:crypto";
import type { Prisma } from "@brandai/db";
import { ApiException } from "./api-exception";
import type { PilotScope } from "./sol-pilot-binding";
import { releaseUnusedPilotText, reservePilotCalls } from "./sol-pilot-budget";
import { pairSolText, textLedger, verifiedInvalidOutput } from "./sol-text-receipt";

export { solTextReservations } from "./sol-text-receipt";

type Tx=Prisma.TransactionClient;
type Reservation={taskId:string;pass:string;reserved:number};
type Outcome={beforeDispatch:true}|{providerCalls:number;trace?:Prisma.InputJsonObject}|
  {invalidOutput:string;signal:AbortSignal;checkSource?:(tx:Tx)=>Promise<void>};
const uncertain=()=>new ApiException(409,"文字额度或回执与本轮任务不符，保留占用待核对。");

// Always use the same lock order as session stop/withdraw and journal writes.
// The reservation and the net counters are committed in the same transaction.
async function lockedTask(tx:Tx,scope:PilotScope,id:string,cancelling=false){
  const {workspaceId,projectId,userId,bindingId}=scope;
  if(!projectId)throw uncertain();
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(20261126,hashtext(${workspaceId}))::text`;
  const [task]=await tx.$queryRaw<{inputJson:Prisma.JsonObject;kind:string}[]>`SELECT "inputJson",kind FROM "AsyncTask"
    WHERE id=${id} AND "workspaceId"=${workspaceId} AND "refId"=${projectId}
      AND "inputJson"->>'userId'=${userId}
      AND ((kind='SOL_POSTER_BRIEF_V1' AND "inputJson"->>'pilotBindingId'=${bindingId})
        OR (kind='SOL_CANVAS_OBJECTS_V1' AND "inputJson"->>'bindingId'=${bindingId}))
      AND (${cancelling} OR (status='RUNNING' AND "expiresAt">timezone('UTC',clock_timestamp())
        AND NOT ("inputJson" ? 'withdrawnAt') AND COALESCE("inputJson"->>'sessionStopped','false')<>'true'))
    FOR UPDATE`;
  if(!task)throw uncertain();
  const ledger=textLedger.parse(task.inputJson);
  if(ledger.modelSteps!==ledger.textReservations.reduce((n,t)=>n+t.reserved-t.released,0))
    throw new ApiException(409,"原任务文字预算缺少预留明细，请核对后再继续。");
  return {task,ledger};
}

export async function reserveSolText(tx:Tx,scope:PilotScope,taskId:string,wanted:number,minimum:number,
  review?:Parameters<typeof reservePilotCalls>[5],turn?:Exclude<Parameters<typeof reservePilotCalls>[6],"post">):Promise<Reservation>{
  const {task,ledger}=await lockedTask(tx,scope,taskId);
  // A second search/planning pass is possible only within a verified brief.
  // A competing worker or a resumed failed task may not acquire a new ticket.
  if(!Number.isInteger(wanted) || wanted+ledger.modelSteps>8 || ledger.textReservations.some(t=>t.state!=="settled") ||
    (task.kind==="SOL_CANVAS_OBJECTS_V1" && (review || ledger.textReservations.length)))throw uncertain();
  const reserved=await reservePilotCalls(tx,scope,"text",wanted,minimum,review,turn);
  const pass=randomUUID();
  const ticket={pass,reserved,reservedAt:new Date().toISOString(),state:"reserved",released:0,...(review && {review})};
  await tx.asyncTask.update({where:{id:taskId},data:{inputJson:{...task.inputJson,modelSteps:ledger.modelSteps+reserved,
    textReservations:[...ledger.textReservations,ticket]}}});
  return {taskId,pass,reserved};
}

export async function settleSolText(tx:Tx,scope:PilotScope,reservation:Reservation,outcome:Outcome):Promise<void>{
  const {taskId,pass,reserved}=reservation;
  const cancelling="beforeDispatch" in outcome;
  const {task,ledger}=await lockedTask(tx,scope,taskId,cancelling);
  const t=ledger.textReservations.at(-1);
  if(!t || t.state!=="reserved" || t.pass!==pass || t.reserved!==reserved)throw uncertain();
  // A missing answer, interrupted process or unmatched request leaves the
  // entire reservation in place. Never infer unused credit from HTTP counts.
  const pairs=pairSolText(ledger,t);
  if(cancelling){
    if(ledger.executionEvidence.some(e=>e.pass===pass))throw uncertain();
  }else if("invalidOutput" in outcome){
    outcome.signal.throwIfAborted();
    if(!verifiedInvalidOutput(ledger,t,pairs))throw uncertain();
    // Withdrawing a parent can invalidate the session without marking a child.
    // Recheck that source while holding the same lock as stopPosterWork.
    await outcome.checkSource?.(tx);
  }else if(!pairs.complete || pairs.paired!==outcome.providerCalls){
    throw uncertain();
  }
  t.released=cancelling ? reserved : reserved-pairs.paired;
  t.state=cancelling ? "cancelled" : "settled";
  t.closedAt=new Date().toISOString();
  await releaseUnusedPilotText(tx,scope,t.released,t.review);
  const previous=task.inputJson.tracePasses;
  const trace="trace" in outcome && outcome.trace ? {tracePasses:[...(Array.isArray(previous)?previous:[]),outcome.trace]} : {};
  const inputJson={...task.inputJson,...trace,modelSteps:ledger.modelSteps-t.released,textReservations:ledger.textReservations};
  if("invalidOutput" in outcome){
    // Keep the failure and any tool checkpoint in the same commit as the
    // counters. A stop or timeout must not turn into a partial settlement.
    outcome.signal.throwIfAborted();
    const saved=await tx.asyncTask.updateMany({where:{id:taskId,status:"RUNNING",expiresAt:{gt:new Date()}},
      data:{inputJson,status:"FAILED",error:outcome.invalidOutput}});
    if(saved.count!==1)throw uncertain();
    outcome.signal.throwIfAborted();
    return;
  }
  await tx.asyncTask.update({where:{id:taskId},data:{inputJson}});
}
