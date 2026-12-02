import { createHash } from "node:crypto";
import { ApiException } from "./api-exception";
import { isDeepFlareV2Enabled } from "./deepflare-v2/feature";

export type PilotOperation = "text" | "vision" | "generate" | "edit";
export type PilotScope = { workspaceId: string; userId: string; bindingId: string };
export type PilotModel = { baseUrl: string; model: string; apiKey: string };

const maxTextCalls = 32;

export function pilotAccount(workspaceId: string, userId: string) {
  return !!userId && isDeepFlareV2Enabled(workspaceId) && userId === process.env.SOL_PILOT_USER_ID;
}

export function pilotScope(workspaceId: string, userId: string): PilotScope {
  if (!pilotAccount(workspaceId, userId)) throw new ApiException(403, "此账号未获 Sol 试点调用权限。");
  const bindingId = process.env.SOL_PILOT_BINDING_ID;
  if (!bindingId || !/^[a-zA-Z0-9_-]{1,80}$/.test(bindingId)) throw new PilotBindingUnavailable();
  return { workspaceId, userId, bindingId };
}

export class PilotBindingUnavailable extends ApiException {
  constructor() { super(503, "试点专用模型绑定不可用，本次调用已停止。"); }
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
    || (textLimit !== undefined && (!Number.isSafeInteger(textLimit) || textLimit < 1 || textLimit > maxTextCalls))) {
    throw new PilotBindingUnavailable();
  }
  const identity = [binding, scope.userId, scope.workspaceId, scope.bindingId, expiresAt];
  const signedFields = textLimit === undefined
    ? ["df-sol-pilot-text-source-v1", ...identity]
    : ["df-sol-pilot-text-source-v2", ...identity, textLimit];
  const expected = createHash("sha256").update(JSON.stringify(signedFields)).digest("hex");
  if (proof !== expected) throw new PilotBindingUnavailable();
  return textLimit ?? maxTextCalls;
}

function resolvePilotBinding(scope: PilotScope, operation: PilotOperation): { provider: PilotModel; textLimit: number } {
  if (pilotScope(scope.workspaceId, scope.userId).bindingId !== scope.bindingId) throw new PilotBindingUnavailable();
  try {
    const binding = process.env["SOL_PILOT_" + operation.toUpperCase() + "_BINDING"] ?? "";
    const raw = JSON.parse(binding);
    if (typeof raw.bindingId !== "string" || !/^[a-zA-Z0-9_-]{1,80}$/.test(raw.bindingId) || ![raw.model, raw.apiKey, raw.baseUrl].every(
      v => typeof v === "string" && v.length > 0 && v.trim() === v && !/[\r\n]/.test(v))) throw new PilotBindingUnavailable();
    const url = new URL(raw.baseUrl);
    if ((url.protocol !== "https:" && !(url.protocol === "http:" && url.hostname === "127.0.0.1")) ||
        url.username || url.password || url.search || url.hash) throw new PilotBindingUnavailable();
    const grant = operation === "text" && process.env.SOL_PILOT_TEXT_REUSE_GRANT;
    if (grant ? raw.bindingId === scope.bindingId : raw.bindingId !== scope.bindingId) {
      throw new PilotBindingUnavailable();
    }
    const provider = { model: raw.model, apiKey: raw.apiKey, baseUrl: raw.baseUrl };
    const textLimit = grant ? approvedFlashTextLimit(scope, binding, grant, provider) : maxTextCalls;
    return { provider, textLimit };
  } catch { throw new PilotBindingUnavailable(); }
}

export function pilotModel(scope: PilotScope, operation: PilotOperation): PilotModel {
  return resolvePilotBinding(scope, operation).provider;
}

export function pilotTextLimit(scope: PilotScope): number {
  return process.env.SOL_PILOT_TEXT_REUSE_GRANT ? resolvePilotBinding(scope, "text").textLimit : maxTextCalls;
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

export function pilotHeaders(scope: PilotScope, path: string, hasImage: boolean) {
  const operation = pilotOperation(path,hasImage);
  const binding = pilotModel(scope, operation);
  const group = operation === "generate" || operation === "edit" ? "Image" : "Vlm";
  return { "X-DF-Sol-Binding": group, ["X-OV-"+group+"-Provider"]: "openai",
    ["X-OV-"+group+"-Key"]: binding.apiKey, ["X-OV-"+group+"-Model"]: binding.model,
    ["X-OV-"+group+"-Base-Url"]: binding.baseUrl };
}
