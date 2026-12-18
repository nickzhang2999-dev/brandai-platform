import type {
  ComplianceCheckRequest,
  ComplianceCheckResponse,
  DecomposeRequest,
  DecomposeResponse,
  DecomposeQueueTicket,
  DecomposeQueuePollRequest,
  DecomposeQueuePollResponse,
  DescribeRequest,
  DescribeResponse,
  DiagResponse,
  EditRequest,
  EditResponse,
  GenerateRequest,
  GenerateResponse,
  StudioEditRequest,
  StudioEditResponse,
  IngestWebsiteRequest,
  IngestWebsiteResponse,
  ParseManualRequest,
  ParseManualResponse,
  RecognizeRequest,
  RecognizeResponse,
  SummarizeRequest,
  SummarizeResponse,
  StudioLayerPlanRequest,
  StudioLayerPlanResponse,
  StudioConversationModelRequest,
  StudioConversationModelResponse,
  SolPosterModelInput,
} from "@brandai/contracts";
import { reservePilotPost } from "./sol-pilot-budget";
import { ApiException } from "./api-exception";
import { PilotMediaPostNotSent, preparePilotPost, type PilotScope } from "./sol-pilot-binding";
import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { resolveAiService } from "@/lib/ai-service";
import { getEffectiveAiSettings } from "@/lib/settings";
import { readBoundedAiJson, UnreadableAiResponse, withinAiDeadline, type AiCallOptions } from "@/lib/ai-response";
import { AiServiceFailure, readAiFailure, StudioImageReceiptUnavailable } from "./ai-failure";


async function recoverStudioImage<T>(base: string, headers: Record<string, string>, signal: AbortSignal, limit: number, verify?: () => Promise<void>): Promise<T> {
  let consecutiveErrors = 0;
  let registrationMisses = 0;
  let seenPending = false;
  for (;;) {
    signal.throwIfAborted();
    if (verify) await withinAiDeadline(verify(), signal);
    signal.throwIfAborted();
    try {
      const response = await withinAiDeadline(fetch(`${base}/v1/studio/image-receipt`, {
        method: "GET", headers, signal, cache: "no-store", redirect: "error",
      }), signal);
      if (response.status === 200) {
        const value = await readBoundedAiJson<T>(response, signal, limit);
        // Propagate a revoked grant directly. It is not a transport failure to retry.
        return verify ? withinAiDeadline(verify(), signal).then(() => value) : value;
      }
      void response.body?.cancel().catch(() => undefined);
      if (response.status === 202) {
        seenPending = true;
        consecutiveErrors = 0;
      } else if (response.status === 404 && !seenPending && ++registrationMisses < 4) {
        // A disconnected POST can still be entering FastAPI dependency resolution.
        consecutiveErrors = 0;
      } else if ([408, 429, 500, 502, 503, 504].includes(response.status)) consecutiveErrors++;
      else break;
    } catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof TypeError || error instanceof UnreadableAiResponse)) break;
      consecutiveErrors++;
    }
    if (!seenPending && consecutiveErrors >= 3) break;
    await delay(1000 * 2 ** Math.min(consecutiveErrors, 3), undefined, { signal });
  }
  throw new StudioImageReceiptUnavailable();
}

/** Read only the service selected by the original submission. */
export function readSubmittedStudioImage(base: string, requestId: string, recoveryKey: string, signal: AbortSignal, limit = 48 * 1024 * 1024, verify?: () => Promise<void>) {
  return recoverStudioImage<unknown>(base, { "X-Novart-Request-Id": requestId, "X-Novart-Recovery-Key": recoveryKey }, signal, limit, verify);
}

/**
 * Forward the admin-configured provider to the (stateless) AI service as
 * per-request headers (X-OV-{Image,Vlm}-*). Only sent when a key is configured;
 * absent → the AI service uses its own env/mock fallback.
 */
async function providerHeaders(requireRealImageProvider = false, requireRealVlmProvider = false, requireRealLayerProvider = false, textOnly = false): Promise<Record<string, string>> {
  const s = await getEffectiveAiSettings();
  // Validate the same snapshot that produces the outgoing headers. A separate
  // intake/claim check cannot prevent configuration changing while queued.
  const imageProvider = s.image.provider?.trim().toLowerCase();
  if (requireRealImageProvider && (!imageProvider || imageProvider === "mock" || !s.image.apiKey?.trim())) {
    throw new Error("真实图片生成服务配置已不可用，任务未调用演示模型。请联系管理员检查配置。");
  }
  const vlmProvider = s.vlm.provider?.trim().toLowerCase();
  if (requireRealVlmProvider && (!vlmProvider || vlmProvider === "mock" || !s.vlm.apiKey?.trim())) {
    throw new Error("真实图片检查服务尚未配置，未执行品牌检查。请联系管理员检查配置。");
  }
  const h: Record<string, string> = {};
  if (requireRealLayerProvider && (s.layer.provider?.trim().toLowerCase() !== "fal" || !s.layer.apiKey?.trim())) {
    throw new Error("真实图层分解服务配置已不可用，未调用演示模型。请联系管理员检查配置。");
  }
  if (!textOnly && s.image.apiKey) {
    h["X-OV-Image-Provider"] = s.image.provider;
    h["X-OV-Image-Key"] = s.image.apiKey;
    if (s.image.baseUrl) h["X-OV-Image-Base-Url"] = s.image.baseUrl;
    if (s.image.model) h["X-OV-Image-Model"] = s.image.model;
  }
  if (!textOnly && s.layer.apiKey) {
    h["X-OV-Layer-Provider"] = s.layer.provider;
    h["X-OV-Layer-Key"] = s.layer.apiKey;
    if (s.layer.baseUrl) h["X-OV-Layer-Base-Url"] = s.layer.baseUrl;
    if (s.layer.model) h["X-OV-Layer-Model"] = s.layer.model;
  }
  if (s.vlm.apiKey) {
    h["X-OV-Vlm-Provider"] = s.vlm.provider;
    h["X-OV-Vlm-Key"] = s.vlm.apiKey;
    if (s.vlm.baseUrl) h["X-OV-Vlm-Base-Url"] = s.vlm.baseUrl;
    if (s.vlm.model) h["X-OV-Vlm-Model"] = s.vlm.model;
  }
  return h;
}

async function call<TReq, TRes>(path: string, body: TReq, options?: AiCallOptions): Promise<TRes> {
  const signal = options?.signal ?? AbortSignal.timeout(5 * 60_000);
  signal.throwIfAborted();
  const requireVisualCheck = path === "/v1/compliance/check" && options?.requireRealVlmProvider === true;
  const requireStudioEdit = path === "/v1/studio/edit";
  const requireStudioImageTools = requireStudioEdit && !!(body as { imageTool?: unknown }).imageTool;
  const requireStudioLayerRepaint = requireStudioImageTools && (body as StudioEditRequest).imageTool?.operation === "repaint-layer";
  const requireStudioDecomposition = path === "/v1/decompose" && options?.requireRealLayerProvider === true;
  const requireStudioDecompositionQueue = path === "/v1/decompose/submit" || path === "/v1/decompose/poll";
  const requireStudioLayerPlan = path === "/v1/studio/layer-plan";
  const requireConversationIntent = path === "/v1/studio/conversation-intent";
  const requireSingleAttempt = path !== "/v1/diag";
  const visual = path === "/v1/compliance/check" && requireVisualCheck ? options?.visualExecution : undefined;
  const requestId = visual?.current.requestId ?? options?.requestId;
  const studioImage = requestId && /^sgr_[a-f0-9]{32}$/.test(requestId) && (path === "/v1/generate" || requireStudioEdit);
  const pilotPost = options?.solPilot ? await withinAiDeadline(preparePilotPost(options.solPilot, path, !!(body as {imageUrl?: string}).imageUrl, signal), signal) : undefined;
  const setup = Promise.all([resolveAiService(requireVisualCheck || requireSingleAttempt ? {
    ...(studioImage || visual ? { preferImageReceipts: true } : {}),
    ...(visual ? {requireSolVisualReceipt:true} : {}),
    ...(requireVisualCheck ? { requireVisualCheck: true } : {}), ...(requireSingleAttempt ? { requireSingleAttempt: true } : {}),
    ...(requireStudioEdit ? { requireStudioEdit: true } : {}),
    ...(requireStudioImageTools ? { requireStudioImageTools: true } : {}),
    ...(requireStudioLayerRepaint ? { requireStudioLayerRepaint:true } : {}),
    ...(requireStudioDecomposition ? { requireStudioDecomposition: true } : {}),
    ...(requireStudioDecompositionQueue ? { requireStudioDecompositionQueue: true } : {}),
    ...(requireStudioLayerPlan ? { requireStudioLayerPlan: true } : {}),
    ...(requireConversationIntent ? { requireStudioConversationIntent: true } : {}),
    ...(path === "/v1/studio/sol-poster-brief" ? { requireSolPosterBrief: true } : {}),
  } : undefined), pilotPost?.headers ?? providerHeaders(
    requireStudioEdit || (path === "/v1/generate" && options?.requireRealImageProvider === true),
    requireVisualCheck || requireStudioLayerPlan || requireConversationIntent || path === "/v1/studio/sol-poster-brief",
    requireStudioDecomposition || requireStudioDecompositionQueue,
    path === "/v1/studio/sol-poster-brief",
  )]);
  const [service, headers] = await withinAiDeadline(setup, signal);
  signal.throwIfAborted();
  const recovery = (studioImage || visual) && requestId && service.imageReceiptsAvailable
    ? { "X-Novart-Request-Id": requestId, "X-Novart-Recovery-Key": randomBytes(32).toString("hex") } : undefined;
  if (studioImage && options?.beforeStudioImagePost && process.env.DF_GENERATE_GLOBAL_CONCURRENCY && !recovery) {
    throw new Error("生图服务尚未启用结果回执，请先检查服务版本。");
  }
  const limit = options?.maxResponseBytes ?? 48 * 1024 * 1024;
  const init: RequestInit = {
    method: "POST",
    headers: { "content-type": "application/json", ...headers,
      ...(requestId && (/^s(?:gr|dr|vi)_[a-f0-9]{32}$/.test(requestId) || requireConversationIntent && /^scm_[a-f0-9]{32}$/.test(requestId)) ? { "X-Novart-Request-Id": requestId } : {}),
      ...recovery,
      ...(studioImage && Number.isSafeInteger(options?.deadlineAt) ? { "X-Novart-Worker-Deadline": String(options?.deadlineAt) } : {}),
    },
    // The product's task claim is insufficient if a lower client layer retries
    // the paid POST. Enforce this also for its optional text precheck.
    body: JSON.stringify(requireSingleAttempt && !requireStudioEdit ? { ...body, providerRetryPolicy: "never" } : body),
    cache: "no-store",
    ...(recovery || options?.solPilot || requireConversationIntent ? { redirect: "error" } : {}),
    signal,
  };
  const verifyCanvas = requireVisualCheck ? options?.verifyVisualPost : undefined;
  if (verifyCanvas) {
    if (!visual || visual.operation!=="canvas" || visual.current.serviceDispatch!=="not_sent" ||
      visual.current.localReservation!=="unreserved") throw new Error("请核对原画布审稿回执。");
    await withinAiDeadline(verifyCanvas(), signal);
    signal.throwIfAborted();
  }
  if (visual && options?.beforeStudioImagePost) {
    if (!recovery) throw new Error("视觉服务未启用可恢复回执，本次未提交。");
    await withinAiDeadline(options.beforeStudioImagePost(service.base, recovery["X-Novart-Recovery-Key"]), signal);
    signal.throwIfAborted();
  }
  let cancelBeforeSend:(()=>Promise<void>)|void=undefined;
  try {
    if (options?.solPilot && pilotPost) {
      pilotPost.verifyBeforeDispatch?.();
      if (verifyCanvas && visual) {
        cancelBeforeSend=await reservePilotPost(options.solPilot,pilotPost.operation,visual);
      } else await reservePilotPost(options.solPilot,pilotPost.operation);
      await visual?.record({localReservation:"reserved"});
      signal.throwIfAborted();
    }
    if (!visual && recovery && options?.beforeStudioImagePost) {
      await withinAiDeadline(options.beforeStudioImagePost(service.base, recovery["X-Novart-Recovery-Key"]), signal);
      signal.throwIfAborted();
    }
    // Persist uncertainty before I/O. No asynchronous work may separate the
    // final scope check and the POST.
    await visual?.record({state:"unknown",serviceDispatch:"attempted"});
    if (pilotPost?.verifySettings) await withinAiDeadline(pilotPost.verifySettings(), signal);
    if (verifyCanvas) await withinAiDeadline(verifyCanvas(), signal);
    signal.throwIfAborted();
    pilotPost?.verifyBeforeDispatch?.();
  } catch(error) {
    // Only this branch proves fetch was never invoked. Never undo a transport failure.
    if(cancelBeforeSend)await cancelBeforeSend();
    await visual?.record({state:"not_sent",serviceDispatch:"not_sent",...(cancelBeforeSend && {localReservation:"unreserved"})});
    throw error;
  }
  let res: Response;
  let status:number|undefined;
  try {
    res = await withinAiDeadline(fetch(`${service.base}${path}`, init), signal);
    status=res.status;
    if (res.ok) {
      const result=await readBoundedAiJson<TRes>(res, signal, limit);
      return result;
    }
  } catch (error) {
    if(visual){
      const state=error instanceof UnreadableAiResponse && error.phase==="parse" ? "response_parse_failed" :
        signal.aborted ? "unknown" : "transport_failed";
      await visual.record({state,...(status!==undefined && {serviceHttpStatus:status})});
    }
    if (!recovery || signal.aborted || !(error instanceof TypeError || error instanceof UnreadableAiResponse)) throw error;
    return recoverStudioImage<TRes>(service.base, recovery, signal, limit, options?.verifyReceiptRead);
  }
  if (pilotPost?.verifyBeforeDispatch && res.status === 409 && res.headers.get("X-DF-Sol-Post") === "skipped") {
    await visual?.record({state:"not_sent",serviceHttpStatus:res.status});
    void res.body?.cancel().catch(() => undefined);
    throw new PilotMediaPostNotSent();
  }
  if(visual){
    const receipt=res.headers.get("X-Novart-Visual-Receipt");
    let metadata:unknown;
    if(receipt && receipt.length<2048){
      try{metadata=JSON.parse(receipt);}catch{/* Leave provider evidence unknown. */}
      if(metadata)await visual.providerEvidence(metadata);
    }
  }
  const error = await readAiFailure(res, signal, requireStudioLayerPlan);
  if(visual){
    const {provider}=visual.current;
    const code=error instanceof AiServiceFailure ? error.info.code : undefined;
    const state=provider?.dispatch==="not_sent" ? "not_sent" :
      code==="PROVIDER_INVALID_RESPONSE" ? "response_parse_failed" :
      provider?.upstreamStatus!==undefined && provider.upstreamStatus>=400 && provider.upstreamStatus<500 ? "provider_rejected" :
      code==="PROVIDER_NETWORK" ? "transport_failed" : "unknown";
    await visual.record({state,serviceHttpStatus:res.status});
    if (state==="provider_rejected" && provider?.dispatch==="attempted" && provider.requestId===visual.current.requestId &&
        (provider.upstreamStatus===401 || provider.upstreamStatus===403)) {
      throw new ApiException(502,"视觉网关拒绝了本次看图请求（"+provider.upstreamStatus+"）。请管理员核对型号和访问权限。不会自动重发，费用待核对。");
    }
  }
  if (recovery && !signal.aborted && [502, 503, 504].includes(res.status) && !(error instanceof AiServiceFailure)) {
    return recoverStudioImage<TRes>(service.base, recovery, signal, limit, options?.verifyReceiptRead);
  }
  throw error;
}

export const ai = {
  solPosterBrief: (body: SolPosterModelInput, signal: AbortSignal, solPilot: PilotScope) =>
    call<typeof body, unknown>("/v1/studio/sol-poster-brief", body, { signal, solPilot, requireRealVlmProvider: true, maxResponseBytes: 8192 }),
  studioConversationIntent: (body: StudioConversationModelRequest, options?: AiCallOptions) =>
    call<StudioConversationModelRequest, StudioConversationModelResponse>("/v1/studio/conversation-intent", body, { ...options, requireRealVlmProvider: true }),
  studioLayerPlan: (b: StudioLayerPlanRequest, options?: AiCallOptions) =>
    call<StudioLayerPlanRequest, StudioLayerPlanResponse>("/v1/studio/layer-plan", b, { ...options, requireRealVlmProvider: true }),
  ingestWebsite: (b: IngestWebsiteRequest, options?: AiCallOptions) =>
    call<IngestWebsiteRequest, IngestWebsiteResponse>(
      "/v1/ingest/website",
      b,
      options,
    ),
  recognize: (b: RecognizeRequest, options?: AiCallOptions) =>
    call<RecognizeRequest, RecognizeResponse>("/v1/recognize", b, options),
  describe: (b: DescribeRequest, options?: AiCallOptions) =>
    call<DescribeRequest, DescribeResponse>("/v1/describe", b, options),
  parseManual: (b: ParseManualRequest, options?: AiCallOptions) =>
    call<ParseManualRequest, ParseManualResponse>("/v1/parse-manual", b, options),
  summarize: (b: SummarizeRequest, options?: AiCallOptions) =>
    call<SummarizeRequest, SummarizeResponse>("/v1/summarize", b, options),
  generate: (b: GenerateRequest, options?: AiCallOptions) =>
    call<GenerateRequest, GenerateResponse>("/v1/generate", b, options),
  studioEdit: (b: StudioEditRequest, options?: AiCallOptions) =>
    call<StudioEditRequest, StudioEditResponse>("/v1/studio/edit", b, { ...options, requireRealImageProvider: true }),
  edit: (b: EditRequest, options?: AiCallOptions) => call<EditRequest, EditResponse>("/v1/edit", b, options),
  /**
   * 图层分解。只有 worker 该调它——实测真上游 12–42 秒，第一次调用就打穿
   * 30 秒边缘网关上限（§2.1：AI 调用不许出现在 HTTP handler 里）。
   */
  decompose: (b: DecomposeRequest, options?: AiCallOptions) =>
    call<DecomposeRequest, DecomposeResponse>("/v1/decompose", b, options),
  /** Submit once; the worker persists the receipt before polling the same task. */
  decomposeSubmit: (b: DecomposeRequest, options?: AiCallOptions) =>
    call<DecomposeRequest, DecomposeQueueTicket>("/v1/decompose/submit", b, { ...options, requireRealLayerProvider: true }),
  /** Read an existing provider task. This endpoint never starts inference. */
  decomposePoll: (b: DecomposeQueuePollRequest, options?: AiCallOptions) =>
    call<DecomposeQueuePollRequest, DecomposeQueuePollResponse>("/v1/decompose/poll", b, { ...options, requireRealLayerProvider: true }),
  complianceCheck: (b: ComplianceCheckRequest, options?: AiCallOptions) =>
    call<ComplianceCheckRequest, ComplianceCheckResponse>(
      "/v1/compliance/check",
      b,
      options,
    ),
  /**
   * Provider self-check. Reuses `call()` so the admin-configured image/vlm
   * provider headers (X-OV-*) are forwarded; the body is empty (the AI service
   * resolves providers from the headers, not the payload).
   */
  diag: () => call<Record<string, never>, DiagResponse>("/v1/diag", {}),
};
