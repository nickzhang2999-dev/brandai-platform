import { createHash } from "node:crypto";
import { Prisma } from "@brandai/db";
import { SolVisualProviderReceipt, type SolVisualExecutionReceipt } from "@brandai/contracts";

export type SolVisualReceipt = SolVisualExecutionReceipt;
export type SolVisualExecution = ReturnType<typeof newSolVisualExecution>;

// The original Worker may time out after another Worker already retrieved
// the completed response. Preserve that verified receipt in the same SQL write.
export function visualReceiptUpdate(slot:"visualReceipt"|"visualExecution"|"automaticVisualExecution", state:SolVisualReceipt) {
  return Prisma.sql`CASE WHEN ("inputJson"->${slot}::text) ? 'recoveredAt' THEN "inputJson"
    ELSE jsonb_set("inputJson",ARRAY[${slot}::text],${JSON.stringify(state)}::jsonb) END`;
}

export function newSolVisualExecution(taskId:string, operation:string, persist:(state:SolVisualReceipt)=>Promise<void>=async()=>{}) {
  const requestId = "svi_" + createHash("sha256").update(JSON.stringify([taskId,operation])).digest("hex").slice(0,32);
  let current:SolVisualReceipt = {requestId,scope:"source_asset",state:"not_sent",serviceDispatch:"not_sent",
    localReservation:"unreserved",settlement:"pending",updatedAt:new Date().toISOString()};
  return {
    taskId,operation,
    get current(){return current;},
    async record(fields:Partial<Omit<SolVisualReceipt,"requestId"|"updatedAt">>){
      current={...current,...fields,updatedAt:new Date().toISOString()};
      await persist(current);
    },
    async providerEvidence(raw:unknown){
      const checked=SolVisualProviderReceipt.safeParse(raw);
      if(!checked.success || checked.data.requestId!==requestId)return false;
      const provider=checked.data;
      current={...current,provider,settlement:provider.usage ? "provider_usage_reported" : "pending",updatedAt:new Date().toISOString()};
      await persist(current);
      return true;
    },
  };
}
