import { createHash } from "node:crypto";
import { SolVisualProviderReceipt, type SolVisualExecutionReceipt } from "@brandai/contracts";

export type SolVisualReceipt = SolVisualExecutionReceipt;
export type SolVisualExecution = ReturnType<typeof newSolVisualExecution>;

export function newSolVisualExecution(taskId:string, operation:string, persist:(state:SolVisualReceipt)=>Promise<void>=async()=>{}) {
  const requestId = "svi_" + createHash("sha256").update(JSON.stringify([taskId,operation])).digest("hex").slice(0,32);
  let current:SolVisualReceipt = {requestId,scope:"source_asset",state:"not_sent",serviceDispatch:"not_sent",
    localReservation:"unreserved",settlement:"pending",updatedAt:new Date().toISOString()};
  return {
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
