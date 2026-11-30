import { ApiException } from "./api-exception";
import { isDeepFlareV2Enabled } from "./deepflare-v2/feature";

export type PilotOperation = "text" | "vision" | "generate" | "edit";
export type PilotScope = { workspaceId: string; userId: string; bindingId: string };
export type PilotModel = { baseUrl: string; model: string; apiKey: string };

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

export function pilotModel(scope: PilotScope, operation: PilotOperation): PilotModel {
  if (pilotScope(scope.workspaceId, scope.userId).bindingId !== scope.bindingId) throw new PilotBindingUnavailable();
  try {
    const raw = JSON.parse(process.env["SOL_PILOT_" + operation.toUpperCase() + "_BINDING"] ?? "");
    if (raw.bindingId !== scope.bindingId || ![raw.model, raw.apiKey, raw.baseUrl].every(
      v => typeof v === "string" && v.length > 0 && v.trim() === v && !/[\r\n]/.test(v))) throw new PilotBindingUnavailable();
    const url = new URL(raw.baseUrl);
    if ((url.protocol !== "https:" && !(url.protocol === "http:" && url.hostname === "127.0.0.1")) ||
        url.username || url.password || url.search || url.hash) throw new PilotBindingUnavailable();
    return { model: raw.model, apiKey: raw.apiKey, baseUrl: raw.baseUrl };
  } catch { throw new PilotBindingUnavailable(); }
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
