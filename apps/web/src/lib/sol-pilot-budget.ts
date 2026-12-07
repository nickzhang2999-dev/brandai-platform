import { prisma, type Prisma } from "@brandai/db";
import { ApiException } from "./api-exception";
import { pilotModel, pilotScope, pilotCallLimit, PilotBindingUnavailable, type PilotScope, type PilotOperation } from "./sol-pilot-binding";
import { nativeDispatchEnabled, posterPlanner } from "./deepflare-v2/feature";
import { getEffectiveStorage } from "./settings";

export async function readPilotBudget(scope:PilotScope) {
  if(pilotScope(scope.workspaceId,scope.userId).bindingId!==scope.bindingId)throw new PilotBindingUnavailable();
  const rows=await prisma.solPilotUsage.findMany({where:{bindingId:scope.bindingId},select:{operation:true,used:true}});
  const native=nativeDispatchEnabled(scope.workspaceId);
  const dsh=posterPlanner(scope.workspaceId)==="dsh";
  function quota(operation:PilotOperation, enabled:boolean) {
    const used=rows.find(row=>row.operation===operation)?.used??0;
    let limit: number | null;
    try {
      pilotModel(scope,operation);
      limit=pilotCallLimit(scope,operation);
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
  // Each image Worker runs a paid text precheck. Vision is requested within a text turn.
  const needsStorage=text.state==="available" && (generate.state==="available" || edit.state==="available");
  const storageReady=!needsStorage || (await getEffectiveStorage()).configured;
  function availableMedia(media:ReturnType<typeof quota>,requiresStorage:boolean) {
    if(media.state!=="available")return media;
    if(text.state!=="available")return {...media,remaining:0,state:"requires_text" as const};
    if(requiresStorage && !storageReady)return {...media,remaining:0,state:"requires_storage" as const};
    if(media.remaining===null)return {...media,remaining:text.remaining};
    if(text.remaining===null)return media;
    return {...media,remaining:Math.min(text.remaining,media.remaining)};
  }
  return {text,generate:availableMedia(generate,true),edit:availableMedia(edit,true),vision:availableMedia(vision,false)};
}

// The same binding has one allowance across sessions, projects and workers.
// A missing upstream receipt keeps the reservation, including after a crash.
export async function reservePilotCalls(tx: Prisma.TransactionClient, scope:PilotScope, operation:PilotOperation, wanted:number) {
  const limit=pilotCallLimit(scope,operation);
  await tx.$executeRaw`INSERT INTO "SolPilotUsage" ("bindingId", operation) VALUES (${scope.bindingId}, ${operation})
    ON CONFLICT DO NOTHING`;
  const [row]=await tx.$queryRaw<{used:number}[]>`SELECT used FROM "SolPilotUsage" WHERE "bindingId"=${scope.bindingId}
    AND operation=${operation} FOR UPDATE`;
  const count=limit===null ? wanted : Math.min(wanted,limit-row!.used);
  if(!Number.isInteger(count) || count<1) throw new ApiException(429,"本轮试点的专用调用额度已用完。");
  await tx.$executeRaw`UPDATE "SolPilotUsage" SET used=used+${count} WHERE "bindingId"=${scope.bindingId} AND operation=${operation}`;
  return count;
}

export async function reservePilotPost(scope:PilotScope, operation:PilotOperation) {
  await prisma.$transaction(tx=>reservePilotCalls(tx,scope,operation,1));
}

export async function releaseUnusedPilotText(tx:Prisma.TransactionClient,scope:PilotScope,unused:number) {
  if(unused>0) await tx.$executeRaw`UPDATE "SolPilotUsage" SET used=used-${unused} WHERE "bindingId"=${scope.bindingId} AND operation='text'`;
}
