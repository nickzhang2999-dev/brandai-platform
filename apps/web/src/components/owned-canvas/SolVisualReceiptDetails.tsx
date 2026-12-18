import type { SolVisualExecutionReceipt } from "@brandai/contracts";

const states:Record<SolVisualExecutionReceipt["state"],string>={
  not_sent:"尚未发出",unknown:"等待上游核对",transport_failed:"传输失败",provider_rejected:"供应商拒绝",
  response_parse_failed:"响应解析失败",result_unqualified:"未取得合格结果",valid:"收到有效结果",
};
const scopes:Record<SolVisualExecutionReceipt["scope"],string>={
  source_asset:"原始素材",source_comparison:"前后对照",rendered_canvas:"整张画布",rendered_frame:"画框",
};
export function SolVisualReceiptDetails({receipt}:{receipt:SolVisualExecutionReceipt}){
  const upstream=receipt.provider?.requestId===receipt.requestId ? receipt.provider.upstreamStatus : undefined;
  const rejected=receipt.state==="provider_rejected" && !!upstream && upstream>=400 && upstream<500;
  return <details className="text-xs">
    <summary>{scopes[receipt.scope]}视觉回执 · {states[receipt.state]}{rejected ? "（"+upstream+"）" : ""}</summary>
    <div className="space-y-1 break-all">
      {rejected && (upstream===401 || upstream===403) && <p>请管理员核对视觉型号和访问权限。系统不会自动重发。</p>}
      {receipt.serviceHttpStatus!==undefined && <p>视觉服务响应 {receipt.serviceHttpStatus}</p>}
      {receipt.recoveredAt && <p>已按原请求查回回执。没有重新提交模型请求，任务状态和审批保持不变。</p>}
      <p>客户端请求 {receipt.requestId}</p>
      {receipt.provider?.gatewayRequestId && <p>网关请求 {receipt.provider.gatewayRequestId}</p>}
      <p>{receipt.settlement==="provider_usage_reported"?"已记录供应商用量，金额待核对":
        receipt.state==="not_sent"?"请求未发出":"供应商账单待核对"}</p>
    </div>
  </details>;
}
