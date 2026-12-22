import { StudioLayerPlanFailure, AiFailureResponse, type AiFailureInfo } from "@brandai/contracts";
import { readBoundedAiJson } from "./ai-response";

const messages: Record<AiFailureInfo["code"], string> = {
  SOURCE_UNAVAILABLE: "参考图片读取失败，尚未提交给图片模型。请检查图片后重新提交。",
  PROVIDER_RATE_LIMITED: "图片服务限制请求，请管理员核对调用频率和可用额度。系统不会自动重发。",
  PROVIDER_QUOTA_EXHAUSTED: "模型供应商的可用额度不足，请管理员检查上游余额或项目配额。系统不会自动重发。",
  PROVIDER_AUTH: "图片模型授权失败，请联系管理员检查模型配置。",
  PROVIDER_REQUEST_REJECTED: "图片模型未接受本次请求，请联系管理员核对图片和模型参数。",
  PROVIDER_UNAVAILABLE: "图片模型或网关暂时异常，本次未取得结果。系统不会自动重新生成；请稍后检查任务结果。",
  PROVIDER_TIMEOUT: "等待图片模型响应超时，暂未取得结果。上游可能仍在处理，系统不会自动重新生成。",
  PROVIDER_NETWORK: "连接图片模型时发生网络异常，暂未取得结果。系统不会自动重新生成。",
  PROVIDER_INVALID_RESPONSE: "图片模型返回了无法使用的结果，未替换原图。系统不会自动重新生成。",
  AI_REQUEST_FAILED: "图片服务请求失败，具体原因尚未确认。系统不会自动重新生成。",
};

const imageMessages: Record<NonNullable<AiFailureInfo["imageIssue"]>, string> = {
  EDIT_PAYLOAD: "无法读取图片服务的返回内容。",
  EDIT_REMOTE_ONLY: "图片服务只返回了外部链接，未读取链接中的图片。",
  EDIT_IMAGE: "返回的图片未通过 PNG 格式和大小检查。",
  EDIT_ASPECT: "返回图片的宽高比与原图和约定尺寸都不匹配。",
  EDIT_RESOLUTION: "返回图片的分辨率低于本次要求。",
  EDIT_NO_CHANGE: "选区内没有可见变化。",
};
const editOutcome = "未替换原图，系统不会自动重发。";
const editResponseMessages = Object.values(imageMessages).map(reason => reason + editOutcome);
function editSizeMessage(size: AiFailureInfo["editSize"]) {
  return size ? `送图 ${size.inputWidth}×${size.inputHeight}，请求 ${size.requestedWidth}×${size.requestedHeight}，收到 ${size.returnedWidth}×${size.returnedHeight}。` : "";
}

// Generation history stores the public message, not the internal error code.
// Match whole known messages only, including the original, less specific receipt.
export function imageEditResponseMessage(error: string | null): string | undefined {
  if (error === messages.PROVIDER_INVALID_RESPONSE) return messages.PROVIDER_INVALID_RESPONSE;
  // Reconstruct the entire message. Never display arbitrary text from a
  // historical error, even when the prefix resembles a valid diagnosis.
  const match = error?.match(/送图 (\d{1,4})×(\d{1,4})，请求 (\d{1,4})×(\d{1,4})，收到 (\d{1,4})×(\d{1,4})。/);
  if (match) {
    const [inputWidth,inputHeight,requestedWidth,requestedHeight,returnedWidth,returnedHeight] = match.slice(1).map(Number);
    for (const imageIssue of ["EDIT_RESOLUTION", "EDIT_ASPECT"] as const) {
      const parsed = AiFailureResponse.safeParse({schemaVersion:1,error:{code:"PROVIDER_INVALID_RESPONSE", stage:"response", upstreamStatus:null,
        imageIssue,editSize:{inputWidth,inputHeight,requestedWidth,requestedHeight,returnedWidth,returnedHeight}}});
      if (parsed.success && error === imageMessages[imageIssue] + editSizeMessage(parsed.data.error.editSize) + editOutcome) return error;
    }
  }
  return editResponseMessages.find(message => message === error);
}

// An accepted review repair is one-shot. Do not infer a charge, a provider
// outcome or a retry action from an arbitrary historical failure string.
export function reviewRepairFailureMessage(error: string | null): string {
  if (error === messages.SOURCE_UNAVAILABLE) return "参考图片读取失败，尚未提交给图片模型。";
  return imageEditResponseMessage(error) ?? Object.values(messages).find(message => message === error)
    ?? "未取得修订图。请核对原任务，系统不会自动重发。";
}

export class AiServiceFailure extends Error {
  constructor(readonly info: AiFailureInfo) {
    super(info.code==="PROVIDER_INVALID_RESPONSE" && info.imageIssue
      ? imageMessages[info.imageIssue] + editSizeMessage(info.editSize) + editOutcome
      : messages[info.code]);
    this.name = "AiServiceFailure";
  }
}

export class StudioImageReceiptUnavailable extends Error {
  constructor() {
    super("图片服务连接中断，未能取回本次结果。当前无法确认模型是否已生成图片，系统未重新发起生图。");
    this.name = "StudioImageReceiptUnavailable";
  }
}

export class StudioOutputCommitUnconfirmed extends Error {
  constructor() {
    super("图片写入回执尚未确认，请稍后查看原任务。");
    this.name = "StudioOutputCommitUnconfirmed";
  }
}

const manualOption = "未调用分层模型。可改为手动指定层数。";
const rejectionReasons = {
  IMAGE_INVALID: "原图无法解码或超过分析限制，未调用分层模型。请检查图片格式和尺寸。",
  UNSPLITTABLE: "视觉分析未找到两组可独立编辑的可见内容，未调用分层模型。建议保留原图。",
  PLAN_FORMAT: "视觉分析没有返回完整的内容方案，" + manualOption,
  GROUP_CONFLICT: "分组名称或数量有冲突，" + manualOption,
  EVIDENCE_INVALID: "可见内容、遮挡或投影依据不完整，" + manualOption,
  OVER_BUDGET: "建议的层数超过当前图片可处理的上限，" + manualOption,
};
export class LayerPlanRejection extends Error {
  constructor(readonly code: keyof typeof rejectionReasons) {
    super(rejectionReasons[code]);
    this.name = "LayerPlanRejection";
  }
}

export async function readAiFailure(response: Response, parentSignal?: AbortSignal, layerPlan = false): Promise<Error> {
  // An unhealthy gateway may send HTML, huge bodies or a stalled stream.
  // Bound diagnostic parsing separately; never delay the job until its TTL.
  const signal = parentSignal
    ? AbortSignal.any([parentSignal, AbortSignal.timeout(1500)])
    : AbortSignal.timeout(1500);
  try {
    const body = await readBoundedAiJson(response, signal, 4096);
    if (layerPlan && response.status === 422) {
      const reason = StudioLayerPlanFailure.safeParse(body);
      if (reason.success) return new LayerPlanRejection(reason.data.detail.code);
    }
    const result = AiFailureResponse.safeParse(body);
    if (result.success) return new AiServiceFailure(result.data.error);
  } catch { /* Keep the older status-only fallback; never expose raw body. */ }
  return new Error(`图片服务请求失败（HTTP ${response.status}），请稍后重试或联系管理员。`);
}
