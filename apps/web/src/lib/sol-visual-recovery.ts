import { createHash } from "node:crypto";
import { prisma, type Prisma, type SolVisualCheckpoint } from "@brandai/db";
import { ComplianceCheckResponse, SolVisualExecutionReceipt, STUDIO_IMAGE_RECEIPT_RECOVERY_MS,
  type ComplianceCheckRequest, type VisualFidelityPlan } from "@brandai/contracts";
import { readSubmittedStudioImage } from "./ai";
import { decryptSecret, encryptSecret } from "./crypto";
import { pilotAccount, type PilotScope } from "./sol-pilot-binding";
import type { SolVisualExecution } from "./sol-visual-receipt";
import { requireArtifactWrite } from "./studio-generation-artifacts";
import { reviewFidelity } from "./studio-visual-fidelity-review";
import { canvasReviewEvidence } from "./sol-canvas-fidelity";

const operations = {
  canvas: {kind:"SOL_CANVAS_OBJECTS_V1",slot:"visualReceipt"},
  "image-inspection": {kind:"SOL_POSTER_BRIEF_V1",slot:"visualExecution"},
  "automatic-comparison": {kind:"SOL_POSTER_BRIEF_V1",slot:"automaticVisualExecution"},
} as const;
type Identity = Required<PilotScope> & {
  taskId:string; operation:keyof typeof operations; requestId:string;
  scope:SolVisualExecutionReceipt["scope"]; inputSha256:string;
};
type Ticket = Identity & { base:string; key:string; intentHash:string; plan?:VisualFidelityPlan };

async function original(tx:Prisma.TransactionClient, id:Identity) {
  const {workspaceId,projectId,userId,bindingId,operation}=id;
  if(!pilotAccount(workspaceId,userId) || process.env.SOL_PILOT_BINDING_ID!==bindingId)return;
  await requireArtifactWrite(tx,workspaceId,projectId,userId);
  if(!await tx.user.findFirst({where:{id:userId,isActive:true},select:{id:true}}))return;
  const {kind,slot}=operations[operation];
  const row=await tx.asyncTask.findFirst({where:{id:id.taskId,workspaceId,kind,refId:projectId},
    select:{inputJson:true,status:true,expiresAt:true}});
  const input=row?.inputJson as Prisma.JsonObject | undefined;
  if(!row || !input || input.userId!==userId || input.withdrawnAt || input.sessionStopped ||
    input[operation==="canvas"?"bindingId":"pilotBindingId"]!==bindingId)return;
  const parsed=SolVisualExecutionReceipt.safeParse(input[slot]);
  if(!parsed.success || parsed.data.requestId!==id.requestId || parsed.data.scope!==id.scope ||
    parsed.data.inputSha256!==id.inputSha256)return;
  const intent=input[operation==="canvas"?"request":"input"];
  if(!intent)return;
  const intentHash=createHash("sha256").update(JSON.stringify(intent)).digest("hex");
  return {row,slot,receipt:parsed.data,intentHash};
}

/** One encrypted recovery capability per original call. Never retain the pixels or provider credentials. */
export async function saveVisualCheckpoint(execution:SolVisualExecution, pilot:PilotScope,
  request:ComplianceCheckRequest, base:string, key:string) {
  const {taskId,operation,current:{requestId,scope,inputSha256}}=execution;
  const plan=request.visualFidelityPlan;
  if(!Object.hasOwn(operations,operation) || !pilot.projectId || !inputSha256 ||
    (plan && request.outputSha256!==inputSha256) || (!plan && scope!=="source_asset"))
    throw new Error("Invalid visual receipt scope");
  const id:Identity={...pilot,projectId:pilot.projectId,taskId,operation:operation as keyof typeof operations,requestId,scope,inputSha256};
  const intentHash=await prisma.$transaction(async tx=>{
    const current=await original(tx,id);
    if(!current || current.receipt.serviceDispatch!=="not_sent" || current.receipt.localReservation!=="unreserved" ||
      (operation==="automatic-comparison" ? current.row.status!=="SUCCEEDED" :
        current.row.status!=="RUNNING" || !current.row.expiresAt || current.row.expiresAt.getTime()<=Date.now()))
      throw new Error("Visual request no longer writable");
    const ticket:Ticket={...id,base,key,intentHash:current.intentHash,
      plan:plan && {...plan,constraints:plan.constraints.map(({id,strength,source})=>({
        id,strength,source,target:id,expected:id,attribute:id,
      }))}};
    await tx.solVisualCheckpoint.create({data:{requestId,taskId,ticket:encryptSecret(JSON.stringify(ticket)),
      nextCheckAt:new Date(Date.now()+30_000),expiresAt:new Date(Date.now()+STUDIO_IMAGE_RECEIPT_RECOVERY_MS)}});
    return current.intentHash;
  });
  return async()=>{
    const current=await prisma.$transaction(tx=>original(tx,id));
    if(!current || current.intentHash!==intentHash || current.receipt.serviceDispatch!=="attempted" ||
      (operation==="automatic-comparison" ? current.row.status!=="SUCCEEDED" :
        current.row.status!=="RUNNING" || !current.row.expiresAt || current.row.expiresAt.getTime()<=Date.now()))
      throw new Error("Visual task no longer active");
  };
}

function recoveredReceipt(ticket:Ticket, original:SolVisualExecutionReceipt, raw:unknown) {
  const parsed=ComplianceCheckResponse.safeParse(raw);
  if(!parsed.success)return;
  const {visualProviderReceipt:provider,visualCheckPerformed,visualFidelityReport}=parsed.data;
  if(!provider || provider.requestId!==ticket.requestId || provider.dispatch!=="attempted" ||
    (provider.upstreamStatus!==undefined && (provider.upstreamStatus<200 || provider.upstreamStatus>=300)) ||
    (original.provider?.gatewayRequestId && provider.gatewayRequestId!==original.provider.gatewayRequestId))return;
  const plan=ticket.plan;
  let valid=visualCheckPerformed===true;
  if(plan){
    const review=reviewFidelity({revision:plan.revision,inputSha256:plan.inputSha256,plan,
      unavailableReason:null,editSource:null,imageTool:false,referenceImages:[]},ticket.inputSha256,visualFidelityReport,true);
    // The saved render and a recovered response use the same evidence rules.
    // Layout measurements alone never qualify a visual receipt.
    if(ticket.operation==="canvas")valid=valid && !!canvasReviewEvidence(review,[]);
    else valid=valid && !!review?.checkPerformed && review.overall!=="unknown" &&
      review.checks.length===visualFidelityReport?.checks.length && review.checks.length>0 &&
      review.checks.every(check=>check.status!=="unknown" && (check.id!=="preserve" || check.status==="pass"));
  }
  const now=new Date().toISOString();
  const usage=provider.usage ?? original.provider?.usage;
  return SolVisualExecutionReceipt.parse({...original,provider:{...provider,...(usage && {usage})},
    settlement:usage ? "provider_usage_reported" : "pending",state:valid?"valid":"result_unqualified",
    updatedAt:now,recoveredAt:now});
}

async function recover(row:SolVisualCheckpoint) {
  const {taskId,requestId,ticket,expiresAt}=row;
  const where={taskId,requestId,ticket};
  const claim=await prisma.solVisualCheckpoint.updateMany({where:{...where,nextCheckAt:{lte:new Date()},expiresAt:{gt:new Date()}},
    data:{nextCheckAt:new Date(Date.now()+15_000)}});
  if(!claim.count)return;
  const id:Ticket=JSON.parse(decryptSecret(ticket));
  if(id.taskId!==taskId || id.requestId!==requestId)return;
  const before=await prisma.$transaction(tx=>original(tx,id));
  if(!before || before.intentHash!==id.intentHash)return;
  const {receipt,slot}=before;
  if(receipt.serviceDispatch!=="attempted" || receipt.localReservation!=="reserved")return;
  if(!["unknown","transport_failed","response_parse_failed"].includes(receipt.state)){
    await prisma.solVisualCheckpoint.deleteMany({where});
    return;
  }
  const remaining=expiresAt.getTime()-Date.now();
  if(remaining<=0)return;
  const raw=await readSubmittedStudioImage(id.base,requestId,id.key,AbortSignal.timeout(Math.min(5000,remaining)),4*1024*1024,async()=>{
    const check=await prisma.$transaction(tx=>original(tx,id));
    if(!check || check.intentHash!==id.intentHash || JSON.stringify(check.receipt)!==JSON.stringify(receipt))
      throw new Error("Original visual request changed");
  });
  const result=recoveredReceipt(id,receipt,raw);
  if(!result)return;
  // Recheck after I/O. Never revive a stopped task, overwrite a later result, or grant a new action.
  await prisma.$transaction(async tx=>{
    const current=await original(tx,id);
    if(!current || current.intentHash!==id.intentHash || JSON.stringify(current.receipt)!==JSON.stringify(receipt))return;
    const removed=await tx.solVisualCheckpoint.deleteMany({where:{...where,expiresAt:{gt:new Date()}}});
    if(!removed.count)return;
    const changed=await tx.$executeRaw`UPDATE "AsyncTask" SET "inputJson"=jsonb_set("inputJson",ARRAY[${slot}],${JSON.stringify(result)}::jsonb)
      WHERE id=${taskId} AND "workspaceId"=${id.workspaceId} AND "refId"=${id.projectId}
        AND "inputJson"=${JSON.stringify(current.row.inputJson)}::jsonb`;
    if(changed!==1)throw new Error("Visual task changed during recovery");
  });
}

/** Only a bounded GET on the original service. No prompt, dispatch, accounting or task resumption. */
export async function dispatchSolVisualRecovery() {
  await prisma.solVisualCheckpoint.deleteMany({where:{expiresAt:{lte:new Date()}}});
  const due=await prisma.solVisualCheckpoint.findMany({where:{nextCheckAt:{lte:new Date()}},orderBy:{nextCheckAt:"asc"},take:4});
  const attempts=await Promise.allSettled(due.map(recover));
  if(attempts.some(result=>result.status==="rejected"))console.warn("[sol] visual receipt still pending");
}
