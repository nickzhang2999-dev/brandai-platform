import { StudioConversationIntent, StudioConversationModelRequest, StudioConversationModelResponse, type StudioConversationInput, type StudioConversationReference, type AiFailureInfo } from "@brandai/contracts";
import { parseStudioConversationIntent, studioConversationNonActionable } from "./studio-conversation-intent";
import { studioConversationFeedback } from "./studio-conversation-feedback";
import { intentFromConversationOption, requireExactConversationReferences, validateConversationRewrite, withConversationChoices } from "./studio-conversation-choices";
import type { ConversationVisualContext } from "./studio-conversation-context";
import { getEffectiveAiSettings } from "./settings";
import { ai } from "./ai";
import { AiServiceFailure } from "./ai-failure";
import { UnreadableAiResponse } from "./ai-response";
import { resolveAiService } from "./ai-service";
import { allowedOnPreview, type StudioActor as ConversationActor } from "./studio-preview-access";

export async function studioConversationModelAvailable(actor?: ConversationActor) {
  if (process.env.STUDIO_CONVERSATION_INTENT_ENABLED !== "1" || !allowedOnPreview("STUDIO_CONVERSATION_INTENT_ENABLED", actor)) return false;
  const settings = await getEffectiveAiSettings();
  if (!settings.vlm.provider.trim() || settings.vlm.provider.trim().toLowerCase() === "mock" || !settings.vlm.apiKey.trim()) return false;
  try { await resolveAiService({ requireStudioConversationIntent: true }); return true; }
  catch { return false; }
}
const failureText: Record<AiFailureInfo["code"], string> = {
  SOURCE_UNAVAILABLE: "参考图片暂时读不到",
  PROVIDER_RATE_LIMITED: "需求识别服务触发了限流",
  PROVIDER_QUOTA_EXHAUSTED: "需求识别服务额度不足",
  PROVIDER_AUTH: "需求识别服务授权失败",
  PROVIDER_REQUEST_REJECTED: "服务未接受这次需求识别",
  PROVIDER_UNAVAILABLE: "需求识别服务暂时不可用",
  PROVIDER_TIMEOUT: "等待需求识别超时",
  PROVIDER_NETWORK: "需求识别时连接中断",
  PROVIDER_INVALID_RESPONSE: "识别结果不完整或与原要求冲突",
  AI_REQUEST_FAILED: "这次需求识别结果尚未确认",
};
function intentFailure(error: unknown): AiFailureInfo {
  if (error instanceof AiServiceFailure) return error.info;
  const code = error instanceof Error && error.name === "TimeoutError" ? "PROVIDER_TIMEOUT"
    : error instanceof UnreadableAiResponse ? error.phase === "parse" ? "PROVIDER_INVALID_RESPONSE" : "PROVIDER_NETWORK"
    : "AI_REQUEST_FAILED";
  return { code, stage: "unknown", upstreamStatus: null };
}
export function unknownStudioConversationIntent(input: StudioConversationInput, error?: unknown) {
  const base = parseStudioConversationIntent(input);
  const modelFailure = intentFailure(error);
  return StudioConversationIntent.parse({ ...base, action: "clarify", targetReferenceId: null, referenceIds: input.references.map(ref => ref.referenceId),
    clarification: failureText[modelFailure.code] + "。已保留原要求，未启动生图，也不会自动重试。", parser: "structured-model-v2",
    modelStatus: "UNKNOWN", modelFailure, options: [], correctionOptions: [] });
}
export async function resolveStudioConversationModel(input: StudioConversationInput, previous: StudioConversationReference | undefined, signal: AbortSignal, context?: ConversationVisualContext, actor?: ConversationActor, messageId?: string) {
  if (studioConversationNonActionable(input) || studioConversationFeedback(input)) return parseStudioConversationIntent(input, previous);
  if (!allowedOnPreview("STUDIO_CONVERSATION_INTENT_ENABLED", actor)) throw new Error("Conversation planner access changed");
  const request = StudioConversationModelRequest.parse({ schemaVersion: 2, text: input.text,
    references: context?.references ?? input.references.map(ref => ({ referenceId: ref.referenceId, name: ref.name, editable: !!ref.shapeId })),
    history: context?.history ?? [], selectedReferenceIds: context?.selectedReferenceIds ?? input.selectedReferenceIds ?? [],
    ...(context?.lastResultImage ? { lastResultImage: context.lastResultImage } : {}),
    ...(context?.projectContext ? { projectContext: context.projectContext } : {}),
    quickEditTargetId: input.quickEditTargetId, previousResultReferenceId: previous?.referenceId ?? null, providerRetryPolicy: "never" });
  const response = StudioConversationModelResponse.parse(await ai.studioConversationIntent(request, { signal, requestId: messageId, maxResponseBytes: 96 * 1024 }));
  if (response.revision !== "structured-conversation-intent-r2") throw new Error("Planner revision mismatch");
  const decision = response.decision, allowed = new Set(input.references.map(ref => ref.referenceId));
  if (decision.action !== "clarify") requireExactConversationReferences(input, decision.targetReferenceId, decision.referenceIds);
  if (decision.referenceIds.some(id => !allowed.has(id)) || decision.targetReferenceId !== null && !allowed.has(decision.targetReferenceId)
    || decision.referenceIds.includes(decision.targetReferenceId ?? "")
    || decision.action === "modify" && !input.references.some(ref => ref.referenceId === decision.targetReferenceId && ref.shapeId)
    || input.quickEditTargetId && decision.action !== "clarify" && (decision.action !== "modify" || decision.targetReferenceId !== input.quickEditTargetId)) throw new Error("Untrusted structured intent");
  for (const option of decision.options) {
    intentFromConversationOption(input, option);
    if (input.quickEditTargetId && (option.action !== "modify" || option.targetReferenceId !== input.quickEditTargetId)) throw new Error("Option changed pinned target");
  }
  const provenance = { parser: "structured-model-v2" as const, modelStatus: "SUCCEEDED" as const, ...(response.usage ? { modelUsage: response.usage } : {}) };
  if (decision.confidence < .8 || decision.action === "clarify") {
    const base = parseStudioConversationIntent(input);
    return withConversationChoices(input, StudioConversationIntent.parse({ ...base, ...provenance, action: "clarify", targetReferenceId: null,
      referenceIds: input.references.map(ref => ref.referenceId), clarification: decision.clarification ?? "请选择这次要生成新图，还是修改已有图片。",
      options: decision.options.filter(option => intentFromConversationOption(input, option).action !== "clarify") }));
  }
  // Semantic heuristics cannot overrule r2; server size/EXACT checks still can.
  const intent = parseStudioConversationIntent(input, previous, { action: decision.action, targetReferenceId: decision.targetReferenceId });
  if (intent.action !== "clarify") {
    intent.referenceIds = decision.referenceIds;
    intent.imagePrompt = validateConversationRewrite(input.text, decision.imagePrompt!);
  }
  return withConversationChoices(input, StudioConversationIntent.parse({ ...intent, ...provenance }));
}
