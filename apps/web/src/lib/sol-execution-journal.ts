import { randomUUID } from "node:crypto";
import { prisma, type Prisma } from "@brandai/db";
import { ApiException } from "./api-exception";
import type { ExecutionJournal } from "./sol-execution-evidence";
import { pairSolText, textLedger } from "./sol-text-receipt";

export function taskExecutionJournal(id:string, workspaceId:string, authorize:()=>Promise<void>, reservedPass?:string):ExecutionJournal {
  const passId=reservedPass??randomUUID();
  // Stop, withdraw and budget settlement also update inputJson under this workspace lock.
  function withTaskLock<T>(write:(tx:Prisma.TransactionClient)=>Promise<T>){
    return prisma.$transaction(async tx=>{
      await tx.$queryRaw`SELECT pg_advisory_xact_lock_shared(20261126,hashtext(${workspaceId}))::text`;
      return write(tx);
    });
  }
  return {
    async record(event,repair){
      if(event.kind==="model_dispatch")await authorize();
      const entry={at:new Date().toISOString(),pass:passId,repair,event};
      const written=await withTaskLock(async tx=>{
        // Serialize the dispatch check with the append. A stopped task can still
        // receive the response to an existing request, never start a new one.
        const late=!!reservedPass && (event.kind==="model_response" || event.kind==="runtime_exit");
        if(reservedPass && (event.kind==="model_dispatch" || late)){
          const [task]=await tx.$queryRaw<{inputJson:Prisma.JsonObject}[]>`SELECT "inputJson" FROM "AsyncTask"
            WHERE id=${id} AND "workspaceId"=${workspaceId} FOR UPDATE`;
          const ledger=textLedger.parse(task?.inputJson);
          const ticket=ledger.textReservations.at(-1);
          if(!ticket || ticket.state!=="reserved" || ticket.pass!==reservedPass)return 0;
          ledger.executionEvidence.push(entry);
          if(!pairSolText(ledger,ticket).valid)return 0;
        }
        return tx.$executeRaw`UPDATE "AsyncTask" SET "inputJson"=jsonb_set("inputJson",'{executionEvidence}',
          COALESCE("inputJson"->'executionEvidence','[]'::jsonb) || ${JSON.stringify([entry])}::jsonb)
          WHERE id=${id} AND "workspaceId"=${workspaceId}
            AND (${late} OR (status='RUNNING' AND "expiresAt">timezone('UTC',clock_timestamp())))
            AND (NOT ("inputJson" ? 'textReservations') OR
              ("inputJson"->'textReservations'-> -1->>'pass'=${passId} AND "inputJson"->'textReservations'-> -1->>'state'='reserved'))`;
      });
      if(written!==1)throw new ApiException(409,"执行记录未确认，任务停止。");
    },
    async claimRepair(){
      await authorize();
      return (await withTaskLock(tx=>tx.$executeRaw`UPDATE "AsyncTask" SET "inputJson"=jsonb_set("inputJson",'{outputRepairPass}',to_jsonb(${passId}::text))
        WHERE id=${id} AND "workspaceId"=${workspaceId} AND status='RUNNING' AND "expiresAt">timezone('UTC',CURRENT_TIMESTAMP) AND NOT ("inputJson" ? 'outputRepairPass')
          AND (NOT ("inputJson" ? 'textReservations') OR
            ("inputJson"->'textReservations'-> -1->>'pass'=${passId} AND "inputJson"->'textReservations'-> -1->>'state'='reserved'))`))===1;
    },
  };
}
