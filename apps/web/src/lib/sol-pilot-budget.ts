import { prisma, type Prisma } from "@brandai/db";
import { ApiException } from "./api-exception";
import { pilotTextLimit, type PilotScope, type PilotOperation } from "./sol-pilot-binding";

const mediaLimits = { generate:2, edit:1, vision:1 } as const;

export async function readPilotBudget(scope:PilotScope) {
  const limits = { text:pilotTextLimit(scope), ...mediaLimits };
  const rows=await prisma.solPilotUsage.findMany({where:{bindingId:scope.bindingId},select:{operation:true,used:true}});
  return Object.fromEntries(Object.entries(limits).map(([operation,limit])=>
    [operation,{limit,used:rows.find(row=>row.operation===operation)?.used??0}]));
}

// The same binding has one allowance across sessions, projects and workers.
// A missing upstream receipt keeps the reservation, including after a crash.
export async function reservePilotCalls(tx: Prisma.TransactionClient, scope:PilotScope, operation:PilotOperation, wanted:number) {
  const limit=operation==="text" ? pilotTextLimit(scope) : mediaLimits[operation];
  await tx.$executeRaw`INSERT INTO "SolPilotUsage" ("bindingId", operation) VALUES (${scope.bindingId}, ${operation})
    ON CONFLICT DO NOTHING`;
  const [row]=await tx.$queryRaw<{used:number}[]>`SELECT used FROM "SolPilotUsage" WHERE "bindingId"=${scope.bindingId}
    AND operation=${operation} FOR UPDATE`;
  const count=Math.min(wanted,limit-row!.used);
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
