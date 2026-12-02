import { randomUUID } from "node:crypto";
import { prisma, type Prisma } from "@brandai/db";
import { ApiException } from "./api-exception";
import type { ExecutionJournal } from "./sol-execution-evidence";

export function taskExecutionJournal(id:string, workspaceId:string, authorizeRepair:()=>Promise<void>):ExecutionJournal {
  const passId=randomUUID();
  // Stop, withdraw and budget settlement also update inputJson under this workspace lock.
  function withTaskLock<T>(write:(tx:Prisma.TransactionClient)=>Promise<T>){
    return prisma.$transaction(async tx=>{
      await tx.$queryRaw`SELECT pg_advisory_xact_lock_shared(20261126,hashtext(${workspaceId}))::text`;
      return write(tx);
    });
  }
  return {
    async record(event,repair){
      if(event.kind==="model_dispatch")await authorizeRepair();
      const entry=JSON.stringify([{at:new Date().toISOString(),pass:passId,repair,event}]);
      const written=await withTaskLock(tx=>tx.$executeRaw`UPDATE "AsyncTask" SET "inputJson"=jsonb_set("inputJson",'{executionEvidence}',
        COALESCE("inputJson"->'executionEvidence','[]'::jsonb) || ${entry}::jsonb)
        WHERE id=${id} AND "workspaceId"=${workspaceId} AND status='RUNNING' AND "expiresAt">timezone('UTC',CURRENT_TIMESTAMP)`);
      if(written!==1)throw new ApiException(409,"执行记录未确认，任务停止。");
    },
    async claimRepair(){
      await authorizeRepair();
      return (await withTaskLock(tx=>tx.$executeRaw`UPDATE "AsyncTask" SET "inputJson"=jsonb_set("inputJson",'{outputRepairPass}',to_jsonb(${passId}::text))
        WHERE id=${id} AND "workspaceId"=${workspaceId} AND status='RUNNING' AND "expiresAt">timezone('UTC',CURRENT_TIMESTAMP) AND NOT ("inputJson" ? 'outputRepairPass')`))===1;
    },
  };
}
