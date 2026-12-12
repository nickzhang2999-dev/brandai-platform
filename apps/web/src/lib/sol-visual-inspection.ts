import { ComplianceCheckResponse, type ComplianceCheckRequest } from "@brandai/contracts";
import { ai } from "./ai";
import { ApiException } from "./api-exception";
import type { PilotScope } from "./sol-pilot-binding";
import type { SolVisualExecution } from "./sol-visual-receipt";

export async function runSolVisualInspection(
  request:ComplianceCheckRequest, signal:AbortSignal, pilot:PilotScope, execution?:SolVisualExecution,
  ignoreMalformedFidelity=false, verifyVisualPost?:()=>Promise<void>,
){
  let verifyReceiptRead:(()=>Promise<void>)|undefined;
  const raw=await ai.complianceCheck(request,{signal,maxResponseBytes:4*1024*1024,requireRealVlmProvider:true,
    solPilot:pilot,visualExecution:execution,verifyVisualPost,
    beforeStudioImagePost:execution ? async(base,key)=>{
      const {saveVisualCheckpoint}=await import("./sol-visual-recovery");
      verifyReceiptRead=await saveVisualCheckpoint(execution,pilot,request,base,key);
    } : undefined,
    verifyReceiptRead:execution ? async()=>{
      if(!verifyReceiptRead)throw new Error("Missing visual checkpoint");
      await verifyReceiptRead();
    } : undefined});
  if(execution && !await execution.providerEvidence(raw?.visualProviderReceipt)){
    await execution.record({state:"response_parse_failed"});
    throw new ApiException(502,"视觉响应缺少对应本次调用的来源回执。");
  }
  await execution?.record({serviceHttpStatus:200});
  const checked=ComplianceCheckResponse.safeParse(ignoreMalformedFidelity ? {...raw,visualFidelityReport:undefined} : raw);
  if(!checked.success){
    await execution?.record({state:"response_parse_failed"});
    throw new ApiException(502,"视觉服务响应无法解析。");
  }
  if(!checked.data.visualCheckPerformed || execution?.current.provider?.dispatch==="not_sent"){
    await execution?.record({state:execution.current.provider?.dispatch==="not_sent"?"not_sent":"result_unqualified"});
    throw new ApiException(502,"未收到有效的视觉模型检查回执。");
  }
  return {raw,report:checked.data};
}
