import { createHash } from "node:crypto";
import { ApiException } from "./api-exception";
import { isDeepFlareV2Enabled } from "./deepflare-v2/feature";
import { allowedStudioModels, checkStudioDirectory, studioVisionEndpoint } from "./sol-studio-vision";

export type PilotOperation = "text" | "vision" | "generate" | "edit";
export type PilotScope = { workspaceId: string; userId: string; bindingId: string; projectId?: string };
export type PilotModel = {
  baseUrl: string; model: string; apiKey: string;
  dispatchWindow?: { expiresAt?: number; verifyBeforeDispatch: () => void };
};

const pilotLimits = { text: 32, generate: 2, edit: 1, vision: 1 } as const;
const continuousModels: Record<PilotOperation, string> = {
  text: "deepseek-v4.1-flash", generate: "gpt-image-2.6-sunburst",
  edit: "gpt-image-2.6-sunburst", vision: "gpt-6-luna",
};
function isContinuousBinding(bindingId: string) {
  return bindingId.startsWith("sol-continuous-");
}

const legacyMediaRound = "sol-product-20261202-media-next";
export const SOL_PILOT_MEDIA_WINDOW_PROTOCOL = "df-sol-pilot-media-window-v1";
export const SOL_PILOT_MEDIA_WINDOW_LIMITS_PROTOCOL = "df-sol-pilot-media-window-v2";
export const SOL_PILOT_MEDIA_WINDOW_REVIEW_PROTOCOL = "df-sol-pilot-media-window-v3";
type PilotMediaWindow = { expiresAt: number; proof: string };

function requiresMediaWindow(bindingId: string) {
  return /^sol-product-\d{8}-media-[a-z0-9-]+$/.test(bindingId);
}

export function pilotAccount(workspaceId: string, userId: string) {
  return !!userId && isDeepFlareV2Enabled(workspaceId) && userId === process.env.SOL_PILOT_USER_ID;
}

function activePilotScope(workspaceId: string, userId: string): PilotScope {
  if (!pilotAccount(workspaceId, userId)) throw new ApiException(403, "此账号未获 Sol 试点调用权限。");
  const bindingId = process.env.SOL_PILOT_BINDING_ID;
  if (!bindingId || !/^[a-zA-Z0-9_-]{1,80}$/.test(bindingId)) throw new PilotBindingUnavailable();
  const continuous = isContinuousBinding(bindingId);
  if (continuous !== (process.env.SOL_PILOT_TRIAL_MODE === "continuous")) throw new PilotBindingUnavailable();
  if (continuous && (bindingId === "sol-continuous-" || process.env.SOL_DSH_ENABLED !== "1" ||
      process.env.VITE_GIT_BRANCH !== "df-2-sol" || process.env.NOVART_DATA_SCOPE !== "novart_preview_df_2_sol" ||
      process.env.DEEPFLARE_V2_WORKSPACE_IDS?.trim() !== workspaceId || process.env.SOL_PILOT_TEXT_REUSE_GRANT)) {
    throw new PilotBindingUnavailable();
  }
  return { workspaceId, userId, bindingId };
}

export function pilotScope(workspaceId: string, userId: string): PilotScope {
  const scope = activePilotScope(workspaceId, userId);
  if (requiresMediaWindow(scope.bindingId)) resolveMediaWindow(scope);
  return scope;
}

export class PilotBindingUnavailable extends ApiException {
  constructor(message = "试点专用模型绑定不可用，本次调用已停止。") { super(503, message); }
}

export class PilotMediaPostNotSent extends PilotBindingUnavailable {
  constructor() { super("试点授权已过期或变更，下一次模型请求未发送。"); }
}

function parsePilotBinding(binding: string): { bindingId: string; provider: PilotModel; workspaceId?: string; userId?: string } {
  const raw = JSON.parse(binding);
  if (typeof raw.bindingId !== "string" || !/^[a-zA-Z0-9_-]{1,80}$/.test(raw.bindingId) || ![raw.model, raw.apiKey, raw.baseUrl].every(
    v => typeof v === "string" && v.length > 0 && v.trim() === v && !/[\r\n]/.test(v))) throw new PilotBindingUnavailable();
  const url = new URL(raw.baseUrl);
  if ((url.protocol !== "https:" && !(url.protocol === "http:" && url.hostname === "127.0.0.1")) ||
      url.username || url.password || url.search || url.hash) throw new PilotBindingUnavailable();
  return { bindingId: raw.bindingId, workspaceId: raw.workspaceId, userId: raw.userId, provider: { model: raw.model, apiKey: raw.apiKey, baseUrl: raw.baseUrl } };
}

function requireDedicatedModel(provider: PilotModel, model: string | readonly string[]) {
  if (!(typeof model === "string" ? provider.model === model : model.includes(provider.model)) || !provider.baseUrl.startsWith("https://") ||
      /^(?:[*.•]+|redacted|disabled|unset|placeholder|none|revoked)$/i.test(provider.apiKey)) throw new PilotBindingUnavailable();
}

function validWindowLimit(value: unknown, maximum: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= maximum;
}

function resolveMediaWindow(scope: PilotScope) {
  try {
    const { SOL_PILOT_TEXT_BINDING: text, SOL_PILOT_GENERATE_BINDING: generate, SOL_PILOT_EDIT_BINDING: edit } = process.env;
    const vision = process.env.SOL_PILOT_VISION_BINDING || null;
    const pool = process.env.DF_WORKER_ROLE || "all";
    const workspaceIds = (process.env.DEEPFLARE_V2_WORKSPACE_IDS ?? "").split(",").map(value => value.trim()).filter(Boolean);
    if (process.env.SOL_DSH_ENABLED !== "1" || process.env.DEEPFLARE_V2_NATIVE_DISPATCH !== "1" ||
        workspaceIds.length !== 1 || workspaceIds[0] !== scope.workspaceId ||
        (pool !== "all" && pool !== "generate") || (pool === "all") !== (vision !== null) ||
        !text || text !== process.env.SOL_PILOT_TEXT_BINDING_SECRET || !generate || !edit) throw new PilotBindingUnavailable();

    const grant = JSON.parse(process.env.SOL_PILOT_TEXT_REUSE_GRANT ?? "");
    const { expiresAt, proof, textLimit, generateLimit, editLimit, visionLimit } = grant;
    const legacy = scope.bindingId === legacyMediaRound;
    const reviewWindow = editLimit !== undefined || visionLimit !== undefined;
    const now = Math.floor(Date.now() / 1000);
    if (typeof proof !== "string" ||
        !Number.isSafeInteger(expiresAt) || expiresAt <= now || expiresAt - now > 2 * 60 * 60) throw new PilotBindingUnavailable();
    if (reviewWindow) {
      if (legacy || Object.keys(grant).length !== 6 ||
          !validWindowLimit(textLimit, pilotLimits.text) || !validWindowLimit(generateLimit, pilotLimits.generate) ||
          !validWindowLimit(editLimit, 4) || !validWindowLimit(visionLimit, 8) ||
          textLimit + generateLimit + editLimit + visionLimit === 0) throw new PilotBindingUnavailable();
    } else if (legacy ? Object.keys(grant).length !== 3 || textLimit !== pilotLimits.text
      : Object.keys(grant).length !== 4 || !validWindowLimit(textLimit, pilotLimits.text) || textLimit === 0 ||
        (generateLimit !== 1 && generateLimit !== pilotLimits.generate)) throw new PilotBindingUnavailable();
    const protocol = reviewWindow ? SOL_PILOT_MEDIA_WINDOW_REVIEW_PROTOCOL :
      legacy ? SOL_PILOT_MEDIA_WINDOW_PROTOCOL : SOL_PILOT_MEDIA_WINDOW_LIMITS_PROTOCOL;
    const fields = [protocol, text, scope.userId, scope.workspaceId, scope.bindingId,
      expiresAt, textLimit, ...(legacy ? [] : [generateLimit]), ...(reviewWindow ? [editLimit, visionLimit] : []),
      pool, generate, edit, vision];
    if (proof !== createHash("sha256").update(JSON.stringify(fields)).digest("hex")) throw new PilotBindingUnavailable();

    const checkedProvider = (raw: string, model: string, sameRound: boolean) => {
      const { bindingId, provider } = parsePilotBinding(raw);
      if ((bindingId === scope.bindingId) !== sameRound) throw new PilotBindingUnavailable();
      requireDedicatedModel(provider, model);
      return provider;
    };
    const providers = {
      text: checkedProvider(text, "deepseek-v4.1-flash", false),
      generate: checkedProvider(generate, "gpt-image-2.6-sunburst", true),
      edit: checkedProvider(edit, "gpt-image-2.6-sunburst", true),
      vision: vision ? checkedProvider(vision, "gpt-6-luna", true) : undefined,
    };
    const limits: Record<PilotOperation, number> = legacy ? pilotLimits : {
      ...pilotLimits, text: textLimit, generate: generateLimit,
      ...(reviewWindow && { edit: editLimit, vision: visionLimit }),
    };
    return { providers, limits, window: { expiresAt, proof } satisfies PilotMediaWindow };
  } catch { throw new PilotBindingUnavailable(); }
}

// Ops creates this short-lived receipt inside the original preview service. The
// dedicated source never leaves that service. Usage continues to use scope.bindingId.
function approvedFlashTextLimit(scope: PilotScope, binding: string, grant: string, provider: PilotModel): number {
  const { expiresAt, proof, textLimit } = JSON.parse(grant);
  const now = Math.floor(Date.now() / 1000);
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= now || expiresAt - now > 12 * 60 * 60
    || typeof proof !== "string" || provider.model !== "deepseek-v4.1-flash"
    || !provider.baseUrl.startsWith("https://") || /^(?:[*.•]+|redacted|disabled|unset|placeholder|revoked)$/i.test(provider.apiKey)
    || binding !== process.env.SOL_PILOT_TEXT_BINDING_SECRET
    || (textLimit !== undefined && (!Number.isSafeInteger(textLimit) || textLimit < 1 || textLimit > pilotLimits.text))) {
    throw new PilotBindingUnavailable();
  }
  const identity = [binding, scope.userId, scope.workspaceId, scope.bindingId, expiresAt];
  const signedFields = textLimit === undefined
    ? ["df-sol-pilot-text-source-v1", ...identity]
    : ["df-sol-pilot-text-source-v2", ...identity, textLimit];
  const expected = createHash("sha256").update(JSON.stringify(signedFields)).digest("hex");
  if (proof !== expected) throw new PilotBindingUnavailable();
  return textLimit ?? pilotLimits.text;
}

function resolvePilotBinding(scope: PilotScope, operation: PilotOperation): { provider: PilotModel; limit: number | null; window?: PilotMediaWindow } {
  if (activePilotScope(scope.workspaceId, scope.userId).bindingId !== scope.bindingId) throw new PilotBindingUnavailable();
  if (requiresMediaWindow(scope.bindingId)) {
    const { providers, limits, window } = resolveMediaWindow(scope);
    const provider = providers[operation];
    if (!provider) throw new PilotBindingUnavailable();
    return { provider, limit: limits[operation], window };
  }
  try {
    const binding = process.env["SOL_PILOT_" + operation.toUpperCase() + "_BINDING"] ?? "";
    const { bindingId, provider, workspaceId, userId } = parsePilotBinding(binding);
    if (isContinuousBinding(scope.bindingId)) {
      const pool = process.env.DF_WORKER_ROLE || "all";
      if (bindingId !== scope.bindingId || workspaceId !== scope.workspaceId || userId !== scope.userId ||
          (pool !== "all" && (pool !== "generate" || operation === "vision"))) throw new PilotBindingUnavailable();
      if (operation === "vision" && "source" in JSON.parse(binding)) throw new PilotBindingUnavailable();
      requireDedicatedModel(provider, continuousModels[operation]);
      return { provider, limit: null };
    }
    const grant = operation === "text" && process.env.SOL_PILOT_TEXT_REUSE_GRANT;
    if (grant ? bindingId === scope.bindingId : bindingId !== scope.bindingId) {
      throw new PilotBindingUnavailable();
    }
    const limit = grant ? approvedFlashTextLimit(scope, binding, grant, provider) : pilotLimits[operation];
    return { provider, limit };
  } catch { throw new PilotBindingUnavailable(); }
}

export function pilotModel(scope: PilotScope, operation: PilotOperation): PilotModel {
  const { provider, window } = resolvePilotBinding(scope, operation);
  if (isContinuousBinding(scope.bindingId)) {
    return { ...provider, dispatchWindow: { verifyBeforeDispatch: () => {
      try {
        const current = resolvePilotBinding(scope, operation).provider;
        if (current.baseUrl === provider.baseUrl && current.model === provider.model && current.apiKey === provider.apiKey &&
            process.env.DEEPFLARE_V2_NATIVE_DISPATCH !== "paused" &&
            ((operation !== "generate" && operation !== "edit") || process.env.DEEPFLARE_V2_NATIVE_DISPATCH === "1")) return;
      } catch { /* Access, preview scope or the provider may have changed after the task was accepted. */ }
      throw new PilotMediaPostNotSent();
    } } };
  }
  if (!window) return provider;
  return { ...provider, dispatchWindow: { expiresAt: window.expiresAt, verifyBeforeDispatch: () => {
    try {
      const current = resolvePilotBinding(scope, operation).window;
      if (current?.proof === window.proof) return;
    } catch { /* A missing, expired or changed window never authorizes this POST. */ }
    throw new PilotMediaPostNotSent();
  } } };
}

// A scoped reference grants access to the Studio VLM, never its image or text
// credentials. Dedicated bindings and signed windows keep their original rules.
function studioVisionGrant(scope: PilotScope) {
  if (!isContinuousBinding(scope.bindingId)) return;
  const raw = process.env.SOL_PILOT_VISION_BINDING;
  if (!raw) return;
  let ref;
  try { ref = JSON.parse(raw); } catch { throw new PilotBindingUnavailable(); }
  if (!ref || typeof ref !== "object" || !Object.hasOwn(ref,"source")) return;
  const models = allowedStudioModels(ref);
  if (ref.source !== "studio-vlm" || !models ||
      ref.bindingId !== scope.bindingId || ref.workspaceId !== scope.workspaceId || ref.userId !== scope.userId ||
      activePilotScope(scope.workspaceId, scope.userId).bindingId !== scope.bindingId ||
      (process.env.DF_WORKER_ROLE || "all") !== "all") throw new PilotBindingUnavailable();
  return models;
}

/** For the admin settings page. No secret, account, binding or gateway lookup. */
export function studioVisionChoices() {
  try {
    const scope = activePilotScope(process.env.DEEPFLARE_V2_WORKSPACE_IDS?.trim() ?? "",process.env.SOL_PILOT_USER_ID ?? "");
    return studioVisionGrant(scope);
  } catch { return undefined; }
}

async function studioVisionModel(scope: PilotScope): Promise<PilotModel> {
  try {
    const models = studioVisionGrant(scope);
    if (!models) throw new PilotBindingUnavailable();
    const { savedStudioVision } = await import("./settings");
    const { provider, apiKey, model, baseUrl } = await savedStudioVision();
    if (provider !== "openai" || baseUrl !== studioVisionEndpoint ||
        !/^[!-~]+$/.test(apiKey)) throw new PilotBindingUnavailable();
    requireDedicatedModel({apiKey, model, baseUrl}, models);
    return { apiKey, model, baseUrl };
  } catch { throw new PilotBindingUnavailable("工作台视觉配置不可用，请核对已授权的模型和凭据。"); }
}

export async function pilotVisionModel(scope: PilotScope) {
  if (!studioVisionGrant(scope)) return pilotModel(scope, "vision");
  const provider = await studioVisionModel(scope);
  function verifyBeforeDispatch() {
    try {
      if (studioVisionGrant(scope)?.includes(provider.model) && process.env.DEEPFLARE_V2_NATIVE_DISPATCH !== "paused") return;
    } catch { /* Revoked or changed grant */ }
    throw new PilotMediaPostNotSent();
  }
  verifyBeforeDispatch();
  return { ...provider, dispatchWindow: { verifyBeforeDispatch } };
}

export function pilotCallLimit(scope: PilotScope, operation: PilotOperation): number | null {
  if (operation === "vision" && studioVisionGrant(scope)) return null;
  return isContinuousBinding(scope.bindingId) || process.env.SOL_PILOT_TRIAL_MODE === "continuous" || requiresMediaWindow(scope.bindingId) || (operation === "text" && process.env.SOL_PILOT_TEXT_REUSE_GRANT)
    ? resolvePilotBinding(scope, operation).limit : pilotLimits[operation];
}

export function pilotTextLimit(scope: PilotScope): number | null {
  return pilotCallLimit(scope, "text");
}

export function pilotOperation(path: string, hasImage: boolean): PilotOperation {
  let operation: PilotOperation;
  if (path === "/v1/generate") operation = "generate";
  else if (path === "/v1/studio/edit") operation = "edit";
  else if (path === "/v1/compliance/check") operation = hasImage ? "vision" : "text";
  else if (path === "/v1/studio/sol-poster-brief") operation = "text";
  else throw new PilotBindingUnavailable();
  return operation;
}

function boundPost(operation: PilotOperation, binding: PilotModel) {
  const group = operation === "generate" || operation === "edit" ? "Image" : "Vlm";
  const expiresAt = binding.dispatchWindow?.expiresAt;
  const headers = { "X-DF-Sol-Binding": expiresAt !== undefined ? group+".window" : group,
    ...(expiresAt !== undefined && { "X-DF-Sol-Window-Expires": String(expiresAt) }),
    ["X-OV-"+group+"-Provider"]: "openai",
    ["X-OV-"+group+"-Key"]: binding.apiKey, ["X-OV-"+group+"-Model"]: binding.model,
    ["X-OV-"+group+"-Base-Url"]: binding.baseUrl };
  return { operation, headers, verifyBeforeDispatch: binding.dispatchWindow?.verifyBeforeDispatch };
}

export async function preparePilotPost(scope: PilotScope, path: string, hasImage: boolean, signal?:AbortSignal) {
  const operation = pilotOperation(path, hasImage);
  const shared = operation === "vision" && studioVisionGrant(scope);
  const binding = shared ? await pilotVisionModel(scope) : pilotModel(scope, operation);
  const verifySettings = shared ? async () => {
    try {
      const current = await studioVisionModel(scope);
      if (current.apiKey === binding.apiKey && current.model === binding.model && current.baseUrl === binding.baseUrl) return;
    } catch { /* No delivery when the saved configuration can no longer be verified. */ }
    throw new PilotMediaPostNotSent();
  } : undefined;
  if (verifySettings) {
    const check = await checkStudioDirectory(binding,signal);
    if (check !== "listed") throw new PilotBindingUnavailable(check === "missing"
      ? "网关目录中没有工作台选定的视觉型号，本次未发送图片。请管理员核对模型授权和工作台设置。"
      : "暂时无法核对视觉模型目录，本次未发送图片。请管理员检查网关连接和访问权限。");
    await verifySettings();
    binding.dispatchWindow?.verifyBeforeDispatch();
  }
  return { ...boundPost(operation, binding), verifySettings };
}

export function pilotHeaders(scope: PilotScope, path: string, hasImage: boolean) {
  const operation = pilotOperation(path,hasImage);
  return boundPost(operation, pilotModel(scope, operation)).headers;
}
